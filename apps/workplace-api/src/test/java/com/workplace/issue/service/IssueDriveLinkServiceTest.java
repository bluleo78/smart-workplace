package com.workplace.issue.service;

import static com.workplace.jooq.Tables.*;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.*;

import com.workplace.drive.dto.DriveLinkResponse;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.service.DriveSpaceTransfers;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.jooq.tables.File;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 이슈 드라이브 링크 서비스 통합 테스트. */
@Transactional
class IssueDriveLinkServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired IssueDriveLinkService service;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectService projectService;
  @Autowired DriveSpaceTransfers transfers;

  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  // ── 픽스처 헬퍼 ──────────────────────────────────────────────────────────

  /** 테스트용 사용자 생성 후 id 반환. */
  private Long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    // 테넌트#1 ACTIVE 멤버십 — MembershipGuard(#713) 가 addMember 대상의 테넌트 소속을 검증하므로 필요.
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    return id;
  }

  /** 프로젝트 생성. */
  private ProjectResponse newProject(Long ownerId, String prefix) {
    String key = uniqueProjectKey(prefix);
    return projectService.create(ownerId, new CreateProjectRequest(key, "P-" + prefix, "x"));
  }

  /** 프로젝트에 멤버 추가. */
  private void addMember(ProjectResponse project, Long userId, String role) {
    projectService.addMember(project.ownerId(), project.key(), new AddMemberRequest(userId, role));
  }

  /** 이슈 생성. */
  private void issue(ProjectResponse project, int number, Long owner) {
    IssueSeeds.insert(
        issueRepository, baseDsl, project.id(), number, "t", null, "MID", null, owner);
  }

  /**
   * 드라이브 파일 생성(스페이스+파일 row 포함). owner 만 스페이스 멤버로 추가. 크로스 링크 테스트를 위해 viewer 는 의도적으로 스페이스에 추가하지 않는다.
   */
  private long seedDriveFileOwnedBy(long owner) {
    long space =
        dsl.insertInto(DRIVE_SPACE)
            .set(DRIVE_SPACE.TYPE, "TEAM")
            .set(DRIVE_SPACE.NAME, "S-" + UUID.randomUUID().toString().substring(0, 6))
            .set(DRIVE_SPACE.OWNER_ID, owner)
            .returning(DRIVE_SPACE.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(DRIVE_SPACE_MEMBER)
        .set(DRIVE_SPACE_MEMBER.SPACE_ID, space)
        .set(DRIVE_SPACE_MEMBER.USER_ID, owner)
        .set(DRIVE_SPACE_MEMBER.ROLE, "OWNER")
        .execute();

    Path tmp;
    try {
      tmp = Files.createTempFile("drivelink-issue-test-", ".txt");
      Files.writeString(tmp, "hello");
    } catch (IOException e) {
      throw new RuntimeException(e);
    }

    var F = File.FILE;
    long fileId =
        dsl.insertInto(F)
            .set(F.ORIGINAL_NAME, "a.txt")
            .set(F.STORED_NAME, "x-" + UUID.randomUUID())
            .set(F.MIME_TYPE, "text/plain")
            .set(F.SIZE_BYTES, 5L)
            .set(F.STORAGE_PATH, tmp.toString())
            .set(F.UPLOADED_BY, owner)
            .set(F.CREATED_AT, OffsetDateTime.now())
            .returning(F.ID)
            .fetchOne()
            .getId();

    return dsl.insertInto(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, space)
        .set(DRIVE_FILE.FILE_ID, fileId)
        .set(DRIVE_FILE.NAME, "a.txt")
        .returning(DRIVE_FILE.ID)
        .fetchOne()
        .getId();
  }

  // ── 테스트 ────────────────────────────────────────────────────────────────

  @Test
  void member_links_driveFile_andLists() {
    // given
    long owner = createUser("owner");
    ProjectResponse p = newProject(owner, "DL");
    issue(p, 1, owner);
    long df = seedDriveFileOwnedBy(owner);

    // when
    service.add(owner, p.key(), 1, df);
    List<DriveLinkResponse> links = service.list(owner, p.key(), 1);

    // then: 링크가 정확히 1건, driveFileId 일치
    assertThat(links).extracting(DriveLinkResponse::driveFileId).containsExactly(df);
  }

  @Test
  void nonMember_cannotLink() {
    // given: stranger 는 프로젝트 멤버가 아님
    long owner = createUser("owner");
    long stranger = createUser("stranger");
    ProjectResponse p = newProject(owner, "DL");
    issue(p, 1, owner);
    long df = seedDriveFileOwnedBy(owner);

    // then: ProjectAccessDeniedException (RuntimeException 하위)
    assertThatThrownBy(() -> service.add(stranger, p.key(), 1, df))
        .isInstanceOf(ProjectNotFoundException.class);
  }

  /** WP-1421: 프로젝트 멤버라도 드라이브 스페이스 비멤버면 남의 파일 id 는 없는 id 와 같은 「파일 없음」 404 로 받는다. */
  @Test
  void add_unviewableDriveFile_hiddenAsFileNotFound() {
    long owner = createUser("owner");
    long member = createUser("member");
    ProjectResponse p = newProject(owner, "DL");
    addMember(p, member, "MEMBER");
    issue(p, 1, owner);
    long df = seedDriveFileOwnedBy(owner); // member 는 스페이스 비멤버
    long missing = df + 100_000L;

    Throwable hidden = catchThrowable(() -> service.add(member, p.key(), 1, df));
    Throwable absent = catchThrowable(() -> service.add(member, p.key(), 1, missing));

    assertThat(hidden).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(absent).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(hidden.getMessage()).isEqualTo(absent.getMessage());
  }

  @Test
  void download_authorizedByIssueMembership_notDriveMembership() throws IOException {
    // given: member 는 프로젝트 멤버지만 드라이브 스페이스 비멤버
    long owner = createUser("owner");
    long member = createUser("member");
    ProjectResponse p = newProject(owner, "DL");
    addMember(p, member, "MEMBER");
    issue(p, 1, owner);
    long df = seedDriveFileOwnedBy(owner); // owner 만 스페이스 멤버

    service.add(owner, p.key(), 1, df);

    // when: 드라이브 비멤버인 member 가 이슈 링크로 다운로드
    var content = service.content(member, p.key(), 1, df);

    // then: 성공 — originalName 반환
    assertThat(content.originalName()).isNotBlank();
  }

  /** OPEN 프로젝트 생성 — 비멤버 테넌트 사용자도 이슈 생성·조회가 가능한 유형(WP-202). */
  private ProjectResponse newOpenProject(Long ownerId, String prefix) {
    String key = uniqueProjectKey(prefix);
    return projectService.create(
        ownerId, new CreateProjectRequest(key, "P-" + prefix, "x", "OPEN"));
  }

  /**
   * WP-202 회귀: OPEN 프로젝트 비멤버 reporter 는 본문 편집·파일 첨부와 같은 기준으로 자기 이슈에 드라이브 링크를 걸고, 내려받고, 자기 링크를 지울 수
   * 있어야 한다. 예전엔 add/remove/content 가 assertMember 라 비멤버 reporter 만 403 이었다.
   */
  @Test
  void open_nonMember_reporter_can_link_download_and_unlink_own() throws IOException {
    long owner = createUser("owner");
    long reporter = createUser("reporter");
    ProjectResponse p = newOpenProject(owner, "OL");
    issue(p, 1, reporter);
    long df = seedDriveFileOwnedBy(reporter); // reporter 본인 스페이스 파일

    service.add(reporter, p.key(), 1, df);
    assertThat(service.list(reporter, p.key(), 1))
        .extracting(DriveLinkResponse::driveFileId)
        .containsExactly(df);
    assertThat(service.content(reporter, p.key(), 1, df).originalName()).isNotBlank();

    service.remove(reporter, p.key(), 1, df);
    assertThat(service.list(reporter, p.key(), 1)).isEmpty();
  }

  /** WP-202: OPEN 비멤버 열람자는 남의 이슈에 링크를 걸 수 없지만(본문 편집 불가와 동일) 목록처럼 다운로드는 가능하다. */
  @Test
  void open_nonMember_nonReporter_cannotLink_butCanDownload() throws IOException {
    long owner = createUser("owner");
    long stranger = createUser("stranger");
    ProjectResponse p = newOpenProject(owner, "OM");
    issue(p, 1, owner);
    long df = seedDriveFileOwnedBy(owner);
    long strangerFile = seedDriveFileOwnedBy(stranger);
    service.add(owner, p.key(), 1, df);

    assertThatThrownBy(() -> service.add(stranger, p.key(), 1, strangerFile))
        .isInstanceOf(ProjectAccessDeniedException.class);
    assertThat(service.content(stranger, p.key(), 1, df).originalName()).isNotBlank();
  }

  /** WP-202: TEAM 프로젝트 비멤버는 reporter 여도 링크 추가·다운로드 모두 거부(OPEN 예외가 TEAM 으로 새지 않게). */
  @Test
  void team_nonMember_reporter_cannotLink_orDownload() {
    long owner = createUser("owner");
    long reporter = createUser("reporter");
    ProjectResponse p = newProject(owner, "TL");
    issue(p, 1, reporter);
    long df = seedDriveFileOwnedBy(owner);
    long reporterFile = seedDriveFileOwnedBy(reporter);
    service.add(owner, p.key(), 1, df);

    assertThatThrownBy(() -> service.add(reporter, p.key(), 1, reporterFile))
        .isInstanceOf(ProjectNotFoundException.class);
    assertThatThrownBy(() -> service.content(reporter, p.key(), 1, df))
        .isInstanceOf(ProjectNotFoundException.class);
  }

  // ── WP-3317: 옮긴 파일의 링크 잠금 ───────────────────────────────────────────

  /** 팀 공간 생성 — owner 는 OWNER, viewers 는 VIEWER. */
  private long teamSpace(long owner, long... viewers) {
    long space =
        dsl.insertInto(DRIVE_SPACE)
            .set(DRIVE_SPACE.TYPE, "TEAM")
            .set(DRIVE_SPACE.NAME, "T-" + UUID.randomUUID().toString().substring(0, 6))
            .set(DRIVE_SPACE.OWNER_ID, owner)
            .returning(DRIVE_SPACE.ID)
            .fetchOne()
            .getId();
    member(space, owner, "OWNER");
    for (long viewer : viewers) {
      member(space, viewer, "VIEWER");
    }
    return space;
  }

  private void member(long space, long userId, String role) {
    dsl.insertInto(DRIVE_SPACE_MEMBER)
        .set(DRIVE_SPACE_MEMBER.SPACE_ID, space)
        .set(DRIVE_SPACE_MEMBER.USER_ID, userId)
        .set(DRIVE_SPACE_MEMBER.ROLE, role)
        .execute();
  }

  private long spaceOf(long driveFileId) {
    return dsl.select(DRIVE_FILE.SPACE_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .fetchOne(DRIVE_FILE.SPACE_ID);
  }

  /** 시나리오 공통: owner(파일 주인)·outsider(프로젝트 멤버, 대상 공간 밖)·insider(프로젝트 멤버, 대상 공간 VIEWER). */
  private record Moved(
      long owner,
      long outsider,
      long insider,
      ProjectResponse project,
      long file,
      long source,
      long target) {}

  private Moved movedFixture() {
    long owner = createUser("owner");
    long outsider = createUser("outsider");
    long insider = createUser("insider");
    ProjectResponse p = newProject(owner, "MV");
    addMember(p, outsider, "MEMBER");
    addMember(p, insider, "MEMBER");
    for (int n = 1; n <= 3; n++) {
      issue(p, n, owner);
    }
    long df = seedDriveFileOwnedBy(owner);
    return new Moved(owner, outsider, insider, p, df, spaceOf(df), teamSpace(owner, insider));
  }

  private void move(Moved m, long targetSpace) {
    assertThat(transfers.moveFile(m.owner(), m.file(), targetSpace, null)).isPresent();
  }

  private DriveLinkResponse only(long callerId, Moved m, int number) {
    List<DriveLinkResponse> links = service.list(callerId, m.project().key(), number);
    assertThat(links).hasSize(1);
    return links.get(0);
  }

  private void assertLocked(long callerId, Moved m, int number) {
    DriveLinkResponse l = only(callerId, m, number);
    assertThat(l.locked()).isTrue();
    assertThat(l)
        .extracting(
            DriveLinkResponse::driveFileId,
            DriveLinkResponse::fileId,
            DriveLinkResponse::name,
            DriveLinkResponse::mimeType,
            DriveLinkResponse::sizeBytes,
            DriveLinkResponse::hasThumbnail,
            DriveLinkResponse::spaceId,
            DriveLinkResponse::spaceName,
            DriveLinkResponse::availability)
        .containsOnlyNulls();
    assertThat(l.linkId()).isPositive();
    assertThat(l.createdById()).isEqualTo(m.owner());
    assertThat(l.createdAt()).isNotNull();
    String key = m.project().key();
    // 잠긴 링크의 내려받기·core file id 는 없는 링크와 같은 예외·문구다.
    Throwable content = catchThrowable(() -> service.content(callerId, key, number, m.file()));
    Throwable fileId = catchThrowable(() -> service.linkFileId(callerId, key, number, m.file()));
    String missing = new DriveFileNotFoundException(m.file()).getMessage();
    assertThat(content).isInstanceOf(DriveFileNotFoundException.class).hasMessage(missing);
    assertThat(fileId).isInstanceOf(DriveFileNotFoundException.class).hasMessage(missing);
  }

  private void assertOpen(long callerId, Moved m, int number) throws IOException {
    DriveLinkResponse l = only(callerId, m, number);
    assertThat(l.locked()).isFalse();
    assertThat(l.driveFileId()).isEqualTo(m.file());
    assertThat(l.name()).isEqualTo("a.txt");
    assertThat(service.content(callerId, m.project().key(), number, m.file()).originalName())
        .isEqualTo("a.txt");
    assertThat(service.linkFileId(callerId, m.project().key(), number, m.file()))
        .isEqualTo(l.fileId());
  }

  @Test
  void linkMadeBeforeMove_isLockedForOutsider_openForTargetMember() throws IOException {
    Moved m = movedFixture();
    service.add(m.owner(), m.project().key(), 1, m.file());

    move(m, m.target());

    assertLocked(m.outsider(), m, 1);
    assertOpen(m.insider(), m, 1);
  }

  @Test
  void linkMadeAfterMove_opens_whileOldLinkOfOtherIssueStaysLocked() throws IOException {
    Moved m = movedFixture();
    service.add(m.owner(), m.project().key(), 1, m.file());
    move(m, m.target());

    service.add(m.owner(), m.project().key(), 2, m.file());

    assertOpen(m.outsider(), m, 2);
    assertLocked(m.outsider(), m, 1);
  }

  @Test
  void movingBack_unlocks_andLinkMadeAtTargetLocks() throws IOException {
    Moved m = movedFixture();
    service.add(m.owner(), m.project().key(), 1, m.file());
    move(m, m.target());
    service.add(m.owner(), m.project().key(), 2, m.file());

    move(m, m.source());

    assertOpen(m.outsider(), m, 1);
    assertLocked(m.outsider(), m, 2);
  }

  @Test
  void movingFolder_locksSameAsMovingFile() throws IOException {
    Moved m = movedFixture();
    long folder =
        dsl.insertInto(DRIVE_FOLDER)
            .set(DRIVE_FOLDER.SPACE_ID, m.source())
            .set(DRIVE_FOLDER.NAME, "D")
            .returning(DRIVE_FOLDER.ID)
            .fetchOne()
            .getId();
    dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.FOLDER_ID, folder)
        .where(DRIVE_FILE.ID.eq(m.file()))
        .execute();
    service.add(m.owner(), m.project().key(), 1, m.file());

    assertThat(transfers.moveFolder(m.owner(), folder, m.target(), null)).isPresent();

    assertLocked(m.outsider(), m, 1);
    assertOpen(m.insider(), m, 1);
  }

  @Test
  void unmovedOrSameSpaceMove_staysOpen() throws IOException {
    Moved m = movedFixture();
    service.add(m.owner(), m.project().key(), 1, m.file());
    assertOpen(m.outsider(), m, 1);

    // 같은 공간 이동은 공간 이동 경로를 타지 않는다.
    assertThat(transfers.moveFile(m.owner(), m.file(), m.source(), null)).isEmpty();
    assertOpen(m.outsider(), m, 1);
  }

  @Test
  void trashedAndLocked_showsNoName() {
    Moved m = movedFixture();
    service.add(m.owner(), m.project().key(), 1, m.file());
    move(m, m.target());
    dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.TRASHED_AT, OffsetDateTime.now())
        .where(DRIVE_FILE.ID.eq(m.file()))
        .execute();

    assertLocked(m.outsider(), m, 1);
    assertThat(only(m.insider(), m, 1).availability()).isEqualTo("TRASHED");
  }

  @Test
  void addingAgain_unlocks_andNormalRelinkKeepsCreator() throws IOException {
    Moved m = movedFixture();
    String key = m.project().key();
    service.add(m.owner(), key, 1, m.file());
    // 어긋나지 않은 링크를 다른 사람이 다시 걸어도 만든 사람은 그대로다.
    member(m.source(), m.insider(), "VIEWER");
    service.add(m.insider(), key, 1, m.file());
    assertThat(only(m.owner(), m, 1).createdById()).isEqualTo(m.owner());

    move(m, m.target());
    assertLocked(m.outsider(), m, 1);
    service.add(m.insider(), key, 1, m.file());

    assertOpen(m.outsider(), m, 1);
    assertThat(only(m.outsider(), m, 1).createdById()).isEqualTo(m.insider());
  }

  @Test
  void removeByLinkId_allowsCreatorAndOwner_forbidsOthers() {
    Moved m = movedFixture();
    String key = m.project().key();
    service.add(m.owner(), key, 1, m.file());
    long insiderFile = seedDriveFileOwnedBy(m.insider());
    service.add(m.insider(), key, 2, insiderFile);
    service.add(m.owner(), key, 3, m.file());
    move(m, m.target());
    long ownerLink = only(m.outsider(), m, 1).linkId();
    long insiderLink = only(m.outsider(), m, 2).linkId();

    assertThatThrownBy(() -> service.removeByLinkId(m.outsider(), key, 1, ownerLink))
        .isInstanceOf(DriveForbiddenException.class);
    // 다른 이슈의 linkId 는 아무것도 지우지 않는다.
    service.removeByLinkId(m.owner(), key, 2, ownerLink);
    assertThat(service.list(m.owner(), key, 1)).hasSize(1);
    // 만든 사람
    service.removeByLinkId(m.insider(), key, 2, insiderLink);
    assertThat(service.list(m.owner(), key, 2)).isEmpty();
    // 프로젝트 OWNER 는 남의 링크도 지운다.
    service.add(m.insider(), key, 2, insiderFile);
    service.removeByLinkId(m.owner(), key, 2, only(m.owner(), m, 2).linkId());
    assertThat(service.list(m.owner(), key, 2)).isEmpty();
    // 잠긴 링크도 만든 사람은 지운다.
    service.removeByLinkId(m.owner(), key, 1, ownerLink);
    assertThat(service.list(m.owner(), key, 1)).isEmpty();
  }
}
