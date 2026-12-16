package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2911 시작 API 의 시작 단계(startNode)·담당(assigneeIds) — 고른 단계로 새 실행을 시작하는지, 규칙 밖 단계는 관리자만인지, 역할 밖 담당·
 * 고를 수 없는 단계는 아무것도 쓰지 않고 거절되는지, 둘 다 빠지면 지금 시작과 같은지 본다. 요청은 시험 트랜잭션에 합류하고 끝나면 롤백된다.
 *
 * <p>담당 지정 자동 시작(WP-2120)은 담당 교체 이벤트의 동기 리스너라 같은 요청 안에서 돈다 — 그래서 「고른 시작이 자동 시작을 한 번 더 부르지 않는다」도 이
 * 트랜잭션 안에서 실행 수로 본다.
 */
@Transactional
class WorkflowStartChoiceApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired AgentApiKeyService agentKeyService;

  /** 프로젝트 OWNER(관리자) — 역할에는 들지 않는다. */
  private long pm;

  private long lead;
  private long dev1;
  private long dev2;
  private String key;
  private long projectId;

  /** 관리자(pm)와 lead·dev1·dev2 구성원이 있는 TEAM 프로젝트. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    dev1 = human();
    dev2 = human();
    key = uniqueProjectKey("SC");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "시작 단계", "x", "TEAM")).id();
    TenantContext.set(1L);
    for (long id : List.of(lead, dev1, dev2)) {
      projectService.addMember(pm, key, new AddMemberRequest(id, "MEMBER"));
    }
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("취소된 실행이 있는 이슈를 관리자가 dev·dev1 로 시작하면 새 실행이 dev 에 머물고 옛 실행은 CANCELED 로 남는다")
  void start_afterCanceled_newRunAtChosenNode() {
    long wf = publish(yaml());
    long issue = issue(lead);
    ok(startReq(issue, wf, false, null, null), lead);
    ok(
        post(viewPath(issue) + "/recover").content(json("action", "CANCEL", "expectedRevision", 0)),
        pm);

    JsonNode v = ok(startReq(issue, wf, false, "dev", List.of(dev1)), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("dev");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev1);
    assertThat(issueAssignees(issue)).contains(dev1, lead);
    assertThat(runStatuses(issue)).containsExactly("CANCELED", "WAITING");
  }

  @Test
  @DisplayName("진행 중 실행이 있으면 startNode 를 줘도 409 WORKFLOW_ALREADY_ACTIVE")
  void start_activeRun_409() {
    long wf = publish(yaml());
    long issue = issue(lead);
    ok(startReq(issue, wf, false, null, null), lead);

    assertCode(
        expect(startReq(issue, wf, false, "dev", List.of(dev1)), pm, 409),
        "WORKFLOW_ALREADY_ACTIVE");
    assertThat(runStatuses(issue)).containsExactly("WAITING");
  }

  @Test
  @DisplayName("일반 구성원이 시작 규칙이 닿지 않는 단계를 고르면 403 WORKFLOW_NOT_MANAGER 이고 실행은 없다")
  void start_midNode_nonManager_403() {
    long wf = publish(yaml());
    long issue = issue(lead);

    JsonNode body = expect(startReq(issue, wf, false, "dev", List.of(dev1)), lead, 403);

    assertCode(body, "WORKFLOW_NOT_MANAGER");
    assertThat(body.get("message").asString()).isEqualTo("시작 규칙 밖 단계에서 시작하기는 프로젝트 관리자만 할 수 있습니다.");
    assertThat(runStatuses(issue)).isEmpty();
    assertThat(issueAssignees(issue)).containsExactly(lead);
  }

  @Test
  @DisplayName("일반 구성원도 시작 규칙이 닿는 단계는 고를 수 있고, 담당은 이슈 담당 ∩ 역할로 정한다")
  void start_ruleTarget_nonManager_ok() {
    long wf = publish(yaml());
    long issue = issue(lead);

    JsonNode v = ok(startReq(issue, wf, false, "triage", null), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("triage");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(lead);
  }

  @Test
  @DisplayName("역할 밖 담당을 고르면 422 WORKFLOW_ASSIGNEE_NOT_IN_ROLE 이고 실행·이슈 담당은 그대로다")
  void start_assigneeOutsideRole_422_nothingChanged() {
    long wf = publish(yaml());
    long issue = issue(lead);

    assertCode(
        expect(startReq(issue, wf, false, "dev", List.of(dev1, pm)), pm, 422),
        "WORKFLOW_ASSIGNEE_NOT_IN_ROLE");

    assertThat(runStatuses(issue)).isEmpty();
    assertThat(issueAssignees(issue)).containsExactly(lead);
  }

  @Test
  @DisplayName("담당을 고르지 않았고 이슈 담당 중 역할 구성원이 없으며 후보가 여럿이면 422 WORKFLOW_ASSIGNEE_REQUIRED")
  void start_chosenNode_noAssignee_manyCandidates_422() {
    long wf = publish(yaml());
    long issue = issue(lead);

    assertCode(
        expect(startReq(issue, wf, false, "dev", null), pm, 422), "WORKFLOW_ASSIGNEE_REQUIRED");
    assertThat(runStatuses(issue)).isEmpty();
  }

  @ParameterizedTest
  @ValueSource(strings = {"start", "end", "gate", "nope"})
  @DisplayName("start·end·decision·없는 키는 422 WORKFLOW_START_NODE_INVALID")
  void start_nonTaskNode_422(String node) {
    long wf = publish(yaml());
    long issue = issue(lead);

    assertCode(
        expect(startReq(issue, wf, false, node, null), pm, 422), "WORKFLOW_START_NODE_INVALID");
    assertThat(runStatuses(issue)).isEmpty();
  }

  @Test
  @DisplayName("assigneeIds 에 같은 사람이 두 번 있으면 한 번만 담당이 된다")
  void start_duplicateAssigneeIds_once() {
    long wf = publish(yaml());
    long issue = issue(lead);

    JsonNode v = ok(startReq(issue, wf, false, "dev", List.of(dev1, dev1)), pm);

    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev1);
  }

  @Test
  @DisplayName("담당 지정 자동 시작이 켜진 정의에서 고른 시작이 담당을 넣어도 실행은 하나뿐이다")
  void start_chosen_noSecondRunFromAssigneeEvent() {
    // 시작 규칙이 lead → triage 이고 triggers 키가 없어 수동 시작 + 담당 지정 자동 시작이 함께 켜진 정의.
    long wf = publish(yaml());
    long issue = issue();

    JsonNode v = ok(startReq(issue, wf, false, "triage", List.of(lead)), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("triage");
    assertThat(issueAssignees(issue)).containsExactly(lead);
    assertThat(runStatuses(issue)).containsExactly("WAITING");
    // 담당 교체 이벤트가 두 번째 시작을 부르지 않았는지 실행 이벤트 표에서도 센다.
    long runStartedCount =
        dsl.selectCount()
            .from(WORKFLOW_RUN_EVENT)
            .join(WORKFLOW_RUN)
            .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue).and(WORKFLOW_RUN_EVENT.TYPE.eq("RUN_STARTED")))
            .fetchSingle(0, long.class);
    assertThat(runStartedCount).isEqualTo(1L);
  }

  @Test
  @DisplayName("담당 없는 이슈에 startNode 없이 assigneeIds 만 주면 그 담당으로 시작 규칙을 맞춘다")
  void start_assigneeIdsOnly_unassignedIssue_matchesRule() {
    long wf = publish(yaml());
    long issue = issue();

    JsonNode v = ok(startReq(issue, wf, false, null, List.of(lead)), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("triage");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(lead);
    assertThat(runStarted(issue).get("chosenNode").asBoolean()).isFalse();
  }

  @Test
  @DisplayName(
      "startNode·assigneeIds 가 없으면 지금처럼 시작 규칙으로 정하고 RUN_STARTED.chosenNode 는 false, 고른 시작은 true")
  void start_withoutChoice_sameAsBefore() {
    long wf = publish(yaml());
    long ruled = issue(lead);

    JsonNode v = ok(startReq(ruled, wf, false, null, null), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("triage");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(lead);
    JsonNode started = runStarted(ruled);
    assertThat(started.get("chosenNode").asBoolean()).isFalse();
    assertThat(started.get("startIndex").asInt()).isZero();

    long chosen = issue(lead);
    ok(startReq(chosen, wf, false, "dev", List.of(dev2)), pm);
    JsonNode chosenStarted = runStarted(chosen);
    assertThat(chosenStarted.get("chosenNode").asBoolean()).isTrue();
    assertThat(chosenStarted.get("startIndex").asInt()).isEqualTo(-1);
    assertThat(chosenStarted.get("to").asString()).isEqualTo("dev");
    assertThat(longs(chosenStarted.get("added"))).containsExactly(dev2);
  }

  @Test
  @DisplayName("시작 규칙 경로에 assigneeIds 를 주면 머무는 노드 역할 안이어야 하고 그 사람이 담당이다")
  void start_ruleWithAssigneeIds_checkedAgainstStopNode() {
    long wf = publish(yaml());
    long issue = issue(lead);

    assertCode(
        expect(startReq(issue, wf, false, null, List.of(dev1)), lead, 422),
        "WORKFLOW_ASSIGNEE_NOT_IN_ROLE");
    assertThat(runStatuses(issue)).isEmpty();

    JsonNode v = ok(startReq(issue, wf, false, null, List.of(lead)), lead);
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("triage");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(lead);
    assertThat(runStarted(issue).get("chosenNode").asBoolean()).isFalse();
  }

  @Test
  @DisplayName("고른 단계의 dryRun 은 같은 판정으로 view 만 돌려주고 실행·담당을 바꾸지 않는다")
  void start_chosen_dryRun_savesNothing() {
    long wf = publish(yaml());
    long issue = issue(lead);

    JsonNode v = ok(startReq(issue, wf, true, "dev", List.of(dev1)), pm);

    assertThat(v.get("runId").isNull()).isTrue();
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("dev");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev1);
    assertThat(runStatuses(issue)).isEmpty();
    assertThat(issueAssignees(issue)).containsExactly(lead);
    // dryRun 도 같은 판정 — 일반 구성원의 규칙 밖 단계는 403.
    assertCode(
        expect(startReq(issue, wf, true, "dev", List.of(dev1)), lead, 403), "WORKFLOW_NOT_MANAGER");
    JsonNode none = ok(get(viewPath(issue)), pm);
    assertThat(none.get("runId").isNull()).isTrue();
  }

  // ───────────────────────── start-options ─────────────────────────

  private static String optionsPath(long issue, long wf) {
    return viewPath(issue) + "/start-options?workflowId=" + wf;
  }

  private static JsonNode nodeOf(JsonNode options, String nodeKey) {
    for (JsonNode n : options.get("nodes")) {
      if (nodeKey.equals(n.get("key").asString())) {
        return n;
      }
    }
    throw new AssertionError("노드 없음: " + nodeKey);
  }

  @Test
  @DisplayName("이슈 담당이 lead 면 기본 단계는 triage, 기본 담당은 [lead] 다")
  void startOptions_humanAssignee_defaultsFromRule() {
    long wf = publish(yaml());
    long issue = issue(lead);

    JsonNode o = ok(get(optionsPath(issue, wf)), lead);

    assertThat(o.get("workflowId").asLong()).isEqualTo(wf);
    assertThat(o.get("defaultNode").asString()).isEqualTo("triage");
    assertThat(longs(o.get("defaultAssigneeIds"))).containsExactly(lead);
    // 규칙 시작이 기본값과 같다 — 창은 기본값 그대로면 인자 없이 보낸다(WP-2912 리뷰 후속).
    assertThat(o.get("ruleStart").asBoolean()).isTrue();
    assertThat(ids(nodeOf(o, "dev").get("candidates"))).containsExactly(dev1, dev2);
    assertThat(nodeOf(o, "triage").get("roleKey").asString()).isEqualTo("lead");
  }

  @Test
  @DisplayName("이슈 담당이 없으면 첫 시작 줄 도착 단계가 기본이고 담당은 후보 첫 사람이다")
  void startOptions_noAssignee_firstStartLine() {
    long wf = publish(yaml());
    long issue = issue();

    JsonNode o = ok(get(optionsPath(issue, wf)), lead);

    assertThat(o.get("defaultNode").asString()).isEqualTo("triage");
    assertThat(longs(o.get("defaultAssigneeIds"))).containsExactly(lead);
    // 매치가 없어 인자 없는 시작은 422 — 창은 고른 단계·담당을 보내야 한다.
    assertThat(o.get("ruleStart").asBoolean()).isFalse();
  }

  @Test
  @DisplayName("유형 줄이 역할 구성원 둘인 노드로 가고 이슈 담당이 없으면 기본 단계는 그 노드, 기본 담당은 비어 있다")
  void startOptions_labelRowQueue_defaultAssigneeEmpty() {
    String yaml =
        """
        schema: genia/workflow@1
        name: 대기열
        roles:
          developer: { members: ["%s", "%s"] }
        nodes:
          start: { type: start }
          dev: { type: human_task, role: developer, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: dev }
        """
            .formatted(username(dev1), username(dev2));
    long wf = publish(yaml);
    long issue = issue();
    typeTask(issue);

    JsonNode o = ok(get(optionsPath(issue, wf)), lead);

    assertThat(o.get("defaultNode").asString()).isEqualTo("dev");
    assertThat(longs(o.get("defaultAssigneeIds"))).isEmpty();
    // 대기열 시작도 규칙 시작과 같다(빈 담당으로 시작).
    assertThat(o.get("ruleStart").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("유형 줄 대기열의 기본값(단계만, 담당 없음)으로 시작하면 후보가 둘이어도 빈 담당으로 시작한다(리뷰 후속)")
  void start_chosenNode_labelRowQueueDefault_startsWithoutAssignee() {
    String yaml =
        """
        schema: genia/workflow@1
        name: 대기열 시작
        roles:
          developer: { members: ["%s", "%s"] }
        nodes:
          start: { type: start }
          dev: { type: human_task, role: developer, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: dev }
        """
            .formatted(username(dev1), username(dev2));
    long wf = publish(yaml);
    long issue = issue();
    typeTask(issue);

    // 창이 기본값 그대로 보내는 요청 — 단계만 있고 담당은 비어 있다.
    JsonNode v = ok(startReq(issue, wf, false, "dev", null), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("dev");
    assertThat(ids(v.get("currentNode").get("assignees"))).isEmpty();
    assertThat(issueAssignees(issue)).isEmpty();
  }

  @Test
  @DisplayName("고른 단계 경로에서 시작 규칙과 다른 단계를 담당 없이 고르면(후보 둘) 여전히 422 ASSIGNEE_REQUIRED")
  void start_chosenNode_otherNodeWithoutAssignee_stillRequiresAssignee() {
    String yaml =
        """
        schema: genia/workflow@1
        name: 대기열 아님
        roles:
          developer: { members: ["%s", "%s"] }
          lead: { members: ["%s"] }
        nodes:
          start: { type: start }
          triage: { type: human_task, role: lead, outcomes: { done: { to: dev } } }
          dev: { type: human_task, role: developer, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: triage }
        """
            .formatted(username(dev1), username(dev2), username(lead));
    long wf = publish(yaml);
    long issue = issue();
    typeTask(issue);

    JsonNode body = expect(startReq(issue, wf, false, "dev", null), pm, 422);

    assertCode(body, "WORKFLOW_ASSIGNEE_REQUIRED");
    assertThat(runStatuses(issue)).isEmpty();
  }

  @Test
  @DisplayName("고른 단계에서 서버가 자동으로 고른 담당이 꺼진 AI 면 AI 시작자는 422 로 거절되고 실행은 없다")
  void start_chosenNode_autoPickedUnavailableAgent_rejected() {
    long stopped = withMembership(TestFixtures.createAgentNoToken(dsl));
    TestFixtures.grantRole(dsl, stopped, "AGENT");
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(stopped)).execute();
    projectMemberRepository.insert(projectId, stopped, "MEMBER");
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, stopped)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, "STOP")
        .set(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK, true)
        .set(AGENT_RUNTIME_SETTING.CONFIG, JSONB.valueOf("{\"model\":\"opus\"}"))
        .execute();
    // 시작하는 AI — 관리자여야 규칙 밖 단계(bot)도 고를 수 있다.
    long actor = withMembership(TestFixtures.createAgentNoToken(dsl));
    TestFixtures.grantRole(dsl, actor, "AGENT");
    TestFixtures.grantRole(dsl, actor, "USER");
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(actor)).execute();
    projectMemberRepository.insert(projectId, actor, "OWNER");
    String yaml =
        """
        schema: genia/workflow@1
        name: 꺼진 AI
        roles:
          lead: { members: ["%s"] }
          bots: { members: ["%s"] }
        nodes:
          start: { type: start }
          triage: { type: human_task, role: lead, outcomes: { ready: { to: bot } } }
          bot: { type: agent_task, role: bots, instructions: 작업, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: lead }, to: triage }
        """
            .formatted(username(lead), username(stopped));
    long wf = publish(yaml);
    long issue = issue(lead);

    String token =
        "Bearer " + agentKeyService.issue(pm, actor, new IssueAgentKeyRequest("wf")).plaintextKey();
    JsonNode body =
        perform(
            startReq(issue, wf, false, "bot", null)
                .contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", token)
                .header(AgentToolContext.HEADER, "claude-code"),
            422);

    assertCode(body, "WORKFLOW_ASSIGNEE_UNAVAILABLE");
    assertThat(runStatuses(issue)).isEmpty();
  }

  @Test
  @DisplayName("규칙 도착 단계는 managerOnly false, 그 밖은 true 이고 manager 는 호출자에 따른다")
  void startOptions_managerOnlyFlags() {
    long wf = publish(yaml());
    long issue = issue(lead);

    JsonNode asManager = ok(get(optionsPath(issue, wf)), pm);
    JsonNode asMember = ok(get(optionsPath(issue, wf)), lead);

    assertThat(asManager.get("manager").asBoolean()).isTrue();
    assertThat(asMember.get("manager").asBoolean()).isFalse();
    assertThat(asMember.get("nodes")).hasSize(2);
    assertThat(nodeOf(asMember, "triage").get("managerOnly").asBoolean()).isFalse();
    assertThat(nodeOf(asMember, "dev").get("managerOnly").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("비공개 프로젝트의 비구성원은 start-options 를 못 본다(404)")
  void startOptions_nonMember_ofPrivateProject_404() {
    long wf = publish(yaml());
    long issue = issue(lead);
    long outsider = human();

    expect(get(optionsPath(issue, wf)), outsider, 404);
  }

  @Test
  @DisplayName("수동 시작 트리거가 없는 정의는 422 WORKFLOW_NO_MANUAL_TRIGGER")
  void startOptions_workflowWithoutManualTrigger_422() {
    long wf = publish(yaml() + "triggers:\n  - { on: issueCreated }\n");
    long issue = issue(lead);

    assertCode(expect(get(optionsPath(issue, wf)), lead, 422), "WORKFLOW_NO_MANUAL_TRIGGER");
  }

  // ───────────────────────── 헬퍼 ─────────────────────────

  /** triage(lead, 시작 규칙 도착) → gate(decision) → dev(developer: dev1·dev2, 규칙 밖) → end. */
  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 고른 단계
    roles:
      lead: { members: ["%s"] }
      developer: { members: ["%s", "%s"] }
    nodes:
      start: { type: start }
      triage: { type: human_task, role: lead, outcomes: { ready: { to: gate } } }
      gate: { type: decision, default: dev }
      dev: { type: human_task, role: developer, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(username(lead), username(dev1), username(dev2));
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 이슈 유형을 TASK 로 바꾼다 — 유형 줄 시작 규칙(대기열)을 맞추는 테스트용. */
  private void typeTask(long issue) {
    long typeId =
        dsl.select(ISSUE_TYPE_DEF.ID)
            .from(ISSUE_TYPE_DEF)
            .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId).and(ISSUE_TYPE_DEF.NAME.eq("TASK")))
            .fetchSingle()
            .value1();
    dsl.update(ISSUE).set(ISSUE.TYPE_ID, typeId).where(ISSUE.ID.eq(issue)).execute();
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  /** 이 프로젝트에 게시하고 켠 정의 id. */
  private long publish(String yaml) {
    JsonNode created =
        expect(
            post(API + "/projects/" + projectId + "/workflows")
                .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml)),
            pm,
            201);
    long id = created.get("id").asLong();
    expect(post(API + "/workflows/" + id + "/publish"), pm, 200);
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm);
    return id;
  }

  /** 관리자가 만든 이슈 id — 담당은 행으로 바로 넣는다(API 로 넣으면 담당 지정 자동 시작이 먼저 돌아 「담당만 있고 시작 전」 이슈를 만들 수 없다). */
  private long issue(long... assignees) {
    JsonNode created =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    long id = created.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, id, assignees);
    return id;
  }

  /** 시작 요청 — startNode·assigneeIds 는 null 이면 싣지 않는다(빠진 요청과 같다). */
  private MockHttpServletRequestBuilder startReq(
      long issue, long wf, boolean dryRun, String startNode, List<Long> assigneeIds) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("workflowId", wf);
    body.put("dryRun", dryRun);
    if (startNode != null) body.put("startNode", startNode);
    if (assigneeIds != null) body.put("assigneeIds", assigneeIds);
    return post(viewPath(issue) + "/start").content(om.writeValueAsString(body));
  }

  private static String viewPath(long issue) {
    return API + "/issues/" + issue + "/workflow";
  }

  private String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  private List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .orderBy(ISSUE_ASSIGNEE.USER_ID)
        .fetch(ISSUE_ASSIGNEE.USER_ID);
  }

  /** 이 이슈 실행들의 상태(만든 순서). */
  private List<String> runStatuses(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .orderBy(WORKFLOW_RUN.ID)
        .fetch(WORKFLOW_RUN.STATUS);
  }

  /** 이 이슈의 가장 최근 RUN_STARTED payload. */
  private JsonNode runStarted(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue).and(WORKFLOW_RUN_EVENT.TYPE.eq("RUN_STARTED")))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(1)
        .fetchSingle(r -> om.readTree(r.value1().data()));
  }

  private static List<Long> ids(JsonNode users) {
    List<Long> out = new ArrayList<>();
    users.forEach(u -> out.add(u.get("id").asLong()));
    return out;
  }

  private static List<Long> longs(JsonNode arr) {
    List<Long> out = new ArrayList<>();
    arr.forEach(u -> out.add(u.asLong()));
    return out;
  }

  private static void assertCode(JsonNode body, String code) {
    assertThat(body.get("errors").get("code").asString()).as("%s", body).isEqualTo(code);
  }

  private JsonNode ok(MockHttpServletRequestBuilder req, long caller) {
    return expect(req, caller, 200);
  }

  private JsonNode expect(MockHttpServletRequestBuilder req, long caller, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    return perform(req, status);
  }

  /** 인증 헤더까지 갖춘 요청을 보내 status 를 기대한다. */
  private JsonNode perform(MockHttpServletRequestBuilder req, int status) {
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(status);
      return text.isBlank() ? null : om.readTree(text);
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }
}
