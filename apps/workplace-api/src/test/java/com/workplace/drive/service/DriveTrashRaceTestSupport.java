package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 휴지통 경합 테스트(WP-2547·WP-2551)의 공통 기반 — 사용자·공간 시드/정리와, 한쪽이 공간 잠금을 쥔 채 멈춘 사이 다른 쪽을 보내는 도우미, 상태 확인
 * 도우미를 모은다.
 */
abstract class DriveTrashRaceTestSupport extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveTrashService trashService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveFileService fileService;
  @Autowired DriveBulkService bulkService;

  protected long ownerId;
  protected long spaceId;

  /** 팀 공간 이름 접두어 — 테스트별로 구분한다. */
  protected abstract String spacePrefix();

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    ownerId =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "tr_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Tr" + s)
            .set(USER.EMAIL, "tr_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, spacePrefix() + s).id();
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

  /** 폴더가 휴지통에 있는지(삭제가 그대로 커밋됐는지) 본다. */
  protected boolean folderTrashed(long folderId) {
    return baseDsl.fetchExists(
        baseDsl
            .selectFrom(DRIVE_FOLDER)
            .where(DRIVE_FOLDER.ID.eq(folderId))
            .and(DRIVE_FOLDER.TRASHED_AT.isNotNull()));
  }

  /** 파일이 휴지통에 있는지 본다. */
  protected boolean fileTrashed(long id) {
    return baseDsl.fetchExists(
        baseDsl
            .selectFrom(DRIVE_FILE)
            .where(DRIVE_FILE.ID.eq(id))
            .and(DRIVE_FILE.TRASHED_AT.isNotNull()));
  }

  protected long folder(Long parentId, String name) {
    return folderService.create(ownerId, spaceId, parentId, name).id();
  }

  /**
   * hold 를 트랜잭션 안에서 실행해 커밋 전에 멈춘 채 bAction 을 보내, B 가 잠금을 실제로 기다리는 것을 확인한 뒤 A 를 커밋시키고 B 의 결과(값 또는
   * 예외)를 돌려준다.
   */
  protected Object holdThenRun(Runnable hold, Runnable bAction) throws Exception {
    return RowLockWaits.race(
        txManager,
        1L,
        hold,
        () -> {
          bAction.run();
          return "done";
        });
  }

  /** 공간 루트에 파일을 올린 뒤 휴지통으로 보내고 그 id 를 돌려준다. */
  protected long uploadTrashed() throws Exception {
    long f =
        fileService
            .upload(
                ownerId,
                spaceId,
                null,
                new MockMultipartFile("file", "a.txt", "text/plain", "hello".getBytes()))
            .id();
    bulkService.bulkDelete(ownerId, spaceId, List.of(f), List.of());
    return f;
  }

  protected boolean folderExists(long id) {
    return baseDsl.fetchExists(baseDsl.selectFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.ID.eq(id)));
  }

  protected boolean fileExists(long id) {
    return baseDsl.fetchExists(baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(id)));
  }
}
