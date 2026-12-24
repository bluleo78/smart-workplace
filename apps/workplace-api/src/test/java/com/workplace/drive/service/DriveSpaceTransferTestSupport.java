package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_REF;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SHARE_LINK;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;

import com.workplace.drive.dto.CreateShareLinkRequest;
import com.workplace.drive.repository.DriveFileRefRepository;
import com.workplace.drive.repository.DriveTransferLinkRepository.TransferLinkRow;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 공간을 넘는 이동·복사 테스트(WP-3316)의 공통 시드·확인 도우미. 롤백·커밋 뒤 알림·트랜잭션 밖 층(RLS)을 실제로 보려고 클래스 트랜잭션을 걸지 않으며, 만든
 * 행은 끝에 직접 지운다.
 */
public abstract class DriveSpaceTransferTestSupport extends ExternalClientMockedTestBase {

  @Autowired protected DriveSpaceTransfers transfers;
  @Autowired protected DriveSpaceService spaceService;
  @Autowired protected DriveFolderService folderService;
  @Autowired protected DriveFileService fileService;
  @Autowired protected DriveTrashService trashService;
  @Autowired protected DriveShareLinkService shareLinks;
  @Autowired protected DriveFileRefRepository refs;
  @Autowired protected DriveTransferLinkService links;

  /** 원본·대상 공간의 소유자. */
  protected long owner;

  protected long source;
  protected long target;

  private final List<Long> userIds = new ArrayList<>();
  private final List<Long> spaceIds = new ArrayList<>();
  private final List<Long> departmentIds = new ArrayList<>();

  @BeforeEach
  void seedSpaces() {
    TenantContext.set(1L);
    owner = user();
    source = teamSpace();
    target = teamSpace();
  }

  @AfterEach
  void cleanupSpaces() {
    cleanupInTenant(
        1L,
        () -> {
          // 멤버·폴더·파일·링크 행은 공간의 FK CASCADE 로 함께 지워진다.
          baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.in(spaceIds)).execute();
          baseDsl.deleteFrom(USER_GROUP).where(USER_GROUP.ID.in(departmentIds)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    TenantContext.clear();
  }

  /** 테넌트 1 구성원을 만든다. */
  protected long user() {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    long id =
        callInTenant(
            1L,
            () ->
                withMembership(
                    baseDsl
                        .insertInto(USER)
                        .set(USER.USERNAME, "tf_" + s)
                        .set(USER.PASSWORD, "pw")
                        .set(USER.NAME, "Tf" + s)
                        .set(USER.EMAIL, "tf_" + s + "@example.com")
                        .returning(USER.ID)
                        .fetchOne()
                        .getId()));
    userIds.add(id);
    return id;
  }

  /** 테넌트 1 의 조직도 부서를 만든다. */
  protected long department() {
    long id = callInTenant(1L, () -> ProjectDepartmentFixtures.department(baseDsl, "부서", null));
    departmentIds.add(id);
    return id;
  }

  /** owner 의 팀 공간. */
  protected long teamSpace() {
    long id = spaceService.createTeamSpace(owner, "공간이동_" + UUID.randomUUID()).id();
    spaceIds.add(id);
    return id;
  }

  /** owner 의 개인 공간. */
  protected long personalSpace() {
    long id = spaceService.ensurePersonalSpace(owner).id();
    spaceIds.add(id);
    return id;
  }

  protected long folder(long spaceId, Long parentId, String name) {
    return folderService.create(owner, spaceId, parentId, name).id();
  }

  /** 파일을 올린다 — 같은 폴더에 같은 이름이 있으면 새 버전이 된다. */
  protected long file(long spaceId, Long folderId, String name, String content) throws Exception {
    return fileService
        .upload(
            owner,
            spaceId,
            folderId,
            new MockMultipartFile("file", name, "text/plain", content.getBytes()))
        .id();
  }

  protected long file(long spaceId, Long folderId, String name) throws Exception {
    return file(spaceId, folderId, name, "x");
  }

  protected void shareFile(long fileId, String audience) {
    shareLinks.create(owner, fileId, new CreateShareLinkRequest(audience, null, null));
  }

  protected void shareFolder(long folderId, String audience) {
    shareLinks.create(
        owner,
        new DriveShareLinkService.Target.Folder(folderId),
        new CreateShareLinkRequest(audience, null, null));
  }

  /** 공개 주소의 토큰을 공개 경로처럼(테넌트 컨텍스트 없이) 소비한다. */
  protected TransferLinkRow consumed(String url, String kind) {
    TenantContext.clear();
    TransferLinkRow link = links.consume(url.substring(url.lastIndexOf('/') + 1), kind);
    TenantContext.set(1L);
    return link;
  }

  /** 다른 스레드에서 테넌트 1 로 실행한다 — 끝나면 컨텍스트를 지운다. */
  protected static void inTenant(Runnable body) {
    TenantContext.set(1L);
    try {
      body.run();
    } finally {
      TenantContext.clear();
    }
  }

  /** 다른 스레드(= 다른 트랜잭션)에서 테넌트 1 로 실행하고 끝날 때까지 기다린다. */
  protected static void runElsewhere(Runnable body) throws Exception {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      pool.submit(() -> inTenant(body)).get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
    }
  }

  /** 이슈 연결을 건다(연결 대상 id 는 아무 값). */
  protected void link(long fileId, long sourceId) {
    callInTenant(1L, () -> refs.insertIgnore(fileId, "ISSUE", sourceId, owner));
  }

  /** 항목이 있는 곳 — 공간과 부모(null=루트). */
  public record Place(Long spaceId, Long parentId) {}

  /** 파일이 있는 곳(휴지통 포함). */
  protected Place filePlace(long fileId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(DRIVE_FILE.SPACE_ID, DRIVE_FILE.FOLDER_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(fileId))
                .fetchOne(r -> new Place(r.value1(), r.value2())));
  }

  /** 폴더가 있는 곳(휴지통 포함). */
  protected Place folderPlace(long folderId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(DRIVE_FOLDER.SPACE_ID, DRIVE_FOLDER.PARENT_ID)
                .from(DRIVE_FOLDER)
                .where(DRIVE_FOLDER.ID.eq(folderId))
                .fetchOne(r -> new Place(r.value1(), r.value2())));
  }

  /** 그 공간의 휴지통이 아닌 폴더 수. */
  protected int liveFolders(long spaceId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                DRIVE_FOLDER,
                DRIVE_FOLDER.SPACE_ID.eq(spaceId).and(DRIVE_FOLDER.TRASHED_AT.isNull())));
  }

  /** 그 공간의 휴지통이 아닌 파일 수. */
  protected int liveFiles(long spaceId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                DRIVE_FILE, DRIVE_FILE.SPACE_ID.eq(spaceId).and(DRIVE_FILE.TRASHED_AT.isNull())));
  }

  /** 파일 연결의 linked_space_id(연결 대상 id 순). */
  protected List<Long> linkedSpaces(long fileId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(DRIVE_FILE_REF.LINKED_SPACE_ID)
                .from(DRIVE_FILE_REF)
                .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(fileId))
                .orderBy(DRIVE_FILE_REF.SOURCE_ID)
                .fetch(DRIVE_FILE_REF.LINKED_SPACE_ID));
  }

  /** 그 공간에 매달린 공유 링크 수 — revoked 로 폐기 여부를 가른다. */
  protected int shareLinkCount(long spaceId, boolean revoked) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                DRIVE_SHARE_LINK,
                DRIVE_SHARE_LINK
                    .SPACE_ID
                    .eq(spaceId)
                    .and(
                        revoked
                            ? DRIVE_SHARE_LINK.REVOKED_AT.isNotNull()
                            : DRIVE_SHARE_LINK.REVOKED_AT.isNull())));
  }
}
