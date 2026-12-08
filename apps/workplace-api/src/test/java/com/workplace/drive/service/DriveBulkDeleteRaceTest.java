package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 일괄 삭제가 잠근 뒤의 실제 상태로 감사 로그·알림을 정하는지 검증한다(WP-2535). 잠그기 전에 읽은 행(폴더·삭제 여부)을 믿으면, 그사이 다른 폴더로 옮겨졌거나 이미
 * 휴지통에 간 파일을 잘못 건너뛰거나 감사·알림을 거짓으로 남긴다. 경합은 한 트랜잭션(A)이 행을 쥔 채 멈추고 삭제(B)가 잠금 대기에 들어선 뒤 A 가 커밋하는 순서로
 * 만든다.
 */
class DriveBulkDeleteRaceTest extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveFileService fileService;
  @Autowired DriveBulkService bulkService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveChangeNotifier notifier;

  private long ownerId;
  private long spaceId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    ownerId =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "br_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Br" + s)
            .set(USER.EMAIL, "br_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, "일괄삭제경합_" + s).id();
    clearInvocations(notifier);
  }

  @AfterEach
  void cleanup() {
    baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
    baseDsl
        .update(DRIVE_FOLDER)
        .setNull(DRIVE_FOLDER.PARENT_ID)
        .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .execute();
    baseDsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(DRIVE_SPACE_MEMBER).where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(ownerId)).execute();
    baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(ownerId)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute();
    TenantContext.clear();
  }

  private long folder(Long parentId, String name) {
    return folderService.create(ownerId, spaceId, parentId, name).id();
  }

  private long upload(Long folderId, String name) throws Exception {
    return fileService
        .upload(
            ownerId,
            spaceId,
            folderId,
            new MockMultipartFile("file", name, "text/plain", "x".getBytes()))
        .id();
  }

  private Long fileOp(long id) {
    return baseDsl
        .select(DRIVE_FILE.TRASH_OP_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(id))
        .fetchOne(0, Long.class);
  }

  private Long folderOp(long id) {
    return baseDsl
        .select(DRIVE_FOLDER.TRASH_OP_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(id))
        .fetchOne(0, Long.class);
  }

  private int fileDeleteAudits(long fileId) {
    return baseDsl.fetchCount(
        AUDIT_LOG,
        AUDIT_LOG
            .ACTION_TYPE
            .eq("FILE_DELETE")
            .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(fileId))));
  }

  /** 마지막 OP_DELETED 알림의 ids. */
  @SuppressWarnings("unchecked")
  private Collection<Long> notifiedIds() {
    ArgumentCaptor<Collection<Long>> ids = ArgumentCaptor.forClass(Collection.class);
    verify(notifier).itemsChanged(eq(OP_DELETED), eq(spaceId), ids.capture(), any());
    return ids.getValue();
  }

  /**
   * A 가 hold 로 행을 쥔 채 멈추고, B 가 bAction(일괄 삭제)을 실행해 잠금 대기에 들어선 뒤 A 가 커밋한다. DriveDeleteLockOrderTest
   * 의 같은 이름 헬퍼를 본뜬 것이다.
   */
  private void holdThenRun(Runnable hold, Runnable bAction) throws Exception {
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch bWaiting = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> a =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  new TransactionTemplate(txManager)
                      .executeWithoutResult(
                          st -> {
                            hold.run();
                            locked.countDown();
                            RowLockWaits.awaitQuietly(bWaiting);
                          });
                } finally {
                  TenantContext.clear();
                }
              });
      if (!locked.await(30, TimeUnit.SECONDS)) {
        if (a.isDone()) a.get();
        throw new AssertionError("A 가 잠금을 잡지 못했다");
      }
      Future<Object> bf =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  bAction.run();
                  return "deleted";
                } catch (Exception e) {
                  return e;
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(bf);
      bWaiting.countDown();
      a.get(30, TimeUnit.SECONDS);
      assertThat(bf.get(30, TimeUnit.SECONDS)).isEqualTo("deleted");
    } finally {
      bWaiting.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  /** 고른 폴더 F 안에서 읽힌 x 가 잠금 대기 중 G 로 옮겨지면, F 와 함께 지워지지 않고 자기 op 와 감사 로그를 갖는다. */
  @Test
  void movedOutBeforeLock_isTrashedWithOwnAudit() throws Exception {
    long f = folder(null, "F");
    long g = folder(null, "G");
    long x = upload(f, "x.txt");
    holdThenRun(
        () -> baseDsl.execute("UPDATE drive_file SET folder_id = " + g + " WHERE id = " + x),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(x), List.of(f)));
    assertThat(
            baseDsl.fetchExists(
                DRIVE_FILE,
                DRIVE_FILE
                    .ID
                    .eq(x)
                    .and(DRIVE_FILE.TRASHED_AT.isNotNull())
                    .and(DRIVE_FILE.TRASH_ROOT.isTrue())))
        .isTrue();
    assertThat(fileOp(x)).isNotNull().isNotEqualTo(folderOp(f));
    assertThat(fileDeleteAudits(x)).isEqualTo(1);
    assertThat(notifiedIds()).contains(x, f);
  }

  /** 잠금 대기 중 다른 트랜잭션이 x 를 휴지통으로 보내면, x 는 감사·알림 없이 건너뛰고 y 만 남긴다. */
  @Test
  void trashedConcurrently_noAuditNoNotify() throws Exception {
    long x = upload(null, "x.txt");
    long y = upload(null, "y.txt");
    holdThenRun(
        () -> trashByOther(x),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(x, y), List.of()));
    assertThat(fileDeleteAudits(x)).isZero();
    assertThat(fileDeleteAudits(y)).isEqualTo(1);
    assertThat(notifiedIds()).containsExactly(y);
  }

  /** 고른 파일이 전부 동시에 휴지통으로 가면 알림 자체를 내지 않는다. */
  @Test
  void allTrashedConcurrently_noNotify() throws Exception {
    long x = upload(null, "x.txt");
    holdThenRun(
        () -> trashByOther(x),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(x), List.of()));
    assertThat(fileDeleteAudits(x)).isZero();
    verify(notifier, never()).itemsChanged(eq(OP_DELETED), anyLong(), anyCollection(), any());
  }

  /** 경합 없음 — 고른 폴더 안 파일은 폴더 op 로 묶이고 파일 감사 로그는 없지만 알림에는 든다. */
  @Test
  void insideSelectedFolder_noFileDeleteAudit() throws Exception {
    long f = folder(null, "F");
    long x = upload(f, "x.txt");
    bulkService.bulkDelete(ownerId, spaceId, List.of(x), List.of(f));
    assertThat(fileOp(x)).isNotNull().isEqualTo(folderOp(f));
    assertThat(fileDeleteAudits(x)).isZero();
    assertThat(notifiedIds()).contains(x, f);
  }

  /** 잠금 대기 중 x 가 고른 폴더 F 안으로 옮겨지면, F 의 op 로 묶여 감사 로그 없이 알림에만 든다(0행 갱신 뒤 거짓 감사를 남기지 않는다). */
  @Test
  void movedIntoSelectedFolder_noFileDeleteAudit() throws Exception {
    long f = folder(null, "F");
    long x = upload(null, "x.txt");
    holdThenRun(
        () -> baseDsl.execute("UPDATE drive_file SET folder_id = " + f + " WHERE id = " + x),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(x), List.of(f)));
    assertThat(
            baseDsl.fetchExists(
                DRIVE_FILE,
                DRIVE_FILE
                    .ID
                    .eq(x)
                    .and(DRIVE_FILE.TRASHED_AT.isNotNull())
                    .and(DRIVE_FILE.TRASH_ROOT.isFalse())))
        .isTrue();
    assertThat(fileOp(x)).isNotNull().isEqualTo(folderOp(f));
    assertThat(fileDeleteAudits(x)).isZero();
    assertThat(notifiedIds()).contains(x, f);
  }

  /** 폴더 행의 trash_root 값을 직접 읽는다 — 동시 삭제 경합 뒤 최상위 표시가 이 요청 몫으로만 남았는지 검증하기 위해. */
  private boolean folderTrashRoot(long id) {
    return Boolean.TRUE.equals(
        baseDsl
            .select(DRIVE_FOLDER.TRASH_ROOT)
            .from(DRIVE_FOLDER)
            .where(DRIVE_FOLDER.ID.eq(id))
            .fetchOne(0, Boolean.class));
  }

  /**
   * 고른 폴더 F 가 공간 확인 뒤 다른 요청(op Z)에 먼저 휴지통이 되면, 이 요청은 F 를 표시하지 못한다 — F 의 trash_root 는 false 그대로, op
   * 는 Z 의 것이고 알림에도 들지 않는다(WP-2539).
   */
  @Test
  void pickedFolderTrashedMeanwhileIsNotMarkedOrNotified() throws Exception {
    long f = folder(null, "F");
    long y = upload(null, "y.txt");
    long z = baseDsl.nextval(com.workplace.jooq.Sequences.DRIVE_TRASH_OP_SEQ);
    holdThenRun(
        () ->
            baseDsl.execute(
                "UPDATE drive_folder SET trashed_at = now(), trash_op_id = "
                    + z
                    + ", trash_root = false WHERE id = "
                    + f),
        () -> bulkService.bulkDelete(ownerId, spaceId, List.of(y), List.of(f)));
    assertThat(folderTrashRoot(f)).isFalse();
    assertThat(folderOp(f)).isEqualTo(z);
    assertThat(notifiedIds()).contains(y).doesNotContain(f);
  }

  /** 정상 경로 회귀 — 이 요청이 표시한 고른 폴더는 trash_root=true 이고 알림에 든다. */
  @Test
  void pickedFolderMarkedByThisRequestIsNotifiedAndRoot() throws Exception {
    long f = folder(null, "F");
    long y = upload(null, "y.txt");
    bulkService.bulkDelete(ownerId, spaceId, List.of(y), List.of(f));
    assertThat(folderTrashRoot(f)).isTrue();
    assertThat(notifiedIds()).contains(y, f);
  }

  /** 다른 트랜잭션이 파일을 휴지통 최상위로 보낸 것을 흉내 낸다. */
  private void trashByOther(long fileId) {
    baseDsl.execute(
        "UPDATE drive_file SET trashed_at = now(), trash_op_id = nextval('drive_trash_op_seq'),"
            + " trash_root = true WHERE id = "
            + fileId);
  }
}
