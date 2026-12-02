package com.workplace.issue.controller;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * AI 가용성 조회 API(WP-2247) — GET /api/v1/ai-agents/availability. 실 JWT + MockMvc 로 접속(15분)·런타임·자리·진행
 * 중 작업 수· 판정(STOPPED → OFFLINE → NOT_ACCEPTING → SLOTS_FULL)·이름 풀이(다른 워크스페이스·사람·없는 이름은 notFound)·개수
 * 검증을 확인한다.
 */
@Transactional
class AgentAvailabilityApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  /** 호출자(사람) — 관리자 권한 없는 일반 구성원. */
  private long me;

  private long projectId;
  private long project2Id;
  private int nextNumber = 1;

  @BeforeEach
  void seed() {
    me = withMembership(createUser("av-me"));
    projectId = projectService.create(me, new CreateProjectRequest(key("AV"), "P-av", "x")).id();
    project2Id = projectService.create(me, new CreateProjectRequest(key("AW"), "P-av2", "x")).id();
  }

  /** 접속 1분 전 AI 는 접속·배정 가능, 20분 전 AI 는 OFFLINE — 두 AI 모두 응답 칸이 다 있다. */
  @Test
  void onlineAndOfflineAgents_returnFieldsAndOfflineReason() throws Exception {
    long a = externalAgent("av-on");
    long b = externalAgent("av-off");
    seedLastSeenMinutesAgo(a, 1);
    seedLastSeenMinutesAgo(b, 20);
    work(issue(projectId), a, "WORKING", Instant.now());

    JsonNode body = avail(me, a, b);

    JsonNode ja = body.get("agents").get(0);
    JsonNode jb = body.get("agents").get(1);
    assertThat(ja.get("username").asString()).isEqualTo(username(a));
    assertThat(ja.get("online").asBoolean()).isTrue();
    assertThat(ja.get("assignable").asBoolean()).isTrue();
    assertThat(ja.get("reason").isNull()).isTrue();
    assertThat(jb.get("online").asBoolean()).isFalse();
    assertThat(jb.get("assignable").asBoolean()).isFalse();
    assertThat(jb.get("reason").asString()).isEqualTo("OFFLINE");
    for (JsonNode j : List.of(ja, jb)) {
      assertThat(j.has("lastSeenAt")).isTrue();
      assertThat(j.get("lastSeenAt").isNull()).isFalse();
      assertThat(j.get("agentRuntime").asString()).isEqualTo("EXTERNAL");
      assertThat(j.get("runtime").get("managed").asBoolean()).isFalse();
      assertThat(j.get("runtime").get("acceptNewWork").asBoolean()).isTrue();
      assertThat(j.get("slots").has("used")).isTrue();
      assertThat(j.get("slots").has("limit")).isTrue();
      assertThat(j.has("activeWorkCount")).isTrue();
      assertThat(j.has("tool")).isTrue();
      assertThat(j.has("model")).isTrue();
    }
    assertThat(ja.get("slots").get("used").asInt()).isEqualTo(1);
    assertThat(ja.get("slots").get("limit").asInt()).isEqualTo(5);
    assertThat(ja.get("activeWorkCount").asInt()).isEqualTo(1);
    // 비managed 의 tool 은 가장 최근 작업 보고의 도구.
    assertThat(ja.get("tool").asString()).isEqualTo("claude-code");
    assertThat(jb.get("tool").isNull()).isTrue();
    assertThat(body.get("notFound")).isEmpty();
  }

  /** 꺼짐 → STOPPED, 새 일 안 받음 → NOT_ACCEPTING, 자리 가득 → SLOTS_FULL, 꺼짐과 안 받음이 겹치면 STOPPED. */
  @Test
  void stopped_notAccepting_slotsFull_andPriority() throws Exception {
    long stopped = managedAgent("av-stop", "STOP", null, true, null);
    long notAccepting = managedAgent("av-na", "RUN", "RUNNING", false, null);
    long full = managedAgent("av-full", "RUN", "RUNNING", true, 1);
    long both = managedAgent("av-both", "STOP", null, false, null);
    long ok = managedAgent("av-ok", "RUN", "RUNNING", true, null);
    work(issue(projectId), full, "WORKING", Instant.now());

    JsonNode body = avail(me, stopped, notAccepting, full, both, ok);

    JsonNode[] a = new JsonNode[5];
    for (int i = 0; i < 5; i++) a[i] = body.get("agents").get(i);
    assertThat(a[0].get("reason").asString()).isEqualTo("STOPPED");
    assertThat(a[0].get("runtime").get("managed").asBoolean()).isTrue();
    assertThat(a[0].get("runtime").get("desired").asString()).isEqualTo("STOP");
    assertThat(a[1].get("reason").asString()).isEqualTo("NOT_ACCEPTING");
    assertThat(a[1].get("runtime").get("acceptNewWork").asBoolean()).isFalse();
    assertThat(a[2].get("reason").asString()).isEqualTo("SLOTS_FULL");
    assertThat(a[2].get("slots").get("used").asInt()).isEqualTo(1);
    assertThat(a[2].get("slots").get("limit").asInt()).isEqualTo(1);
    assertThat(a[3].get("reason").asString()).isEqualTo("STOPPED");
    assertThat(a[4].get("assignable").asBoolean()).isTrue();
    assertThat(a[4].get("reason").isNull()).isTrue();
    assertThat(a[4].get("tool").asString()).isEqualTo("claude-code");
    assertThat(a[4].get("model").asString()).isEqualTo("opus");
    assertThat(a[4].get("runtime").get("phase").asString()).isEqualTo("RUNNING");
  }

  /** 지금 generation 의 pane 막힘 → paneBlocked=true, STOPPED(막힘 글은 싣지 않는다). */
  @Test
  void paneBlockedCurrentGeneration_isStopped() throws Exception {
    long agent = managedAgent("av-pane", "RUN", "RUNNING", true, null);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, 1L)
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "시작 실패")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_GENERATION, 1L)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("runtime").get("paneBlocked").asBoolean()).isTrue();
    assertThat(j.get("reason").asString()).isEqualTo("STOPPED");
    assertThat(j.toString()).doesNotContain("시작 실패");
  }

  /** 옛 generation 의 pane 막힘은 세지 않는다 — paneBlocked=false, STOPPED 아님. */
  @Test
  void paneBlockedOlderGeneration_isIgnored() throws Exception {
    long agent = managedAgent("av-oldpane", "RUN", "RUNNING", true, null);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, 1L)
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "옛 시작 실패")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_GENERATION, 0L)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("runtime").get("paneBlocked").asBoolean()).isFalse();
    assertThat(j.get("reason").isNull()).isTrue();
  }

  /** 두 프로젝트에 걸쳐 작업 중·대기 중·답변 필요·시작 전만 센다 — 다른 상태와 2시간 넘은 작업 중(무소식)은 뺀다. */
  @Test
  void activeWorkCount_countsOnlyActiveStatesAcrossProjects() throws Exception {
    long agent = externalAgent("av-cnt");
    seedLastSeenMinutesAgo(agent, 1);
    Instant now = Instant.now();
    work(issue(projectId), agent, "WORKING", now);
    work(issue(project2Id), agent, "WAITING", now);
    work(issue(projectId), agent, "INPUT_REQUIRED", now);
    work(issue(project2Id), agent, "SUBMITTED", now);
    work(issue(projectId), agent, "REVIEW", now);
    work(issue(project2Id), agent, "PAUSED", now);
    work(issue(projectId), agent, "BLOCKED", now);
    work(issue(project2Id), agent, "SCHEDULED", now);
    work(issue(projectId), agent, "COMPLETED", now);
    work(issue(project2Id), agent, "WORKING", now.minus(3, ChronoUnit.HOURS));

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("activeWorkCount").asInt()).isEqualTo(4);
  }

  /**
   * 리뷰 반려 ①(WP-2247) — 이동 없이 끝나 쉬는 대기 중, 반복 회차 줄 대기, 선행 풀린 자리 대기 행은 진행 중 작업으로 세지 않는다(자리 규칙과 같다). 일
   * 없는 AI 가 바쁜 AI 로 보이지 않게.
   */
  @Test
  void activeWorkCount_excludesIdleQueuedAndSlotWaitRows() throws Exception {
    long agent = externalAgent("av-idle");
    seedLastSeenMinutesAgo(agent, 1);
    Instant now = Instant.now();
    work(issue(projectId), agent, "WORKING", now);
    work(
        issue(projectId),
        agent,
        "WAITING",
        "claude-code",
        AgentWorkState.NOTE_FINISHED_WITHOUT_MOVE,
        now);
    work(issue(project2Id), agent, "WAITING", "workplace", "같은 AI 의 앞 회차가 끝나기를 기다립니다", now);
    work(issue(projectId), agent, "WAITING", "claude-code", "선행 풀림 — 자리 대기(앞 WP-1)", now);

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("activeWorkCount").asInt()).isEqualTo(1);
    assertThat(j.get("slots").get("used").asInt()).isEqualTo(1);
  }

  /** 리뷰 반려 ②(WP-2247) — 센 하위가 있는 부모 행은 빼서 부모·하위를 둘로 세지 않는다(slots.used 와 같은 1). */
  @Test
  void activeWorkCount_excludesParentWithCountedChild() throws Exception {
    long agent = externalAgent("av-parent");
    seedLastSeenMinutesAgo(agent, 1);
    Instant now = Instant.now();
    long parent = issue(projectId);
    long child = issue(projectId);
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, parent).where(ISSUE.ID.eq(child)).execute();
    work(parent, agent, "WORKING", now);
    work(child, agent, "WORKING", now);

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("slots").get("used").asInt()).isEqualTo(1);
    assertThat(j.get("activeWorkCount").asInt()).isEqualTo(1);
  }

  /**
   * 리뷰 반려 ③(WP-2247) — 즉시 적용으로 generation 이 올라(2) 화면 규칙은 지금 도는 옛 Pod(관찰 generation 1)의 막힘을 못 보더라도,
   * 적용 판정 규칙으로 그 막힘을 보아 paneBlocked=true·STOPPED 다.
   */
  @Test
  void applyNowWithOldPodBlocked_isStopped() throws Exception {
    long agent = managedAgent("av-nowpod", "RUN", "RUNNING", true, null);
    applyNowWithOldPodBlock(agent, OffsetDateTime.now(), null, null);

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("runtime").get("paneBlocked").asBoolean()).isTrue();
    assertThat(j.get("assignable").asBoolean()).isFalse();
    assertThat(j.get("reason").asString()).isEqualTo("STOPPED");
  }

  /**
   * ③ 의 반대 경우 — 즉시 적용 뒤 새 Pod 가 시작을 보고했으면(옛 Pod 의 막힘보다 늦은 시작) 옛 막힘은 두 규칙 모두 가려 멈춤이 아니다. 일하는 AI 를 막힌
   * 것으로 보지 않게.
   */
  @Test
  void applyNowAfterNewPodStarted_oldBlockIgnored() throws Exception {
    long agent = managedAgent("av-newpod", "RUN", "RUNNING", true, null);
    OffsetDateTime oldPod = OffsetDateTime.now().minusMinutes(10);
    applyNowWithOldPodBlock(
        agent, oldPod.plusMinutes(1), oldPod, OffsetDateTime.now().minusMinutes(1));

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("runtime").get("paneBlocked").asBoolean()).isFalse();
    assertThat(j.get("assignable").asBoolean()).isTrue();
    assertThat(j.get("reason").isNull()).isTrue();
  }

  /** slots 는 같은 AI 의 get_member(본인) slots 와 같다 — 자리 규칙·상한이 한 곳이다. */
  @Test
  void slots_matchGetMemberMe() throws Exception {
    long agent = managedAgent("av-slot", "RUN", "RUNNING", true, 3);
    work(issue(projectId), agent, "WORKING", Instant.now());
    work(issue(project2Id), agent, "INPUT_REQUIRED", Instant.now());
    work(issue(projectId), agent, "REVIEW", Instant.now());
    work(issue(project2Id), agent, "WORKING", Instant.now().minus(3, ChronoUnit.HOURS));

    JsonNode slots = avail(me, agent).get("agents").get(0).get("slots");
    JsonNode self = getJson("/api/v1/members/" + agent, agent).get("slots");

    assertThat(slots.get("used").asInt()).isEqualTo(self.get("used").asInt()).isEqualTo(2);
    assertThat(slots.get("limit").asInt()).isEqualTo(self.get("limit").asInt()).isEqualTo(3);
  }

  /** 다른 워크스페이스 AI·사람·없는 이름은 notFound 에 요청한 글자 그대로만 — agents 는 비어 있다. */
  @Test
  void otherTenantHumanUnknown_onlyInNotFound() throws Exception {
    long tenant2 = TestFixtures.createTenant(baseDsl, "ACTIVE");
    long foreignAgent = createAgentUser("av-foreign");
    TestFixtures.addMember(baseDsl, foreignAgent, tenant2);
    String foreign = username(foreignAgent);
    String human = username(me);

    JsonNode body = getJson(url(foreign, human, "ghost"), me);

    assertThat(body.get("agents")).isEmpty();
    List<String> nf = new ArrayList<>();
    body.get("notFound").forEach(n -> nf.add(n.asString()));
    assertThat(nf).containsExactly(foreign, human, "ghost");
  }

  /** 51명은 400. */
  @Test
  void over50_rejected400() throws Exception {
    List<String> names = new ArrayList<>();
    for (int i = 0; i < 51; i++) names.add("n" + i);

    assertThat(status(url(names.toArray(new String[0])))).isEqualTo(400);
    // 50명은 통과(전부 notFound).
    assertThat(status(url(names.subList(0, 50).toArray(new String[0])))).isEqualTo(200);
  }

  /** 중복으로 부풀린 원본 조각이 200개를 넘으면 걸러내기 전에 400 — 201개 같은 이름. */
  @Test
  void rawPiecesOver200_rejected400() throws Exception {
    String[] names = new String[201];
    java.util.Arrays.fill(names, "dup");

    assertThat(status(url(names))).isEqualTo(400);
  }

  /** 관리자 권한 없는 사람 토큰과 AI 토큰 모두 200. */
  @Test
  void callableByAgentKeyAndHumanToken() throws Exception {
    long agent = externalAgent("av-caller");
    seedLastSeenMinutesAgo(agent, 1);

    assertThat(avail(me, agent).get("agents")).hasSize(1);
    assertThat(avail(agent, agent).get("agents")).hasSize(1);
  }

  /** 같은 이름을 대소문자만 달리 두 번 넣어도 한 AI 로 한 번만 — notFound 로도 가지 않는다. */
  @Test
  void duplicateUsernamesCaseInsensitive_returnedOnce() throws Exception {
    long agent = externalAgent("av-dup");
    seedLastSeenMinutesAgo(agent, 1);
    String name = username(agent);

    JsonNode body = getJson(url(name, name.toUpperCase(), " " + name + " "), me);

    assertThat(body.get("agents")).hasSize(1);
    assertThat(body.get("agents").get(0).get("username").asString()).isEqualTo(name);
    assertThat(body.get("notFound")).isEmpty();
  }

  /** 접속 기록이 전혀 없는 외부 AI → lastSeenAt null, online false, OFFLINE. */
  @Test
  void externalAgentWithoutConnection_isOffline() throws Exception {
    long agent = externalAgent("av-never");

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("lastSeenAt").isNull()).isTrue();
    assertThat(j.get("online").asBoolean()).isFalse();
    assertThat(j.get("reason").asString()).isEqualTo("OFFLINE");
  }

  /** Works 가 띄운 외부 AI 도 접속이 오래되면(런타임이 RUNNING 이어도) OFFLINE — 배정 불가. */
  @Test
  void managedRunningAgent_staleConnection_isOffline() throws Exception {
    long agent = managedAgent("av-mng", "RUN", "RUNNING", true, null);
    seedLastSeenMinutesAgo(agent, 120);

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("online").asBoolean()).isFalse();
    assertThat(j.get("assignable").asBoolean()).isFalse();
    assertThat(j.get("reason").asString()).isEqualTo("OFFLINE");
  }

  /** Works 가 띄운 외부 AI 가 1분 전에 접속했으면 배정 가능. */
  @Test
  void managedRunningAgent_recentConnection_isAssignable() throws Exception {
    long agent = managedAgent("av-mrc", "RUN", "RUNNING", true, null);
    seedLastSeenMinutesAgo(agent, 1);

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("online").asBoolean()).isTrue();
    assertThat(j.get("assignable").asBoolean()).isTrue();
    assertThat(j.get("reason").isNull()).isTrue();
  }

  /** 접속 15분 창의 경계 — 14분 전은 접속, 16분 전은 OFFLINE(비managed 외부 AI). */
  @Test
  void connectionWindowBoundary_14minOnline_16minOffline() throws Exception {
    long in = externalAgent("av-w14");
    long out = externalAgent("av-w16");
    seedLastSeenMinutesAgo(in, 14);
    seedLastSeenMinutesAgo(out, 16);

    JsonNode body = avail(me, in, out);

    assertThat(body.get("agents").get(0).get("online").asBoolean()).isTrue();
    assertThat(body.get("agents").get(0).get("assignable").asBoolean()).isTrue();
    assertThat(body.get("agents").get(1).get("online").asBoolean()).isFalse();
    assertThat(body.get("agents").get(1).get("reason").asString()).isEqualTo("OFFLINE");
  }

  /** 서버 안(INTERNAL) AI → online null, OFFLINE 아님. */
  @Test
  void internalAgent_onlineNull_notOffline() throws Exception {
    long agent = createAgentUserWithMembership("av-int");

    JsonNode j = avail(me, agent).get("agents").get(0);

    assertThat(j.get("agentRuntime").asString()).isEqualTo("INTERNAL");
    assertThat(j.get("online").isNull()).isTrue();
    assertThat(j.get("assignable").asBoolean()).isTrue();
    assertThat(j.get("reason").isNull()).isTrue();
  }

  /** 빈 문자열·공백뿐이면 무시하고 남은 것이 0명이라 400, 하나라도 남으면 200. */
  @Test
  void blankUsernamesOnly_rejected400() throws Exception {
    assertThat(statusOfParam("")).isEqualTo(400);
    assertThat(statusOfParam(" , ,")).isEqualTo(400);
    assertThat(status("/api/v1/ai-agents/availability")).isEqualTo(400);
    assertThat(statusOfParam(",x, ")).isEqualTo(200);
  }

  // ---------------------------------------------------------------- 시드·요청 도우미

  private static String key(String prefix) {
    return uniqueProjectKey(prefix);
  }

  private long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    grantUserRole(id);
    return id;
  }

  private long externalAgent(String prefix) {
    long id = createAgentUserWithMembership(prefix);
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    return id;
  }

  /**
   * 실행 설정이 있는 AI — desired·phase·acceptNewWork·slotLimit 을 정한다(config.model=opus, 템플릿 claude-code).
   */
  private long managedAgent(
      String prefix, String desired, String phase, boolean accept, Integer slotLimit) {
    long id = externalAgent(prefix);
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, id)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, desired)
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .set(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK, accept)
        .set(AGENT_RUNTIME_SETTING.SLOT_LIMIT, slotLimit == null ? null : slotLimit.shortValue())
        .set(AGENT_RUNTIME_SETTING.CONFIG, org.jooq.JSONB.valueOf("{\"model\":\"opus\"}"))
        .execute();
    // 외부 AI 는 접속이 있어야 OFFLINE 이 아니다 — 기본은 1분 전 접속(다른 시각이 필요한 테스트가 덮어쓴다).
    seedLastSeenMinutesAgo(id, 1);
    return id;
  }

  private void seedLastSeenMinutesAgo(long agent, int minutes) {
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

  private long issue(long project) {
    return IssueSeeds.insert(
            issueRepository, baseDsl, project, nextNumber++, "이슈", null, "MID", null, me)
        .id();
  }

  private void work(long issueId, long workerId, String state, Instant at) {
    work(issueId, workerId, state, "claude-code", null, at);
  }

  /** 도구·note 를 정한 작업 행 — 쉬는·줄 대기·자리 대기 행도 만든다. COMPLETED 면 끝난 시각을 넣는다. */
  private void work(
      long issueId, long workerId, String state, String tool, String note, Instant at) {
    boolean ended = "COMPLETED".equals(state);
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, workerId)
        .set(AGENT_WORK.TOOL, tool)
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.NOTE, note)
        .set(AGENT_WORK.UPDATED_AT, at.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.STATE_CHANGED_AT, at.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.ENDED_AT, ended ? at.atOffset(ZoneOffset.UTC) : null)
        .execute();
  }

  /**
   * 즉시 적용으로 generation 이 2 로 올랐는데 관찰은 1 이고, generation 1 의 옛 Pod 가 칸 막힘을 보고한 상태. podStartedAt·
   * reportedPodStartedAt 은 막힘을 보고한 Pod 와 지금 Pod 의 시작 시각(null 이면 모름).
   */
  private void applyNowWithOldPodBlock(
      long agent,
      OffsetDateTime blockedAt,
      OffsetDateTime podStartedAt,
      OffsetDateTime reportedPodStartedAt) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.APPLY_MODE, "NOW")
        .set(AGENT_RUNTIME_SETTING.GENERATION, 2L)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, 1L)
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "옛 Pod 칸 막힘")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, blockedAt)
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_GENERATION, 1L)
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_POD_STARTED_AT, podStartedAt)
        .set(AGENT_RUNTIME_SETTING.REPORTED_POD_STARTED_AT, reportedPodStartedAt)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  private String username(long id) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(id)).fetchOne(USER.USERNAME);
  }

  private static String url(String... names) {
    return "/api/v1/ai-agents/availability?usernames=" + String.join(",", names);
  }

  /** 호출자 caller 로 ids 의 username 을 물어 응답을 받는다. */
  private JsonNode avail(long caller, long... ids) throws Exception {
    String[] names = new String[ids.length];
    for (int i = 0; i < ids.length; i++) names[i] = username(ids[i]);
    return getJson(url(names), caller);
  }

  private int status(String url) throws Exception {
    return mvc.perform(get(url).header("Authorization", bearer(me)))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  /** 쿼리 인코딩 없이 파라미터 값을 그대로 실어 부른다(공백 포함 값 검증용). */
  private int statusOfParam(String usernames) throws Exception {
    return mvc.perform(
            get("/api/v1/ai-agents/availability")
                .param("usernames", usernames)
                .header("Authorization", bearer(me)))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  private String bearer(long caller) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(caller, "user-" + caller, 1L);
  }

  private JsonNode getJson(String url, long caller) throws Exception {
    var res =
        mvc.perform(get(url).header("Authorization", bearer(caller))).andReturn().getResponse();
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    return om.readTree(body);
  }
}
