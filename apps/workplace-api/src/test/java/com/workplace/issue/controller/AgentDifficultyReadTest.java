package com.workplace.issue.controller;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 맡을 수 있는 난이도 조회 칸(WP-2245) — 가용성(GET /ai-agents/availability)·구성원(GET /members, /members/{id})·관리자
 * AI 목록(GET /admin/agents)이 저장 값 또는 도구 기본값(managed 는 템플릿, 외부는 마지막 보고 도구)을 같은 규칙으로 싣는지 HTTP JSON 으로
 * 확인한다. 사람 행에는 두 칸이 없고, 다른 워크스페이스 AI 는 보이지 않는다.
 */
@Transactional
class AgentDifficultyReadTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  /** 호출자(사람) — 일반 구성원. */
  private long me;

  /** 관리자 목록을 부르는 관리자. */
  private long admin;

  private long projectId;
  private int nextNumber = 1;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    me = withMembership(createHuman("dr-me"));
    projectId =
        projectService
            .create(me, new CreateProjectRequest(uniqueProjectKey("DR"), "P-dr", "x"))
            .id();
    admin = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    TestFixtures.addMember(dsl, admin, 1L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** opencode 로 작업을 보고한 외부 AI — 저장 값이 없으면 LOW/DEFAULT. */
  @Test
  void availability_has_difficulty_default_from_reported_tool() throws Exception {
    long agent = externalAgent("dr-oc");
    report(agent, "opencode");

    JsonNode j = avail(agent);

    assertThat(j.get("maxDifficulty").asString()).isEqualTo("LOW");
    assertThat(j.get("maxDifficultySource").asString()).isEqualTo("DEFAULT");
  }

  /** 저장 값 HIGH 가 도구 기본값(opencode → LOW)을 이긴다 — HIGH/SET. */
  @Test
  void availability_set_overrides() throws Exception {
    long agent = externalAgent("dr-set");
    report(agent, "opencode");
    store(agent, "HIGH");

    JsonNode j = avail(agent);

    assertThat(j.get("maxDifficulty").asString()).isEqualTo("HIGH");
    assertThat(j.get("maxDifficultySource").asString()).isEqualTo("SET");
  }

  /** 구성원 단건 — AI 행에 두 칸(claude-code 보고 → HIGH/DEFAULT). */
  @Test
  void member_get_ai_row_has_fields() throws Exception {
    long agent = externalAgent("dr-mg");
    report(agent, "claude-code");

    JsonNode j = getJson("/api/v1/members/" + agent);

    assertThat(j.get("maxDifficulty").asString()).isEqualTo("HIGH");
    assertThat(j.get("maxDifficultySource").asString()).isEqualTo("DEFAULT");
  }

  /** 구성원 검색(AGENT) — 목록 행에도 두 칸(저장 MID → MID/SET). */
  @Test
  void member_search_agent_has_fields() throws Exception {
    long agent = externalAgent("dr-ms");
    report(agent, "opencode");
    store(agent, "MID");

    JsonNode body = getJson("/api/v1/members?kind=AGENT&search=" + username(agent));

    JsonNode row = rowOf(body.get("content"), "userId", agent);
    assertThat(row).isNotNull();
    assertThat(row.get("maxDifficulty").asString()).isEqualTo("MID");
    assertThat(row.get("maxDifficultySource").asString()).isEqualTo("SET");
  }

  /** 사람 행은 단건·목록 모두 두 칸의 키 자체가 없다. */
  @Test
  void member_human_row_has_no_fields() throws Exception {
    JsonNode one = getJson("/api/v1/members/" + me);
    assertThat(one.has("maxDifficulty")).isFalse();
    assertThat(one.has("maxDifficultySource")).isFalse();

    JsonNode body = getJson("/api/v1/members?search=" + username(me));
    JsonNode row = rowOf(body.get("content"), "userId", me);
    assertThat(row).isNotNull();
    assertThat(row.has("maxDifficulty")).isFalse();
    assertThat(row.has("maxDifficultySource")).isFalse();
  }

  /** 도구 보고가 없는 외부 AI — MID/DEFAULT, 관리자 목록의 difficultyTool 은 null(키는 있음). */
  @Test
  void external_without_tool_is_mid() throws Exception {
    long agent = externalAgent("dr-none");

    JsonNode a = avail(agent);
    assertThat(a.get("maxDifficulty").asString()).isEqualTo("MID");
    assertThat(a.get("maxDifficultySource").asString()).isEqualTo("DEFAULT");

    JsonNode m = getJson("/api/v1/members/" + agent);
    assertThat(m.get("maxDifficulty").asString()).isEqualTo("MID");

    JsonNode row = adminRow(agent);
    assertThat(row.get("maxDifficulty").asString()).isEqualTo("MID");
    assertThat(row.get("maxDifficultySource").asString()).isEqualTo("DEFAULT");
    assertThat(row.get("defaultMaxDifficulty").asString()).isEqualTo("MID");
    assertThat(row.has("difficultyTool")).isTrue();
    assertThat(row.get("difficultyTool").isNull()).isTrue();
  }

  /** managed AI 는 마지막 보고 도구가 아니라 템플릿 이름(opencode)으로 기본값 — LOW. */
  @Test
  void managed_uses_template() throws Exception {
    long agent = managedAgent("dr-man", "opencode");
    // 보고 도구가 claude-code 여도 managed 는 템플릿을 따른다.
    report(agent, "claude-code");

    JsonNode a = avail(agent);
    assertThat(a.get("maxDifficulty").asString()).isEqualTo("LOW");
    assertThat(a.get("maxDifficultySource").asString()).isEqualTo("DEFAULT");

    JsonNode m = getJson("/api/v1/members/" + agent);
    assertThat(m.get("maxDifficulty").asString()).isEqualTo("LOW");

    JsonNode row = adminRow(agent);
    assertThat(row.get("maxDifficulty").asString()).isEqualTo("LOW");
    assertThat(row.get("difficultyTool").asString()).isEqualTo("opencode");
  }

  /** 관리자 목록 — 저장 HIGH 여도 defaultMaxDifficulty 는 도구 기본값(opencode → LOW), difficultyTool 은 도구 이름. */
  @Test
  void admin_list_has_default_and_tool() throws Exception {
    long agent = externalAgent("dr-adm");
    report(agent, "opencode");
    store(agent, "HIGH");

    JsonNode row = adminRow(agent);

    assertThat(row.get("maxDifficulty").asString()).isEqualTo("HIGH");
    assertThat(row.get("maxDifficultySource").asString()).isEqualTo("SET");
    assertThat(row.get("defaultMaxDifficulty").asString()).isEqualTo("LOW");
    assertThat(row.get("difficultyTool").asString()).isEqualTo("opencode");
  }

  /** 다른 워크스페이스 AI 는 구성원 단건 404, 가용성 notFound, 관리자 목록에 없음. */
  @Test
  void cross_tenant_not_visible() throws Exception {
    long tenant2 = TestFixtures.createTenant(baseDsl, "ACTIVE");
    long foreign = createAgentUser("dr-foreign");
    TestFixtures.addMember(baseDsl, foreign, tenant2);
    store(foreign, "HIGH");
    String name = username(foreign);

    assertThat(status("/api/v1/members/" + foreign)).isEqualTo(404);

    JsonNode body = getJson("/api/v1/ai-agents/availability?usernames=" + name);
    assertThat(body.get("agents")).isEmpty();
    assertThat(body.get("notFound").get(0).asString()).isEqualTo(name);

    assertThat(rowOf(adminList(), "id", foreign)).isNull();
  }

  // ---------------------------------------------------------------- 시드·요청 도우미

  private long createHuman(String prefix) {
    long id = TestFixtures.createHuman(dsl);
    dsl.update(USER).set(USER.NAME, prefix).where(USER.ID.eq(id)).execute();
    grantUserRole(id);
    return id;
  }

  private long externalAgent(String prefix) {
    long id = createAgentUserWithMembership(prefix);
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    seedLastSeen(id);
    return id;
  }

  /** 실행 설정(템플릿 template)이 있는 AI — RUN·RUNNING. */
  private long managedAgent(String prefix, String template) {
    long id = externalAgent(prefix);
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, id)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, template)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, "RUN")
        .set(AGENT_RUNTIME_SETTING.PHASE, "RUNNING")
        .set(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK, true)
        .set(AGENT_RUNTIME_SETTING.CONFIG, org.jooq.JSONB.valueOf("{}"))
        .execute();
    return id;
  }

  private void seedLastSeen(long agent) {
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, agent)
        .set(AGENT_CONNECTION.LAST_SEEN_AT, OffsetDateTime.now())
        .onConflict(AGENT_CONNECTION.USER_ID)
        .doNothing()
        .execute();
  }

  private void store(long agent, String value) {
    dsl.update(USER).set(USER.AGENT_MAX_DIFFICULTY, value).where(USER.ID.eq(agent)).execute();
  }

  /** 끝난 작업 보고 한 줄 — X-Agent-Tool 로 보고한 것처럼 도구만 적는다. */
  private void report(long agent, String tool) {
    long issueId =
        IssueSeeds.insert(
                issueRepository, baseDsl, projectId, nextNumber++, "이슈", null, "MID", null, me)
            .id();
    OffsetDateTime now = OffsetDateTime.now();
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, agent)
        .set(AGENT_WORK.TOOL, tool)
        .set(AGENT_WORK.STATE, "COMPLETED")
        .set(AGENT_WORK.UPDATED_AT, now)
        .set(AGENT_WORK.STATE_CHANGED_AT, now)
        .set(AGENT_WORK.ENDED_AT, now)
        .execute();
  }

  private String username(long id) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(id)).fetchOne(USER.USERNAME);
  }

  private JsonNode avail(long agent) throws Exception {
    JsonNode body = getJson("/api/v1/ai-agents/availability?usernames=" + username(agent));
    assertThat(body.get("agents")).hasSize(1);
    return body.get("agents").get(0);
  }

  private JsonNode adminList() throws Exception {
    TenantContext.set(1L);
    var res =
        mvc.perform(
                get("/api/v1/admin/agents")
                    .with(
                        authentication(
                            WebSessionAuth.of(
                                admin, List.of(new SimpleGrantedAuthority("user:write"))))))
            .andReturn()
            .getResponse();
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    return om.readTree(body);
  }

  private JsonNode adminRow(long agent) throws Exception {
    JsonNode row = rowOf(adminList(), "id", agent);
    assertThat(row).isNotNull();
    return row;
  }

  private static JsonNode rowOf(JsonNode array, String idField, long id) {
    for (JsonNode n : array) {
      if (n.get(idField).asLong() == id) return n;
    }
    return null;
  }

  private String bearer() {
    return "Bearer " + jwtTokenProvider.generateAccessToken(me, "user-" + me, 1L);
  }

  private int status(String url) throws Exception {
    return mvc.perform(get(url).header("Authorization", bearer()))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  private JsonNode getJson(String url) throws Exception {
    var res = mvc.perform(get(url).header("Authorization", bearer())).andReturn().getResponse();
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    return om.readTree(body);
  }
}
