package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.spy;

import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveStarRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.RowLockWaits;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.jooq.Record1;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 공간을 넘는 이동의 동시성(WP-3316) — 반대 방향 이동끼리 교착하지 않고, 업로드·같은 공간 파일 이동과 겹쳐도 파일·폴더의 공간이 어긋나지 않는다. 겹침은 잠금
 * 대기를 확인해 강제하고, 모든 대기에는 상한이 있다.
 */
class DriveSpaceTransferRaceTest extends DriveSpaceTransferTestSupport {

  /** 공간 폴더 구조 advisory lock 의 첫 키({@code DriveFolderRepository}). */
  private static final int TREE_LOCK_CLASS = 762;

  @Autowired PlatformTransactionManager txManager;
  @Autowired DriveFolderRepository folderRepository;
  @Autowired DriveFileRepository fileRepository;
  @Autowired DrivePermissions perms;
  @Autowired DriveBlobCopier blobCopier;
  @Autowired DriveQuotaService quota;
  @Autowired DriveStarRepository stars;
  @Autowired DriveChangeNotifier notifier;

  @Test
  void oppositeDirectionMovesDoNotDeadlock() throws Exception {
    long inSource = folder(source, null, "A");
    long inTarget = folder(target, null, "B");
    long fileA = file(source, inSource, "a.txt");
    long fileB = file(target, inTarget, "b.txt");

    // 폴더끼리.
    runOpposite(
        () -> transfers.moveFolder(owner, inSource, target, null),
        () -> transfers.moveFolder(owner, inTarget, source, null));
    assertThat(folderPlace(inSource).spaceId()).isEqualTo(target);
    assertThat(folderPlace(inTarget).spaceId()).isEqualTo(source);
    assertThat(filePlace(fileA).spaceId()).isEqualTo(target);
    assertThat(filePlace(fileB).spaceId()).isEqualTo(source);

    // 파일만 일괄.
    long x = file(source, null, "x.txt");
    long y = file(target, null, "y.txt");
    runOpposite(
        () -> transfers.bulkMove(owner, source, List.of(x), List.of(), target, null, null),
        () -> transfers.bulkMove(owner, target, List.of(y), List.of(), source, null, null));
    assertThat(filePlace(x)).isEqualTo(new Place(target, null));
    assertThat(filePlace(y)).isEqualTo(new Place(source, null));
    assertNoMismatch();
  }

  @Test
  void uploadRacingFolderMoveLeavesNoMismatch() throws Exception {
    // 업로드가 먼저: 이동은 폴더 잠금을 기다렸다가 새 파일까지 데려간다.
    long first = folder(source, null, "먼저올림");
    Object moved =
        RowLockWaits.race(
            txManager,
            1L,
            () -> upload(source, first, "early.txt"),
            () -> transfers.moveFolder(owner, first, target, null).orElseThrow());
    assertThat(moved).isNotInstanceOf(Exception.class);
    assertThat(folderPlace(first).spaceId()).isEqualTo(target);
    assertThat(fileSpaces(first)).containsExactly(target);

    // 이동이 먼저: 옛 공간으로의 업로드는 폴더 없음이고 행이 남지 않는다.
    long second = folder(source, null, "먼저옮김");
    Object uploaded =
        RowLockWaits.race(
            txManager,
            1L,
            () -> transfers.moveFolder(owner, second, target, null),
            () -> file(source, second, "late.txt"));
    assertThat(uploaded).isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(folderPlace(second).spaceId()).isEqualTo(target);
    assertThat(fileSpaces(second)).isEmpty();
    assertNoMismatch();
  }

  @Test
  void fileMoveInsideRacingFolderMoveStaysConsistent() throws Exception {
    long outside = folder(source, null, "바깥");

    // 파일 이동(안 → 바깥)이 먼저: 폴더 이동은 파일 행을 기다렸다가 빠져나간 파일을 두고 간다.
    long p = folder(source, null, "P");
    long out = file(source, p, "out.txt");
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> fileService.move(owner, out, outside),
            () -> transfers.moveFolder(owner, p, target, null).orElseThrow());
    assertThat(result).isNotInstanceOf(Exception.class);
    assertThat(filePlace(out)).isEqualTo(new Place(source, outside));
    assertThat(folderPlace(p).spaceId()).isEqualTo(target);

    // 폴더 이동이 먼저: 그 파일의 같은 공간 이동은 404 이고 파일은 폴더와 함께 간다.
    long q = folder(source, null, "Q");
    long gone = file(source, q, "gone.txt");
    result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> transfers.moveFolder(owner, q, target, null),
            () -> moveInSpace(gone, outside));
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(filePlace(gone)).isEqualTo(new Place(target, q));

    // 바깥 파일 → 옮기는 폴더의 하위로 넣기. 파일 이동이 먼저면 함께 옮겨진다.
    long r = folder(source, null, "R");
    long child = folder(source, r, "하위");
    long in = file(source, null, "in.txt");
    result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> fileService.move(owner, in, child),
            () -> transfers.moveFolder(owner, r, target, null).orElseThrow());
    assertThat(result).isNotInstanceOf(Exception.class);
    assertThat(filePlace(in)).isEqualTo(new Place(target, child));

    // 폴더 이동이 먼저면 대상 하위 폴더 잠금을 기다린 뒤 폴더 없음 — 파일은 원본에 남는다.
    long s = folder(source, null, "S");
    long deep = folder(source, s, "깊은");
    long stay = file(source, null, "stay.txt");
    result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> transfers.moveFolder(owner, s, target, null),
            () -> moveInSpace(stay, deep));
    assertThat(result).isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(filePlace(stay)).isEqualTo(new Place(source, null));
    assertNoMismatch();
  }

  /** 삭제가 권한을 본 직후 폴더가 다른 공간으로 옮겨지면, 권한을 보지 않은 그 공간에서 지우지 않고 404 다. */
  @Test
  void deleteUsesTheSpaceItAuthorized() throws Exception {
    long d = folder(source, null, "D");
    DrivePermissions movingPerms = spy(perms);
    doAnswer(
            call -> {
              Object result = call.callRealMethod();
              // 삭제의 트랜잭션은 아직 아무것도 잠그지 않아, 다른 스레드의 이동이 여기서 커밋된다.
              runElsewhere(() -> transfers.moveFolder(owner, d, target, null));
              return result;
            })
        .when(movingPerms)
        .requireRole(anyLong(), eq(owner), eq("EDITOR"));
    DriveFolderService service =
        new DriveFolderService(
            folderRepository,
            fileRepository,
            spaceService,
            movingPerms,
            blobCopier,
            quota,
            baseDsl,
            stars,
            notifier);

    assertThatThrownBy(
            () ->
                new TransactionTemplate(txManager)
                    .executeWithoutResult(s -> service.delete(owner, d)))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(folderPlace(d).spaceId()).isEqualTo(target);
    assertThat(callInTenant(1L, () -> folderRepository.findById(d))).isPresent();
  }

  /** 대상 공간에 있다고 판정한 뒤 다른 공간으로 간 항목은, 같은 공간 이동·복사로 넘어가도 404 이고 그대로 남는다. */
  @Test
  void sameSpaceFallbackRejectsItemThatLeftTheTarget() throws Exception {
    long file = file(target, null, "a.txt");
    long folder = folder(target, null, "D");
    long box = folder(source, null, "Box");
    // 1) 이미 대상 공간에 있다 — 빈 값이라 컨트롤러가 기존 서비스를 부른다.
    assertThat(transfers.moveFile(owner, file, target, null)).isEmpty();
    assertThat(transfers.moveFolder(owner, folder, target, null)).isEmpty();
    // 2) 그사이 다른 공간으로 옮겨진다.
    transfers.moveFile(owner, file, source, null).orElseThrow();
    transfers.moveFolder(owner, folder, source, null).orElseThrow();

    // 3) 기존 서비스는 기대 공간이 아니므로 거절한다(box 는 지금 공간의 폴더라 기대 공간이 없으면 옮겨진다).
    assertThatThrownBy(() -> fileService.move(owner, file, box, true, target))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThatThrownBy(() -> fileService.copy(owner, file, box, target))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThatThrownBy(() -> folderService.move(owner, folder, box, true, target))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThatThrownBy(() -> folderService.copy(owner, folder, box, target))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(filePlace(file)).isEqualTo(new Place(source, null));
    assertThat(folderPlace(folder)).isEqualTo(new Place(source, null));
    assertThat(fileSpaces(box)).isEmpty();
  }

  /** 공간을 넘는 폴더 복사가 진행 중이어도 원본 하위 폴더에 폴더를 만들고 파일을 옮겨 넣을 수 있다. */
  @Test
  void folderCopyDoesNotBlockWritesIntoSource() throws Exception {
    long d = folder(source, null, "D");
    long sub = folder(source, d, "하위");
    long outside = file(source, null, "outside.txt");
    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> copyFolder(d),
            () -> {
              folder(source, sub, "새폴더");
              return moveInSpace(outside, sub);
            });
    assertThat(result).isEqualTo("done");
    assertThat(filePlace(outside)).isEqualTo(new Place(source, sub));
  }

  /** 복사가 잡는 원본 폴더 잠금은 업로드를 막지 않는다. 복사 전체를 쥐면 업로드는 테넌트 용량 잠금을 기다리므로 폴더 잠금만 쥐고 본다. */
  @Test
  void copyFolderLockDoesNotBlockUpload() throws Exception {
    long d = folder(source, null, "D");
    long sub = folder(source, d, "하위");
    Object uploaded =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> assertThat(folderRepository.lockShareLiveSubtree(d)).containsExactly(d, sub),
            () -> file(source, sub, "up.txt"));
    assertThat(uploaded).isInstanceOf(Long.class);
    assertThat(fileSpaces(sub)).containsExactly(source);
  }

  private void copyFolder(long folderId) {
    try {
      transfers.copyFolder(owner, folderId, target, null).orElseThrow();
    } catch (java.io.IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }

  /** 다른 스레드(= 다른 트랜잭션)에서 실행하고 끝날 때까지 기다린다. */
  private static void runElsewhere(Runnable body) throws Exception {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      pool.submit(() -> inTenant(body)).get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
    }
  }

  private Object moveInSpace(long fileId, long folderId) {
    fileService.move(owner, fileId, folderId);
    return "done";
  }

  private void upload(long spaceId, long folderId, String name) {
    try {
      file(spaceId, folderId, name);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * 낮은 id 공간의 트리 잠금을 바깥에서 쥐고, 그 공간이 원본인 이동(fromLow)과 반대 방향 이동(fromHigh)을 차례로 그 잠금에 줄 세운 뒤 놓는다. 잠금
   * 순서가 원본 먼저라면 fromHigh 가 높은 공간을 쥔 채 서 있어 반드시 교착한다.
   */
  private void runOpposite(Runnable fromSource, Runnable fromTarget) throws Exception {
    long low = Math.min(source, target);
    Runnable fromLow = low == source ? fromSource : fromTarget;
    Runnable fromHigh = low == source ? fromTarget : fromSource;
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try (Connection blocker = RowLockWaits.ownerConnection()) {
      treeLock(blocker, "pg_advisory_lock", low);
      Future<?> a = pool.submit(() -> inTenant(fromLow));
      awaitTreeWaiters(blocker, low, 1, a);
      Future<?> b = pool.submit(() -> inTenant(fromHigh));
      awaitTreeWaiters(blocker, low, 2, b);
      treeLock(blocker, "pg_advisory_unlock", low);
      a.get(20, TimeUnit.SECONDS);
      b.get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  private static void inTenant(Runnable body) {
    TenantContext.set(1L);
    try {
      body.run();
    } finally {
      TenantContext.clear();
    }
  }

  private static void treeLock(Connection c, String function, long spaceId) throws Exception {
    try (PreparedStatement ps = c.prepareStatement("select " + function + "(?, ?)")) {
      ps.setInt(1, TREE_LOCK_CLASS);
      ps.setInt(2, (int) spaceId);
      ps.execute();
    }
  }

  /** 그 공간의 트리 잠금을 기다리는 세션이 count 개가 될 때까지 기다린다(최대 10초). */
  private static void awaitTreeWaiters(Connection c, long spaceId, int count, Future<?> waiter)
      throws Exception {
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
    String sql =
        "select count(*) from pg_locks where locktype = 'advisory' and not granted"
            + " and classid = ? and objid = ?";
    try (PreparedStatement ps = c.prepareStatement(sql)) {
      ps.setInt(1, TREE_LOCK_CLASS);
      ps.setInt(2, (int) spaceId);
      while (System.nanoTime() < deadline) {
        try (ResultSet rs = ps.executeQuery()) {
          if (rs.next() && rs.getInt(1) >= count) return;
        }
        if (waiter.isDone()) {
          waiter.get();
          throw new AssertionError("잠금 대기 전에 끝났다");
        }
        Thread.sleep(20); // 잠금 대기 진입을 관측하는 폴링 간격 — 조건 대기다.
      }
    }
    throw new AssertionError("트리 잠금 대기에 들어서지 않았다");
  }

  /** 그 폴더 안 파일들의 공간 id. */
  private List<Long> fileSpaces(long folderId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(DRIVE_FILE.SPACE_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.FOLDER_ID.eq(folderId))
                .fetch(Record1::value1));
  }

  /** 두 공간의 파일·폴더 중 담긴 폴더와 공간이 다른 행이 없어야 한다. */
  private void assertNoMismatch() {
    var parent = DRIVE_FOLDER.as("parent");
    List<Long> spaces = List.of(source, target);
    int files =
        callInTenant(
            1L,
            () ->
                baseDsl.fetchCount(
                    baseDsl
                        .select(DRIVE_FILE.ID)
                        .from(DRIVE_FILE)
                        .join(DRIVE_FOLDER)
                        .on(DRIVE_FOLDER.ID.eq(DRIVE_FILE.FOLDER_ID))
                        .where(DRIVE_FILE.SPACE_ID.ne(DRIVE_FOLDER.SPACE_ID))
                        .and(DRIVE_FILE.SPACE_ID.in(spaces).or(DRIVE_FOLDER.SPACE_ID.in(spaces)))));
    int children =
        callInTenant(
            1L,
            () ->
                baseDsl.fetchCount(
                    baseDsl
                        .select(DRIVE_FOLDER.ID)
                        .from(DRIVE_FOLDER)
                        .join(parent)
                        .on(parent.ID.eq(DRIVE_FOLDER.PARENT_ID))
                        .where(DRIVE_FOLDER.SPACE_ID.ne(parent.SPACE_ID))
                        .and(DRIVE_FOLDER.SPACE_ID.in(spaces).or(parent.SPACE_ID.in(spaces)))));
    assertThat(files).isZero();
    assertThat(children).isZero();
  }
}
