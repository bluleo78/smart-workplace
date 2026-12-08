package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.drive.dto.BulkMoveRequest.ExpectedSource;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveMoveSourceChangedException;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 벌크 이동 기대 출발 폴더 검사(WP-2522). 클래스 레벨 트랜잭션 없이 실행해 409 시 아무것도 옮기지 않았음을 DB 에서 직접 확인하고, 만든 행은
 * {@code @AfterEach} 에서 id 기반으로 지운다.
 */
class DriveBulkServiceExpectedSourceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired DriveBulkService bulkService;
  @Autowired DriveFolderService folderService;
  @Autowired DriveSpaceService spaceService;

  private Long ownerId;
  private Long spaceId;
  private Long storedFileId;
  private Long otherSpaceId;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    ownerId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "bk_es_" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Es" + suffix)
            .set(USER.EMAIL, "bk_es_" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, "팀_es_" + suffix).id();
  }

  @AfterEach
  void cleanup() {
    if (otherSpaceId != null) {
      dsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(otherSpaceId)).execute();
      dsl.deleteFrom(DRIVE_SPACE_MEMBER)
          .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(otherSpaceId))
          .execute();
      dsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(otherSpaceId)).execute();
    }
    if (spaceId != null) {
      dsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
      dsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(spaceId)).execute();
      dsl.deleteFrom(DRIVE_SPACE_MEMBER).where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId)).execute();
      dsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
    }
    if (storedFileId != null) {
      dsl.deleteFrom(com.workplace.jooq.tables.File.FILE)
          .where(com.workplace.jooq.tables.File.FILE.ID.eq(storedFileId))
          .execute();
    }
    if (ownerId != null) {
      dsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute();
    }
    TenantContext.clear();
  }

  private long folder(Long parent, String name) {
    return folderService.create(ownerId, spaceId, parent, name).id();
  }

  private Long parentOf(long folderId) {
    return dsl.select(DRIVE_FOLDER.PARENT_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .fetchOne(DRIVE_FOLDER.PARENT_ID);
  }

  /** 파일 행을 직접 넣는다(업로드 경로 없이). folder 가 null 이면 루트. */
  private long file(Long folder) {
    var F = com.workplace.jooq.tables.File.FILE;
    storedFileId =
        dsl.insertInto(F)
            .set(F.ORIGINAL_NAME, "a.txt")
            .set(F.STORED_NAME, "x-" + UUID.randomUUID())
            .set(F.MIME_TYPE, "text/plain")
            .set(F.SIZE_BYTES, 5L)
            .set(F.STORAGE_PATH, "/tmp/none-" + UUID.randomUUID())
            .set(F.UPLOADED_BY, ownerId)
            .set(F.CREATED_AT, OffsetDateTime.now())
            .returning(F.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, spaceId)
        .set(DRIVE_FILE.FILE_ID, storedFileId)
        .set(DRIVE_FILE.FOLDER_ID, folder)
        .set(DRIVE_FILE.NAME, "a.txt")
        .returning(DRIVE_FILE.ID)
        .fetchOne()
        .getId();
  }

  private Long fileFolder(long driveFileId) {
    return dsl.select(DRIVE_FILE.FOLDER_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .fetchOne(DRIVE_FILE.FOLDER_ID);
  }

  @Test
  void 기대출발폴더와_같으면_이동() {
    long a = folder(null, "A_es");
    long b = folder(null, "B_es");
    long x = folder(a, "X_es");
    long f = file(a);

    bulkService.bulkMove(ownerId, spaceId, List.of(f), List.of(x), b, new ExpectedSource(a));

    assertThat(parentOf(x)).isEqualTo(b);
    assertThat(fileFolder(f)).isEqualTo(b);
  }

  @Test
  void 기대출발폴더와_다른_항목이_하나라도_있으면_409_아무것도_안옮김() {
    long a = folder(null, "A_es");
    long b = folder(null, "B_es");
    long c = folder(null, "C_es");
    long x = folder(a, "X_es");
    long y = folder(b, "Y_es");

    assertThatThrownBy(
            () ->
                bulkService.bulkMove(
                    ownerId, spaceId, List.of(), List.of(x, y), c, new ExpectedSource(a)))
        .isInstanceOf(DriveMoveSourceChangedException.class);

    assertThat(parentOf(x)).isEqualTo(a);
    assertThat(parentOf(y)).isEqualTo(b);
  }

  @Test
  void 파일이_기대출발폴더와_다르면_409_폴더도_안옮김() {
    long a = folder(null, "A_es");
    long b = folder(null, "B_es");
    long x = folder(a, "X_es");
    long f = file(b);

    assertThatThrownBy(
            () ->
                bulkService.bulkMove(
                    ownerId, spaceId, List.of(f), List.of(x), null, new ExpectedSource(a)))
        .isInstanceOf(DriveMoveSourceChangedException.class);

    assertThat(parentOf(x)).isEqualTo(a);
    assertThat(fileFolder(f)).isEqualTo(b);
  }

  @Test
  void 기대출발폴더가_루트이고_항목이_루트에_있으면_이동() {
    long a = folder(null, "A_es");
    long x = folder(null, "X_es");

    bulkService.bulkMove(ownerId, spaceId, List.of(), List.of(x), a, new ExpectedSource(null));

    assertThat(parentOf(x)).isEqualTo(a);
  }

  @Test
  void 다른_공간_폴더는_부모가_같아도_찾을수없음_아무것도_안옮김() {
    long b = folder(null, "B_es");
    long x = folder(null, "X_es");
    // 다른 공간의 루트 폴더 — 부모(null)가 기대 출발(루트)과 같아도 409 가 아니라 not-found 여야 한다.
    otherSpaceId = spaceService.createTeamSpace(ownerId, "팀_es_other").id();
    long foreign = folderService.create(ownerId, otherSpaceId, null, "F_es").id();

    assertThatThrownBy(
            () ->
                bulkService.bulkMove(
                    ownerId, spaceId, List.of(), List.of(x, foreign), b, new ExpectedSource(null)))
        .isInstanceOf(DriveFolderNotFoundException.class);

    assertThat(parentOf(x)).isNull();
    assertThat(parentOf(foreign)).isNull();
  }

  @Test
  void 기대출발폴더_없으면_기존대로_이동() {
    long b = folder(null, "B_es");
    long c = folder(null, "C_es");
    long x = folder(b, "X_es");

    bulkService.bulkMove(ownerId, spaceId, List.of(), List.of(x), c, null);

    assertThat(parentOf(x)).isEqualTo(c);
  }
}
