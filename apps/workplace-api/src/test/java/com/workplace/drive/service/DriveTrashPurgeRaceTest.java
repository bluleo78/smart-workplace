package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.exception.DriveNotInTrashException;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.RowLockWaits;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 휴지통 영구삭제(단건·비우기·만료 정리)와 복원이 겹칠 때(WP-2551) — 영구삭제도 공간 구조 잠금을 먼저 잡고 휴지통 상태를 다시 읽어, 한쪽만 이기고 진 쪽은 404
 * 가 된다.
 *
 * <p>A 가 공간 잠금을 쥔 채 멈춘 사이 B 를 보내, B 가 잠금을 기다린 뒤 A 가 커밋한 상태로 판정하는지 결정적으로 확인한다.
 */
class DriveTrashPurgeRaceTest extends DriveTrashRaceTestSupport {

  @Override
  protected String spacePrefix() {
    return "삭제경합_";
  }

  /** 복원이 먼저 쥐고 있다가 커밋되면 뒤따른 영구삭제는 404 — 살아난 폴더는 남는다. */
  @Test
  void purgeFolder_whileRestored_isNotInTrash_andFolderSurvives() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> trashService.restoreFolder(ownerId, c),
            () -> trashService.purgeFolder(ownerId, c));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(folderTrashed(c)).isFalse();
  }

  /** 영구삭제가 먼저면 뒤따른 복원은 404 — 행은 없다. */
  @Test
  void restoreFolder_whilePurged_isNotInTrash() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> trashService.purgeFolder(ownerId, c),
            () -> trashService.restoreFolder(ownerId, c));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(folderExists(c)).isFalse();
  }

  @Test
  void purgeFile_whileRestored_isNotInTrash_andFileSurvives() throws Exception {
    long f = uploadTrashed();
    Object r =
        holdThenRun(
            () -> trashService.restoreFile(ownerId, f), () -> trashService.purgeFile(ownerId, f));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(fileTrashed(f)).isFalse();
  }

  @Test
  void restoreFile_whilePurged_isNotInTrash() throws Exception {
    long f = uploadTrashed();
    Object r =
        holdThenRun(
            () -> trashService.purgeFile(ownerId, f), () -> trashService.restoreFile(ownerId, f));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(fileExists(f)).isFalse();
  }

  /** 복원이 먼저면 비우기가 복원된 폴더를 지우지 않는다. */
  @Test
  void emptyTrash_whileRestored_keepsRestoredFolder() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> trashService.restoreFolder(ownerId, c),
            () -> trashService.emptyTrash(ownerId, spaceId));
    assertThat(r).isEqualTo("done");
    assertThat(folderExists(c)).isTrue();
    assertThat(folderTrashed(c)).isFalse();
  }

  @Test
  void restoreFolder_whileTrashEmptied_isNotInTrash() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> trashService.emptyTrash(ownerId, spaceId),
            () -> trashService.restoreFolder(ownerId, c));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(folderExists(c)).isFalse();
  }

  /** 만료 정리 도중 복원이 먼저 쥐면 복원된 폴더는 지우지 않는다. */
  @Test
  void purgeExpired_whileRestored_keepsRestoredFolder() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> trashService.restoreFolder(ownerId, c),
            () -> trashService.purgeExpired(java.time.OffsetDateTime.now().plusDays(1)));
    assertThat(r).isEqualTo("done");
    assertThat(folderExists(c)).isTrue();
    assertThat(folderTrashed(c)).isFalse();
  }

  /** 만료 정리 도중 파일 복원이 먼저 쥐면 복원된 파일은 지우지 않는다(WP-2551) — 파일 패스가 휴지통 해제 상태를 읽어 건너뛴다. */
  @Test
  void purgeExpired_whileFileRestored_keepsRestoredFile() throws Exception {
    long f = uploadTrashed();
    Object r =
        holdThenRun(
            () -> trashService.restoreFile(ownerId, f),
            () -> trashService.purgeExpired(java.time.OffsetDateTime.now().plusDays(1)));
    assertThat(r).isEqualTo("done");
    assertThat(fileExists(f)).isTrue();
    assertThat(fileTrashed(f)).isFalse();
  }

  /** 만료 정리가 먼저 폴더를 지우면 뒤따른 복원은 404 — 행은 없다(WP-2551). */
  @Test
  void restoreFolder_whileExpiryPurging_isNotInTrash() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> trashService.purgeExpired(java.time.OffsetDateTime.now().plusDays(1)),
            () -> trashService.restoreFolder(ownerId, c));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(folderExists(c)).isFalse();
  }

  /**
   * 비우는 사이 휴지통에 들어온 파일은 만료 없이 지워지지 않고 휴지통에 남는다(WP-3402). 풀 밖 커넥션이 a 의 file 행을 쥐어 비우기를 만료 단계에 세워 둔 채
   * b 를 버린다 — 파일 하나 삭제는 공간 구조 잠금을 잡지 않아 끼어들 수 있다.
   */
  @Test
  void emptyTrash_keepsFileTrashedMeanwhile() throws Exception {
    long a = uploadTrashed();
    long b =
        fileService
            .upload(
                ownerId,
                spaceId,
                null,
                new MockMultipartFile("file", "b.txt", "text/plain", "b".getBytes()))
            .id();
    long aFileId = blobId(a);
    long bFileId = blobId(b);

    ExecutorService pool = Executors.newSingleThreadExecutor();
    // 커넥션이 executor 정리보다 먼저 닫혀야 실패해도 비우기가 잠금에 걸린 채 남지 않는다.
    try (Connection blocker = RowLockWaits.ownerConnection()) {
      blocker.setAutoCommit(false);
      try (PreparedStatement ps =
          blocker.prepareStatement("select id from file where id = ? for update")) {
        ps.setLong(1, aFileId);
        try (ResultSet rs = ps.executeQuery()) {
          assertThat(rs.next()).isTrue();
        }
      }
      Future<?> emptying =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  trashService.emptyTrash(ownerId, spaceId);
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(emptying);
      fileService.delete(ownerId, b);
      blocker.rollback();
      emptying.get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }

    assertThat(fileExists(a)).isFalse();
    assertThat(blobExpired(aFileId)).isTrue();
    assertThat(fileTrashed(b)).isTrue();
    assertThat(blobExpired(bFileId)).isFalse();
  }

  /** 드라이브 파일이 지금 가리키는 저장 파일 id. */
  private long blobId(long driveFileId) {
    return readInTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.FILE_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(driveFileId))
                .fetchSingle(DRIVE_FILE.FILE_ID));
  }

  /** 저장 파일에 만료가 찍혔는지 본다. */
  private boolean blobExpired(long fileId) {
    return readInTenant(
        () ->
            baseDsl.fetchExists(
                baseDsl
                    .selectFrom(FILE)
                    .where(FILE.ID.eq(fileId))
                    .and(FILE.EXPIRES_AT.isNotNull())));
  }
}
