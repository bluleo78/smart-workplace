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

import com.workplace.drive.exception.DriveFolderNotFoundException;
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
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 폴더 삭제(단건·일괄)의 동시 경합 — 남이 먼저 지운 폴더는 단건이면 404·알림 없음, 일괄이면 건너뛰고, 어느 쪽이든 살아 있는 하위를 표시하지 않는다(WP-2540).
 * 경합은 한 트랜잭션(A)이 행을 쥔 채 멈추고 삭제(B)가 잠금 대기에 들어선 뒤 A 가 커밋하는 순서로 만든다.
 */
class DriveFolderSingleDeleteRaceTest extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveFileService fileService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveBulkService bulkService;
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
            .set(USER.USERNAME, "fr_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Fr" + s)
            .set(USER.EMAIL, "fr_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, "단건폴더삭제경합_" + s).id();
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

  private Long folderOp(long id) {
    return baseDsl
        .select(DRIVE_FOLDER.TRASH_OP_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(id))
        .fetchOne(DRIVE_FOLDER.TRASH_OP_ID);
  }

  private Long fileOp(long id) {
    return baseDsl
        .select(DRIVE_FILE.TRASH_OP_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(id))
        .fetchOne(DRIVE_FILE.TRASH_OP_ID);
  }

  private boolean folderTrashed(long id) {
    return baseDsl.fetchCount(
            DRIVE_FOLDER, DRIVE_FOLDER.ID.eq(id).and(DRIVE_FOLDER.TRASHED_AT.isNotNull()))
        > 0;
  }

  private boolean folderRoot(long id) {
    return baseDsl.fetchCount(
            DRIVE_FOLDER, DRIVE_FOLDER.ID.eq(id).and(DRIVE_FOLDER.TRASH_ROOT.isTrue()))
        > 0;
  }

  /** 마지막 OP_DELETED 알림의 ids. */
  @SuppressWarnings("unchecked")
  private Collection<Long> notifiedIds() {
    ArgumentCaptor<Collection<Long>> ids = ArgumentCaptor.forClass(Collection.class);
    verify(notifier).itemsChanged(eq(OP_DELETED), eq(spaceId), ids.capture(), any());
    return ids.getValue();
  }

  /**
   * A 가 hold 로 행을 쥔 채 멈추고, B 가 bAction을 실행해 잠금 대기에 들어선 뒤 A 가 커밋한다. DriveFileDeleteRaceTest 의 같은 이름
   * 헬퍼를 본뜬 것이다.
   */
  private Object holdThenRun(Runnable hold, Runnable bAction) throws Exception {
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
      return bf.get(30, TimeUnit.SECONDS);
    } finally {
      bWaiting.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  /** 다른 트랜잭션이 폴더 한 개를 휴지통 최상위로 보낸 것을 흉내 낸다(op 는 새로 채번). */
  private void trashFolderRootByOther(long id) {
    baseDsl.execute(
        "UPDATE drive_folder SET trashed_at = now(), trash_op_id = nextval('drive_trash_op_seq'),"
            + " trash_root = true WHERE id = "
            + id);
  }

  /** 다른 요청이 P·C·f 를 한 op 로 휴지통에 보낸 것을 흉내 낸다(P 만 trash_root=true). */
  private void trashWholeByOther(long p, long c, long f) {
    Long op =
        baseDsl
            .select(DSL.field("nextval('drive_trash_op_seq')", Long.class))
            .fetchOne(0, Long.class);
    baseDsl.execute(
        "UPDATE drive_folder SET trashed_at = now(), trash_op_id = "
            + op
            + ", trash_root = (id = "
            + p
            + ") WHERE id IN ("
            + p
            + ", "
            + c
            + ")");
    baseDsl.execute(
        "UPDATE drive_file SET trashed_at = now(), trash_op_id = "
            + op
            + ", trash_root = false WHERE id = "
            + f);
  }

  /** 같은 폴더에 삭제 둘이 동시에 오면 둘째는 알림 없이 404 로 끝나고 첫째의 op 표시가 그대로다(WP-2540). */
  @Test
  void concurrentSingleFolderDelete_secondIs404AndNotifiesNothing() throws Exception {
    long p = folder(null, "P");
    long c = folder(p, "C");
    long f = upload(p, "f.txt");
    clearInvocations(notifier);
    Object result =
        holdThenRun(() -> trashWholeByOther(p, c, f), () -> folderService.delete(ownerId, p));
    assertThat(result).isInstanceOf(DriveFolderNotFoundException.class);
    verify(notifier, never()).itemsChanged(eq(OP_DELETED), anyLong(), anyCollection(), any());
    // P·C·f 가 같은 op(A 의 것)로 남아 있다 — B 가 덮어쓰지 않았다.
    Long op = folderOp(p);
    assertThat(op).isNotNull();
    assertThat(folderOp(c)).isEqualTo(op);
    assertThat(fileOp(f)).isEqualTo(op);
    assertThat(folderRoot(p)).isTrue();
    assertThat(folderRoot(c)).isFalse();
  }

  /** 남이 최상위만 휴지통으로 보냈으면(하위는 살아 있음) 둘째는 404 이고 살아 있는 하위를 표시하지 않는다(WP-2540). */
  @Test
  void concurrentDeleteWhenOtherTrashedOnlyRoot_leavesLiveChildUntouched() throws Exception {
    long p = folder(null, "P");
    long c = folder(p, "C");
    clearInvocations(notifier);
    Object result =
        holdThenRun(() -> trashFolderRootByOther(p), () -> folderService.delete(ownerId, p));
    assertThat(result).isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(folderTrashed(c)).isFalse();
    verify(notifier, never()).itemsChanged(eq(OP_DELETED), anyLong(), anyCollection(), any());
  }

  /**
   * 일괄 삭제에서 고른 폴더 P 를 남이 먼저 최상위만 휴지통으로 보냈으면(하위 C 는 살아 있음) P 는 건너뛰고 C 를 표시하지 않으며, 같이 고른 Q 만 지워지고
   * 알림에도 Q 만 담긴다(WP-2540).
   */
  @Test
  void concurrentBulkDeleteWhenOtherTrashedOnlyRoot_leavesLiveChildUntouched() throws Exception {
    long p = folder(null, "P");
    long c = folder(p, "C");
    long q = folder(null, "Q");
    clearInvocations(notifier);
    Object result =
        holdThenRun(
            () -> trashFolderRootByOther(p),
            () -> bulkService.bulkDelete(ownerId, spaceId, List.of(), List.of(p, q)));
    assertThat(result).isEqualTo("deleted");
    assertThat(folderTrashed(c)).isFalse();
    assertThat(folderRoot(q)).isTrue();
    // P 는 먼저 지운 쪽(A)의 복원 단위 그대로 — 이 요청의 op 로 덮어쓰지 않는다(WP-2540).
    assertThat(folderRoot(p)).isTrue();
    assertThat(folderOp(p)).isNotEqualTo(folderOp(q));
    assertThat(notifiedIds()).contains(q).doesNotContain(p);
  }

  /** 경합 없음 — 알림 1회(ids=[P]), 서브트리가 같은 op 로 표시되고 trash_root 는 P 만 true. */
  @Test
  void singleFolderDelete_noRace_notifiesOnceAndMarksSubtree() throws Exception {
    long p = folder(null, "P");
    long c = folder(p, "C");
    long f = upload(p, "f.txt");
    clearInvocations(notifier);
    folderService.delete(ownerId, p);
    assertThat(notifiedIds()).containsExactly(p);
    Long op = folderOp(p);
    assertThat(op).isNotNull();
    assertThat(folderOp(c)).isEqualTo(op);
    assertThat(fileOp(f)).isEqualTo(op);
    assertThat(folderRoot(p)).isTrue();
    assertThat(folderRoot(c)).isFalse();
  }
}
