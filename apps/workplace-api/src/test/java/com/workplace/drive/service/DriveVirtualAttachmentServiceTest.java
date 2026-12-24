// DriveVirtualAttachmentServiceTest.java — 가상 첨부 뷰 + import 통합 테스트
package com.workplace.drive.service;

import static com.workplace.jooq.Tables.*;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.VirtualAttachmentPage;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.repository.DriveFileVersionRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.jooq.tables.File;
import com.workplace.messaging.dto.CreateMessageRequest;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.service.ChannelService;
import com.workplace.messaging.service.MessageService;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** DriveLinkService.virtualAttachments + importAttachment 통합 테스트. */
@Transactional
class DriveVirtualAttachmentServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired DriveLinkService service;
  @Autowired DriveFileVersionRepository versionRepo;
  @Autowired DriveQuotaService quotaService;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepo;
  @Autowired ChannelRepository channelRepo;
  @Autowired ChannelService channelService;
  @Autowired MessageService messageService;
  @Autowired com.workplace.issue.service.IssueAttachmentService issueAttachmentService;

  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 유저 INSERT. */
  private long seedUser(String prefix) {
    String s = UUID.randomUUID().toString().substring(0, 8);
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + s + "@x.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  /** drive_space + 멤버 시드. */
  private long seedSpace(long owner, String role) {
    long space =
        dsl.insertInto(DRIVE_SPACE)
            .set(DRIVE_SPACE.TYPE, "TEAM")
            .set(DRIVE_SPACE.NAME, "TestSpace-" + UUID.randomUUID().toString().substring(0, 4))
            .set(DRIVE_SPACE.OWNER_ID, owner)
            .returning(DRIVE_SPACE.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(DRIVE_SPACE_MEMBER)
        .set(DRIVE_SPACE_MEMBER.SPACE_ID, space)
        .set(DRIVE_SPACE_MEMBER.USER_ID, owner)
        .set(DRIVE_SPACE_MEMBER.ROLE, role)
        .execute();
    return space;
  }

  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  private ProjectResponse newProject(long ownerId, String prefix) {
    return projectService.create(
        ownerId, new CreateProjectRequest(uniqueKey(prefix), "P-" + prefix, "x"));
  }

  /** FILE 행 삽입 (만료 없음). */
  private long seedFile(long uploaderId, String name, OffsetDateTime expiresAt) {
    var F = File.FILE;
    var insert =
        dsl.insertInto(F)
            .set(F.ORIGINAL_NAME, name)
            .set(F.STORED_NAME, UUID.randomUUID().toString())
            .set(F.MIME_TYPE, "text/plain")
            .set(F.SIZE_BYTES, 100L)
            .set(F.CATEGORY, "ATTACHMENT")
            .set(F.STORAGE_PATH, "/tmp/test/" + UUID.randomUUID())
            .set(F.UPLOADED_BY, uploaderId)
            .set(F.CREATED_AT, OffsetDateTime.now());
    if (expiresAt != null) {
      insert = insert.set(F.EXPIRES_AT, expiresAt);
    }
    return insert.returning(F.ID).fetchOne().getId();
  }

  /** ISSUE_ATTACHMENT 직접 삽입. */
  private void bindIssueAttachment(long fileId, long issueId, long userId, OffsetDateTime at) {
    dsl.insertInto(ISSUE_ATTACHMENT)
        .set(ISSUE_ATTACHMENT.FILE_ID, fileId)
        .set(ISSUE_ATTACHMENT.ISSUE_ID, issueId)
        .set(ISSUE_ATTACHMENT.ATTACHED_BY, userId)
        .set(ISSUE_ATTACHMENT.ATTACHED_AT, at)
        .execute();
  }

  /** MESSAGE_ATTACHMENT 직접 삽입. */
  private void bindMessageAttachment(long fileId, long messageId, long userId, OffsetDateTime at) {
    dsl.insertInto(MESSAGE_ATTACHMENT)
        .set(MESSAGE_ATTACHMENT.FILE_ID, fileId)
        .set(MESSAGE_ATTACHMENT.MESSAGE_ID, messageId)
        .set(MESSAGE_ATTACHMENT.ATTACHED_BY, userId)
        .set(MESSAGE_ATTACHMENT.ATTACHED_AT, at)
        .execute();
  }

  // ─── virtualAttachments 테스트 ───────────────────────────────────────

  /** ALL 모드: ISSUE + MESSAGE 첨부를 attachedAt DESC 로 병합. */
  /**
   * WP-668: 형식이 틀린 cursor(임의 문자열·날짜만·base64)는 500 이 아니라 IllegalArgumentException(전역 핸들러 400)으로
   * 거절한다. 예전엔 Instant.parse 의 DateTimeParseException 이 그대로 새어 500 과 ERROR 스택 로그가 남았다.
   */
  @Test
  void virtualAttachments_malformedCursor_isRejectedAs400() {
    long caller = seedUser("caller");
    for (String cursor : new String[] {"abc", "2026-10-21", "eyJ4IjoxfQ=="}) {
      assertThatThrownBy(() -> service.virtualAttachments(caller, "ALL", null, cursor, 50))
          .as(cursor)
          .isExactlyInstanceOf(IllegalArgumentException.class)
          .hasMessage("목록 위치(cursor)가 올바르지 않습니다");
    }
    // 올바른 커서(Instant)는 그대로 된다.
    assertThat(service.virtualAttachments(caller, "ALL", null, "2026-10-21T02:53:32.039798Z", 50))
        .isNotNull();
  }

  @Test
  void virtualAttachments_all_mergesIssueAndMessage_descOrder() {
    long caller = seedUser("caller");

    // 이슈 첨부 (오래된)
    ProjectResponse proj = newProject(caller, "VA");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "VA 이슈", null, "MID", null, caller);
    long issueFileId = seedFile(caller, "issue.txt", null);
    OffsetDateTime olderAt = OffsetDateTime.now(ZoneOffset.UTC).minusHours(2);
    bindIssueAttachment(issueFileId, issue.id(), caller, olderAt);

    // 메시지 첨부 (최신)
    long channelId = channelRepo.insertPublic("va-ch", caller);
    channelService.join(caller, channelId);
    var msg = messageService.create(caller, channelId, new CreateMessageRequest("hi"));
    long msgFileId = seedFile(caller, "msg.txt", null);
    OffsetDateTime newerAt = OffsetDateTime.now(ZoneOffset.UTC).minusMinutes(10);
    bindMessageAttachment(msgFileId, msg.id(), caller, newerAt);

    VirtualAttachmentPage page = service.virtualAttachments(caller, "ALL", null, null, 50);

    assertThat(page.items()).hasSizeGreaterThanOrEqualTo(2);
    // 최신(메시지)이 앞, 오래된(이슈)이 뒤
    var items = page.items();
    // msg.txt 가 issue.txt 보다 앞에 있어야 함
    int msgIdx = -1, issueIdx = -1;
    for (int i = 0; i < items.size(); i++) {
      if (items.get(i).fileId() == msgFileId) msgIdx = i;
      if (items.get(i).fileId() == issueFileId) issueIdx = i;
    }
    assertThat(msgIdx).isGreaterThanOrEqualTo(0);
    assertThat(issueIdx).isGreaterThanOrEqualTo(0);
    assertThat(msgIdx).isLessThan(issueIdx);
  }

  /** source=ISSUE 필터: 메시지 첨부 제외, 이슈 첨부만 반환. */
  @Test
  void virtualAttachments_sourceFilter_issueOnly() {
    long caller = seedUser("caller2");

    ProjectResponse proj = newProject(caller, "SF");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "SF 이슈", null, "MID", null, caller);
    long issueFileId = seedFile(caller, "issue-sf.txt", null);
    bindIssueAttachment(issueFileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    long channelId = channelRepo.insertPublic("sf-ch", caller);
    channelService.join(caller, channelId);
    var msg = messageService.create(caller, channelId, new CreateMessageRequest("sf"));
    long msgFileId = seedFile(caller, "msg-sf.txt", null);
    bindMessageAttachment(msgFileId, msg.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    VirtualAttachmentPage page = service.virtualAttachments(caller, "ISSUE", null, null, 50);

    assertThat(page.items()).allMatch(item -> item.sourceType().equals("ISSUE"));
    assertThat(page.items().stream().anyMatch(item -> item.fileId() == issueFileId)).isTrue();
    assertThat(page.items().stream().noneMatch(item -> item.fileId() == msgFileId)).isTrue();
  }

  /** q 필터: 파일명 부분일치. */
  @Test
  void virtualAttachments_qFilter() {
    long caller = seedUser("caller3");

    ProjectResponse proj = newProject(caller, "QF2");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "QF 이슈", null, "MID", null, caller);
    long matchId = seedFile(caller, "report-2024.pdf", null);
    long noMatchId = seedFile(caller, "readme.txt", null);
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    bindIssueAttachment(matchId, issue.id(), caller, now);
    bindIssueAttachment(noMatchId, issue.id(), caller, now.minusSeconds(1));

    VirtualAttachmentPage page = service.virtualAttachments(caller, "ALL", "report", null, 50);

    assertThat(page.items().stream().anyMatch(i -> i.fileId() == matchId)).isTrue();
    assertThat(page.items().stream().noneMatch(i -> i.fileId() == noMatchId)).isTrue();
  }

  /** 커서 페이지네이션: nextCursor 존재 시 다음 페이지 조회. */
  @Test
  void virtualAttachments_cursor_paginates() {
    long caller = seedUser("caller4");

    ProjectResponse proj = newProject(caller, "CP");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "CP 이슈", null, "MID", null, caller);

    // 3개 첨부, 시간 간격 두기
    OffsetDateTime base = OffsetDateTime.now(ZoneOffset.UTC).minusHours(1);
    for (int i = 0; i < 3; i++) {
      long fid = seedFile(caller, "page-" + i + ".txt", null);
      bindIssueAttachment(fid, issue.id(), caller, base.plusMinutes(i));
    }

    // limit=2 → nextCursor 있어야 함
    VirtualAttachmentPage page1 = service.virtualAttachments(caller, "ISSUE", null, null, 2);
    assertThat(page1.items()).hasSize(2);
    assertThat(page1.nextCursor()).isNotNull();

    // 커서로 다음 페이지
    VirtualAttachmentPage page2 =
        service.virtualAttachments(caller, "ISSUE", null, page1.nextCursor(), 2);
    assertThat(page2.items()).hasSizeGreaterThanOrEqualTo(1);
  }

  /** 다른 프로젝트 멤버가 아닌 caller 는 해당 첨부 미노출. */
  @Test
  void virtualAttachments_otherProjectExcluded() {
    long owner = seedUser("owner5");
    long stranger = seedUser("stranger5");

    ProjectResponse proj = newProject(owner, "OE");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "OE 이슈", null, "MID", null, owner);
    long fileId = seedFile(owner, "owner-file.txt", null);
    bindIssueAttachment(fileId, issue.id(), owner, OffsetDateTime.now(ZoneOffset.UTC));

    // stranger 는 proj 멤버가 아님 → 결과에 포함 안됨
    VirtualAttachmentPage page = service.virtualAttachments(stranger, "ALL", null, null, 50);
    assertThat(page.items().stream().noneMatch(i -> i.fileId() == fileId)).isTrue();
  }

  /**
   * limit=0 또는 음수를 서비스에 직접 전달해도 예외 없이 빈 페이지를 반환해야 함. (컨트롤러는 Math.max(1, ...) 로 클램프하지만, 서비스 직접 호출 경로
   * 방어 검증)
   */
  @Test
  void virtualAttachments_zeroLimit_doesNotThrow() {
    long caller = seedUser("callerZ");
    // 데이터 없이도 limit=0 으로 호출 시 예외 없어야 함
    VirtualAttachmentPage page = service.virtualAttachments(caller, "ALL", null, null, 0);
    assertThat(page).isNotNull();
    assertThat(page.items()).isNotNull();
  }

  // ─── WP-722: 드라이브로 가져간 이슈 첨부 삭제 ─────────────────────────────

  /** 가져간 첨부를 이슈에서 지우면 이슈 연결만 지우고, 드라이브가 쓰는 file 행은 남긴다(예전엔 FK 로 409). */
  @Test
  void deleteIssueAttachment_importedToDrive_unlinksOnly() {
    long caller = seedUser("wp722a");
    long spaceId = seedSpace(caller, "EDITOR");
    ProjectResponse proj = newProject(caller, "DA");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "가져간 첨부", null, "MID", null, caller);
    long fileId = seedFile(caller, "메모.txt", null);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));
    DriveFileResponse imported = service.importAttachment(caller, spaceId, null, fileId);

    issueAttachmentService.delete(caller, proj.key(), 1, fileId);

    assertThat(dsl.fetchCount(ISSUE_ATTACHMENT, ISSUE_ATTACHMENT.FILE_ID.eq(fileId))).isZero();
    assertThat(dsl.fetchCount(FILE, File.FILE.ID.eq(fileId))).isEqualTo(1);
    assertThat(dsl.fetchCount(DRIVE_FILE, DRIVE_FILE.ID.eq(imported.id()))).isEqualTo(1);
  }

  /** 드라이브 쪽이 휴지통에 있어도(영구 삭제 전까지 file 을 가리킨다) 이슈 첨부 삭제는 성공하고 file 은 남는다. */
  @Test
  void deleteIssueAttachment_importedThenTrashedInDrive_unlinksOnly() {
    long caller = seedUser("wp722b");
    long spaceId = seedSpace(caller, "EDITOR");
    ProjectResponse proj = newProject(caller, "DB");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "휴지통 첨부", null, "MID", null, caller);
    long fileId = seedFile(caller, "메모.txt", null);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));
    DriveFileResponse imported = service.importAttachment(caller, spaceId, null, fileId);
    dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.TRASHED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(DRIVE_FILE.ID.eq(imported.id()))
        .execute();

    issueAttachmentService.delete(caller, proj.key(), 1, fileId);

    assertThat(dsl.fetchCount(ISSUE_ATTACHMENT, ISSUE_ATTACHMENT.FILE_ID.eq(fileId))).isZero();
    assertThat(dsl.fetchCount(FILE, File.FILE.ID.eq(fileId))).isEqualTo(1);
  }

  /** 드라이브로 가져가지 않은 첨부는 예전처럼 file 행까지 지운다. */
  @Test
  void deleteIssueAttachment_notImported_removesFileRow() {
    long caller = seedUser("wp722c");
    ProjectResponse proj = newProject(caller, "DC");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "일반 첨부", null, "MID", null, caller);
    long fileId = seedFile(caller, "메모.txt", null);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    issueAttachmentService.delete(caller, proj.key(), 1, fileId);

    assertThat(dsl.fetchCount(FILE, File.FILE.ID.eq(fileId))).isZero();
  }

  // ─── importAttachment 테스트 ─────────────────────────────────────────

  /** EDITOR가 접근 가능한 첨부 import → drive_file 생성, FILE 행 유지, expires_at NULL. */
  @Test
  void importAttachment_editor_createsNewDriveFile() {
    long caller = seedUser("editor");
    long spaceId = seedSpace(caller, "EDITOR");

    // 이슈 첨부 시드
    ProjectResponse proj = newProject(caller, "IM");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "import 이슈", null, "MID", null, caller);
    // expires_at 설정(비-null)으로 시드 → promote 후 null 확인
    OffsetDateTime expiry = OffsetDateTime.now(ZoneOffset.UTC).plusDays(1);
    long fileId = seedFile(caller, "import.txt", expiry);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    // import 전 file 행 수, drive_file 행 수 캡처
    int fileCountBefore = dsl.fetchCount(FILE);
    int driveFileCountBefore = dsl.fetchCount(DRIVE_FILE);

    DriveFileResponse resp = service.importAttachment(caller, spaceId, null, fileId);

    // FILE 행 수 불변(복사 없음)
    assertThat(dsl.fetchCount(FILE)).isEqualTo(fileCountBefore);
    // drive_file +1
    assertThat(dsl.fetchCount(DRIVE_FILE)).isEqualTo(driveFileCountBefore + 1);
    // 응답 검증
    assertThat(resp.fileId()).isEqualTo(fileId);
    assertThat(resp.name()).isEqualTo("import.txt");
    // expires_at NULL(영구화)
    var F = File.FILE;
    OffsetDateTime expiresAt =
        dsl.select(F.EXPIRES_AT).from(F).where(F.ID.eq(fileId)).fetchOne(F.EXPIRES_AT);
    assertThat(expiresAt).isNull();
  }

  /** 첨부 원본 이름에 경로·양방향 문자가 있어도 드라이브 이름이 될 때 "_" 로 바뀐다(WP-339) — 첨부 저장소는 원본 이름을 그대로 저장한다. */
  @Test
  void importAttachment_pathLikeName_isSanitized() {
    long caller = seedUser("editor");
    long spaceId = seedSpace(caller, "EDITOR");
    ProjectResponse proj = newProject(caller, "IS");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "import 이슈", null, "MID", null, caller);
    long fileId = seedFile(caller, "../a\u202Etxt.exe", null);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    assertThat(service.importAttachment(caller, spaceId, null, fileId).name())
        .isEqualTo(".._a_txt.exe");
  }

  /** 같은 위치에 같은 이름의 활성 파일이 있으면 DB 유니크 위반(500)이 아니라 DriveDuplicateNameException(409)이다(WP-354). */
  @Test
  void importAttachment_sameNameInFolder_duplicateName() {
    long caller = seedUser("editor9");
    long spaceId = seedSpace(caller, "EDITOR");
    ProjectResponse proj = newProject(caller, "DN");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "DN 이슈", null, "MID", null, caller);
    long fileId = seedFile(caller, "same.txt", null);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    service.importAttachment(caller, spaceId, null, fileId);

    // 같은 첨부를 같은 루트에 다시 가져오면 이름이 겹친다.
    assertThatThrownBy(() -> service.importAttachment(caller, spaceId, null, fileId))
        .isInstanceOf(DriveDuplicateNameException.class);
  }

  /**
   * 다른 스페이스의 폴더를 대상으로 주면 없는 폴더와 같은 404 로 거부한다(WP-2644) — 허용하면 drive_file 이 스페이스와 폴더가 어긋난 행이
   * 된다(WP-354).
   */
  @Test
  void importAttachment_folderOfOtherSpace_notFound() {
    long caller = seedUser("editor10");
    long spaceId = seedSpace(caller, "EDITOR");
    long otherSpaceId = seedSpace(caller, "EDITOR");
    long otherFolderId =
        dsl.insertInto(DRIVE_FOLDER)
            .set(DRIVE_FOLDER.SPACE_ID, otherSpaceId)
            .set(DRIVE_FOLDER.NAME, "other-folder")
            .returning(DRIVE_FOLDER.ID)
            .fetchOne()
            .getId();
    ProjectResponse proj = newProject(caller, "OF");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "OF 이슈", null, "MID", null, caller);
    long fileId = seedFile(caller, "of.txt", null);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    assertThatThrownBy(() -> service.importAttachment(caller, spaceId, otherFolderId, fileId))
        .isInstanceOf(com.workplace.drive.exception.DriveFolderNotFoundException.class);
  }

  /** VIEWER → DriveForbiddenException. */
  @Test
  void importAttachment_viewer_forbidden() {
    long viewer = seedUser("viewer6");
    long spaceId = seedSpace(viewer, "VIEWER");

    ProjectResponse proj = newProject(viewer, "VB");
    IssueRow issue =
        IssueSeeds.insert(issueRepo, baseDsl, proj.id(), 1, "VB 이슈", null, "MID", null, viewer);
    long fileId = seedFile(viewer, "vb.txt", null);
    bindIssueAttachment(fileId, issue.id(), viewer, OffsetDateTime.now(ZoneOffset.UTC));

    assertThatThrownBy(() -> service.importAttachment(viewer, spaceId, null, fileId))
        .isInstanceOf(DriveForbiddenException.class);
  }

  /** EDITOR 지만 fileId 가 접근 불가(다른 프로젝트) → DriveForbiddenException. */
  @Test
  void importAttachment_inaccessibleFile_forbidden() {
    long editor = seedUser("editor7");
    long spaceId = seedSpace(editor, "EDITOR");

    // 다른 유저의 파일 — editor 는 해당 프로젝트 비멤버
    long stranger = seedUser("str7");
    ProjectResponse otherProj = newProject(stranger, "ST");
    IssueRow otherIssue =
        IssueSeeds.insert(
            issueRepo, baseDsl, otherProj.id(), 1, "남의 이슈", null, "MID", null, stranger);
    long otherFileId = seedFile(stranger, "other.txt", null);
    bindIssueAttachment(otherFileId, otherIssue.id(), stranger, OffsetDateTime.now(ZoneOffset.UTC));

    assertThatThrownBy(() -> service.importAttachment(editor, spaceId, null, otherFileId))
        .isInstanceOf(DriveForbiddenException.class);
  }

  /**
   * WP-3459: importAttachment 는 원본 blob 을 가리키는 v1 버전 행 하나를 남기고, 테넌트 드라이브 사용량(usedBytes)은 늘리지 않는다.
   *
   * <p>설계 근거: imported 첨부는 원본 blob 을 공유(바이트 복사 없음)하므로 새로운 물리 저장량을 소비하지 않는다. 사용량은 file 행 합이라 버전 행이
   * 늘어도 두 번 세지 않는다.
   */
  @Test
  void importAttachment_keepsOriginalAsV1_noExtraQuota() {
    long caller = seedUser("editor8");
    long spaceId = seedSpace(caller, "EDITOR");

    // 이슈 첨부 시드
    ProjectResponse proj = newProject(caller, "EV");
    IssueRow issue =
        IssueSeeds.insert(
            issueRepo, baseDsl, proj.id(), 1, "가져오기 v1 이슈", null, "MID", null, caller);
    long fileId = seedFile(caller, "versionless.txt", null);
    bindIssueAttachment(fileId, issue.id(), caller, OffsetDateTime.now(ZoneOffset.UTC));

    // import 전 쿼터 사용량 스냅샷
    long usedBefore = quotaService.usedBytes();

    DriveFileResponse resp = service.importAttachment(caller, spaceId, null, fileId);

    // 1) 원본 blob 을 가리키는 v1 하나
    assertThat(versionRepo.listForDriveFile(resp.id()))
        .as("importAttachment 는 원본 파일을 v1 로 남긴다")
        .singleElement()
        .satisfies(
            row -> {
              assertThat(row.versionNo()).isEqualTo(1);
              assertThat(row.fileId()).isEqualTo(fileId);
            });

    // 2) 쿼터 사용량 불변 — 공유 blob 은 추가 드라이브 용량을 소비하지 않는다
    long usedAfter = quotaService.usedBytes();
    assertThat(usedAfter).as("importAttachment 후 드라이브 쿼터 사용량이 증가하면 안 된다").isEqualTo(usedBefore);
  }
}
