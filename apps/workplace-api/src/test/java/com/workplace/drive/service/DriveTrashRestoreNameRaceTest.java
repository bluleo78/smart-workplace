package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 휴지통 복원이 이름을 고른 뒤 되살리는 사이 같은 이름의 살아 있는 항목이 커밋되는 경합(WP-2552).
 *
 * <p>고치기 전에는 복원 UPDATE 가 활성 이름 유일 인덱스 위반(DuplicateKeyException)으로 500 이 났다. A 가 같은 이름의 살아 있는 항목을 넣고
 * 커밋 전에 멈춘 사이 B(복원)를 보내, B 가 그 행을 기다린 뒤 A 의 커밋/롤백 결과에 따라 이름을 다시 골라 되살리는지 결정적으로 확인한다.
 */
class DriveTrashRestoreNameRaceTest extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveTrashService trashService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService fileService;
  @Autowired DriveBulkService bulkService;

  private long ownerId;
  private long spaceId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    ownerId =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "nr_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Nr" + s)
            .set(USER.EMAIL, "nr_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, "이름경합_" + s).id();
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

  private long upload(long folderId, String name) {
    try {
      return fileService
          .upload(
              ownerId,
              spaceId,
              folderId,
              new MockMultipartFile("file", name, "text/plain", "hello".getBytes()))
          .id();
    } catch (java.io.IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }

  /** 폴더 P 에 a.txt 를 올렸다 지워 휴지통에 둔 파일 id. */
  private long trashedFileInP(long p) {
    long f = upload(p, "a.txt");
    bulkService.bulkDelete(ownerId, spaceId, List.of(f), List.of());
    return f;
  }

  @Test
  void restoreFile_sameNameCommittedWhileRestoring_restoresWithNewName() throws Exception {
    long p = folder(null, "P");
    long f = trashedFileInP(p);
    long[] liveId = new long[1];
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            // A: P 에 살아 있는 a.txt 를 올리고 커밋 전에 멈춘다(휴지통 파일은 활성이 아니라 올라간다).
            () -> liveId[0] = upload(p, "a.txt"),
            () -> {
              trashService.restoreFile(ownerId, f);
              return "done";
            });
    assertThat(r).isEqualTo("done");
    var row = baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(f)).fetchOne();
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getName()).isEqualTo("a.txt (복원됨)");
    assertThat(row.getFolderId()).isEqualTo(p);
    var live = baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(liveId[0])).fetchOne();
    assertThat(live.getName()).isEqualTo("a.txt");
    assertThat(live.getTrashedAt()).isNull();
  }

  @Test
  void restoreFile_sameNameRolledBackWhileRestoring_keepsName() throws Exception {
    long p = folder(null, "P");
    long f = trashedFileInP(p);
    Object r =
        RowLockWaits.raceRollingBack(
            txManager,
            1L,
            // A: 같은 이름을 올리고 멈췄다가 롤백한다.
            () -> upload(p, "a.txt"),
            () -> {
              trashService.restoreFile(ownerId, f);
              return "done";
            });
    assertThat(r).isEqualTo("done");
    var row = baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(f)).fetchOne();
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getName()).isEqualTo("a.txt");
  }

  /**
   * 폴더 복원도 같은 경합에서 이름을 다시 골라 되살린다(WP-2552). 루트의 F(안에 c.txt)를 지운 뒤, A 가 같은 이름의 살아 있는 F 를 넣고 커밋 전에 멈춘
   * 사이 B 가 복원하면 "F (복원됨)" 으로 되살아나고 하위 파일도 함께 살아나야 한다.
   */
  @Test
  void restoreFolder_sameNameCommittedWhileRestoring_restoresWithNewNameAndChildren()
      throws Exception {
    long f = folder(null, "F");
    long c = upload(f, "c.txt");
    bulkService.bulkDelete(ownerId, spaceId, List.of(), List.of(f));
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            // A: 루트에 살아 있는 F 를 만들고 커밋 전에 멈춘다(휴지통 F 는 활성이 아니라 들어간다).
            () -> folder(null, "F"),
            () -> {
              trashService.restoreFolder(ownerId, f);
              return "done";
            });
    assertThat(r).isEqualTo("done");
    var row = baseDsl.selectFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.ID.eq(f)).fetchOne();
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getName()).isEqualTo("F (복원됨)");
    var child = baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(c)).fetchOne();
    assertThat(child.getTrashedAt()).isNull();
  }
}
