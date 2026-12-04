package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.CHAT_MESSAGE;
import static com.workplace.jooq.Tables.CHAT_THREAD;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.ISSUE_LABEL;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.service.IssueClock;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2328 깨우기 판정용 스냅샷 API 통합 테스트 — AI 가 자기 키로 {@code GET /api/v1/agent-runtime/me/wake-snapshot} 을
 * 부르면 서버 쪽 입력의 지문을 받는다. 같은 상태면 같은 지문, 담당·남의 글·멘션·SCHEDULED 행·대기열 이슈·HOLD 전환 뒤에는 다른 지문이고, 내 상태
 * 보고(PUT /me/status)만으로는 지문이 그대로인지 본다. 사람은 403.
 */
@Transactional
class AgentWakeSnapshotApiTest extends IntegrationTestBase {

  private static final String URL = "/api/v1/agent-runtime/me/wake-snapshot";
  private static final String QUEUE = "AI 개발팀";
  private static final OffsetDateTime T0 =
      OffsetDateTime.of(2026, 1, 1, 0, 0, 0, 0, ZoneOffset.UTC);

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper om;
  @Autowired AgentApiKeyService keyService;
  @Autowired ProjectService projectService;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired IssueClock issueClock;

  private long admin;
  private long other;
  private long agent;
  private String key;
  private String projectKey;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    other = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    agent = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    key = keyService.issueManaged(agent, 1L, null, null, "L1").plaintext();
    projectKey = uniqueProjectKey("WS");
    projectId =
        projectService.create(admin, new CreateProjectRequest(projectKey, "깨우기", "x", "TEAM")).id();
    // 스냅샷은 AI 가 읽을 수 있는 프로젝트만 돌려주므로 AI 를 멤버로 둔다.
    projectService.addMember(admin, projectKey, new AddMemberRequest(agent, "MEMBER"));
    TenantContext.set(1L);
    // mention 줄은 「지금」부터 30일 안에 쓴 글만 보므로 시드 시각(T0 근처)이 그 안에 들게 지금을 T0 다음 날로 고정한다.
    doReturn(T0.plusDays(1).toInstant()).when(issueClock).now();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  // ---------------------------------------------------------------- 인증·검증

  /** 사람은 부를 수 없다 — 403 AGENT_ONLY. */
  @Test
  void humanTokenForbidden() throws Exception {
    mvc.perform(
            get(URL)
                .param("project", projectKey)
                .with(authentication(WebSessionAuth.of(admin, List.of()))))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ONLY"));
    useTenant(1L);
  }

  /** project 쿼리가 없으면 400. */
  @Test
  void missingProjectParam() throws Exception {
    useTenant(1L);
    mvc.perform(get(URL).header("Authorization", "Bearer " + key))
        .andExpect(status().isBadRequest());
    useTenant(1L);
  }

  /** 없는 프로젝트 키는 404. */
  @Test
  void unknownProject() throws Exception {
    call("NOPE" + System.nanoTime() % 10000).andExpect(status().isNotFound());
  }

  // ---------------------------------------------------------------- 지문

  /** 아무것도 바뀌지 않으면 두 번 불러도 같은 지문(SHA-256 64자 소문자 hex). */
  @Test
  void stableWhenNothingChanges() throws Exception {
    long i = issue("TODO");
    TestFixtures.seedAssignees(dsl, admin, i, agent);
    String first = fingerprint();
    String second = fingerprint();
    assertThat(second).isEqualTo(first).matches("[0-9a-f]{64}");
  }

  /** 담당 지정 뒤 지문이 바뀐다. */
  @Test
  void changesOnAssignment() throws Exception {
    long i = issue("TODO");
    String before = fingerprint();
    TestFixtures.seedAssignees(dsl, admin, i, agent);
    assertThat(fingerprint()).isNotEqualTo(before);
  }

  /** 내 이슈에 남이 댓글을 달면 지문이 바뀐다. */
  @Test
  void changesOnOthersComment() throws Exception {
    long i = issue("TODO");
    TestFixtures.seedAssignees(dsl, admin, i, agent);
    String before = fingerprint();
    comment(i, other, "봐 주세요", T0.plusMinutes(1));
    assertThat(fingerprint()).isNotEqualTo(before);
  }

  /** 남이 나를 멘션한 챗이 오면(내 이슈가 아니어도) 지문이 바뀐다. */
  @Test
  void changesOnMentionChat() throws Exception {
    long i = issue("TODO");
    String before = fingerprint();
    chat(i, other, T0.plusMinutes(2), List.of(agent));
    assertThat(fingerprint()).isNotEqualTo(before);
  }

  /** SCHEDULED 행이 생기면 지문이 바뀌고 dueAt 은 그 next_run_at. */
  @Test
  void changesOnScheduledRow() throws Exception {
    long i = issue("IN_PROGRESS");
    String before = fingerprint();
    OffsetDateTime next = T0.plusHours(3);
    work(i, "SCHEDULED", T0, next);
    JsonNode after = snapshot();
    assertThat(after.get("fingerprint").asString()).isNotEqualTo(before);
    assertThat(OffsetDateTime.parse(after.get("dueAt").asString()).toInstant())
        .isEqualTo(next.toInstant());
  }

  /** 대기열 라벨이 붙은 열린 이슈가 생기면 지문이 바뀐다. */
  @Test
  void changesOnQueueIssue() throws Exception {
    long label = label(QUEUE);
    String before = fingerprint();
    tag(issue("TODO"), label);
    assertThat(fingerprint()).isNotEqualTo(before);
  }

  /** 「새 작업 받기」를 끄면(HOLD) 지문이 바뀐다. */
  @Test
  void changesOnHold() throws Exception {
    enableRuntime();
    String before = fingerprint();
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK, false)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
    JsonNode after = snapshot();
    assertThat(after.get("fingerprint").asString()).isNotEqualTo(before);
    assertThat(items(after)).contains("action|HOLD");
  }

  /** 내 상태 보고(IDLE·다음 확인 시각)만으로는 지문이 바뀌지 않는다. */
  @Test
  void statusReportDoesNotChange() throws Exception {
    enableRuntime();
    long i = issue("TODO");
    TestFixtures.seedAssignees(dsl, admin, i, agent);
    String before = fingerprint();

    useTenant(1L);
    mvc.perform(
            put("/api/v1/agent-runtime/me/status")
                .header("Authorization", "Bearer " + key)
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    om.writeValueAsString(
                        Map.of(
                            "state", "IDLE",
                            "slot", projectKey,
                            "nextCheckAt", "2026-12-05T00:00:00Z"))))
        .andExpect(status().isOk());
    useTenant(1L);

    assertThat(fingerprint()).isEqualTo(before);
  }

  /** items 에 자리 수와 지금 동작 줄이 실린다 — 설정 행 없는 AI 는 RUN. */
  @Test
  void itemsContainSlotsAndAction() throws Exception {
    assertThat(items(snapshot())).contains("slots|0", "action|RUN");
  }

  // ---------------------------------------------------------------- 도우미

  /** AI 키로 부른다 — 필터가 TenantContext 를 비우므로 앞뒤로 GUC 를 테넌트 1 로 맞춘다. */
  private ResultActions call(String project) throws Exception {
    useTenant(1L);
    ResultActions r =
        mvc.perform(
            get(URL)
                .param("project", project)
                .param("queue", QUEUE)
                .header("Authorization", "Bearer " + key));
    useTenant(1L);
    return r;
  }

  private JsonNode snapshot() throws Exception {
    String body =
        call(projectKey)
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString(StandardCharsets.UTF_8);
    return om.readTree(body);
  }

  private String fingerprint() throws Exception {
    return snapshot().get("fingerprint").asString();
  }

  private static List<String> items(JsonNode snapshot) {
    List<String> out = new java.util.ArrayList<>();
    snapshot.get("items").forEach(n -> out.add(n.asString()));
    return out;
  }

  /** 실행 설정 행을 만든다(AgentStatusReportApiTest 와 같은 방식) — accept_new_work 기본 true. */
  private void enableRuntime() {
    locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("claude-code", null, Map.of(), null));
    settingService.start(admin, agent);
    TenantContext.set(1L);
  }

  /** 범주의 기본 상태로 TASK 이슈를 넣는다 — 담당 지정 이벤트·워크플로우 자동 시작을 피하려고 저장소를 거치지 않는다. */
  private long issue(String category) {
    Long type =
        dsl.select(ISSUE_TYPE_DEF.ID)
            .from(ISSUE_TYPE_DEF)
            .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId).and(ISSUE_TYPE_DEF.NAME.eq("TASK")))
            .fetchSingle(ISSUE_TYPE_DEF.ID);
    Integer max =
        dsl.select(org.jooq.impl.DSL.max(ISSUE.NUMBER))
            .from(ISSUE)
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .fetchOne(0, Integer.class);
    return dsl.insertInto(ISSUE)
        .set(ISSUE.PROJECT_ID, projectId)
        .set(ISSUE.NUMBER, max == null ? 1 : max + 1)
        .set(ISSUE.TITLE, "이슈")
        .set(ISSUE.STATUS, category)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, category))
        .set(ISSUE.TYPE_ID, type)
        .set(ISSUE.REPORTER_ID, admin)
        .returning(ISSUE.ID)
        .fetchOne()
        .getId();
  }

  /** 내 진행 행(ended_at null). */
  private void work(
      long issueId, String state, OffsetDateTime updatedAt, OffsetDateTime nextRunAt) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, agent)
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, updatedAt)
        .set(AGENT_WORK.NEXT_RUN_AT, nextRunAt)
        .execute();
  }

  /** 이슈 챗 글 — 스레드가 없으면 만든다. */
  private void chat(long issueId, long author, OffsetDateTime at, List<Long> mentions) {
    Long thread =
        dsl.select(CHAT_THREAD.ID)
            .from(CHAT_THREAD)
            .where(CHAT_THREAD.ISSUE_ID.eq(issueId))
            .fetchOptional(CHAT_THREAD.ID)
            .orElseGet(
                () ->
                    dsl.insertInto(CHAT_THREAD)
                        .set(CHAT_THREAD.ISSUE_ID, issueId)
                        .returning(CHAT_THREAD.ID)
                        .fetchOne()
                        .getId());
    dsl.insertInto(CHAT_MESSAGE)
        .set(CHAT_MESSAGE.THREAD_ID, thread)
        .set(CHAT_MESSAGE.AUTHOR_ID, author)
        .set(CHAT_MESSAGE.BODY, "글")
        .set(CHAT_MESSAGE.MENTIONS, JSONB.valueOf(mentions.toString()))
        .set(CHAT_MESSAGE.CREATED_AT, at)
        .execute();
  }

  private void comment(long issueId, long author, String body, OffsetDateTime at) {
    dsl.insertInto(ISSUE_COMMENT)
        .set(ISSUE_COMMENT.ISSUE_ID, issueId)
        .set(ISSUE_COMMENT.AUTHOR_ID, author)
        .set(ISSUE_COMMENT.BODY, body)
        .set(ISSUE_COMMENT.CREATED_AT, at)
        .execute();
  }

  private long label(String name) {
    return dsl.insertInto(LABEL)
        .set(LABEL.PROJECT_ID, projectId)
        .set(LABEL.NAME, name)
        .set(LABEL.COLOR_TOKEN, "gray")
        .returning(LABEL.ID)
        .fetchOne()
        .getId();
  }

  private void tag(long issueId, long labelId) {
    dsl.insertInto(ISSUE_LABEL)
        .set(ISSUE_LABEL.ISSUE_ID, issueId)
        .set(ISSUE_LABEL.LABEL_ID, labelId)
        .execute();
  }
}
