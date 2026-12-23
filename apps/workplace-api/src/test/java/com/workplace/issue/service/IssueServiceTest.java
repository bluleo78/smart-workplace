package com.workplace.issue.service;

import static com.workplace.jooq.Tables.*;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueDetailResponse;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.exception.EpicHasIncompleteChildrenException;
import com.workplace.issue.exception.InvalidAssigneeForProjectException;
import com.workplace.issue.exception.InvalidParentException;
import com.workplace.issue.exception.IssueConflictException;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.exception.IssueTextWriteRequiresVersionException;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** IssueService 통합 테스트. 실제 DB + @Transactional 롤백 패턴. */
@Transactional
class IssueServiceTest extends IntegrationTestBase {

  @Autowired private IssueService issueService;
  @Autowired private ProjectService projectService;
  @Autowired private com.workplace.issue.repository.IssueTypeRepository typeRepository;
  @Autowired private DSLContext dsl;

  @Autowired
  private com.workplace.auth.repository.PersonalAssistantRepository personalAssistantRepository;

  @Autowired private com.workplace.issue.repository.IssueRepository issueRepository;

  private Long ownerId;
  private Long otherUserId;
  private String projectKey;
  private Long projectId;

  @BeforeEach
  void setUp() {
    ownerId = createUser("owner");
    otherUserId = createUser("other");
    grantRole(ownerId, "USER");
    grantRole(otherUserId, "USER");

    projectKey = uniqueKey("IT");
    ProjectResponse p =
        projectService.create(ownerId, new CreateProjectRequest(projectKey, "IssueTest", "x"));
    projectId = p.id();
  }

  /** 유니크 username 으로 사용자 시드. */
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
    // 테넌트#1 ACTIVE 멤버십 — MembershipGuard(#713) 가 addMember 대상의 테넌트 소속을 검증하므로 필요.
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    return id;
  }

  /** role_name 의 역할을 user 에게 부여. */
  private void grantRole(Long userId, String roleName) {
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(roleName)).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  /** 유니크 key 생성 (대문자/숫자 2~10자). */
  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  @Test
  void create_allocatesNumberFromSequence() {
    IssueResponse first =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("first", "b1", null, null, null, null, null, null));
    IssueResponse second =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("second", "b2", null, null, null, null, null, null));

    assertThat(first.number()).isEqualTo(1);
    assertThat(second.number()).isEqualTo(2);
  }

  /**
   * 생성 응답에 유형·담당자·부모가 채워져야 한다(#877). 예전엔 부분 응답(from)이라 저장은 됐는데 응답이 비어 MCP create_issue 호출자가 미반영으로
   * 오판했다.
   */
  @Test
  void create_responseIncludesTypeAssigneesAndParent() {
    projectService.addMember(ownerId, projectKey, new AddMemberRequest(otherUserId, "MEMBER"));
    var epicType = typeRepository.findByProjectAndName(projectId, "EPIC").orElseThrow();
    var bugType = typeRepository.findByProjectAndName(projectId, "BUG").orElseThrow();
    IssueResponse epic =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("epic", null, null, null, null, epicType.id(), null, null));

    IssueResponse bug =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest(
                "bug", null, null, null, List.of(otherUserId), bugType.id(), epic.number(), null));

    assertThat(bug.type().name()).isEqualTo("BUG");
    assertThat(bug.assignees()).extracting(a -> a.id()).containsExactly(otherUserId);
    assertThat(bug.parent().number()).isEqualTo(epic.number());
    assertThat(bug.parent().type().name()).isEqualTo("EPIC");
  }

  /** typeId 미지정이면 응답 유형은 TASK fallback 값이어야 한다(null 아님, #877). */
  @Test
  void create_withoutType_responseTypeIsTaskFallback() {
    IssueResponse issue =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("plain", null, null, null, null, null, null, null));

    assertThat(issue.type().name()).isEqualTo("TASK");
    assertThat(issue.assignees()).isEmpty();
    assertThat(issue.parent()).isNull();
  }

  /** 개인 프로젝트: AGENT 가 멤버가 아니면 담당자로 지정 불가. 멤버 등록 후에는 담당 가능 (#418 정책 통일). */
  @Test
  void create_personalRequiresAgentMembership() {
    Long owner = createUser("owner6");
    Long agent = createAgentUserWithMembership("bot6");
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "p6", null, "PERSONAL"));
    // 멤버 아닌 AGENT → 담당 불가
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner,
                    personal.key(),
                    new CreateIssueRequest(
                        "T", null, "MID", null, List.of(agent), null, null, null)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
    // AGENT 를 멤버로 추가해도 일반 AI 면 담당 불가(WP-2639)
    projectService.addMember(owner, personal.key(), new AddMemberRequest(agent, "MEMBER"));
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner,
                    personal.key(),
                    new CreateIssueRequest(
                        "T", null, "MID", null, List.of(agent), null, null, null)))
        .isInstanceOf(com.workplace.issue.exception.PersonalAssigneeNotAssistantException.class);
    // 주인의 개인 비서가 되면 담당 가능
    personalAssistantRepository.setAgentId(owner, agent);
    IssueResponse resp =
        issueService.create(
            owner,
            personal.key(),
            new CreateIssueRequest("T2", null, "MID", null, List.of(agent), null, null, null));
    IssueDetailResponse detail = issueService.get(owner, personal.key(), resp.number());
    assertThat(detail.summary().assignees()).anyMatch(a -> a.id().equals(agent));
  }

  /** AGENT 가 멤버로 등록된 개인 프로젝트 이슈 조회 — 멤버이므로 프로젝트 접근 가능 (#418 후속 검증). */
  @Test
  void get_byMemberAgent_allowed() {
    Long owner = createUser("owner368");
    Long agent = createAgentUserWithMembership("bot368");
    Long stranger = createUser("stranger368");
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "p368", null, "PERSONAL"));
    // AGENT 를 멤버로 추가하고 주인의 개인 비서로 둬 담당자 지정 가능하게 함(WP-2639 — 개인 작업의 담당 AI 는 개인 비서·공용 비서만)
    projectService.addMember(owner, personal.key(), new AddMemberRequest(agent, "MEMBER"));
    personalAssistantRepository.setAgentId(owner, agent);
    IssueResponse resp =
        issueService.create(
            owner,
            personal.key(),
            new CreateIssueRequest("이슈제목", "이슈본문", null, null, List.of(agent), null, null, null));
    // owner(멤버)는 정상 조회
    assertThat(issueService.get(owner, personal.key(), resp.number())).isNotNull();
    // agent(멤버 + 담당자) 조회 가능
    IssueDetailResponse agentView = issueService.get(agent, personal.key(), resp.number());
    assertThat(agentView.body()).isEqualTo("이슈본문");
    assertThat(agentView.summary().title()).isEqualTo("이슈제목");
    // 보안 경계: 멤버도 담당자도 아닌 비멤버는 여전히 거부
    assertThatThrownBy(() -> issueService.get(stranger, personal.key(), resp.number()))
        .isInstanceOf(ProjectNotFoundException.class);
  }

  /** 개인 프로젝트: 일반 HUMAN 은 담당자로 지정 불가 (멤버 추가 자체가 차단). */
  @Test
  void create_personalRejectsNonOwnerHuman() {
    Long owner = createUser("owner6b");
    Long stranger = createUser("stranger6b");
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "p6b", null, "PERSONAL"));
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner,
                    personal.key(),
                    new CreateIssueRequest(
                        "t", null, null, null, List.of(stranger), null, null, null)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
  }

  /** 개인 프로젝트: 비TASK typeId 를 넘겨도 TASK 로 강제된다 (#226 — 개인은 TASK 단일 유형). */
  @Test
  void create_personalForcesTaskTypeEvenWithNonTaskTypeId() {
    Long owner = createUser("owner226");
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "p226", null, "PERSONAL"));
    // 개인 프로젝트에도 시드되는 BUG 유형 id 를 의도적으로 넘긴다 — 무시되고 TASK 로 귀결되어야 한다.
    var bug = typeRepository.findByProjectAndName(personal.id(), "BUG").orElseThrow();
    IssueResponse resp =
        issueService.create(
            owner,
            personal.key(),
            new CreateIssueRequest("t", null, null, null, null, bug.id(), null, null));
    IssueDetailResponse detail = issueService.get(owner, personal.key(), resp.number());
    assertThat(detail.summary().type().name()).isEqualTo("TASK");
  }

  @Test
  void create_priorityDefaultsToMid() {
    IssueResponse resp =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("t", "b", null, null, null, null, null, null));

    String stored =
        dsl.select(ISSUE.PRIORITY)
            .from(ISSUE)
            .where(ISSUE.ID.eq(resp.id()))
            .fetchOne(ISSUE.PRIORITY);
    assertThat(stored).isEqualTo("MID");
  }

  /** WP-585: 수정으로 제목을 빈 문자열·공백만으로 바꾸면 거절하고 제목은 그대로 둔다. */
  @Test
  void update_blankTitle_rejected() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("원래 제목", "b", null, null, null, null, null, null));

    // WP-724: 점자 빈칸(U+2800)·결합 문자 CGJ(U+034F)·변형 선택자(U+FE0F)만 있는 제목도 빈 제목이다.
    for (String blank :
        List.of(
            "",
            "   ",
            "\u3000",
            "\u200B",
            "\u200B\u200B",
            "\u2800\u2800",
            "\u034F\u034F",
            "\uFE0F")) {
      assertThatThrownBy(
              () ->
                  issueService.update(
                      ownerId,
                      projectKey,
                      created.number(),
                      new UpdateIssueRequest(
                          blank, null, null, null, null, null, null, false, null, false, null, null,
                          null)))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("이슈 제목을 입력해 주세요");
    }
    assertThat(issueService.get(ownerId, projectKey, created.number()).summary().title())
        .isEqualTo("원래 제목");
  }

  /** WP-585: 생성·수정 모두 제목 앞뒤 공백을 다듬어 저장한다. */
  @Test
  void createAndUpdate_trimTitle() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("  만든 제목  ", "b", null, null, null, null, null, null));
    assertThat(created.title()).isEqualTo("만든 제목");

    issueService.update(
        ownerId, projectKey, created.number(), titleOnly("  고친 제목  ", created.version()));
    assertThat(issueService.get(ownerId, projectKey, created.number()).summary().title())
        .isEqualTo("고친 제목");
  }

  @Test
  void update_toDoneStatus_setsClosedAt() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("t", "b", null, null, null, null, null, null));
    // TODO → IN_PROGRESS
    issueService.update(
        ownerId,
        projectKey,
        created.number(),
        new UpdateIssueRequest(
            null,
            null,
            "IN_PROGRESS",
            null,
            null,
            null,
            null,
            false,
            null,
            false,
            null,
            null,
            null));
    // IN_PROGRESS → DONE
    issueService.update(
        ownerId,
        projectKey,
        created.number(),
        new UpdateIssueRequest(
            null, null, "DONE", null, null, null, null, false, null, false, null, null, null));

    var closedAt =
        dsl.select(ISSUE.CLOSED_AT)
            .from(ISSUE)
            .where(ISSUE.ID.eq(created.id()))
            .fetchOne(ISSUE.CLOSED_AT);
    assertThat(closedAt).isNotNull();
  }

  @Test
  void update_doneToTodoStatus_clearsClosedAt() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("t", "b", null, null, null, null, null, null));
    issueService.update(
        ownerId,
        projectKey,
        created.number(),
        new UpdateIssueRequest(
            null, null, "DONE", null, null, null, null, false, null, false, null, null, null));
    // DONE → TODO 재오픈
    issueService.update(
        ownerId,
        projectKey,
        created.number(),
        new UpdateIssueRequest(
            null, null, "TODO", null, null, null, null, false, null, false, null, null, null));

    var closedAt =
        dsl.select(ISSUE.CLOSED_AT)
            .from(ISSUE)
            .where(ISSUE.ID.eq(created.id()))
            .fetchOne(ISSUE.CLOSED_AT);
    assertThat(closedAt).isNull();
  }

  @Test
  void update_titleChange_createsHistoryRow() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("orig", "b", null, null, null, null, null, null));

    issueService.update(
        ownerId, projectKey, created.number(), titleOnly("renamed", created.version()));

    int historyCount =
        dsl.fetchCount(
            ISSUE_HISTORY,
            ISSUE_HISTORY
                .ISSUE_ID
                .eq(created.id())
                .and(ISSUE_HISTORY.EVENT_TYPE.eq("TITLE_CHANGED")));
    assertThat(historyCount).isEqualTo(1);
  }

  @Test
  void softDelete_byReporter_marksDeleted() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("t", "b", null, null, null, null, null, null));

    issueService.softDelete(ownerId, projectKey, created.number());

    assertThatThrownBy(() -> issueService.get(ownerId, projectKey, created.number()))
        .isInstanceOf(IssueNotFoundException.class);
  }

  @Test
  void softDelete_byNonReporterNonOwner_throwsAccessDenied() {
    // owner 가 이슈 생성, other 를 MEMBER 로 추가 → other 는 reporter 도 OWNER 도 아님
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("t", "b", null, null, null, null, null, null));
    projectService.addMember(ownerId, projectKey, new AddMemberRequest(otherUserId, "MEMBER"));

    assertThatThrownBy(() -> issueService.softDelete(otherUserId, projectKey, created.number()))
        .isInstanceOf(ProjectAccessDeniedException.class);
  }

  @Test
  void get_unknownNumber_throwsNotFound() {
    assertThatThrownBy(() -> issueService.get(ownerId, projectKey, 9999))
        .isInstanceOf(IssueNotFoundException.class);
  }

  @Test
  void get_returnsCommentsAndHistory() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("t", "b", null, null, null, null, null, null));
    // 히스토리 row 1개 추가될 변경 (title) — 제목 변경 PATCH 는 version 을 함께 싣는다(WP-2113).
    issueService.update(
        ownerId, projectKey, created.number(), titleOnly("renamed", created.version()));
    // 코멘트 1개 추가
    dsl.insertInto(ISSUE_COMMENT)
        .set(ISSUE_COMMENT.ISSUE_ID, created.id())
        .set(ISSUE_COMMENT.AUTHOR_ID, ownerId)
        .set(ISSUE_COMMENT.BODY, "first")
        .execute();

    IssueDetailResponse detail = issueService.get(ownerId, projectKey, created.number());

    assertThat(detail.comments()).hasSize(1);
    assertThat(detail.history()).hasSize(1);
    assertThat(detail.summary().title()).isEqualTo("renamed");
  }

  /**
   * EPIC 을 완료로 바꾸는데 미완료 자식(TASK 유형)이 남아있으면 400 상당 예외로 하드 차단(#710). 보드 카드는 SUBTASK 만 집계하지만 검증은 자식 유형
   * 전체(TASK 포함) 기준이어야 한다.
   */
  @Test
  void updateStatus_epicToDoneWithIncompleteTaskChild_throws() {
    var epicType = typeRepository.findByProjectAndName(projectId, "EPIC").orElseThrow();
    IssueResponse epic =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("epic", "b", null, null, null, epicType.id(), null, null));
    // 비-SUBTASK(TASK) 유형 자식 — parentNumber 로 EPIC 을 부모 지정 가능.
    issueService.create(
        ownerId,
        projectKey,
        new CreateIssueRequest("child task", "b", null, null, null, null, epic.number(), null));

    assertThatThrownBy(() -> issueService.updateStatus(ownerId, projectKey, epic.number(), "DONE"))
        .isInstanceOf(EpicHasIncompleteChildrenException.class)
        .hasMessageContaining(projectKey + "-" + (epic.number() + 1));

    String statusAfter =
        dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(epic.id())).fetchOne(ISSUE.STATUS);
    assertThat(statusAfter).isNotEqualTo("DONE");
  }

  /** 모든 자식 이슈가 완료되면 EPIC 완료 전이가 정상적으로 허용된다 (#710). */
  @Test
  void updateStatus_epicToDoneWithAllChildrenDone_succeeds() {
    var epicType = typeRepository.findByProjectAndName(projectId, "EPIC").orElseThrow();
    IssueResponse epic =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("epic", "b", null, null, null, epicType.id(), null, null));
    IssueResponse child =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("child task", "b", null, null, null, null, epic.number(), null));
    issueService.updateStatus(ownerId, projectKey, child.number(), "DONE");

    issueService.updateStatus(ownerId, projectKey, epic.number(), "DONE");

    String statusAfter =
        dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(epic.id())).fetchOne(ISSUE.STATUS);
    assertThat(statusAfter).isEqualTo("DONE");
  }

  // ---------------------------------------------------------------- #611 낙관적 동시성

  /**
   * 제목만 바꾸는 요청 — version 을 싣으면 #611 낙관 충돌 검사를, null 이면 같은 값 에코만 통과한다(제목이 실제로 바뀌면 WP-2113 에 따라 409).
   */
  private static UpdateIssueRequest titleOnly(String title, Integer version) {
    return new UpdateIssueRequest(
        title, null, null, null, null, null, null, null, null, null, version, null, null);
  }

  /** 본문만 바꾸는 요청 — version 없는 본문 변경이 거절되는지 확인할 때 쓴다(WP-2113). */
  private static UpdateIssueRequest bodyOnly(String body, Integer version) {
    return new UpdateIssueRequest(
        null, body, null, null, null, null, null, null, null, null, version, null, null);
  }

  private IssueResponse newIssue(String title) {
    return issueService.create(
        ownerId,
        projectKey,
        new CreateIssueRequest(title, null, null, null, null, null, null, null));
  }

  /** 읽은 version 을 그대로 보내면 성공하고 version 이 1 오른다. */
  @Test
  void update_matchingVersion_succeedsAndBumpsVersion() {
    IssueResponse created = newIssue("v");
    assertThat(created.version()).isEqualTo(1);

    IssueDetailResponse updated =
        issueService.update(ownerId, projectKey, created.number(), titleOnly("v2", 1));

    assertThat(updated.summary().title()).isEqualTo("v2");
    assertThat(updated.summary().version()).isEqualTo(2);
  }

  /** 읽은 뒤 다른 편집이 먼저 반영됐으면(옛 version) 덮어쓰지 않고 409 예외 — 앞선 변경이 보존된다. */
  @Test
  void update_staleVersion_throwsConflictAndKeepsEarlierEdit() {
    IssueResponse created = newIssue("v");
    issueService.update(ownerId, projectKey, created.number(), titleOnly("탭A", 1));

    assertThatThrownBy(
            () -> issueService.update(ownerId, projectKey, created.number(), titleOnly("탭B", 1)))
        .isInstanceOf(IssueConflictException.class)
        .hasMessageContaining(projectKey + "-" + created.number());
    assertThat(issueService.get(ownerId, projectKey, created.number()).summary().title())
        .isEqualTo("탭A");
  }

  /** WP-2113: version 없이 제목을 실제로 바꾸면 거절되고, 앞서 저장한 사람의 제목이 그대로 남는다. */
  @Test
  void update_versionlessTitleChange_throwsAndKeepsStoredValue() {
    IssueResponse created = newIssue("v");
    issueService.update(ownerId, projectKey, created.number(), titleOnly("남의 제목", 1));

    assertThatThrownBy(
            () ->
                issueService.update(
                    ownerId, projectKey, created.number(), titleOnly("덮어쓸 제목", null)))
        .isInstanceOf(IssueTextWriteRequiresVersionException.class)
        .hasMessageContaining(projectKey + "-" + created.number());
    assertThat(issueService.get(ownerId, projectKey, created.number()).summary().title())
        .isEqualTo("남의 제목");
  }

  /** WP-2113: version 없이 본문을 실제로 바꾸면 거절되고, 앞서 저장한 사람의 본문이 조용히 덮이지 않는다. */
  @Test
  void update_versionlessBodyChange_throwsAndKeepsStoredValue() {
    IssueResponse created = newIssue("v");
    issueService.update(ownerId, projectKey, created.number(), bodyOnly("남의 본문", 1));

    assertThatThrownBy(
            () ->
                issueService.update(
                    ownerId, projectKey, created.number(), bodyOnly("덮어쓸 본문", null)))
        .isInstanceOf(IssueTextWriteRequiresVersionException.class)
        .hasMessageContaining(projectKey + "-" + created.number());
    assertThat(issueService.get(ownerId, projectKey, created.number()).body()).isEqualTo("남의 본문");
  }

  /** WP-2113: version 없이 값이 그대로인 글 필드 요청(에코)은 통과한다 — 아무것도 지우지 못하기 때문이다. */
  @Test
  void update_versionlessSameValue_passes() {
    IssueResponse created = newIssue("같은 제목");
    IssueDetailResponse echoed =
        issueService.update(ownerId, projectKey, created.number(), titleOnly("같은 제목", null));

    assertThat(echoed.summary().title()).isEqualTo("같은 제목");
    // 409 없이 정상 통과 — 바뀐 값이 없으므로 version 은 그대로다(WP-3332).
    assertThat(echoed.summary().version()).isEqualTo(1);
  }

  /** WP-2113: 단일 값 필드는 version 없이도 그대로 반영된다(보드 드래그·일괄 변경). */
  @Test
  void update_statusOnlyWithoutVersion_stillPasses() {
    IssueResponse created = newIssue("s");

    IssueDetailResponse updated =
        issueService.update(
            ownerId,
            projectKey,
            created.number(),
            UpdateIssueRequest.statusOnly("IN_PROGRESS", null, null));

    assertThat(updated.summary().status()).isEqualTo("IN_PROGRESS");
  }

  /** WP-2113: version 을 싣고 바꾸면 기존대로 반영되고 version 이 1 오른다. */
  @Test
  void versionedTitleWrite_stillPasses() {
    IssueResponse created = newIssue("v");

    IssueDetailResponse updated =
        issueService.update(ownerId, projectKey, created.number(), titleOnly("새 제목", 1));

    assertThat(updated.summary().title()).isEqualTo("새 제목");
    assertThat(updated.summary().version()).isEqualTo(2);
  }

  /** 상태·우선순위만 싣거나 비우는 요청 — version 없는 단일 값 필드 저장(보드 드래그·AI 도구)을 흉내 낸다. */
  private static UpdateIssueRequest singleValues(String status, String priority, boolean clear) {
    return new UpdateIssueRequest(
        null, null, status, priority, null, clear, null, clear, null, clear, null, null, null);
  }

  /** WP-3332: 저장된 것과 같은 제목(앞뒤 공백만 다름)·본문을 다시 보내면 version·수정일이 그대로다. */
  @Test
  void update_unchangedText_keepsVersionAndUpdatedAt() {
    IssueResponse created =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("같은 제목", "같은 본문", null, null, null, null, null, null));
    var rewound = IssueSeeds.rewindUpdatedAt(dsl, created.id());

    issueService.update(ownerId, projectKey, created.number(), titleOnly("  같은 제목  ", null));
    issueService.update(ownerId, projectKey, created.number(), bodyOnly("같은 본문", 1));

    assertThat(IssueSeeds.version(dsl, created.id())).isEqualTo(1);
    assertThat(IssueSeeds.updatedAt(dsl, created.id())).isEqualTo(rewound);
  }

  /** WP-3332: 지금과 같은 상태·우선순위, 이미 빈 날짜·마일스톤의 clear 는 무변경이다. */
  @Test
  void update_unchangedSingleValues_keepsVersionAndUpdatedAt() {
    IssueResponse created = newIssue("s");
    var current = issueRepository.findById(created.id()).orElseThrow();
    var rewound = IssueSeeds.rewindUpdatedAt(dsl, created.id());

    issueService.update(
        ownerId,
        projectKey,
        created.number(),
        singleValues(current.status(), current.priority(), true));

    assertThat(IssueSeeds.version(dsl, created.id())).isEqualTo(1);
    assertThat(IssueSeeds.updatedAt(dsl, created.id())).isEqualTo(rewound);
  }

  /** WP-3332: 닫힌 이슈에 같은 상태를 다시 보내도 version·수정일·종료 시각이 그대로다. */
  @Test
  void update_sameClosedStatus_keepsClosedAtAndVersion() {
    IssueResponse created = newIssue("c");
    issueService.update(ownerId, projectKey, created.number(), singleValues("DONE", null, false));
    var closedAt = issueRepository.findById(created.id()).orElseThrow().closedAt();
    var version = IssueSeeds.version(dsl, created.id());
    var rewound = IssueSeeds.rewindUpdatedAt(dsl, created.id());

    issueService.update(ownerId, projectKey, created.number(), singleValues("DONE", null, false));

    assertThat(closedAt).isNotNull();
    assertThat(IssueSeeds.version(dsl, created.id())).isEqualTo(version);
    assertThat(IssueSeeds.updatedAt(dsl, created.id())).isEqualTo(rewound);
    assertThat(issueRepository.findById(created.id()).orElseThrow().closedAt()).isEqualTo(closedAt);
  }

  /** WP-3332: 실제로 바뀐 저장은 전처럼 version 이 1 오르고 수정일이 갱신된다. */
  @Test
  void update_changedValue_stillBumpsVersionAndUpdatedAt() {
    IssueResponse created = newIssue("p");
    var rewound = IssueSeeds.rewindUpdatedAt(dsl, created.id());

    issueService.update(ownerId, projectKey, created.number(), singleValues(null, "HIGH", false));

    assertThat(IssueSeeds.version(dsl, created.id())).isEqualTo(2);
    assertThat(IssueSeeds.updatedAt(dsl, created.id())).isAfter(rewound);
  }

  /** 유형·부모 변경은 PATCH 가 덮어쓰는 필드가 아니라 version 을 올리지 않는다 — 제목·본문 편집 중 유형을 바꿔도 거짓 409 가 나지 않게. */
  @Test
  void setTypeAndParent_doNotBumpVersion() {
    var epicType = typeRepository.findByProjectAndName(projectId, "EPIC").orElseThrow();
    IssueResponse epic = newIssue("에픽");
    IssueResponse task = newIssue("작업");

    assertThat(
            issueService
                .setType(ownerId, projectKey, epic.number(), epicType.id())
                .summary()
                .version())
        .isEqualTo(1);
    assertThat(
            issueService
                .setParent(ownerId, projectKey, task.number(), epic.number())
                .summary()
                .version())
        .isEqualTo(1);
  }

  /** 메일 출처 기록 같은 부가 쓰기는 version 을 올리지 않는다 — 올리면 편집 중인 탭이 이유 없이 충돌한다. */
  @Test
  void updateSource_doesNotBumpVersion() {
    IssueResponse created = newIssue("v");
    issueRepository.updateSource(created.id(), "MAIL", 999L);
    assertThat(issueRepository.findById(created.id()).orElseThrow().version()).isEqualTo(1);
  }

  // ── WP-689 완료 에픽에 미완료 하위 막기 ──

  /** 하위가 모두 끝난 에픽을 완료(DONE)로 만든다 — 아래 WP-689 테스트의 공통 준비. 반환값은 [에픽, 끝난 하위]. */
  private IssueResponse[] doneEpicWithDoneChild() {
    var epicType = typeRepository.findByProjectAndName(projectId, "EPIC").orElseThrow();
    IssueResponse epic =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("epic", "b", null, null, null, epicType.id(), null, null));
    IssueResponse child =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("child", "b", null, null, null, null, epic.number(), null));
    issueService.updateStatus(ownerId, projectKey, child.number(), "DONE");
    issueService.updateStatus(ownerId, projectKey, epic.number(), "DONE");
    return new IssueResponse[] {epic, child};
  }

  private String statusOf(Long issueId) {
    return dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(issueId)).fetchOne(ISSUE.STATUS);
  }

  /** 완료 에픽 아래에 미완료 하위를 새로 만들 수 없다 — 400 상당(InvalidParentException), 이슈도 생기지 않는다. */
  @Test
  void create_openChildUnderDoneEpic_rejected() {
    IssueResponse epic = doneEpicWithDoneChild()[0];
    int countBefore = dsl.fetchCount(ISSUE, ISSUE.PROJECT_ID.eq(projectId));

    assertThatThrownBy(
            () ->
                issueService.create(
                    ownerId,
                    projectKey,
                    new CreateIssueRequest(
                        "late child", "b", null, null, null, null, epic.number(), null)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessageContaining("완료된 에픽에는 미완료 하위 이슈를 넣을 수 없습니다");
    assertThat(dsl.fetchCount(ISSUE, ISSUE.PROJECT_ID.eq(projectId))).isEqualTo(countBefore);
  }

  /** 이미 끝난(DONE) 상태로 만드는 하위는 완료 에픽에도 넣을 수 있다 — 불일치를 만들지 않으므로. */
  @Test
  void create_doneChildUnderDoneEpic_allowed() {
    IssueResponse epic = doneEpicWithDoneChild()[0];
    IssueResponse child =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest(
                "done child",
                "b",
                null,
                null,
                null,
                null,
                epic.number(),
                null,
                null,
                null,
                null,
                null,
                null,
                "DONE",
                null));
    assertThat(child.status()).isEqualTo("DONE");
    assertThat(statusOf(epic.id())).isEqualTo("DONE");
  }

  /** 미완료 이슈를 완료 에픽 아래로 옮길 수 없다 — 부모가 바뀌지 않는다. */
  @Test
  void setParent_openIssueToDoneEpic_rejected() {
    IssueResponse epic = doneEpicWithDoneChild()[0];
    IssueResponse task = newIssue("떠도는 작업");

    assertThatThrownBy(
            () -> issueService.setParent(ownerId, projectKey, task.number(), epic.number()))
        .isInstanceOf(InvalidParentException.class)
        .hasMessageContaining("에픽을 먼저 다시 열어 주세요");
    assertThat(issueRepository.findById(task.id()).orElseThrow().parentIssueId()).isNull();
  }

  /** 취소(CANCELED) 에픽은 막지 않는다 — 결정 범위는 완료(DONE) 에픽뿐. */
  @Test
  void setParent_openIssueToCanceledEpic_allowed() {
    var epicType = typeRepository.findByProjectAndName(projectId, "EPIC").orElseThrow();
    IssueResponse epic =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("epic", "b", null, null, null, epicType.id(), null, null));
    issueService.updateStatus(ownerId, projectKey, epic.number(), "CANCELED");
    IssueResponse task = newIssue("작업");

    issueService.setParent(ownerId, projectKey, task.number(), epic.number());
    assertThat(issueRepository.findById(task.id()).orElseThrow().parentIssueId())
        .isEqualTo(epic.id());
  }

  /** 완료 에픽의 하위를 다시 열면 에픽도 진행 중으로 돌아가고, 에픽 이력에 상태 변경이 남는다. */
  @Test
  void reopenChildOfDoneEpic_reopensEpic() {
    IssueResponse[] pair = doneEpicWithDoneChild();
    IssueResponse epic = pair[0];
    IssueResponse child = pair[1];

    issueService.updateStatus(ownerId, projectKey, child.number(), "TODO");

    assertThat(statusOf(child.id())).isEqualTo("TODO");
    assertThat(statusOf(epic.id())).isEqualTo("IN_PROGRESS");
    assertThat(issueRepository.findById(epic.id()).orElseThrow().closedAt()).isNull();
    // 이력은 그 시점의 상태 이름으로 남는다(WP-807).
    var epicHistory = issueService.get(ownerId, projectKey, epic.number()).history();
    assertThat(epicHistory)
        .anySatisfy(
            h -> {
              assertThat(h.fromValue()).isEqualTo("완료");
              assertThat(h.toValue()).isEqualTo("진행 중");
            });
  }

  /** 취소 에픽의 하위를 다시 열어도 에픽은 그대로 — 자동 재오픈은 완료(DONE) 에픽만. */
  @Test
  void reopenChildOfCanceledEpic_keepsEpic() {
    var epicType = typeRepository.findByProjectAndName(projectId, "EPIC").orElseThrow();
    IssueResponse epic =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("epic", "b", null, null, null, epicType.id(), null, null));
    IssueResponse child =
        issueService.create(
            ownerId,
            projectKey,
            new CreateIssueRequest("child", "b", null, null, null, null, epic.number(), null));
    issueService.updateStatus(ownerId, projectKey, child.number(), "DONE");
    issueService.updateStatus(ownerId, projectKey, epic.number(), "CANCELED");

    issueService.updateStatus(ownerId, projectKey, child.number(), "IN_PROGRESS");
    assertThat(statusOf(epic.id())).isEqualTo("CANCELED");
  }
}
