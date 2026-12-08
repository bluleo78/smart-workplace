package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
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

import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.util.Collection;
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
 * 단건 파일 삭제의 동시 경합에서 감사 로그·알림이 한 번만 남는지 검증한다(WP-2539). 경합은 한 트랜잭션(A)이 행을 쥔 채 멈추고 삭제(B)가 잠금 대기에 들어선 뒤
 * A 가 커밋하는 순서로 만든다.
 */
class DriveFileDeleteRaceTest extends IntegrationTestBase {

  @Autowired DriveFileService fileService;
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
    spaceId = spaceService.createTeamSpace(ownerId, "단건삭제경합_" + s).id();
    clearInvocations(notifier);
  }

  @AfterEach
  void cleanup() {
    baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(DRIVE_SPACE_MEMBER).where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
    baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(ownerId)).execute();
    baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(ownerId)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute();
    TenantContext.clear();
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
   * A 가 hold 로 행을 쥔 채 멈추고, B 가 bAction을 실행해 잠금 대기에 들어선 뒤 A 가 커밋한다. DriveDeleteLockOrderTest 의 같은 이름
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

  /** 다른 트랜잭션이 파일을 휴지통 최상위로 보낸 것을 흉내 낸다. */
  private void trashByOther(long fileId) {
    baseDsl.execute(
        "UPDATE drive_file SET trashed_at = now(), trash_op_id = nextval('drive_trash_op_seq'),"
            + " trash_root = true WHERE id = "
            + fileId);
  }

  /** 같은 파일에 삭제 둘이 동시에 오면(첫째가 행 잠금을 쥐고 둘째가 대기) 첫째만 성공하고, 둘째는 감사·알림 없이 404 로 끝난다(WP-2539). */
  @Test
  void concurrentSingleDeleteAuditsOnce() throws Exception {
    long x = upload(null, "x.txt");
    clearInvocations(notifier);
    // A: 첫째 삭제가 휴지통으로 보낸 것을 흉내 내 행 잠금을 쥔 채 멈춘다(감사는 A 몫이라 여기선 0건이어야 한다).
    Object result = holdThenRun(() -> trashByOther(x), () -> fileService.delete(ownerId, x));
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(fileDeleteAudits(x)).isZero();
    verify(notifier, never()).itemsChanged(eq(OP_DELETED), anyLong(), anyCollection(), any());
  }

  /** 경합 없음 — 단건 삭제는 감사 1건·알림 1회. */
  @Test
  void singleDelete_auditsOnceAndNotifies() throws Exception {
    long x = upload(null, "x.txt");
    clearInvocations(notifier);
    fileService.delete(ownerId, x);
    assertThat(fileDeleteAudits(x)).isEqualTo(1);
    assertThat(notifiedIds()).containsExactly(x);
  }
}
