package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_REF;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.drive.api.AttachmentSourceProvider;
import com.workplace.drive.dto.CreateShareLinkRequest;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveNotInTrashException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileRefRepository;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFileVersionRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.file.service.FileUploadService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.RowLockWaits;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 공간을 넘는 이동과 겹치는 기존 쓰기 경로(WP-3316). 이동 서비스 대신 holder 트랜잭션이 행의 space_id 를 바꾼 채 멈추고, 기존 경로가 잠금을 기다린 뒤
 * 새 공간을 보고 거절(또는 원본 공간에 새로 저장)하는지 본다.
 */
class DriveSpaceTransferHardeningTest extends DriveTrashRaceTestSupport {

  @Autowired DriveShareLinkService shareLinks;
  @Autowired DriveLinkService driveLinks;
  @Autowired DriveFolderRepository folderRepository;
  @Autowired DriveSpaceRepository spaceRepository;

  @Autowired DriveFileRepository fileRepository;
  @Autowired DriveFileVersionRepository versionRepository;
  @Autowired DriveFileRefRepository refRepository;
  @Autowired DrivePermissions perms;
  @Autowired FileUploadService fileUpload;
  @Autowired DriveChangeNotifier notifier;

  private long otherSpaceId;

  @Override
  protected String spacePrefix() {
    return "공간이동경합_";
  }

  @BeforeEach
  void seedOtherSpace() {
    otherSpaceId = spaceService.createTeamSpace(ownerId, "공간이동대상_" + ownerId).id();
  }

  /** 상위 클래스 정리보다 먼저 돈다 — 대상 공간의 행을 지운다. */
  @AfterEach
  void cleanupOtherSpace() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(otherSpaceId)).execute();
          baseDsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(otherSpaceId)).execute();
          baseDsl
              .deleteFrom(DRIVE_SPACE_MEMBER)
              .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(otherSpaceId))
              .execute();
          baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(otherSpaceId)).execute();
        });
  }

  private static MockMultipartFile text(String name) {
    return new MockMultipartFile("file", name, "text/plain", "x".getBytes());
  }

  private long upload(String name) throws Exception {
    return fileService.upload(ownerId, spaceId, null, text(name)).id();
  }

  /** 이동 트랜잭션 흉내 — 파일 행의 공간을 바꾼다(행 잠금을 쥔다). */
  private void moveFileRow(long fileId) {
    baseDsl
        .update(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, otherSpaceId)
        .where(DRIVE_FILE.ID.eq(fileId))
        .execute();
  }

  private long fileSpace(long fileId) {
    return readInTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.SPACE_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(fileId))
                .fetchOne(DRIVE_FILE.SPACE_ID));
  }

  private int versionCount(long fileId) {
    return readInTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.VERSION_COUNT)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(fileId))
                .fetchOne(DRIVE_FILE.VERSION_COUNT));
  }

  @Test
  void 지정_파일_새_버전은_그사이_공간이_바뀌면_404() throws Exception {
    long z = upload("z.txt");
    Object result =
        holdThenRun(
            () -> moveFileRow(z),
            () -> run(() -> fileService.addVersion(ownerId, z, source("z.txt"))));
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(versionCount(z)).isEqualTo(1);
  }

  @Test
  void 롤백은_그사이_공간이_바뀌면_404() throws Exception {
    long z = upload("z.txt");
    Object result =
        holdThenRun(() -> moveFileRow(z), () -> run(() -> fileService.rollback(ownerId, z, 1)));
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(versionCount(z)).isEqualTo(1);
  }

  @Test
  void 동명_업로드는_다른_공간으로_간_파일에_붙지_않는다() throws Exception {
    long z = upload("z.txt");
    Object result = holdThenRun(() -> moveFileRow(z), () -> run(() -> upload("z.txt")));
    assertThat(result).isEqualTo("done");
    assertThat(versionCount(z)).isEqualTo(1);
    assertThat(
            readInTenant(
                () ->
                    baseDsl.fetchCount(
                        DRIVE_FILE,
                        DRIVE_FILE.SPACE_ID.eq(spaceId).and(DRIVE_FILE.NAME.eq("z.txt")))))
        .isEqualTo(1);
  }

  @Test
  void 같은_공간_이동은_그사이_공간이_바뀌면_404() throws Exception {
    long g = folder(null, "G");
    long z = upload("z.txt");
    Object result = holdThenRun(() -> moveFileRow(z), () -> fileService.move(ownerId, z, g));
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(fileSpace(z)).isEqualTo(otherSpaceId);
  }

  @Test
  void 공유_링크는_잠금_뒤_새_공간의_권한으로_판정한다() throws Exception {
    long z = upload("z.txt");
    Object result =
        holdThenRun(
            () -> {
              moveFileRow(z);
              spaceRepository.setArchived(otherSpaceId, true);
            },
            () ->
                shareLinks.create(ownerId, z, new CreateShareLinkRequest("EXTERNAL", null, null)));
    assertThat(result).isInstanceOf(DriveForbiddenException.class);
  }

  @Test
  void 공간_영구삭제는_이동이_끝난_뒤_남은_파일만_만료한다() throws Exception {
    long z = upload("z.txt");
    Object result =
        holdThenRun(
            () -> {
              spaceRepository.lockForShare(spaceId);
              moveFileRow(z);
            },
            () -> spaceService.purgeSpace(spaceId, ownerId));
    assertThat(result).isEqualTo("done");
    assertThat(
            readInTenant(
                () ->
                    baseDsl
                        .select(FILE.EXPIRES_AT)
                        .from(DRIVE_FILE)
                        .join(FILE)
                        .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
                        .where(DRIVE_FILE.ID.eq(z))
                        .fetch(FILE.EXPIRES_AT)))
        .hasSize(1)
        .containsOnlyNulls();
  }

  /** 폴더 이동 트랜잭션 흉내 — 두 공간 트리 잠금을 쥐고 폴더 행의 공간을 바꾼다. */
  private void moveFolderRow(long folderId) {
    folderRepository.lockSpaceTree(Math.min(spaceId, otherSpaceId));
    folderRepository.lockSpaceTree(Math.max(spaceId, otherSpaceId));
    folderRepository.moveToSpace(List.of(folderId), otherSpaceId);
  }

  /** 휴지통 항목이 (복원·이동·재삭제로) 다른 공간의 휴지통에 가 있으면 권한을 본 공간이 아니므로 휴지통에 없는 항목과 같다. */
  @Test
  void 휴지통_복원과_영구삭제는_그사이_공간이_바뀌면_404() throws Exception {
    long d = folder(null, "D");
    folderService.delete(ownerId, d);
    long z = uploadTrashed();
    List<Runnable> onFolder =
        List.of(
            () -> trashService.restoreFolder(ownerId, d),
            () -> trashService.purgeFolder(ownerId, d));
    for (Runnable action : onFolder) {
      assertThat(holdThenRun(() -> moveFolderRow(d), action))
          .isInstanceOf(DriveNotInTrashException.class);
      assertThat(folderTrashed(d)).isTrue();
      backToSpace(d, z);
    }
    List<Runnable> onFile =
        List.of(
            () -> trashService.restoreFile(ownerId, z), () -> trashService.purgeFile(ownerId, z));
    for (Runnable action : onFile) {
      assertThat(
              holdThenRun(
                  () -> {
                    folderRepository.lockSpaceTree(spaceId);
                    moveFileRow(z);
                  },
                  action))
          .isInstanceOf(DriveNotInTrashException.class);
      assertThat(fileTrashed(z)).isTrue();
      backToSpace(d, z);
    }
  }

  /** 폴더·파일 행을 원래 공간으로 되돌린다(다음 경합 준비). */
  private void backToSpace(long folderId, long fileId) {
    readInTenant(
        () -> {
          folderRepository.moveToSpace(List.of(folderId), spaceId);
          return baseDsl
              .update(DRIVE_FILE)
              .set(DRIVE_FILE.SPACE_ID, spaceId)
              .where(DRIVE_FILE.ID.eq(fileId))
              .execute();
        });
  }

  /** 영구 삭제가 공간 행을 쥔 동안 링크 생성이 파일·폴더 행을 쥔 채 기다리면 교착한다 — 기다리지 않고 없는 항목으로 끝나야 한다. */
  @Test
  void 공유_링크는_지워지는_공간을_기다리지_않는다() throws Exception {
    long z = upload("z.txt");
    long d = folder(null, "D");
    CreateShareLinkRequest req = new CreateShareLinkRequest("EXTERNAL", null, null);
    assertThat(
            RowLockWaits.whileHolding(
                txManager,
                1L,
                () -> spaceRepository.lockForUpdate(spaceId),
                () -> shareLinks.create(ownerId, z, req)))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThat(
            RowLockWaits.whileHolding(
                txManager,
                1L,
                () -> spaceRepository.lockForUpdate(spaceId),
                () -> shareLinks.create(ownerId, new DriveShareLinkService.Target.Folder(d), req)))
        .isInstanceOf(DriveFolderNotFoundException.class);
  }

  /** 첨부 가져오기는 공간 행을 먼저 기다린다 — 기다리는 동안 대상 폴더를 쥐고 있으면 그 폴더를 지우려는 영구 삭제와 교착한다. */
  @Test
  void 첨부_가져오기는_공간을_기다리는_동안_폴더를_쥐지_않는다() throws Exception {
    long d = folder(null, "D");
    long fileId =
        readInTenant(() -> fileRepository.findRow(uploadQuietly("원본.txt")).orElseThrow()).fileId();
    AttachmentSourceProvider provider = mock(AttachmentSourceProvider.class);
    when(provider.sourceType()).thenReturn("TEST");
    when(provider.canAccessFile(anyLong(), anyLong())).thenReturn(true);
    DriveLinkService service =
        new DriveLinkService(
            refRepository,
            fileRepository,
            versionRepository,
            folderRepository,
            spaceRepository,
            perms,
            fileUpload,
            notifier,
            List.of(),
            List.of(provider));
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try (var purge = RowLockWaits.ownerConnection();
        var st = purge.createStatement()) {
      purge.setAutoCommit(false);
      st.execute("select id from drive_space where id = " + spaceId + " for update");
      Future<Object> importing =
          pool.submit(
              () ->
                  callInTenant(
                      1L, () -> service.importAttachment(ownerId, spaceId, d, fileId).id()));
      RowLockWaits.awaitLockWaiter(importing);
      // 영구 삭제의 cascade 가 잡을 폴더 행 — 가져오기가 쥐고 있으면 여기서 바로 실패한다.
      st.execute("select id from drive_folder where id = " + d + " for update nowait");
      purge.rollback();
      assertThat(importing.get(20, TimeUnit.SECONDS)).isInstanceOf(Long.class);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  private long uploadQuietly(String name) {
    try {
      return upload(name);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  @Test
  void 폴더_이동과_삭제와_복사는_그사이_공간이_바뀌면_404() throws Exception {
    long p = folder(null, "P");
    long moveMe = folder(p, "M");
    long deleteMe = folder(null, "D");
    long copyMe = folder(null, "C");

    assertThat(
            holdThenRun(
                () -> moveFolderRow(moveMe), () -> folderService.move(ownerId, moveMe, null)))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(
            holdThenRun(
                () -> moveFolderRow(deleteMe), () -> folderService.delete(ownerId, deleteMe)))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(folderTrashed(deleteMe)).isFalse();
    assertThat(
            holdThenRun(
                () -> moveFolderRow(copyMe),
                () -> run(() -> folderService.copy(ownerId, copyMe, p))))
        .isInstanceOf(DriveFolderNotFoundException.class);
  }

  @Test
  void 파일_이름변경과_삭제는_그사이_공간이_바뀌면_404() throws Exception {
    long renameMe = upload("r.txt");
    long deleteMe = upload("d.txt");
    assertThat(
            holdThenRun(
                () -> moveFileRow(renameMe),
                () -> fileService.rename(ownerId, renameMe, "바뀐이름.txt")))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThat(fileName(renameMe)).isEqualTo("r.txt");
    assertThat(
            holdThenRun(() -> moveFileRow(deleteMe), () -> fileService.delete(ownerId, deleteMe)))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThat(fileTrashed(deleteMe)).isFalse();
  }

  @Test
  void 폴더_이름변경은_그사이_공간이_바뀌면_404() throws Exception {
    long d = folder(null, "D");
    assertThat(holdThenRun(() -> moveFolderRow(d), () -> folderService.rename(ownerId, d, "바뀐이름")))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(readInTenant(() -> folderRepository.findById(d).orElseThrow().name()))
        .isEqualTo("D");
  }

  @Test
  void 일괄_삭제는_그사이_공간이_바뀐_항목이_있으면_404_아무것도_안지움() throws Exception {
    long z = upload("z.txt");
    long stay = upload("stay.txt");
    assertThat(
            holdThenRun(
                () -> moveFileRow(z),
                () -> bulkService.bulkDelete(ownerId, spaceId, List.of(stay, z), List.of())))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThat(fileTrashed(z)).isFalse();
    assertThat(fileTrashed(stay)).isFalse();

    long d = folder(null, "D");
    assertThat(
            holdThenRun(
                () -> moveFolderRow(d),
                () -> bulkService.bulkDelete(ownerId, spaceId, List.of(stay), List.of(d))))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(folderTrashed(d)).isFalse();
    assertThat(fileTrashed(stay)).isFalse();
  }

  /** 링크 생성이 이동을 기다리지 않으면 옛 공간 권한으로 걸리고 linked_space_id 도 빈다 — 옮겨진 뒤의 공간 권한으로 판정해야 한다. */
  @Test
  void 교차링크는_잠금_뒤_새_공간의_권한으로_판정한다() throws Exception {
    long z = upload("z.txt");
    Object result =
        holdThenRun(
            () -> {
              moveFileRow(z);
              baseDsl
                  .deleteFrom(DRIVE_SPACE_MEMBER)
                  .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(otherSpaceId))
                  .execute();
            },
            () -> driveLinks.createLink(ownerId, z, "ISSUE", 1L));
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(
            readInTenant(
                () -> baseDsl.fetchCount(DRIVE_FILE_REF, DRIVE_FILE_REF.DRIVE_FILE_ID.eq(z))))
        .isZero();
  }

  /** 하위 잠금을 기다리는 사이 커밋된 자식 폴더도 다시 모아 잠근다. */
  @Test
  void 서브트리_잠금은_기다리는_사이_생긴_자식도_모은다() throws Exception {
    long root = folder(null, "R");
    AtomicLong child = new AtomicLong();
    AtomicReference<List<Long>> locked = new AtomicReference<>();
    Object result =
        holdThenRun(
            // 폴더 생성은 부모를 공유 잠금한 채 자식을 넣는다.
            () -> child.set(folder(root, "늦은자식")),
            () ->
                new TransactionTemplate(txManager)
                    .executeWithoutResult(s -> locked.set(folderRepository.lockLiveSubtree(root))));
    assertThat(result).isEqualTo("done");
    assertThat(locked.get()).containsExactlyInAnyOrder(root, child.get());
  }

  /** 여러 공간의 폴더를 함께 옮기는 옛 호출은 고른 순서와 상관없이 작은 공간 id 의 트리 잠금을 먼저 기다린다. */
  @Test
  void 여러_공간_일괄_이동은_공간_잠금을_id_순으로_잡는다() throws Exception {
    long low = Math.min(spaceId, otherSpaceId);
    long high = Math.max(spaceId, otherSpaceId);
    long inLow = folderService.create(ownerId, low, null, "L").id();
    long inHigh = folderService.create(ownerId, high, null, "H").id();
    AtomicReference<Boolean> highFree = new AtomicReference<>();
    CountDownLatch release = new CountDownLatch(1);
    CountDownLatch held = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> holder =
          pool.submit(
              () ->
                  callInTenant(
                      1L,
                      () -> {
                        folderRepository.lockSpaceTree(low);
                        held.countDown();
                        RowLockWaits.awaitQuietly(release);
                        return null;
                      }));
      assertThat(held.await(10, TimeUnit.SECONDS)).isTrue();
      Future<?> mover =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  bulkService.bulkMove(ownerId, spaceId, List.of(), List.of(inHigh, inLow), null);
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(mover);
      // low 를 기다리는 동안 high 는 아직 잡지 않았어야 한다.
      try (var c = RowLockWaits.ownerConnection();
          var ps = c.prepareStatement("select pg_try_advisory_lock(762, ?)")) {
        ps.setInt(1, (int) high);
        try (var rs = ps.executeQuery()) {
          rs.next();
          highFree.set(rs.getBoolean(1));
        }
      }
      release.countDown();
      holder.get(20, TimeUnit.SECONDS);
      mover.get(20, TimeUnit.SECONDS);
    } finally {
      release.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
    assertThat(highFree.get()).isTrue();
  }

  private String fileName(long fileId) {
    return readInTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.NAME)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(fileId))
                .fetchOne(DRIVE_FILE.NAME));
  }

  private static com.workplace.file.service.UploadSource source(String name) throws Exception {
    return com.workplace.file.service.UploadSource.of(text(name));
  }

  /** 검사 예외를 던지는 호출을 Runnable 안에서 부른다. */
  private static void run(java.util.concurrent.Callable<?> call) {
    try {
      call.call();
    } catch (RuntimeException e) {
      throw e;
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }
}
