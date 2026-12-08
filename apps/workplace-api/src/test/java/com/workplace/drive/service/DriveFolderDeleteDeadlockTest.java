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
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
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
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 겹치는 서브트리를 지우는 폴더 삭제끼리의 교착 방지 — 폴더 P 삭제와 하위 C 삭제가 동시에 와도 Postgres 교착(40P01) 없이 한쪽이 끝난 뒤 다른 쪽이 커밋된
 * 상태로 판정한다(WP-2545). 삭제가 이동·복사와 같은 공간 구조 잠금(advisory)을 먼저 잡아 차례를 정한다.
 */
class DriveFolderDeleteDeadlockTest extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveFolderRepository folderRepository;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveBulkService bulkService;
  @Autowired DriveFileService fileService;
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
            .set(USER.USERNAME, "dd_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Dd" + s)
            .set(USER.EMAIL, "dd_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, "폴더삭제교착_" + s).id();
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

  private Long folderOp(long id) {
    return baseDsl
        .select(DRIVE_FOLDER.TRASH_OP_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(id))
        .fetchOne(DRIVE_FOLDER.TRASH_OP_ID);
  }

  /**
   * P ⊃ C ⊃ D 를 만들되 D 의 id 가 C 보다 작게(D 를 먼저 만든 뒤 C 아래로 이동) — id 순서와 트리 순서가 어긋나야 교착이 결정적으로 재현된다. {P,
   * C, D} 를 돌려주고 시드 때 나간 알림은 지운다.
   */
  private long[] seedCrossedTree() {
    long d = folder(null, "D");
    long p = folder(null, "P");
    long c = folder(p, "C");
    baseDsl.execute("UPDATE drive_folder SET parent_id = " + c + " WHERE id = " + d);
    assertThat(d).isLessThan(c);
    clearInvocations(notifier);
    return new long[] {p, c, d};
  }

  /**
   * P 삭제 요청(A) 흉내 — 서비스와 같은 공간 구조 잠금(lockSpaceTree) 뒤 P → D 순으로 표시하고 멈춘다. 잠금 상수를 테스트에 따로 적지 않는다.
   */
  private Runnable holdParentDelete(long p, long d, long op) {
    return () -> {
      folderRepository.lockSpaceTree(spaceId);
      trash(p, op, true);
      trash(d, op, false);
    };
  }

  /** 새 휴지통 op id 를 채번한다. */
  private long nextOp() {
    return baseDsl
        .select(DSL.field("nextval('drive_trash_op_seq')", Long.class))
        .fetchOne(0, Long.class);
  }

  /** 삭제 요청 A 의 한 단계를 원시 SQL 로 흉내 낸다 — 폴더 한 행을 휴지통 표시한다. */
  private void trash(long id, long op, boolean root) {
    baseDsl.execute(
        "UPDATE drive_folder SET trashed_at = now(), trash_op_id = "
            + op
            + ", trash_root = "
            + root
            + " WHERE id = "
            + id);
  }

  /**
   * A(잡는 쪽)가 hold 를 실행한 채 멈추고, B 가 bAction 으로 잠금 대기에 들어서면 A 가 afterB 를 실행한 뒤 커밋한다. A 의 예외(교착 등)는
   * a.get 에서 그대로 드러난다.
   */
  private Object holdThenRun(Runnable hold, Runnable afterB, Runnable bAction) throws Exception {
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
                            afterB.run();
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

  /**
   * P ⊃ C ⊃ D 에서 D 의 id 가 C 보다 작게 만든다(D 를 먼저 만든 뒤 C 아래로 이동) — id 순서와 트리 순서가 어긋나야 교착이 결정적으로 재현된다. P
   * 삭제(A)가 공간 잠금 → P → D 를 쥔 채 멈추고 C 삭제(B)가 대기한 뒤 A 가 C 를 잡아도 교착 없이 끝나고 B 는 404 다.
   */
  @Test
  void concurrentParentAndChildDelete_noDeadlock_childIs404() throws Exception {
    long[] tree = seedCrossedTree();
    long p = tree[0];
    long c = tree[1];
    long d = tree[2];
    long op = nextOp();

    Object result =
        holdThenRun(
            holdParentDelete(p, d, op),
            () -> trash(c, op, false),
            () -> folderService.delete(ownerId, c));

    assertThat(result).isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(folderOp(c)).isEqualTo(op);
    assertThat(folderOp(d)).isEqualTo(op);
    verify(notifier, never()).itemsChanged(eq(OP_DELETED), anyLong(), anyCollection(), any());
  }

  /**
   * 일괄 삭제(B)도 같은 교착 시나리오에서 공간 잠금으로 차례를 정한다(WP-2545) — A 가 P → D 를 쥔 채 멈추고 B 가 C 를 고른 일괄 삭제로 대기한 뒤 A
   * 가 C 를 잡아도 교착 없이 끝난다. A 가 이미 C 를 지웠으므로 B 는 예외 없이 C 를 건너뛴다(WP-2539).
   */
  @Test
  void concurrentBulkParentAndChildDelete_noDeadlock_childSkipped() throws Exception {
    long[] tree = seedCrossedTree();
    long p = tree[0];
    long c = tree[1];
    long d = tree[2];
    long op = nextOp();

    Object result =
        holdThenRun(
            holdParentDelete(p, d, op),
            () -> trash(c, op, false),
            () -> bulkService.bulkDelete(ownerId, spaceId, List.of(), List.of(c)));

    assertThat(result).isEqualTo("deleted");
    assertThat(folderOp(c)).isEqualTo(op);
    assertThat(folderOp(d)).isEqualTo(op);
    verify(notifier, never()).itemsChanged(eq(OP_DELETED), anyLong(), anyCollection(), any());
  }

  /** 파일만 고른 일괄 삭제는 폴더 구조를 건드리지 않으므로 공간 잠금을 기다리지 않는다(WP-2545 회귀 방지). */
  @Test
  void fileOnlyBulkDelete_doesNotWaitForSpaceLock() throws Exception {
    long fileId =
        fileService
            .upload(
                ownerId,
                spaceId,
                null,
                new MockMultipartFile("file", "a.txt", "text/plain", "x".getBytes()))
            .id();

    Object r =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> folderRepository.lockSpaceTree(spaceId),
            () -> {
              bulkService.bulkDelete(ownerId, spaceId, List.of(fileId), List.of());
              return "deleted";
            });

    assertThat(r).isEqualTo("deleted");
    assertThat(
            baseDsl
                .select(DRIVE_FILE.TRASHED_AT)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(fileId))
                .fetchOne(DRIVE_FILE.TRASHED_AT))
        .isNotNull();
  }
}
