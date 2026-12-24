package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_VERSION;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.annotation.Transactional;

/** purge 시 전 버전 blob 만료 검증 — 트랜잭션 내 롤백으로 공유 test DB 오염 없음. */
@Transactional
class DriveVersionPurgeTest extends IntegrationTestBase {
  @Autowired DriveFileService fileService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveTrashService trashService;
  @Autowired DriveFolderService folderService;

  @Autowired com.workplace.drive.repository.DriveFileVersionRepository versions;

  @Autowired DSLContext dsl;

  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  private long seedUser() {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    return dsl.insertInto(com.workplace.jooq.Tables.USER)
        .set(com.workplace.jooq.Tables.USER.USERNAME, "pg_" + s)
        .set(com.workplace.jooq.Tables.USER.PASSWORD, "pw")
        .set(com.workplace.jooq.Tables.USER.NAME, "Pg" + s)
        .set(com.workplace.jooq.Tables.USER.EMAIL, "pg_" + s + "@example.com")
        .returning(com.workplace.jooq.Tables.USER.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void purge_시_전버전_blob_만료() throws Exception {
    long u = seedUser();
    var sp = spaceService.createTeamSpace(u, "팀");
    // v1 업로드 후 동일 파일에 v2 업로드 → 두 개의 버전 blob 생성
    var f =
        fileService.upload(
            u,
            sp.id(),
            null,
            new MockMultipartFile("file", "x.txt", "text/plain", "v1".getBytes()));
    fileService.upload(
        u, sp.id(), null, new MockMultipartFile("file", "x.txt", "text/plain", "v2".getBytes()));
    var blobIds = versions.fileIdsForDriveFile(f.id());
    assertThat(blobIds).hasSize(2);

    // 휴지통 이동 → cutoff 미래 시각으로 즉시 영구삭제
    fileService.delete(u, f.id());
    trashService.purgeExpired(OffsetDateTime.now(ZoneOffset.UTC).plusDays(1));

    // 두 버전 blob 모두 expires_at 설정되어야 함
    assertExpired(blobIds);
  }

  /** 비우기(WP-3402)는 루트 파일·휴지통 폴더의 하위 폴더 안 파일의 모든 버전을 만료하고 행을 지운다. */
  @Test
  void emptyTrash_expiresEveryVersion() throws Exception {
    long u = seedUser();
    long spaceId = spaceService.createTeamSpace(u, "팀").id();
    long root = uploadTwoVersions(u, spaceId, null, "root.txt");
    long a = folderService.create(u, spaceId, null, "A").id();
    long b = folderService.create(u, spaceId, a, "B").id();
    long nested = uploadTwoVersions(u, spaceId, b, "nested.txt");
    var blobIds = new ArrayList<>(versions.fileIdsForDriveFile(root));
    blobIds.addAll(versions.fileIdsForDriveFile(nested));
    assertThat(blobIds).hasSize(4);
    assertNotExpired(blobIds);

    fileService.delete(u, root);
    folderService.delete(u, a);
    trashService.emptyTrash(u, spaceId);

    assertExpired(blobIds);
    assertThat(driveFileExists(root)).isFalse();
    assertThat(driveFileExists(nested)).isFalse();
  }

  /** 파일을 먼저 버리고 부모 폴더도 버린 경우에도 모든 버전이 만료된다. */
  @Test
  void emptyTrash_expiresFileTrashedBeforeItsFolder() throws Exception {
    long u = seedUser();
    long spaceId = spaceService.createTeamSpace(u, "팀").id();
    long a = folderService.create(u, spaceId, null, "A").id();
    long f = uploadTwoVersions(u, spaceId, a, "x.txt");
    var blobIds = versions.fileIdsForDriveFile(f);
    assertThat(blobIds).hasSize(2);
    assertNotExpired(blobIds);

    fileService.delete(u, f);
    folderService.delete(u, a);
    trashService.emptyTrash(u, spaceId);

    assertExpired(blobIds);
  }

  /** 대조 — 같은 공간의 살아 있는 파일과 다른 공간의 휴지통 파일은 비우기의 영향을 받지 않는다. */
  @Test
  void emptyTrash_leavesLiveFilesAndOtherSpaces() throws Exception {
    long u = seedUser();
    long spaceId = spaceService.createTeamSpace(u, "팀").id();
    long otherSpaceId = spaceService.createTeamSpace(u, "다른 팀").id();
    long live = uploadTwoVersions(u, spaceId, null, "live.txt");
    long other = uploadTwoVersions(u, otherSpaceId, null, "other.txt");
    // 대상 공간의 휴지통이 비어 있으면 아무것도 하지 않고 통과하므로, 실제로 지워질 파일을 함께 둔다.
    long trashed = uploadTwoVersions(u, spaceId, null, "trashed.txt");
    var kept = new ArrayList<>(versions.fileIdsForDriveFile(live));
    kept.addAll(versions.fileIdsForDriveFile(other));
    var trashedBlobIds = versions.fileIdsForDriveFile(trashed);
    assertThat(kept).hasSize(4);

    fileService.delete(u, other);
    fileService.delete(u, trashed);
    trashService.emptyTrash(u, spaceId);

    assertNotExpired(kept);
    assertThat(driveFileExists(live)).isTrue();
    assertThat(driveFileExists(other)).isTrue();
    assertExpired(trashedBlobIds);
    assertThat(driveFileExists(trashed)).isFalse();
  }

  /** 첨부에서 가져온 파일처럼 버전 행이 없어도 지금 file 은 만료된다. */
  @Test
  void emptyTrash_expiresFileWithoutVersionRows() throws Exception {
    long u = seedUser();
    long spaceId = spaceService.createTeamSpace(u, "팀").id();
    long f = uploadTwoVersions(u, spaceId, null, "x.txt");
    long current =
        dsl.select(DRIVE_FILE.FILE_ID)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.ID.eq(f))
            .fetchOne(DRIVE_FILE.FILE_ID);
    dsl.deleteFrom(DRIVE_FILE_VERSION).where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(f)).execute();
    assertNotExpired(List.of(current));

    fileService.delete(u, f);
    trashService.emptyTrash(u, spaceId);

    assertExpired(List.of(current));
  }

  /** 휴지통이 비어 있어도 비우기는 실패하지 않는다. */
  @Test
  void emptyTrash_onEmptyTrash_doesNothing() {
    long u = seedUser();
    long spaceId = spaceService.createTeamSpace(u, "팀").id();

    assertThatCode(() -> trashService.emptyTrash(u, spaceId)).doesNotThrowAnyException();
  }

  /** 같은 위치·같은 이름으로 두 번 올려 버전 2개짜리 파일을 만든다. */
  private long uploadTwoVersions(long userId, long spaceId, Long folderId, String name)
      throws Exception {
    long id =
        fileService
            .upload(
                userId,
                spaceId,
                folderId,
                new MockMultipartFile("file", name, "text/plain", "v1".getBytes()))
            .id();
    fileService.upload(
        userId,
        spaceId,
        folderId,
        new MockMultipartFile("file", name, "text/plain", "v2".getBytes()));
    return id;
  }

  private void assertExpired(List<Long> blobIds) {
    for (Long fid : blobIds) {
      assertThat(expiresAt(fid)).as("blob %s 의 expires_at 미설정", fid).isNotNull();
    }
  }

  private void assertNotExpired(List<Long> blobIds) {
    for (Long fid : blobIds) {
      assertThat(expiresAt(fid)).as("blob %s 가 만료됨", fid).isNull();
    }
  }

  private OffsetDateTime expiresAt(long fileId) {
    return dsl.select(FILE.EXPIRES_AT)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.EXPIRES_AT);
  }

  private boolean driveFileExists(long driveFileId) {
    return dsl.fetchExists(dsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(driveFileId)));
  }
}
