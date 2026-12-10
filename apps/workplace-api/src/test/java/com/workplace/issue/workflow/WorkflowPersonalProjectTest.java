package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.domain.WorkflowModelJson;
import com.workplace.issue.workflow.domain.WorkflowYamlParser;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.service.WorkflowTriggerService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WorkflowYamlAssignmentSeedConfig;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2638 개인 프로젝트는 워크플로우를 지원하지 않는다 — 정의 쓰기(만들기·초안 저장·게시·PATCH·담당 지정)는 400 WORKFLOW_PERSONAL_PROJECT
 * 로 거절하고, 이미 있는 정의의 읽기·삭제는 그대로 된다. 팀 프로젝트는 달라지지 않는다.
 */
@Transactional
class WorkflowPersonalProjectTest extends IntegrationTestBase {

  private static final String API = "/api/v1";
  private static final String CODE = "WORKFLOW_PERSONAL_PROJECT";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired WorkflowRepository repo;
  @Autowired IssueRepository issueRepository;
  @Autowired WorkflowTriggerService triggerService;

  private long ownerId;

  /** 시험마다 새 소유자를 만든다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, ownerId, "USER");
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("개인 프로젝트에 정의를 만들면 400 WORKFLOW_PERSONAL_PROJECT 이고 행이 생기지 않는다")
  void create_personalProject_rejected() {
    long pid = newProject("PERSONAL");
    Res res =
        send(post(API + "/projects/" + pid + "/workflows").content(body("정의", yaml())), ownerId);

    assertThat(res.status()).as("%s", res.text()).isEqualTo(400);
    assertThat(res.body().at("/errors/code").asString()).isEqualTo(CODE);
    assertThat(res.text()).contains("개인 프로젝트에서는 워크플로우를 쓸 수 없습니다.");
    assertThat(dsl.fetchCount(WORKFLOW, WORKFLOW.PROJECT_ID.eq(pid))).isZero();
  }

  @Test
  @DisplayName("개인 프로젝트에 심은 정의에 초안 저장·게시·PATCH·담당 지정은 모두 400")
  void writes_onSeededPersonalDefinition_rejected() {
    long id = seedDefinition(newProject("PERSONAL"));
    String p = API + "/workflows/" + id;

    assertRejected(put(p + "/draft").content("{\"yaml\":" + om.writeValueAsString(yaml()) + "}"));
    assertRejected(post(p + "/publish").content("{}"));
    assertRejected(patch(p).content("{\"enabled\":true}"));
    assertRejected(
        put(p + "/assignments")
            .content("{\"kind\":\"ROLE\",\"key\":\"owner\",\"userIds\":[" + ownerId + "]}"));
  }

  /** WP-2638 — 남은 켜진 정의(진행 중 실행으로 삭제가 409)를 끌 수 있어야 하므로 「끄기만」 PATCH 는 개인 프로젝트에서도 통과한다. */
  @Test
  @DisplayName("개인 프로젝트에 남은 켜진 정의는 끄기만 하는 PATCH 가 200 이고 enabled 가 꺼진다")
  void patchDisableOnly_onPersonalDefinition_allowed() {
    long id = seedPublished(newProject("PERSONAL"), 0);

    Res res = send(patch(API + "/workflows/" + id).content("{\"enabled\":false}"), ownerId);

    assertThat(res.status()).as("%s", res.text()).isEqualTo(200);
    assertThat(repo.findById(id).orElseThrow().enabled()).isFalse();
  }

  @Test
  @DisplayName("개인 프로젝트에서 켜기·이름 바꾸기 PATCH 는 400 이고 값이 그대로다")
  void patchEnableOrRename_onPersonalDefinition_rejected() {
    long id = seedPublished(newProject("PERSONAL"), 0);
    String p = API + "/workflows/" + id;

    assertRejected(patch(p).content("{\"name\":\"새 이름\"}"));
    assertThat(repo.findById(id).orElseThrow().name()).isEqualTo("게시된 정의");
    // 끄고 나서 다시 켜는 것도 막힌다.
    repo.updateEnabled(id, false);
    assertRejected(patch(p).content("{\"enabled\":true}"));
    assertThat(repo.findById(id).orElseThrow().enabled()).isFalse();
  }

  @Test
  @DisplayName("개인 프로젝트에 심은 정의도 목록·상세 읽기와 삭제는 된다")
  void readAndDelete_onSeededPersonalDefinition_allowed() {
    long pid = newProject("PERSONAL");
    long id = seedDefinition(pid);

    Res list = send(get(API + "/projects/" + pid + "/workflows"), ownerId);
    assertThat(list.status()).isEqualTo(200);
    assertThat(list.body().size()).isEqualTo(1);
    assertThat(send(get(API + "/workflows/" + id), ownerId).status()).isEqualTo(200);
    int del = send(delete(API + "/workflows/" + id), ownerId).status();
    assertThat(del).isBetween(200, 299);
  }

  @Test
  @DisplayName("팀 프로젝트의 만들기는 그대로 성공한다")
  void create_teamProject_unchanged() {
    long pid = newProject("TEAM");
    Res res =
        send(post(API + "/projects/" + pid + "/workflows").content(body("정의", yaml())), ownerId);

    assertThat(res.status()).as("%s", res.text()).isEqualTo(201);
  }

  // ───────────────────────── 실행 시작(WP-2638) ─────────────────────────

  @Test
  @DisplayName("개인 프로젝트에서 사람이 실행을 시작하면 400 WORKFLOW_PERSONAL_PROJECT 이고 실행 행이 없다")
  void manualStart_personal_rejected() {
    long pid = newProject("PERSONAL");
    long wf = seedPublished(pid, 0);
    long issue = createIssue(pid);

    Res res =
        send(
            post(API + "/issues/" + issue + "/workflow/start")
                .content("{\"workflowId\":" + wf + ",\"dryRun\":false}"),
            ownerId);

    assertThat(res.status()).as("%s", res.text()).isEqualTo(400);
    assertThat(res.body().at("/errors/code").asString()).isEqualTo(CODE);
    assertThat(runCount(issue)).isZero();
  }

  @Test
  @DisplayName("개인 프로젝트 작업의 담당에 AI 를 넣으면 담당은 남고 실행은 시작되지 않는다(트랜잭션이 되돌아가지 않는다)")
  void assignAgent_personal_noRun_assigneeKept() {
    long pid = newProject("PERSONAL");
    long agent = createAgentUserWithMembership("pers-ai");
    // 개인 작업의 AI 담당은 주인의 개인 비서·공용 비서만 둘 수 있으므로(WP-2639) 이 AI 를 소유자의 개인 비서로 잇는다
    dsl.update(USER)
        .set(USER.PERSONAL_ASSISTANT_AGENT_ID, agent)
        .where(USER.ID.eq(ownerId))
        .execute();
    seedPublished(pid, agent);
    long issue = createIssue(pid);
    projectService.addMember(ownerId, projectKey(pid), new AddMemberRequest(agent, "MEMBER"));

    Res res =
        send(
            put(API + "/projects/" + projectKey(pid) + "/issues/" + numberOf(issue) + "/assignees")
                .content("{\"userIds\":[" + agent + "]}"),
            ownerId);

    assertThat(res.status()).as("%s", res.text()).isBetween(200, 299);
    assertThat(dsl.fetchCount(ISSUE_ASSIGNEE, ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))).isEqualTo(1);
    assertThat(runCount(issue)).isZero();
  }

  @Test
  @DisplayName("대조군 — 같은 seed 로 팀 프로젝트에서 AI 담당을 넣으면 실행이 1건 생긴다")
  void assignAgent_team_runStarts() {
    long pid = newProject("TEAM");
    long agent = createAgentUserWithMembership("team-ai");
    seedPublished(pid, agent);
    long issue = createIssue(pid);
    projectService.addMember(ownerId, projectKey(pid), new AddMemberRequest(agent, "MEMBER"));

    Res res =
        send(
            put(API + "/projects/" + projectKey(pid) + "/issues/" + numberOf(issue) + "/assignees")
                .content("{\"userIds\":[" + agent + "]}"),
            ownerId);

    assertThat(res.status()).as("%s", res.text()).isBetween(200, 299);
    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("개인 프로젝트의 이슈 생성은 2xx 이고 이슈 생성 트리거가 시작될 것으로 보지 않으며 실행도 없다")
  void createIssue_personal_noTriggerRun() {
    long pid = newProject("PERSONAL");
    seedPublished(pid, 0);
    long issue = createIssue(pid);

    assertThat(triggerService.startsOnCreate(issueRepository.findById(issue).orElseThrow()))
        .isFalse();
    // 이 테스트는 트랜잭션 안이라 커밋 뒤 트리거가 돌지 않는다 — 실행 0건은 보조 확인이고, 막힘은 startsOnCreate 와 아래 대조군이 증명한다.
    assertThat(runCount(issue)).isZero();
  }

  @Test
  @DisplayName("대조군 — 같은 seed 로 팀 프로젝트에서는 이슈 생성 트리거가 시작될 것으로 본다")
  void createIssue_team_triggerStarts() {
    long pid = newProject("TEAM");
    seedPublished(pid, 0);
    long issue = createIssue(pid);

    assertThat(triggerService.startsOnCreate(issueRepository.findById(issue).orElseThrow()))
        .isTrue();
  }

  @Test
  @DisplayName("개인 프로젝트에 남은 게시·켜진 정의는 일정 폴러의 대상(findEnabledPublishedInTenant)에서 빠진다")
  void scheduleTargets_excludePersonalProject() {
    long personal = seedPublished(newProject("PERSONAL"), 0);
    long team = seedPublished(newProject("TEAM"), 0);

    var ids = repo.findEnabledPublishedInTenant().stream().map(e -> e.id()).toList();

    assertThat(ids).contains(team).doesNotContain(personal);
  }

  // ───────────────────── 실행 버전 옮기기(WP-2638 리뷰 후속) ─────────────────────

  @Test
  @DisplayName("개인 프로젝트 정의의 실행 일괄 옮기기는 dryRun 이어도 400 WORKFLOW_PERSONAL_PROJECT")
  void migrateRuns_personal_rejected() {
    long wf = seedPublished(newProject("PERSONAL"), 0);
    String p = API + "/workflows/" + wf + "/runs/migrate";

    assertRejected(post(p).content("{\"dryRun\":false}"));
    assertRejected(post(p).content("{\"dryRun\":true}"));
  }

  @Test
  @DisplayName("개인 프로젝트 이슈의 한 건 옮기기는 dryRun 이어도 400 WORKFLOW_PERSONAL_PROJECT")
  void migrateIssue_personal_rejected() {
    long pid = newProject("PERSONAL");
    long issue = createIssue(pid);
    String p = API + "/issues/" + issue + "/workflow/migrate";

    assertRejected(post(p).content("{\"dryRun\":false,\"expectedRevision\":1}"));
    assertRejected(post(p).content("{\"dryRun\":true,\"expectedRevision\":1}"));
  }

  @Test
  @DisplayName("구성원이 아닌 사람은 개인 프로젝트여도 옮기기에서 400 이 아니라 기존 403·404 를 받는다")
  void migrate_personal_nonMember_notBadRequest() {
    long pid = newProject("PERSONAL");
    long wf = seedPublished(pid, 0);
    long issue = createIssue(pid);
    long stranger = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, stranger, "USER");

    int runs =
        send(
                post(API + "/workflows/" + wf + "/runs/migrate").content("{\"dryRun\":true}"),
                stranger)
            .status();
    int one =
        send(
                post(API + "/issues/" + issue + "/workflow/migrate")
                    .content("{\"dryRun\":true,\"expectedRevision\":1}"),
                stranger)
            .status();

    assertThat(runs).isIn(403, 404);
    assertThat(one).isIn(403, 404);
  }

  // ───────────────────────── 헬퍼 ─────────────────────────

  /** 심은 정의를 저장소로 직접 게시·켠다(정의 쓰기 API 는 개인 프로젝트에서 막혀 있다) — 수동·담당 지정·이슈 생성 트리거. 정의 id. */
  private long seedPublished(long projectId, long extraMemberId) {
    String base = yaml();
    if (extraMemberId > 0) {
      // 담당으로 넣을 구성원을 시작 조건 역할(owner)에도 넣어, 개인 프로젝트가 아니었다면 담당 지정이 실행을 시작하는 정의로 만든다.
      String owner = base.substring(base.indexOf("members: [\"") + 11, base.indexOf("\"]"));
      base =
          base.replace(
              "\"" + owner + "\"]", "\"" + owner + "\", \"" + username(extraMemberId) + "\"]");
    }
    // 이슈 유형 시작 조건도 더해 이슈 생성 트리거도 개인이 아니었다면 시작되는 정의로 만든다.
    String yaml =
        base
            + "  - { when: { issueType: TASK }, to: work }\n"
            + "triggers:\n  - { on: manual }\n  - { on: assigned }\n  - { on: issueCreated }\n";
    long id = repo.insert(projectId, "게시된 정의", yaml, ownerId, Instant.now());
    var version =
        repo.insertVersion(
            id, yaml, WorkflowModelJson.write(WorkflowYamlParser.parse(yaml).model()), ownerId);
    // 담당 지정표(실행이 후보를 푸는 곳)에 YAML 의 역할 구성원을 옮긴다 — 시험용 다리.
    WorkflowYamlAssignmentSeedConfig.seed(dsl, id, yaml);
    repo.setActiveVersion(id, version.id());
    repo.updateEnabled(id, true);
    return id;
  }

  /** 소유자가 REST 로 이슈를 만든다 — 이슈 id. */
  private long createIssue(long projectId) {
    Res res =
        send(
            post(API + "/projects/" + projectKey(projectId) + "/issues")
                .content("{\"title\":\"개인 작업\",\"labelIds\":[],\"assigneeIds\":[]}"),
            ownerId);
    assertThat(res.status()).as("%s", res.text()).isBetween(200, 299);
    return res.body().get("id").asLong();
  }

  private String username(long id) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(id)).fetchSingle().value1();
  }

  private String projectKey(long projectId) {
    return dsl.select(PROJECT.KEY)
        .from(PROJECT)
        .where(PROJECT.ID.eq(projectId))
        .fetchSingle()
        .value1();
  }

  private int numberOf(long issueId) {
    return issueRepository.findById(issueId).orElseThrow().number();
  }

  private int runCount(long issueId) {
    return dsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.eq(issueId));
  }

  /** ownerId 가 OWNER 인 프로젝트(type: TEAM|PERSONAL)를 만든다. */
  private long newProject(String type) {
    long id =
        projectService
            .create(ownerId, new CreateProjectRequest(uniqueProjectKey("WP"), "개인", "x", type))
            .id();
    TenantContext.set(1L);
    return id;
  }

  /** 정의 행을 저장소로 직접 심는다(API 는 개인 프로젝트에 만들기를 막으므로) — 정의 id. */
  private long seedDefinition(long projectId) {
    return repo.insert(projectId, "심은 정의", yaml(), ownerId, Instant.now());
  }

  /** 문제 없는 최소 정의 YAML(소유자만 역할 구성원). */
  private String yaml() {
    String name =
        dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(ownerId)).fetchSingle().value1();
    return """
    schema: genia/workflow@1
    name: YAML 안의 이름
    roles:
      owner: { members: ["%s"] }
    nodes:
      start: { type: start }
      work: { type: human_task, role: owner, outcomes: { done: { to: end, name: 완료 } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: owner }, to: work }
    """
        .formatted(name);
  }

  private void assertRejected(MockHttpServletRequestBuilder req) {
    Res res = send(req, ownerId);
    assertThat(res.status()).as("%s", res.text()).isEqualTo(400);
    assertThat(res.body().at("/errors/code").asString()).isEqualTo(CODE);
  }

  private String body(String name, String yaml) {
    return om.writeValueAsString(java.util.Map.of("name", name, "yaml", yaml));
  }

  private record Res(int status, String text, JsonNode body) {}

  private Res send(MockHttpServletRequestBuilder req, long caller) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      return new Res(response.getStatus(), text, text.isBlank() ? null : om.readTree(text));
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }
}
