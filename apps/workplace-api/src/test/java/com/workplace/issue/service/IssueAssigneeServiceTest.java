package com.workplace.issue.service;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.exception.InactiveAssigneeException;
import com.workplace.issue.exception.InvalidAssigneeForProjectException;
import com.workplace.issue.exception.PersonalAssigneeNotAssistantException;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.repository.UserRepository;
import com.workplace.watcher.repository.IssueWatcherRepository;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/** IssueAssigneeService 통합 테스트 — 집합 교체, 멤버십 가드, history, watcher 자동 등록. */
@Transactional
class IssueAssigneeServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired IssueAssigneeService service;
  @Autowired IssueAssigneeRepository repo;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueHistoryRepository historyRepository;
  @Autowired IssueWatcherRepository watcherRepository;
  @Autowired ProjectService projectService;
  @Autowired UserRepository userRepository;
  @Autowired IssueService issueService;
  @Autowired ProjectMemberRepository memberRepository;
  @Autowired ObjectMapper objectMapper;
  @Autowired PersonalAssistantRepository personalAssistantRepository;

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

  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  private ProjectResponse newProject(Long ownerId, String prefix) {
    return projectService.create(
        ownerId, new CreateProjectRequest(uniqueKey(prefix), "P-" + prefix, "x"));
  }

  @Test
  void empty_to_two_users_assigns_and_records_history_and_enrolls_watchers() {
    Long owner = createUser("a");
    Long u1 = createUser("a1");
    Long u2 = createUser("a2");
    ProjectResponse p = newProject(owner, "AS1");
    projectService.addMember(owner, p.key(), new AddMemberRequest(u1, "MEMBER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(u2, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);

    var result = service.replace(owner, p.key(), 1, List.of(u1, u2));

    assertThat(result).hasSize(2);
    assertThat(historyRepository.findByIssue(issue.id()))
        .anyMatch(h -> "ASSIGNEES_CHANGED".equals(h.eventType()));
    assertThat(watcherRepository.findUserIdsByIssue(issue.id())).contains(u1, u2);
  }

  @Test
  void swap_user1_to_user2() {
    Long owner = createUser("b");
    Long u1 = createUser("b1");
    Long u2 = createUser("b2");
    ProjectResponse p = newProject(owner, "AS2");
    projectService.addMember(owner, p.key(), new AddMemberRequest(u1, "MEMBER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(u2, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(u1));

    service.replace(owner, p.key(), 1, List.of(u2));

    assertThat(repo.findUserIdsByIssue(issue.id())).containsExactly(u2);
  }

  @Test
  void non_member_user_throws_400() {
    Long owner = createUser("c");
    Long stranger = createUser("c-strange");
    ProjectResponse p = newProject(owner, "AS3");
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);

    assertThatThrownBy(() -> service.replace(owner, p.key(), 1, List.of(stranger)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
  }

  @Test
  void non_member_caller_throws_403() {
    Long owner = createUser("d");
    Long stranger = createUser("d-strange");
    ProjectResponse p = newProject(owner, "AS4");
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);

    assertThatThrownBy(() -> service.replace(stranger, p.key(), 1, List.of()))
        .isInstanceOf(ProjectNotFoundException.class);
  }

  @Test
  void same_set_does_not_record_history() {
    Long owner = createUser("e");
    Long u1 = createUser("e1");
    ProjectResponse p = newProject(owner, "AS5");
    projectService.addMember(owner, p.key(), new AddMemberRequest(u1, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(u1));
    long before =
        historyRepository.findByIssue(issue.id()).stream()
            .filter(h -> "ASSIGNEES_CHANGED".equals(h.eventType()))
            .count();

    service.replace(owner, p.key(), 1, List.of(u1));

    long after =
        historyRepository.findByIssue(issue.id()).stream()
            .filter(h -> "ASSIGNEES_CHANGED".equals(h.eventType()))
            .count();
    assertThat(after).isEqualTo(before);
  }

  @Test
  void empty_array_removes_all() {
    Long owner = createUser("f");
    Long u1 = createUser("f1");
    Long u2 = createUser("f2");
    ProjectResponse p = newProject(owner, "AS6");
    projectService.addMember(owner, p.key(), new AddMemberRequest(u1, "MEMBER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(u2, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(u1, u2));

    var result = service.replace(owner, p.key(), 1, List.of());

    assertThat(result).isEmpty();
    assertThat(repo.findUserIdsByIssue(issue.id())).isEmpty();
  }

  @Test
  void agent_unassigning_only_self_succeeds() {
    Long owner = createUser("ag-owner");
    Long agent = createAgentUserWithMembership("ag-self");
    ProjectResponse p = newProject(owner, "AGSE");
    projectService.addMember(owner, p.key(), new AddMemberRequest(agent, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(agent));

    var result = service.replace(agent, p.key(), 1, List.of());

    assertThat(result).isEmpty();
  }

  @Test
  void agent_can_unassign_someone_else() {
    Long owner = createUser("ag2-owner");
    Long other = createUser("ag2-other");
    Long agent = createAgentUserWithMembership("ag2-self");
    ProjectResponse p = newProject(owner, "AGOT");
    projectService.addMember(owner, p.key(), new AddMemberRequest(other, "MEMBER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(agent, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(other, agent));

    // WP-453: AI 도 사람처럼 다른 담당자를 뺄 수 있다(이유는 work-loop 규칙이 댓글로 남긴다).
    var result = service.replace(agent, p.key(), 1, List.of(agent));

    assertThat(result).extracting(u -> u.id()).containsExactly(agent);
  }

  @Test
  void agent_can_add_another_member() {
    Long owner = createUser("ag3-owner");
    Long other = createUser("ag3-other");
    Long agent = createAgentUserWithMembership("ag3-self");
    Long otherAgent = createAgentUserWithMembership("ag3-agent");
    ProjectResponse p = newProject(owner, "AGAD");
    projectService.addMember(owner, p.key(), new AddMemberRequest(other, "MEMBER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(agent, "MEMBER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(otherAgent, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(agent));

    // WP-453: AI 가 다른 사람·AI 를 담당자로 넣어 일을 맡길 수 있다.
    var result = service.replace(agent, p.key(), 1, List.of(agent, other, otherAgent));

    assertThat(result).extracting(u -> u.id()).containsExactlyInAnyOrder(agent, other, otherAgent);
  }

  @Test
  void agent_solo_removing_self_succeeds() {
    Long owner = createUser("ag4-owner");
    Long agent = createAgentUserWithMembership("ag4-self");
    ProjectResponse p = newProject(owner, "AGSO");
    projectService.addMember(owner, p.key(), new AddMemberRequest(agent, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(agent));

    var result = service.replace(agent, p.key(), 1, List.of());

    assertThat(result).isEmpty();
  }

  /**
   * 개인 프로젝트: 멤버만 담당자로 지정 가능 — 비멤버 AGENT·HUMAN 모두 거부 (#418 정책 통일). 멤버가 된 AI 도 주인의 개인 비서·공용 비서여야 담당이
   * 된다 — 일반 AI 는 거부, 주인의 개인 비서로 연결하면 통과(WP-2639).
   */
  @Test
  void replace_personalMemberOnlyPolicy() {
    Long owner = createUser("owner5");
    Long agent = createAgentUserWithMembership("bot5");
    Long stranger = createUser("stranger5");
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "p", null, "PERSONAL"));
    IssueResponse issue =
        issueService.create(
            owner,
            personal.key(),
            new CreateIssueRequest("t", null, null, null, null, null, null, null));
    // 비멤버 AGENT → 거부
    assertThatThrownBy(() -> service.replace(owner, personal.key(), issue.number(), List.of(agent)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
    // 비멤버 HUMAN → 거부
    assertThatThrownBy(
            () -> service.replace(owner, personal.key(), issue.number(), List.of(stranger)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
    // AGENT 멤버 등록 후에도 일반 AI 면 거부(WP-2639)
    projectService.addMember(owner, personal.key(), new AddMemberRequest(agent, "MEMBER"));
    assertThatThrownBy(() -> service.replace(owner, personal.key(), issue.number(), List.of(agent)))
        .isInstanceOf(PersonalAssigneeNotAssistantException.class);
    // 주인의 개인 비서가 되면 → 담당 가능
    personalAssistantRepository.setAgentId(owner, agent);
    assertThatCode(() -> service.replace(owner, personal.key(), issue.number(), List.of(agent)))
        .doesNotThrowAnyException();
  }

  /** 비활성화(is_active=false)된 사용자는 신규 담당자로 지정할 수 없다 (#624). */
  @Test
  void inactive_user_cannot_be_newly_assigned() {
    Long owner = createUser("inact-owner");
    Long member = createUser("inact-member");
    ProjectResponse p = newProject(owner, "INA1");
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    dsl.update(USER).set(USER.IS_ACTIVE, false).where(USER.ID.eq(member)).execute();

    // WP-487 — 멤버인데 「프로젝트 멤버만…」으로 거부하면 원인을 알 수 없다. 비활성 전용 메시지로 알린다.
    assertThatThrownBy(() -> service.replace(owner, p.key(), 1, List.of(member)))
        .isInstanceOf(InactiveAssigneeException.class)
        .hasMessage("비활성화된 구성원은 담당자로 지정할 수 없습니다");
  }

  /**
   * WP-417: 이 워크스페이스에서 정지(멤버십 SUSPENDED)된 구성원은 전역 계정이 활성이어도 신규 담당자로 지정할 수 없다 — 관리자의 「활성 상태」 끄기는 이제
   * 멤버십만 바꾼다.
   */
  @Test
  void workspace_suspended_member_cannot_be_newly_assigned() {
    Long owner = createUser("susp-owner");
    Long member = createUser("susp-member");
    ProjectResponse p = newProject(owner, "SUS1");
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    TestFixtures.suspendMember(dsl, member, 1L);

    assertThatThrownBy(() -> service.replace(owner, p.key(), 1, List.of(member)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
    // 프로젝트 멤버 목록의 active 도 이 워크스페이스 기준(정지 → false), 다른 멤버는 그대로 true.
    var members = memberRepository.findAllByProject(p.id());
    assertThat(members)
        .filteredOn(m -> m.userId().equals(member))
        .singleElement()
        .satisfies(m -> assertThat(m.active()).isFalse());
    assertThat(members)
        .filteredOn(m -> m.userId().equals(owner))
        .singleElement()
        .satisfies(m -> assertThat(m.active()).isTrue());
  }

  /** WP-417: 이슈를 만들 때도 이 워크스페이스에서 정지된 구성원은 담당자로 지정할 수 없다(교체 경로와 같은 규칙). */
  @Test
  void workspace_suspended_member_cannot_be_assigned_on_create() {
    Long owner = createUser("susp-c-owner");
    Long member = createUser("susp-c-member");
    ProjectResponse p = newProject(owner, "SUSC");
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));
    TestFixtures.suspendMember(dsl, member, 1L);

    assertThatThrownBy(
            () ->
                issueService.create(
                    owner,
                    p.key(),
                    new CreateIssueRequest(
                        "t", null, null, null, List.of(member), null, null, null)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
  }

  /** 프로젝트 직접 역할을 보기 전용으로 바꾼다(WP-3065) — 이미 담당인 사람이 나중에 보기 전용이 된 상황을 만들 때도 쓴다. */
  private void makeViewer(ProjectResponse p, Long userId) {
    projectService.updateMemberRole(
        dsl.select(com.workplace.jooq.Tables.PROJECT.OWNER_ID)
            .from(com.workplace.jooq.Tables.PROJECT)
            .where(com.workplace.jooq.Tables.PROJECT.ID.eq(p.id()))
            .fetchOne(0, Long.class),
        p.key(),
        userId,
        new com.workplace.project.dto.UpdateMemberRoleRequest("VIEWER"));
  }

  /** WP-3065: 보기 전용 멤버는 이슈를 만들 때 담당자로 지정할 수 없다 — 비구성원과 같은 400 계열. */
  @Test
  void viewer_cannot_be_assigned_on_create() {
    Long owner = createUser("vw-c-owner");
    Long viewer = createUser("vw-c-viewer");
    ProjectResponse p = newProject(owner, "VWC1");
    projectService.addMember(owner, p.key(), new AddMemberRequest(viewer, "VIEWER"));

    assertThatThrownBy(
            () ->
                issueService.create(
                    owner,
                    p.key(),
                    new CreateIssueRequest(
                        "t", null, null, null, List.of(viewer), null, null, null)))
        .isInstanceOf(InvalidAssigneeForProjectException.class)
        .hasMessageContaining("보기 전용");
  }

  /** WP-3065: 담당자 교체·증분 변경으로 보기 전용 멤버를 새로 넣는 것은 막고, 이미 담당인 보기 전용 멤버는 그대로 둔다. */
  @Test
  void viewer_cannot_be_added_but_existing_viewer_assignee_is_kept() {
    Long owner = createUser("vw-r-owner");
    Long viewer = createUser("vw-r-viewer");
    Long member = createUser("vw-r-member");
    ProjectResponse p = newProject(owner, "VWR1");
    projectService.addMember(owner, p.key(), new AddMemberRequest(viewer, "VIEWER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);

    assertThatThrownBy(() -> service.replace(owner, p.key(), 1, List.of(viewer)))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
    assertThatThrownBy(() -> service.patch(owner, p.key(), 1, List.of(viewer), List.of()))
        .isInstanceOf(InvalidAssigneeForProjectException.class);
    assertThat(
            repo.findUserIdsByIssue(issueRepository.findByProjectAndNumber(p.id(), 1).get().id()))
        .isEmpty();

    // 담당이던 사람이 나중에 보기 전용이 됐다 — 그대로 두는 변경(다른 사람 추가)은 막지 않는다.
    service.replace(owner, p.key(), 1, List.of(member));
    makeViewer(p, member);
    assertThatCode(() -> service.replace(owner, p.key(), 1, List.of(member)))
        .doesNotThrowAnyException();
  }

  /**
   * WP-1080: 담당 중이던 구성원이 이 워크스페이스에서 정지되면 담당자 요약의 active 가 false 다(상세·목록 경로 모두) — 화면이 담당자 칸·작업 목록에서
   * 「비활성」으로 구분한다. 다른 담당자는 true, 활성 여부를 모르는 다른 응답의 요약은 JSON 에 active 를 싣지 않는다.
   */
  @Test
  void suspended_assignee_is_reported_inactive() throws Exception {
    Long owner = createUser("act-owner");
    Long member = createUser("act-member");
    ProjectResponse p = newProject(owner, "ACTV");
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));
    Long issueId =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner).id();
    service.replace(owner, p.key(), 1, List.of(owner, member));
    TestFixtures.suspendMember(dsl, member, 1L);

    for (List<UserSummary> assignees :
        List.of(repo.findByIssue(issueId), repo.findByIssueIds(List.of(issueId)).get(issueId))) {
      assertThat(assignees)
          .extracting(UserSummary::id, UserSummary::active)
          .containsExactlyInAnyOrder(tuple(owner, true), tuple(member, false));
    }
    assertThat(objectMapper.writeValueAsString(new UserSummary(owner, "u", "n", "HUMAN")))
        .doesNotContain("active");
  }

  /**
   * 이미 담당 중이던 사용자가 비활성화되어도, 그 상태를 그대로 유지하는(재지정 아닌) replace 는 막지 않는다 — 범위 밖(#624 명시)인 자동 해제와는 별개로,
   * 활성 검증은 신규 추가(toAdd)에만 적용된다.
   */
  @Test
  void inactive_user_already_assigned_kept_when_reasserting_same_set() {
    Long owner = createUser("inact2-owner");
    Long member = createUser("inact2-member");
    ProjectResponse p = newProject(owner, "INA2");
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(member));
    dsl.update(USER).set(USER.IS_ACTIVE, false).where(USER.ID.eq(member)).execute();

    // 동일 집합 재지정(diff 없음, toAdd 비어있음) — 활성 검증 대상 아님
    assertThatCode(() -> service.replace(owner, p.key(), 1, List.of(member)))
        .doesNotThrowAnyException();
  }

  @Test
  void human_assignee_changes_unaffected_by_agent_branch() {
    Long owner = createUser("ag5-owner");
    Long other = createUser("ag5-other");
    ProjectResponse p = newProject(owner, "AGHU");
    projectService.addMember(owner, p.key(), new AddMemberRequest(other, "MEMBER"));
    IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);

    var result = service.replace(owner, p.key(), 1, List.of(other));

    assertThat(result).hasSize(1);
    assertThat(result.get(0).id()).isEqualTo(other);
  }

  @Test
  void replace_assignees_bumps_updated_at_but_not_version() {
    Long owner = createUser("t1");
    Long u1 = createUser("t11");
    ProjectResponse p = newProject(owner, "AST1");
    projectService.addMember(owner, p.key(), new AddMemberRequest(u1, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    OffsetDateTime before = IssueSeeds.rewindUpdatedAt(dsl, issue.id());
    Integer versionBefore = IssueSeeds.version(dsl, issue.id());

    service.replace(owner, p.key(), 1, List.of(u1));

    assertThat(IssueSeeds.updatedAt(dsl, issue.id())).isAfter(before);
    assertThat(IssueSeeds.version(dsl, issue.id())).isEqualTo(versionBefore);
  }

  @Test
  void remove_only_assignees_bumps_updated_at() {
    Long owner = createUser("t2");
    Long u1 = createUser("t21");
    ProjectResponse p = newProject(owner, "AST2");
    projectService.addMember(owner, p.key(), new AddMemberRequest(u1, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(u1));
    OffsetDateTime before = IssueSeeds.rewindUpdatedAt(dsl, issue.id());

    service.replace(owner, p.key(), 1, List.of());

    assertThat(IssueSeeds.updatedAt(dsl, issue.id())).isAfter(before);
  }

  @Test
  void noop_assignee_replace_keeps_updated_at() {
    Long owner = createUser("t3");
    Long u1 = createUser("t31");
    ProjectResponse p = newProject(owner, "AST3");
    projectService.addMember(owner, p.key(), new AddMemberRequest(u1, "MEMBER"));
    IssueRow issue =
        IssueSeeds.insert(issueRepository, baseDsl, p.id(), 1, "t", null, "MID", null, owner);
    service.replace(owner, p.key(), 1, List.of(u1));
    OffsetDateTime before = IssueSeeds.rewindUpdatedAt(dsl, issue.id());

    service.replace(owner, p.key(), 1, List.of(u1));

    assertThat(IssueSeeds.updatedAt(dsl, issue.id())).isEqualTo(before);
  }
}
