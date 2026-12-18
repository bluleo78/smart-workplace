package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AGENT_WORK_EVENT;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.jooq.tables.records.NodeRunRecord;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2778 다시 나누기 시험의 공용 시드 — 프로젝트·사람·Works 가 띄우는(managed) 외부 AI·자리 채우기·agent_task 정의 시작·조회 도우미를
 * 모았다. 서비스를 시험 트랜잭션 안에서 직접 부르는 {@link WorkflowRebalanceTest} 와, 커밋된 시드로 스케줄러 {@code poll()} 을 부르는
 * {@link WorkflowRebalanceSchedulerTest} 가 같은 시드를 쓰도록 한 곳에 둔다(복사 방지). 트랜잭션 여부는 서브클래스가 정한다.
 */
abstract class WorkflowRebalanceTestBase extends IntegrationTestBase {

  static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;

  /** 프로젝트 OWNER(관리자). */
  long pm;

  /** 이슈 담당 사람(시작 역할). */
  long lead;

  String key;
  long projectId;

  /** 이 시험이 만든 AI — 커밋하는 시험이 끝에 회수한다. */
  final List<Long> createdAgents = new ArrayList<>();

  @BeforeEach
  void seed() {
    createdAgents.clear();
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("RB");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "나누기", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
  }

  /** lead 담당 이슈에서 정의를 시작한다. 시작 전에 원래 AI 를 이슈 담당으로 넣어 역할 구성원이 여럿이어도 그 AI 가 노드 담당이 되게 한다. */
  long started(String yaml, long originalAgent) {
    long wf = publish(yaml);
    long issue = createIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead, originalAgent);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    return issue;
  }

  /** dev 역할(구성원 = agents)이 맡는 work(agent_task)와 질문 노드가 있는 정의. workExtra 는 work 노드 줄. */
  String yaml(List<Long> agents, String workExtra) {
    String members =
        String.join(", ", agents.stream().map(id -> "\"" + username(id) + "\"").toList());
    return """
    schema: genia/workflow@1
    name: 나누기
    roles:
      lead: { members: ["%s"] }
      dev: { members: [%s] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: dev
        instructions: 작업
    %s    outcomes:
          ask: { to: work_ask, assignTo: lead, requireComment: true }
          done: { to: end }
      work_ask:
        type: human_task
        role: lead
        returnTo: work
        outcomes:
          answered: { to: work, assignTo: keep, requireComment: true }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), members, workExtra);
  }

  /**
   * Works 가 띄우는 외부 AI(프로젝트 구성원) — desired(RUN|STOP)·새 일 받기·자리 상한·맡을 난이도를 정하고 1분 전 접속을 넣는다. desired
   * 가 RUN 이면 phase RUNNING 이라 켜진 것으로 본다.
   */
  long managed(String desired, boolean accept, int slotLimit, String difficulty) {
    long id = agent("EXTERNAL");
    dsl.update(USER).set(USER.AGENT_MAX_DIFFICULTY, difficulty).where(USER.ID.eq(id)).execute();
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, id)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, desired)
        .set(AGENT_RUNTIME_SETTING.PHASE, "RUN".equals(desired) ? "RUNNING" : null)
        .set(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK, accept)
        .set(AGENT_RUNTIME_SETTING.SLOT_LIMIT, (short) slotLimit)
        .set(AGENT_RUNTIME_SETTING.CONFIG, JSONB.valueOf("{\"model\":\"opus\"}"))
        .execute();
    lastSeenMinutesAgo(id, 1);
    return id;
  }

  void lastSeenMinutesAgo(long agent, int minutes) {
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, agent)
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, minutes))
        .onConflict(AGENT_CONNECTION.USER_ID)
        .doUpdate()
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, minutes))
        .execute();
  }

  /** 다른 이슈의 WORKING 작업 행 n 개로 자리(slots.used)를 채운다. */
  void fillSlots(long agent, int n) {
    fillSlots(agent, n, "WORKING");
  }

  /** 다른 이슈의 그 상태 작업 행 n 개를 넣는다(AUTH_REQUIRED 처럼 자리에만 세는 상태 시험용). */
  void fillSlots(long agent, int n, String state) {
    for (int i = 0; i < n; i++) {
      Instant at = Instant.now();
      dsl.insertInto(AGENT_WORK)
          .set(AGENT_WORK.ISSUE_ID, createIssue())
          .set(AGENT_WORK.WORKER_ID, agent)
          .set(AGENT_WORK.TOOL, "claude-code")
          .set(AGENT_WORK.STATE, state)
          .set(AGENT_WORK.UPDATED_AT, at.atOffset(ZoneOffset.UTC))
          .set(AGENT_WORK.STATE_CHANGED_AT, at.atOffset(ZoneOffset.UTC))
          .execute();
    }
  }

  /** 이 이슈의 그 AI 열린 작업 행 상태(없으면 null). */
  String workState(long issue, long agent) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(agent))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchOne(AGENT_WORK.STATE);
  }

  long publish(String yaml) {
    JsonNode created =
        ok(
            post(API + "/projects/" + projectId + "/workflows")
                .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml)),
            pm,
            201);
    long id = created.get("id").asLong();
    ok(post(API + "/workflows/" + id + "/publish"), pm, 200);
    // 한 프로젝트에서 여러 번 게시해 id 로 시작한다 — 시작 조건이 겹쳐 켜기가 막히지 않게 앞 정의는 꺼 둔다(WP-2119).
    dsl.update(WORKFLOW)
        .set(WORKFLOW.ENABLED, false)
        .where(WORKFLOW.PROJECT_ID.eq(projectId))
        .execute();
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm, 200);
    return id;
  }

  long createIssue() {
    return ok(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm)
        .get("id")
        .asLong();
  }

  long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 프로젝트 구성원 AI — runtime 은 INTERNAL|EXTERNAL. */
  long agent(String runtime) {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, runtime).where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    createdAgents.add(id);
    return id;
  }

  String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) map.put((String) pairs[i], pairs[i + 1]);
    return om.writeValueAsString(map);
  }

  JsonNode ok(MockHttpServletRequestBuilder req, long caller) {
    return ok(req, caller, 200);
  }

  JsonNode ok(MockHttpServletRequestBuilder req, long caller, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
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

  /** work 노드의 가장 최근 방문 행. */
  NodeRunRecord visit(long issue) {
    return dsl.selectFrom(NODE_RUN)
        .where(
            NODE_RUN
                .RUN_ID
                .in(
                    dsl.select(WORKFLOW_RUN.ID)
                        .from(WORKFLOW_RUN)
                        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue)))
                .and(NODE_RUN.NODE_KEY.eq("work")))
        .orderBy(NODE_RUN.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  void setWorkState(long issue, long agent, String state) {
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, state)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(agent))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();
  }

  List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .fetch(ISSUE_ASSIGNEE.USER_ID);
  }

  List<String> comments(long issue) {
    return dsl.select(ISSUE_COMMENT.BODY)
        .from(ISSUE_COMMENT)
        .where(ISSUE_COMMENT.ISSUE_ID.eq(issue))
        .and(ISSUE_COMMENT.DELETED_AT.isNull())
        .orderBy(ISSUE_COMMENT.ID)
        .fetch(ISSUE_COMMENT.BODY);
  }

  /** 이슈 실행의 NODE_ASSIGNEES_CHANGED 이벤트 payload(일어난 순서). */
  List<JsonNode> assigneeEvents(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_ASSIGNEES_CHANGED"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(r -> om.readTree(r.value1().data()));
  }

  MockHttpServletRequestBuilder move(
      long issue, String from, String outcome, String comment, int revision, String idemKey) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", from);
    body.put("outcome", outcome);
    if (comment != null) body.put("comment", comment);
    body.put("expectedRevision", revision);
    body.put("idempotencyKey", idemKey);
    return post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(body));
  }

  String name(long userId) {
    return dsl.select(USER.NAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  /** 그 이슈·AI 의 작업 행에 at 시각의 WORKING 보고(agent_work_event)를 넣는다(WP-3028). */
  void reportWorking(long issue, long agent, Instant at) {
    reportState(issue, agent, "WORKING", at);
  }

  /** 이 이슈의 그 AI 가장 최근 작업 행에 그 상태 보고 이벤트를 그 시각으로 넣는다(WP-3028 「시작함」 판정 시험용). */
  void reportState(long issue, long agent, String state, Instant at) {
    long workId =
        dsl.select(AGENT_WORK.ID)
            .from(AGENT_WORK)
            .where(AGENT_WORK.ISSUE_ID.eq(issue))
            .and(AGENT_WORK.WORKER_ID.eq(agent))
            .orderBy(AGENT_WORK.ID.desc())
            .limit(1)
            .fetchSingle()
            .value1();
    dsl.insertInto(AGENT_WORK_EVENT)
        .set(AGENT_WORK_EVENT.WORK_ID, workId)
        .set(AGENT_WORK_EVENT.STATE, state)
        .set(AGENT_WORK_EVENT.CREATED_AT, at.atOffset(ZoneOffset.UTC))
        .execute();
  }
}
