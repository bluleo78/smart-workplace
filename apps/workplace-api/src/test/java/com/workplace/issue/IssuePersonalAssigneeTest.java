package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.WorkspaceAssistantRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.MemberResponse;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 개인 작업의 AI 담당 제한 통합 테스트(WP-2639) — 개인 프로젝트 이슈의 담당 AI 는 그 주인의 개인 비서·공용 비서만 둘 수 있다.
 *
 * <ul>
 *   <li>허용: 주인의 개인 비서, 공용 비서. 금지: 일반 AI 구성원, 남의 개인 비서 — 400.
 *   <li>새로 넣는 담당만 검사한다 — 이미 담당인 허용 밖 AI 는 담당 교체·다른 필드 수정에서 그대로 남는다.
 *   <li>팀 프로젝트는 이 규칙이 닿지 않는다. 멤버 목록의 assignable 표시도 같은 판정이다.
 * </ul>
 *
 * <p>@Transactional: MockMvc 요청이 테스트 트랜잭션에 합류해 시드를 보고 끝나면 롤백된다. 거절 400 은 실제 HTTP 매핑(가드 예외 → 400)까지
 * 보려고 MockMvc 로, 성공·표시 판정은 서비스 직접 호출로 확인한다.
 */
@Transactional
class IssuePersonalAssigneeTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired IssueAssigneeRepository assigneeRepository;
  @Autowired WorkspaceAssistantRepository workspaceAssistantRepository;
  @Autowired com.workplace.project.service.PersonalAssigneeGuard personalAssigneeGuard;
  @Autowired com.workplace.project.repository.ProjectRepository projectRepository;

  private long ownerId; // 개인 프로젝트 주인
  private long otherId; // 다른 사람
  private long ownersAssistant; // 주인의 개인 비서
  private long othersAssistant; // 남의 개인 비서
  private long sharedAssistant; // 공용 비서
  private long generalAgent; // 일반 AI 구성원(AI 개발자 같은)
  private ProjectResponse personal; // 주인의 개인 프로젝트
  private ProjectResponse team; // 주인의 팀 프로젝트

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = human();
    otherId = human();
    ownersAssistant = withMembership(TestFixtures.createPersonalAssistant(dsl, ownerId));
    othersAssistant = withMembership(TestFixtures.createPersonalAssistant(dsl, otherId));
    sharedAssistant = createAgentUserWithMembership("shared-assistant");
    generalAgent = createAgentUserWithMembership("ai-dev");
    // 공용 비서 지정 — 테넌트당 1행이라 기존 지정이 있으면 이 테스트 안에서만 바뀐다(롤백).
    workspaceAssistantRepository.upsert(sharedAssistant, ownerId);

    personal =
        projectService.create(ownerId, new CreateProjectRequest(null, "개인", null, "PERSONAL"));
    team =
        projectService.create(
            ownerId, new CreateProjectRequest(uniqueProjectKey("PT"), "팀", null, "TEAM"));
    // 개인 프로젝트에는 AI 만 멤버로 들어갈 수 있다 — 담당 후보가 되려면 멤버여야 한다(AssigneePolicy).
    for (long agent : List.of(ownersAssistant, othersAssistant, sharedAssistant, generalAgent)) {
      projectService.addMember(ownerId, personal.key(), new AddMemberRequest(agent, "MEMBER"));
      projectService.addMember(ownerId, team.key(), new AddMemberRequest(agent, "MEMBER"));
    }
  }

  /** 주인의 개인 비서를 담당으로 이슈를 만들면 성공하고 담당에 들어간다. */
  @Test
  void personalProject_ownersPersonalAssistant_allowed() {
    IssueResponse created = createIssue(personal.key(), ownersAssistant);

    assertThat(assigneeRepository.findUserIdsByIssue(created.id()))
        .containsExactly(ownersAssistant);
  }

  /** 공용 비서도 개인 작업의 담당이 될 수 있다(개인 비서가 없는 사용자를 위해). */
  @Test
  void personalProject_sharedAssistant_allowed() {
    IssueResponse created = createIssue(personal.key(), sharedAssistant);

    assertThat(assigneeRepository.findUserIdsByIssue(created.id()))
        .containsExactly(sharedAssistant);
  }

  /** 일반 AI 를 담당으로 한 이슈 만들기는 400 이고 이슈가 생기지 않는다. */
  @Test
  void personalProject_generalAgent_createRejected() throws Exception {
    int before = issueCount(personal.id());

    call(
            post("/api/v1/projects/" + personal.key() + "/issues")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    om.writeValueAsString(
                        Map.of("title", "AI 개발자에게", "assigneeIds", List.of(generalAgent)))),
            ownerId)
        .andExpect(status().isBadRequest());

    assertThat(issueCount(personal.id())).isEqualTo(before);
  }

  /** 기존 개인 이슈에 일반 AI 를 담당으로 넣는 교체는 400 이고 담당은 그대로다. */
  @Test
  void personalProject_generalAgent_updateRejected() throws Exception {
    IssueResponse issue = createIssue(personal.key(), ownersAssistant);

    putAssignees(personal.key(), issue.number(), List.of(ownersAssistant, generalAgent))
        .andExpect(status().isBadRequest());

    assertThat(assigneeRepository.findUserIdsByIssue(issue.id())).containsExactly(ownersAssistant);
  }

  /** 남의 개인 비서는 주인의 개인 작업에 담당으로 둘 수 없다 — 만들기·교체 모두 400. */
  @Test
  void personalProject_otherUsersPersonalAssistant_rejected() throws Exception {
    int before = issueCount(personal.id());
    call(
            post("/api/v1/projects/" + personal.key() + "/issues")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    om.writeValueAsString(
                        Map.of("title", "남의 비서", "assigneeIds", List.of(othersAssistant)))),
            ownerId)
        .andExpect(status().isBadRequest());
    // 거절된 만들기는 이슈를 남기지 않는다.
    assertThat(issueCount(personal.id())).isEqualTo(before);

    IssueResponse issue = createIssue(personal.key());
    putAssignees(personal.key(), issue.number(), List.of(othersAssistant))
        .andExpect(status().isBadRequest());
    assertThat(assigneeRepository.findUserIdsByIssue(issue.id())).isEmpty();
  }

  /**
   * 이미 허용 밖 AI 가 담당인 개인 이슈(예전 데이터)는 제목 수정에서 담당이 그대로 남고, 같은 담당 목록으로 교체해도(추가분 없음) 거절되지 않는다. 새로 넣는 담당만
   * 검사한다.
   */
  @Test
  void personalProject_existingDisallowedAssignee_keptOnUnrelatedUpdate() throws Exception {
    IssueResponse issue = createIssue(personal.key());
    // 가드가 생기기 전 데이터처럼 저장소로 직접 넣는다.
    assigneeRepository.add(issue.id(), generalAgent, ownerId);
    int version = IssueSeeds.version(dsl, issue.id());

    call(
            patch("/api/v1/projects/" + personal.key() + "/issues/" + issue.number())
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(Map.of("title", "제목만 바꾼다", "version", version))),
            ownerId)
        .andExpect(status().isOk());
    assertThat(assigneeRepository.findUserIdsByIssue(issue.id())).containsExactly(generalAgent);

    // 이미 담당인 AI 를 그대로 두고 다른 담당만 더하는 교체 — 추가분(주인의 비서)만 검사하므로 통과한다.
    putAssignees(personal.key(), issue.number(), List.of(generalAgent, ownersAssistant))
        .andExpect(status().isOk());
    assertThat(assigneeRepository.findUserIdsByIssue(issue.id()))
        .containsExactlyInAnyOrder(generalAgent, ownersAssistant);
  }

  /** 팀 프로젝트는 일반 AI·남의 개인 비서를 그대로 담당으로 둘 수 있다. */
  @Test
  void teamProject_generalAgent_stillAllowed() {
    IssueResponse created = createIssue(team.key(), generalAgent, othersAssistant);

    assertThat(assigneeRepository.findUserIdsByIssue(created.id()))
        .containsExactlyInAnyOrder(generalAgent, othersAssistant);
  }

  /** 멤버 목록 — 개인 프로젝트에서 허용 밖 AI 만 assignable=false, 팀 프로젝트는 모두 true. */
  @Test
  void listMembers_marksAssignable() {
    Map<Long, Boolean> personalMap = assignableByUser(personal.key());
    assertThat(personalMap.get(ownerId)).isTrue();
    assertThat(personalMap.get(ownersAssistant)).isTrue();
    assertThat(personalMap.get(sharedAssistant)).isTrue();
    assertThat(personalMap.get(generalAgent)).isFalse();
    assertThat(personalMap.get(othersAssistant)).isFalse();

    assertThat(assignableByUser(team.key()).values()).containsOnly(true);
  }

  /**
   * 일괄 판정(allowedIn, WP-2639 후속) — 프로젝트마다 쿼리를 되풀이하지 않는 판정이 disallowedAgents 와 같은 결과를 준다: 개인 프로젝트에서는
   * 주인의 개인 비서·공용 비서만 true, 팀 프로젝트는 모두 true.
   */
  @Test
  void allowedIn_matchesDisallowedAgents() {
    var guard = personalAssigneeGuard;
    ProjectRow personalRow = projectRepository.findByKey(personal.key()).orElseThrow();
    ProjectRow teamRow = projectRepository.findByKey(team.key()).orElseThrow();
    for (long agent : List.of(ownersAssistant, othersAssistant, sharedAssistant, generalAgent)) {
      var allowedIn = guard.allowedIn(agent);
      assertThat(allowedIn.test(personalRow))
          .isEqualTo(guard.disallowedAgents(personalRow, List.of(agent)).isEmpty());
      assertThat(allowedIn.test(teamRow)).isTrue();
    }
    assertThat(guard.allowedIn(ownersAssistant).test(personalRow)).isTrue();
    assertThat(guard.allowedIn(sharedAssistant).test(personalRow)).isTrue();
    assertThat(guard.allowedIn(generalAgent).test(personalRow)).isFalse();
    assertThat(guard.allowedIn(othersAssistant).test(personalRow)).isFalse();
  }

  // ------------------------------------------------------------------ 헬퍼

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    grantUserRole(id);
    return id;
  }

  /** 주인이 담당을 지정해 이슈를 서비스로 만든다(거절되면 예외로 테스트가 실패한다). */
  private IssueResponse createIssue(String projectKey, Long... assigneeIds) {
    return issueService.create(
        ownerId,
        projectKey,
        new CreateIssueRequest("개인 작업", "본문", "MID", null, List.of(assigneeIds), null, null, null));
  }

  private int issueCount(long projectId) {
    return dsl.fetchCount(ISSUE, ISSUE.PROJECT_ID.eq(projectId));
  }

  private Map<Long, Boolean> assignableByUser(String projectKey) {
    return projectService.listMembers(ownerId, projectKey).stream()
        .collect(
            java.util.stream.Collectors.toMap(MemberResponse::userId, MemberResponse::assignable));
  }

  /** 담당 교체 PUT — 주인 JWT 로. */
  private ResultActions putAssignees(String projectKey, int number, List<Long> userIds)
      throws Exception {
    return call(
        put("/api/v1/projects/" + projectKey + "/issues/" + number + "/assignees")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("userIds", userIds))),
        ownerId);
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long userId) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L));
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
