package com.workplace.devlink;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_DEV_SYNC;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentruntime.repository.AgentRepoCredentialRepository;
import com.workplace.devlink.service.DevLinkQueryService;
import com.workplace.devlink.service.DevLinkSyncService;
import com.workplace.devlink.service.DevLinkSyncService.SyncOutcome;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import org.jooq.DSLContext;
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
 * WP-2340 이슈 개발 정보 API 테스트 — 동기화 뒤 구성원이 받는 브랜치·커밋·MR(정렬), 연결 없는 이슈, GitHub·동기화 끔, 비구성원 거절,
 * last_error 노출과 토큰 비노출, 다른 테넌트의 프로젝트 키.
 *
 * <p>비공개(TEAM) 프로젝트 하나에 소유자 alice·구성원 bob·토큰을 가진 멤버 AI, 비구성원 carol. {@code @Transactional} 이라 요청과
 * 동기화가 테스트 트랜잭션에 합류하고 끝나면 롤백된다.
 */
@Transactional
class IssueDevelopmentApiTest extends IntegrationTestBase {

  private static final String TOKEN = "glpat-" + "D".repeat(30);
  private static final String API = "/api/v4/projects/team%2Frepo";
  private static final Instant NOW = Instant.parse("2026-12-04T03:00:00Z");

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired AgentRepoCredentialRepository credentialRepository;
  @Autowired EncryptionService encryptionService;
  @Autowired DevLinkSyncService syncService;
  @Autowired DevLinkQueryService queryService;

  private FakeGitLab gitlab;
  private long alice;
  private long bob;
  private long carol;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    gitlab = new FakeGitLab();
    alice = user();
    bob = user();
    carol = user();
    long agent = createAgentUserWithMembership("dev-ai");
    key = uniqueProjectKey("DV");
    projectService.create(alice, new CreateProjectRequest(key, "개발 정보", "x"));
    projectService.addMember(alice, key, new AddMemberRequest(bob, "MEMBER"));
    projectService.addMember(alice, key, new AddMemberRequest(agent, "MEMBER"));
    projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    setRepository(gitlab.baseUrl() + "/team/repo.git");
    credentialRepository.insert(
        agent, "GITLAB", "127.0.0.1", encryptionService.encrypt(TOKEN), alice);
    newIssue("첫째");
    newIssue("둘째");
    newIssue("연결 없음");
  }

  @AfterEach
  void stop() {
    gitlab.close();
  }

  /** ① 구성원은 동기화 뒤 MR·브랜치·커밋을 받고, MR·커밋은 최신순, 브랜치는 이름순이다. 이슈 2 의 것은 섞이지 않는다. */
  @Test
  void member_sees_synced_links_in_order() throws Exception {
    serve(
        "["
            + mr(7, key + "-1 기능", "opened", "feat/a", "2026-12-03T02:00:00Z")
            + ","
            + mr(8, key + "-1 다른 기능", "merged", "feat/b", "2026-12-03T05:00:00Z")
            + ","
            + mr(9, key + "-2 둘째 기능", "opened", "feat/c", "2026-12-03T06:00:00Z")
            + "]",
        "[" + branch("feat/" + key + "-1-b") + "," + branch("feat/" + key + "-1-a") + "]",
        "["
            + commit("c1", key + "-1 처음", "2026-12-01T00:00:00Z")
            + ","
            + commit("c2", key + "-1 나중", "2026-12-02T00:00:00Z")
            + "]");
    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    JsonNode body = development(bob, 1);

    assertThat(body.get("connected").asBoolean()).isTrue();
    assertThat(body.get("enabled").asBoolean()).isTrue();
    assertThat(Instant.parse(body.get("lastSyncedAt").asString())).isEqualTo(NOW);
    assertThat(body.get("lastError").isNull()).isTrue();
    JsonNode mrs = body.get("mergeRequests");
    assertThat(mrs).hasSize(2);
    assertThat(mrs.get(0).get("iid").asLong()).isEqualTo(8);
    assertThat(mrs.get(0).get("state").asString()).isEqualTo("MERGED");
    assertThat(mrs.get(0).get("sourceBranch").asString()).isEqualTo("feat/b");
    assertThat(mrs.get(0).get("targetBranch").asString()).isEqualTo("main");
    assertThat(mrs.get(0).get("pipelineStatus").asString()).isEqualTo("success");
    assertThat(mrs.get(0).get("url").asString()).isEqualTo("https://gl/mr/8");
    assertThat(mrs.get(0).get("author").asString()).isEqualTo("개발자");
    assertThat(Instant.parse(mrs.get(0).get("updatedAt").asString()))
        .isEqualTo(Instant.parse("2026-12-03T05:00:00Z"));
    assertThat(mrs.get(1).get("iid").asLong()).isEqualTo(7);
    JsonNode branches = body.get("branches");
    assertThat(branches).hasSize(2);
    assertThat(branches.get(0).get("name").asString()).isEqualTo("feat/" + key + "-1-a");
    assertThat(branches.get(1).get("name").asString()).isEqualTo("feat/" + key + "-1-b");
    assertThat(branches.get(0).get("url").asString()).startsWith("https://gl/tree/");
    assertThat(branches.get(0).get("committedAt").isNull()).isFalse();
    JsonNode commits = body.get("commits");
    assertThat(commits).hasSize(2);
    assertThat(commits.get(0).get("sha").asString()).isEqualTo("c2");
    assertThat(commits.get(1).get("sha").asString()).isEqualTo("c1");
    assertThat(commits.get(0).get("title").asString()).isEqualTo(key + "-1 나중");
    assertThat(commits.get(0).get("author").asString()).isEqualTo("개발자");
    assertThat(commits.get(0).get("url").asString()).isEqualTo("https://gl/commit/c2");
    assertThat(Instant.parse(commits.get(0).get("committedAt").asString()))
        .isEqualTo(Instant.parse("2026-12-02T00:00:00Z"));
    assertThat(body.toString()).doesNotContain(TOKEN);

    // 이슈 2 에는 MR 9 만 있다.
    JsonNode second = development(bob, 2);
    assertThat(second.get("mergeRequests")).hasSize(1);
    assertThat(second.get("mergeRequests").get(0).get("iid").asLong()).isEqualTo(9);
    assertThat(second.get("branches")).isEmpty();
    assertThat(second.get("commits")).isEmpty();
  }

  /** ② 연결된 것이 없는 이슈는 connected=true 에 세 목록이 빈 배열이다. */
  @Test
  void issue_without_links_has_empty_lists() throws Exception {
    serve("[" + mr(7, key + "-1 기능", "opened", "feat/a", "2026-12-03T02:00:00Z") + "]", "[]", "[]");
    syncService.syncProject(projectId, NOW);

    JsonNode body = development(bob, 3);

    assertThat(body.get("connected").asBoolean()).isTrue();
    assertThat(body.get("enabled").asBoolean()).isTrue();
    assertThat(body.get("mergeRequests").isArray()).isTrue();
    assertThat(body.get("mergeRequests")).isEmpty();
    assertThat(body.get("branches").isArray()).isTrue();
    assertThat(body.get("branches")).isEmpty();
    assertThat(body.get("commits").isArray()).isTrue();
    assertThat(body.get("commits")).isEmpty();
  }

  /** ③ 저장소가 GitHub 이면 connected=false — 이미 저장된 연결이 있어도 목록은 비어 있다. */
  @Test
  void github_repository_is_not_connected() throws Exception {
    serve("[" + mr(7, key + "-1 기능", "opened", "feat/a", "2026-12-03T02:00:00Z") + "]", "[]", "[]");
    syncService.syncProject(projectId, NOW);
    setRepository("https://github.com/team/repo.git");

    JsonNode body = development(bob, 1);

    assertThat(body.get("connected").asBoolean()).isFalse();
    assertThat(body.get("enabled").asBoolean()).isTrue();
    assertThat(body.get("mergeRequests")).isEmpty();
    assertThat(body.get("branches")).isEmpty();
    assertThat(body.get("commits")).isEmpty();
  }

  /** ④ 동기화를 끄면(enabled=false) connected=false, enabled=false 이고 목록은 비어 있다. */
  @Test
  void disabled_sync_is_not_connected() throws Exception {
    serve("[" + mr(7, key + "-1 기능", "opened", "feat/a", "2026-12-03T02:00:00Z") + "]", "[]", "[]");
    syncService.syncProject(projectId, NOW);
    dsl.update(PROJECT_DEV_SYNC)
        .set(PROJECT_DEV_SYNC.ENABLED, false)
        .where(PROJECT_DEV_SYNC.PROJECT_ID.eq(projectId))
        .execute();

    JsonNode body = development(bob, 1);

    assertThat(body.get("connected").asBoolean()).isFalse();
    assertThat(body.get("enabled").asBoolean()).isFalse();
    assertThat(body.get("mergeRequests")).isEmpty();
  }

  /** ⑤ 비공개 프로젝트의 비구성원은 거절된다(없는 프로젝트와 같은 404). */
  @Test
  void non_member_is_rejected() throws Exception {
    serve("[]", "[]", "[]");
    syncService.syncProject(projectId, NOW);

    call(carol, 1).andExpect(status().isNotFound());
  }

  /** ⑥ 동기화가 401 로 실패하면 last_error 가 응답에 실리고, 응답 어디에도 토큰은 없다. 이전 성공 연결은 그대로다. */
  @Test
  void last_error_is_shown_without_token() throws Exception {
    serve("[" + mr(7, key + "-1 기능", "opened", "feat/a", "2026-12-03T02:00:00Z") + "]", "[]", "[]");
    syncService.syncProject(projectId, NOW);
    gitlab.status(API + "/merge_requests", 401, "{\"message\":\"401 Unauthorized " + TOKEN + "\"}");
    assertThat(syncService.syncProject(projectId, NOW.plusSeconds(120)))
        .isEqualTo(SyncOutcome.FAILED);

    String raw =
        call(bob, 1).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    JsonNode body = om.readTree(raw);

    assertThat(body.get("lastError").asString()).contains("401");
    assertThat(raw).doesNotContain(TOKEN);
    assertThat(Instant.parse(body.get("lastSyncedAt").asString())).isEqualTo(NOW);
    assertThat(body.get("mergeRequests")).hasSize(1);
  }

  /** ⑦ 다른 테넌트에서는 이 프로젝트 키가 보이지 않아 404(ProjectNotFoundException)다. */
  @Test
  void project_key_of_another_tenant_is_not_found() {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    TestFixtures.ensureActiveMember(dsl, bob, tenant2);

    useTenant(tenant2);

    assertThatThrownBy(() -> queryService.get(bob, key, 1))
        .isInstanceOf(ProjectNotFoundException.class);
    useTenant(1L);
    assertThat(queryService.get(bob, key, 1).connected()).isTrue();
  }

  // ---- 가짜 GitLab 응답 ----

  /** MR·브랜치·커밋 목록 응답과 MR 단건(파이프라인 success) 응답을 정한다. */
  private void serve(String mrListJson, String branchesJson, String commitsJson) {
    gitlab.json(API + "/merge_requests", mrListJson);
    for (JsonNode m : parse(mrListJson)) {
      gitlab.json(
          API + "/merge_requests/" + m.get("iid").asLong(),
          m.toString().replaceFirst("\\}$", ",\"head_pipeline\":{\"status\":\"success\"}}"));
    }
    gitlab.json(API + "/repository/branches", branchesJson);
    gitlab.json(API + "/repository/commits", commitsJson);
  }

  private JsonNode parse(String json) {
    return om.readTree(json);
  }

  private static String mr(long iid, String title, String state, String source, String updatedAt) {
    return "{\"iid\":"
        + iid
        + ",\"title\":\""
        + title
        + "\",\"state\":\""
        + state
        + "\",\"source_branch\":\""
        + source
        + "\",\"target_branch\":\"main\",\"web_url\":\"https://gl/mr/"
        + iid
        + "\",\"author\":{\"name\":\"개발자\"},\"created_at\":\"2026-12-01T00:00:00Z\""
        + ",\"updated_at\":\""
        + updatedAt
        + "\",\"merged_at\":"
        + ("merged".equals(state) ? "\"" + updatedAt + "\"" : "null")
        + ",\"closed_at\":null}";
  }

  private static String branch(String name) {
    return "{\"name\":\""
        + name
        + "\",\"web_url\":\"https://gl/tree/"
        + name
        + "\",\"commit\":{\"committed_date\":\"2026-12-02T00:00:00Z\"}}";
  }

  private static String commit(String sha, String message, String at) {
    return "{\"id\":\""
        + sha
        + "\",\"title\":\""
        + message
        + "\",\"message\":\""
        + message
        + "\",\"author_name\":\"개발자\",\"web_url\":\"https://gl/commit/"
        + sha
        + "\",\"committed_date\":\""
        + at
        + "\"}";
  }

  // ---- 시드·요청 도우미 ----

  private long user() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private void setRepository(String url) {
    dsl.update(PROJECT).set(PROJECT.REPOSITORY_URL, url).where(PROJECT.ID.eq(projectId)).execute();
  }

  private void newIssue(String title) {
    issueService.create(
        alice, key, new CreateIssueRequest(title, null, null, null, null, null, null, null));
  }

  private JsonNode development(long caller, int number) throws Exception {
    return om.readTree(
        call(caller, number)
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  private ResultActions call(long caller, int number) throws Exception {
    ResultActions r =
        mvc.perform(
            get("/api/v1/projects/" + key + "/issues/" + number + "/development")
                .header(
                    "Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
                .contentType(MediaType.APPLICATION_JSON));
    TenantContext.set(1L);
    return r;
  }
}
