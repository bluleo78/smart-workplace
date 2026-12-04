package com.workplace.devlink.service;

import static com.workplace.jooq.Tables.AGENT_REPO_CREDENTIAL;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_DEV_LINK;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_DEV_SYNC;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.repository.AgentRepoCredentialRepository;
import com.workplace.devlink.FakeGitLab;
import com.workplace.devlink.service.DevLinkSyncService.SyncOutcome;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2340 GitLab 개발 연결 조회·저장 통합 테스트 — 가짜 GitLab({@link FakeGitLab}) 응답으로 {@link
 * DevLinkSyncService#syncProject} 가 브랜치·커밋·MR 을 이슈에 연결·저장하고, MR 상태 전이 이력·커서·실패 처리·토큰 선택·조회 대상 판정이
 * 규칙대로인지 본다.
 *
 * <p>프로젝트(키 무작위) 하나에 이슈 1·2, 프로젝트 멤버 AI 와 그 AI 의 GITLAB 토큰(호스트 127.0.0.1), 저장소 URL 은 가짜 서버의 {@code
 * team/repo}. 서비스는 @Autowired 로 받아 실제 Spring 빈(GitLabApiClient 의 Jackson 3 ObjectMapper 주입 포함)을 쓴다.
 * {@code @Transactional} 이라 서비스의 트랜잭션이 테스트 트랜잭션에 합류하고 끝나면 롤백된다.
 */
@Transactional
class DevLinkSyncServiceTest extends IntegrationTestBase {

  private static final String TOKEN = "glpat-" + "S".repeat(30);
  private static final String API = "/api/v4/projects/team%2Frepo";
  private static final Instant NOW = Instant.parse("2026-12-04T03:00:00Z");

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired AgentRepoCredentialRepository credentialRepository;
  @Autowired EncryptionService encryptionService;
  @Autowired DevLinkSyncService syncService;

  private FakeGitLab gitlab;
  private long owner;
  private long agent;
  private String key;
  private long projectId;
  private long issue1;
  private long issue2;
  private long credentialId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    gitlab = new FakeGitLab();
    owner = human();
    agent = createAgentUserWithMembership("gl-ai");
    key = uniqueProjectKey("DL");
    projectService.create(owner, new CreateProjectRequest(key, "개발 연결", "x"));
    projectService.addMember(owner, key, new AddMemberRequest(agent, "MEMBER"));
    projectId = projectIdOf(key);
    setRepository(projectId, gitlab.baseUrl() + "/team/repo.git");
    issue1 = issueId(newIssue(key, "첫째"));
    issue2 = issueId(newIssue(key, "둘째"));
    credentialId = registerToken(agent, "127.0.0.1", TOKEN);
  }

  @AfterEach
  void stop() {
    gitlab.close();
  }

  /** ① 브랜치·커밋·MR(제목·소스 브랜치)의 키로 이슈마다 행이 생기고, 커서가 채워지며, 가짜 서버가 받은 토큰이 등록한 토큰이다. */
  @Test
  void links_branch_commit_and_mr_to_issues() {
    serve(
        List.of(mr(7, key + "-1 기능 추가", "opened", "feat/" + key + "-2", null, null)),
        List.of(branch("feat/" + lower() + "-1-x"), branch("main")),
        List.of(commit("a1b2c3", key + "-1 수정")));

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    assertThat(kinds(issue1)).containsExactlyInAnyOrder("BRANCH", "COMMIT", "MR");
    assertThat(kinds(issue2)).containsExactly("MR");
    var mrRow =
        dsl.selectFrom(ISSUE_DEV_LINK)
            .where(ISSUE_DEV_LINK.ISSUE_ID.eq(issue1))
            .and(ISSUE_DEV_LINK.KIND.eq("MR"))
            .fetchOne();
    assertThat(mrRow.getExternalId()).isEqualTo("7");
    assertThat(mrRow.getState()).isEqualTo("OPENED");
    assertThat(mrRow.getSourceBranch()).isEqualTo("feat/" + key + "-2");
    assertThat(mrRow.getPipelineStatus()).isEqualTo("success");
    assertThat(mrRow.getProjectId()).isEqualTo(projectId);
    assertThat(syncRow().getLastSyncedAt().toInstant()).isEqualTo(NOW);
    assertThat(syncRow().getLastError()).isNull();
    assertThat(gitlab.requests()).isNotEmpty();
    assertThat(gitlab.requests()).allSatisfy(r -> assertThat(r.token()).isEqualTo(TOKEN));
    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED");
    assertThat(mrHistory(issue2)).containsExactly("MR_OPENED");
  }

  /** ② 같은 응답으로 두 번 동기화해도 행·이력 수가 그대로다(멱등). */
  @Test
  void same_response_twice_is_idempotent() {
    serve(
        List.of(mr(7, key + "-1 기능", "merged", "feat/x", "2026-12-02T00:00:00Z", null)),
        List.of(branch("feat/" + key + "-1")),
        List.of(commit("a1b2c3", key + "-2 수정")));
    syncService.syncProject(projectId, NOW);
    int links = linkCount();
    List<String> history = mrHistory(issue1);

    assertThat(syncService.syncProject(projectId, NOW.plusSeconds(120)))
        .isEqualTo(SyncOutcome.SYNCED);

    assertThat(linkCount()).isEqualTo(links).isEqualTo(3);
    assertThat(mrHistory(issue1)).isEqualTo(history).containsExactly("MR_OPENED", "MR_MERGED");
  }

  /** ③ opened → merged 면 MR_MERGED 1건만 더해지고, 처음 본 MR 이 이미 merged 면 MR_OPENED+MR_MERGED 두 건이다. */
  @Test
  void mr_state_transitions_are_recorded() {
    serve(List.of(mr(7, key + "-1 기능", "opened", "feat/a", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW);
    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED");

    serve(
        List.of(
            mr(7, key + "-1 기능", "merged", "feat/a", "2026-12-03T00:00:00Z", null),
            mr(8, key + "-2 다른 기능", "merged", "feat/b", "2026-12-03T01:00:00Z", null)),
        List.of(),
        List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(120));

    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED", "MR_MERGED");
    assertThat(mrHistory(issue2)).containsExactly("MR_OPENED", "MR_MERGED");
    // 머지 이력의 시각은 GitLab 의 merged_at, 값은 MR 요약 JSON 이다.
    var merged =
        dsl.selectFrom(ISSUE_HISTORY)
            .where(ISSUE_HISTORY.ISSUE_ID.eq(issue1))
            .and(ISSUE_HISTORY.EVENT_TYPE.eq("MR_MERGED"))
            .fetchOne();
    assertThat(merged.getCreatedAt().toInstant()).isEqualTo(Instant.parse("2026-12-03T00:00:00Z"));
    assertThat(merged.getActorId()).isNull();
    assertThat(merged.getToValue()).contains("\"iid\":7").contains("\"source\":\"feat/a\"");
    assertThat(state(issue1, "7")).isEqualTo("MERGED");
  }

  /** ④ 완전한 브랜치 목록에서 사라진 브랜치 행은 지우고, 잘린(11쪽) 목록에서는 지우지 않는다. */
  @Test
  void deletes_branch_rows_only_from_complete_list() {
    serve(
        List.of(),
        List.of(branch("feat/" + key + "-1-x"), branch("feat/" + key + "-2-y")),
        List.of());
    syncService.syncProject(projectId, NOW);
    assertThat(kinds(issue1)).containsExactly("BRANCH");
    assertThat(kinds(issue2)).containsExactly("BRANCH");

    serve(List.of(), List.of(branch("feat/" + key + "-1-x")), List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(120));
    assertThat(kinds(issue1)).containsExactly("BRANCH");
    assertThat(kinds(issue2)).isEmpty();

    // 잘린 목록 — 10쪽까지 받고 11쪽이 더 있다. 그 안에 feat/<키>-1-x 가 없어도 지우지 않는다.
    for (int p = 1; p <= 10; p++) {
      gitlab.page(API + "/repository/branches", p, "[]", p + 1);
    }
    gitlab.page(API + "/repository/branches", 11, "[]", null);
    assertThat(syncService.syncProject(projectId, NOW.plusSeconds(240)))
        .isEqualTo(SyncOutcome.SYNCED);
    assertThat(kinds(issue1)).containsExactly("BRANCH");
  }

  /** ⑤ 가짜 서버가 401 이면 FAILED, last_error 에 401 이 있고 토큰은 없으며 기존 행·커서는 그대로다. */
  @Test
  void unauthorized_keeps_links_and_cursor() {
    serve(List.of(), List.of(branch("feat/" + key + "-1")), List.of());
    syncService.syncProject(projectId, NOW);
    int links = linkCount();

    gitlab.status(API + "/merge_requests", 401, "{\"message\":\"401 Unauthorized " + TOKEN + "\"}");
    assertThat(syncService.syncProject(projectId, NOW.plusSeconds(120)))
        .isEqualTo(SyncOutcome.FAILED);

    var sync = syncRow();
    assertThat(sync.getLastError()).contains("401").doesNotContain(TOKEN);
    assertThat(sync.getLastSyncedAt().toInstant()).isEqualTo(NOW);
    assertThat(sync.getLastAttemptAt().toInstant()).isEqualTo(NOW.plusSeconds(120));
    assertThat(linkCount()).isEqualTo(links).isEqualTo(1);
  }

  /** ⑥ 토큰이 없으면 FAILED + 한국어 오류, GitLab 요청은 0건이다. */
  @Test
  void no_token_fails_without_requests() {
    credentialRepository.revokeById(agent, credentialId);
    serve(List.of(), List.of(), List.of());

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.FAILED);

    assertThat(syncRow().getLastError())
        .isEqualTo("이 저장소 호스트(127.0.0.1)에 쓸 수 있는 GitLab 토큰이 프로젝트 멤버 AI 에게 없습니다");
    assertThat(syncRow().getLastSyncedAt()).isNull();
    assertThat(gitlab.requests()).isEmpty();
  }

  /** ⑦ 프로젝트 멤버가 아닌 AI 의 토큰만 있으면 ⑥ 과 같다. */
  @Test
  void token_of_non_member_agent_is_not_used() {
    credentialRepository.revokeById(agent, credentialId);
    long outsider = createAgentUserWithMembership("gl-out");
    registerToken(outsider, "127.0.0.1", "glpat-" + "O".repeat(30));
    serve(List.of(), List.of(), List.of());

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.FAILED);

    assertThat(syncRow().getLastError()).contains("GitLab 토큰이 프로젝트 멤버 AI 에게 없습니다");
    assertThat(gitlab.requests()).isEmpty();
  }

  /** ⑧ 존재하지 않는 이슈 번호(키-9999)는 무시한다. */
  @Test
  void unknown_issue_numbers_are_ignored() {
    serve(
        List.of(mr(9, key + "-9999 없는 이슈", "opened", "feat/" + key + "-9999", null, null)),
        List.of(branch("feat/" + key + "-9999")),
        List.of(commit("ffff", key + "-9999 와 " + key + "-2 수정")));

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    assertThat(linkCount()).isEqualTo(1);
    assertThat(kinds(issue2)).containsExactly("COMMIT");
  }

  /** ⑨ 토큰을 쓰면 agent_repo_credential.last_used_at 이 채워진다. */
  @Test
  void token_use_touches_last_used_at() {
    serve(List.of(), List.of(), List.of());
    assertThat(lastUsedAt()).isNull();

    syncService.syncProject(projectId, NOW);

    assertThat(lastUsedAt()).isNotNull();
  }

  /** ⑩ 저장소 없음·github.com·enabled=false 프로젝트는 빠지고, 토큰 호스트·gitlab 이름 호스트 프로젝트는 대상이다. */
  @Test
  void eligible_projects() {
    long noRepo = newProject("NR");
    long github = newProject("GH");
    setRepository(github, "https://github.com/team/repo.git");
    long disabled = newProject("DS");
    setRepository(disabled, "https://gitlab.example.com/team/repo.git");
    dsl.insertInto(PROJECT_DEV_SYNC)
        .set(PROJECT_DEV_SYNC.PROJECT_ID, disabled)
        .set(PROJECT_DEV_SYNC.ENABLED, false)
        .execute();
    long named = newProject("GL");
    setRepository(named, "git@gitlab.example.com:team/repo.git");
    long unknownHost = newProject("UH");
    setRepository(unknownHost, "https://git.example.org/team/repo.git");

    List<Long> eligible = syncService.eligibleProjectIds();

    assertThat(eligible).contains(projectId, named);
    assertThat(eligible).doesNotContain(noRepo, github, disabled, unknownHost);
    assertThat(syncService.isConnected(projectId)).isTrue();
    assertThat(syncService.isConnected(disabled)).isFalse();
    assertThat(syncService.isConnected(github)).isFalse();
  }

  /** ⑪ 첫 회차에 없던 커밋이 커서보다 이전 committed_date 로 나중에 목록에 나타나도 다음 회차에 연결된다(커밋 창은 고정 7일 룩백). */
  @Test
  void late_pushed_old_commit_is_linked_by_fixed_lookback() {
    serve(List.of(), List.of(), List.of());
    Instant committed = NOW.minus(Duration.ofDays(3)); // 첫 회차 커서(NOW)보다 한참 이전
    FakeGitLab.CommitEntry entry =
        new FakeGitLab.CommitEntry(commit("late01", key + "-1 늦게 푸시", committed), committed);
    // 첫 회차 — 아직 푸시 전이라 목록에 없다.
    gitlab.commits(API + "/repository/commits", List.of());
    syncService.syncProject(projectId, NOW);
    assertThat(kinds(issue1)).isEmpty();

    // 이후 회차 — 오래된 committed_date 의 커밋이 목록에 나타난다. 커서(NOW) 기준 창이었다면 영영 못 본다.
    gitlab.commits(API + "/repository/commits", List.of(entry));
    syncService.syncProject(projectId, NOW.plusSeconds(120));

    assertThat(kinds(issue1)).containsExactly("COMMIT");
    // 7일보다 오래된 커밋은 창 밖이라 가져오지 않는다.
    Instant ancient = NOW.minus(Duration.ofDays(8));
    gitlab.commits(
        API + "/repository/commits",
        List.of(
            entry,
            new FakeGitLab.CommitEntry(commit("old02", key + "-2 아주 옛날", ancient), ancient)));
    syncService.syncProject(projectId, NOW.plusSeconds(240));
    assertThat(kinds(issue2)).isEmpty();
  }

  /** ⑫ 커밋 창 — 첫 회차는 now-30일, 이후에는 커서와 무관하게 항상 now-7일. MR 은 커서(-1분)를 그대로 쓴다. */
  @Test
  void commit_window_is_30_days_first_then_fixed_7_days() {
    serve(List.of(), List.of(), List.of());
    syncService.syncProject(projectId, NOW);
    syncService.syncProject(projectId, NOW.plusSeconds(3600));

    assertThat(sinces("/repository/commits"))
        .containsExactly(
            NOW.minus(Duration.ofDays(30)).toString(),
            NOW.plusSeconds(3600).minus(Duration.ofDays(7)).toString());
    // MR 은 첫 회차 now-30일, 두 번째는 커서(NOW) 1분 전.
    assertThat(sinces("/merge_requests"))
        .containsExactly(
            NOW.minus(Duration.ofDays(30)).toString(),
            NOW.minus(DevLinkSyncService.CURSOR_OVERLAP).toString());
  }

  /** ⑫-2 커밋 창 — 커서가 7일보다 오래됐으면 커서(-1분) 근처까지 거슬러 읽고, 커서가 최근이면 7일 전이며, 30일보다 더 앞은 읽지 않는다. */
  @Test
  void commit_window_reaches_back_to_stale_cursor_but_not_beyond_30_days() {
    serve(List.of(), List.of(), List.of());
    // 커서가 10일 전 — 오래 실패한 뒤. 그 사이 커밋을 놓치지 않게 커서 근처(10일 전 - 1분)까지 읽는다.
    insertSync(NOW.minus(Duration.ofDays(10)), gitlab.baseUrl() + "/team/repo.git");
    syncService.syncProject(projectId, NOW);
    assertThat(sinces("/repository/commits"))
        .containsExactly(
            NOW.minus(Duration.ofDays(10)).minus(DevLinkSyncService.CURSOR_OVERLAP).toString());

    // 커서가 1분 전 — 7일 전.
    setCursor(NOW.plusSeconds(3600));
    Instant later = NOW.plusSeconds(3660);
    syncService.syncProject(projectId, later);
    assertThat(sinces("/repository/commits"))
        .last()
        .isEqualTo(later.minus(Duration.ofDays(7)).toString());

    // 커서가 40일 전 — 30일보다 이르지 않게.
    setCursor(NOW.minus(Duration.ofDays(40)));
    syncService.syncProject(projectId, NOW);
    assertThat(sinces("/repository/commits"))
        .last()
        .isEqualTo(NOW.minus(Duration.ofDays(30)).toString());
  }

  /**
   * ⑫-3 저장소 주소가 A → B 로 바뀌면 A 의 연결(BRANCH·COMMIT·MR)이 사라지고 B 를 30일 창부터 읽어 연결하며 커서가 새로 잡힌다(이력은 유지).
   */
  @Test
  void repository_change_drops_old_links_and_resyncs_from_scratch() {
    serve(
        List.of(mr(7, key + "-1 기능", "opened", "feat/a", null, null)),
        List.of(branch("feat/" + key + "-1")),
        List.of(commit("a1b2c3", key + "-1 수정")));
    syncService.syncProject(projectId, NOW);
    assertThat(kinds(issue1)).containsExactlyInAnyOrder("BRANCH", "COMMIT", "MR");
    String urlA = gitlab.baseUrl() + "/team/repo.git";
    assertThat(syncRow().getSyncedRepositoryUrl()).isEqualTo(urlA);

    // 저장소 B — 커서(NOW)보다 오래전에 갱신된 MR 9 만 있다.
    String apiB = "/api/v4/projects/team%2Fother";
    Mr old = mr(9, key + "-2 옛 MR", "opened", "feat/b", null, null, "2026-11-20T00:00:00Z");
    gitlab.json(apiB + "/merge_requests", "[" + old.listJson() + "]");
    gitlab.json(apiB + "/merge_requests/9", old.detailJson());
    gitlab.json(apiB + "/repository/branches", "[]");
    gitlab.json(apiB + "/repository/commits", "[]");
    String urlB = gitlab.baseUrl() + "/team/other.git";
    setRepository(projectId, urlB);

    Instant later = NOW.plusSeconds(120);
    assertThat(syncService.syncProject(projectId, later)).isEqualTo(SyncOutcome.SYNCED);

    assertThat(kinds(issue1)).isEmpty();
    assertThat(kinds(issue2)).containsExactly("MR");
    assertThat(state(issue2, "9")).isEqualTo("OPENED");
    assertThat(syncRow().getLastSyncedAt().toInstant()).isEqualTo(later);
    assertThat(syncRow().getSyncedRepositoryUrl()).isEqualTo(urlB);
    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED");
    // B 는 커서가 아니라 처음(30일 창)부터 읽었다.
    assertThat(sinces("%2Fother/merge_requests"))
        .containsExactly(later.minus(Duration.ofDays(30)).toString());
  }

  /** ⑫-4 저장된 주소가 없는(이전 버전) 행은 초기화 없이 현재 주소만 채운다. */
  @Test
  void null_synced_url_is_filled_without_reset() {
    serve(List.of(mr(7, key + "-1 기능", "opened", "feat/a", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW);
    dsl.update(PROJECT_DEV_SYNC)
        .setNull(PROJECT_DEV_SYNC.SYNCED_REPOSITORY_URL)
        .where(PROJECT_DEV_SYNC.PROJECT_ID.eq(projectId))
        .execute();

    syncService.syncProject(projectId, NOW.plusSeconds(120));

    assertThat(kinds(issue1)).containsExactly("MR");
    assertThat(syncRow().getSyncedRepositoryUrl()).isEqualTo(gitlab.baseUrl() + "/team/repo.git");
    // 초기화하지 않았으므로 MR 은 커서(-1분)부터 읽었다.
    assertThat(sinces("/merge_requests"))
        .last()
        .isEqualTo(NOW.minus(DevLinkSyncService.CURSOR_OVERLAP).toString());
  }

  /** ⑫-5 255자를 넘는 브랜치 이름(키가 든)도 오류 없이 연결되고 잘려 저장된다. */
  @Test
  void overlong_branch_name_is_clipped_not_failed() {
    String name = "feat/" + key + "-1-" + "x".repeat(300);
    serve(List.of(), List.of(branch(name)), List.of());

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    assertThat(kinds(issue1)).containsExactly("BRANCH");
    String stored =
        dsl.select(ISSUE_DEV_LINK.EXTERNAL_ID)
            .from(ISSUE_DEV_LINK)
            .where(ISSUE_DEV_LINK.ISSUE_ID.eq(issue1))
            .fetchOne(ISSUE_DEV_LINK.EXTERNAL_ID);
    assertThat(stored).hasSize(255).isEqualTo(name.substring(0, 255));
    assertThat(syncRow().getLastError()).isNull();
  }

  /** ⑬ locked(머지 진행 중)는 닫힘이 아니라 열림 — locked → merged 에서 MR_CLOSED 가 생기지 않고 MR_MERGED 가 한 번이다. */
  @Test
  void locked_is_treated_as_opened_not_closed() {
    serve(List.of(mr(7, key + "-1 기능", "locked", "feat/a", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW);
    assertThat(state(issue1, "7")).isEqualTo("OPENED");
    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED");

    serve(
        List.of(mr(7, key + "-1 기능", "merged", "feat/a", "2026-12-03T00:00:00Z", null)),
        List.of(),
        List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(120));

    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED", "MR_MERGED");
  }

  /** ⑭ opened → closed 는 MR_CLOSED 한 건, closed → opened(다시 열림)는 MR_OPENED 가 추가된다. */
  @Test
  void closed_and_reopened_are_recorded() {
    serve(List.of(mr(7, key + "-1 기능", "opened", "feat/a", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW);

    serve(
        List.of(mr(7, key + "-1 기능", "closed", "feat/a", null, "2026-12-03T00:00:00Z")),
        List.of(),
        List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(120));
    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED", "MR_CLOSED");
    assertThat(state(issue1, "7")).isEqualTo("CLOSED");

    serve(List.of(mr(7, key + "-1 기능", "opened", "feat/a", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(240));
    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED", "MR_CLOSED", "MR_OPENED");
    assertThat(state(issue1, "7")).isEqualTo("OPENED");
  }

  /** ⑮ MR 목록이 잘리면(10쪽 상한) 커서는 now 가 아니라 마지막으로 받은 MR 의 갱신 시각이다. */
  @Test
  void truncated_mr_list_advances_cursor_only_to_last_received_mr() {
    Mr last = mr(7, key + "-1 기능", "opened", "feat/a", null, null, "2026-12-03T05:00:00Z");
    serve(List.of(last), List.of(), List.of());
    // 10쪽까지 받고 11쪽이 더 있다 — 첫 쪽만 MR 이 있고 나머지는 빈 쪽.
    gitlab.page(API + "/merge_requests", 1, "[" + last.listJson() + "]", 2);
    for (int p = 2; p <= 10; p++) {
      gitlab.page(API + "/merge_requests", p, "[]", p + 1);
    }

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    assertThat(syncRow().getLastSyncedAt().toInstant())
        .isEqualTo(Instant.parse("2026-12-03T05:00:00Z"));
    assertThat(syncRow().getLastError()).isNull();
    assertThat(kinds(issue1)).containsExactly("MR");
  }

  /**
   * ⑮-2 리뷰 후속: 잘린 MR 목록이 모두 겹침 구간(커서 -1분 ~ 커서) 안이면 커서는 마지막 MR 시각이 아니라 거기에 겹침을 더한 값이다 — 아니면 다음 회차가
   * 같은 MR 을 되풀이해 받아 영영 나아가지 못한다.
   */
  @Test
  void truncated_mr_list_inside_overlap_still_advances_cursor() {
    Instant cursor = NOW.minus(Duration.ofHours(1));
    insertSync(cursor, gitlab.baseUrl() + "/team/repo.git");
    Instant updated = cursor.minusSeconds(30); // 조회 시작(cursor-1분)보다는 뒤, 커서보다는 앞
    Mr last = mr(7, key + "-1 기능", "opened", "feat/a", null, null, updated.toString());
    serve(List.of(last), List.of(), List.of());
    gitlab.page(API + "/merge_requests", 1, "[" + last.listJson() + "]", 2);
    for (int p = 2; p <= 10; p++) {
      gitlab.page(API + "/merge_requests", p, "[]", p + 1);
    }

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    // 커서가 옛 커서보다 앞으로 나아가고, 다음 조회 시작(커서-1분)이 마지막으로 받은 MR 시각이 된다.
    assertThat(syncRow().getLastSyncedAt().toInstant())
        .isEqualTo(updated.plus(DevLinkSyncService.CURSOR_OVERLAP))
        .isAfter(cursor);
  }

  /** ⑮-3 잘린 목록의 커서 계산 — 겹침 밖이면 마지막 MR 시각 그대로, 겹침 안이면 겹침을 더하며, 어느 쪽이든 now 를 넘지 않는다. */
  @Test
  void truncated_cursor_rules() {
    Instant since = Instant.parse("2026-12-03T00:00:00Z");
    Instant now = Instant.parse("2026-12-04T00:00:00Z");
    // 겹침 밖 — 마지막 MR 시각 그대로(다음 조회는 그 -1분부터).
    assertThat(DevLinkSyncService.truncatedCursor(since.plusSeconds(600), since, now))
        .isEqualTo(since.plusSeconds(600));
    // 겹침 안(조회 시작 + 30초) — 겹침을 더해 다음 조회 시작이 마지막 MR 시각이 되게 한다.
    assertThat(DevLinkSyncService.truncatedCursor(since.plusSeconds(30), since, now))
        .isEqualTo(since.plusSeconds(90));
    // now 를 넘지 않는다.
    assertThat(DevLinkSyncService.truncatedCursor(now.minusSeconds(10), now.minusSeconds(20), now))
        .isEqualTo(now);
  }

  /** ⑯ 리뷰 후속: MR 제목·소스 브랜치에서 이슈 키가 빠지거나 다른 이슈로 바뀌면 옛 이슈의 MR 행이 지워진다(이력은 남는다). */
  @Test
  void mr_row_is_removed_from_issue_when_key_leaves_title_or_moves() {
    serve(List.of(mr(7, key + "-1 기능", "opened", "feat/x", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW);
    assertThat(kinds(issue1)).containsExactly("MR");

    // 다른 이슈로 옮겨 적음 — 이슈 1 에서는 사라지고 이슈 2 에 생긴다.
    serve(List.of(mr(7, key + "-2 기능", "opened", "feat/x", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(120));
    assertThat(kinds(issue1)).isEmpty();
    assertThat(kinds(issue2)).containsExactly("MR");

    // 키를 아예 뺌 — 이슈 2 에서도 사라진다. 지난 이력(MR_OPENED)은 그대로다.
    serve(List.of(mr(7, "무관한 제목", "opened", "feat/x", null, null)), List.of(), List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(240));
    assertThat(kinds(issue2)).isEmpty();
    assertThat(mrHistory(issue1)).containsExactly("MR_OPENED");
    assertThat(mrHistory(issue2)).containsExactly("MR_OPENED");
  }

  /** ⑰ 리뷰 후속: 커밋 목록이 쪽 상한에서 잘리면 동기화는 성공이지만 last_error 에 경고가 남고, 완전한 목록을 받는 다음 회차가 지운다. */
  @Test
  void truncated_commit_list_leaves_warning_until_next_complete_sync() {
    serve(List.of(), List.of(), List.of(commit("a1b2c3", key + "-1 수정")));
    for (int p = 1; p <= 10; p++) {
      gitlab.page(API + "/repository/commits", p, "[]", p + 1);
    }
    gitlab.page(API + "/repository/commits", 11, "[]", null);

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);
    assertThat(syncRow().getLastError()).isEqualTo(DevLinkSyncService.COMMITS_TRUNCATED_WARNING);
    assertThat(syncRow().getLastSyncedAt().toInstant()).isEqualTo(NOW);

    serve(List.of(), List.of(), List.of(commit("a1b2c3", key + "-1 수정")));
    assertThat(syncService.syncProject(projectId, NOW.plusSeconds(120)))
        .isEqualTo(SyncOutcome.SYNCED);
    assertThat(syncRow().getLastError()).isNull();
    assertThat(kinds(issue1)).containsExactly("COMMIT");
  }

  /** ⑱ 리뷰 후속: 브랜치는 프로젝트 키로 좁혀(search) 읽는다 — 대소문자 무시 여부를 몰라 입력 그대로와 소문자로 모두 조회하고 이름으로 합친다. */
  @Test
  void branches_are_requested_with_project_key_search() {
    serve(List.of(), List.of(branch("feat/" + lower() + "-1-x")), List.of());

    syncService.syncProject(projectId, NOW);

    // 소문자 키만 든 이름이 첫 조회에 왔다 = 서버가 대소문자를 무시한다 — 한 번으로 끝난다.
    assertThat(branchSearches()).containsExactly("search=" + key + "&per_page=100");
    assertThat(kinds(issue1)).containsExactly("BRANCH");

    // 첫 조회 결과가 입력 그대로의 키로만 이루어져 있으면 소문자 키로 한 번 더 조회해 합친다(같은 이름은 한 행).
    serve(List.of(), List.of(branch("feat/" + key + "-2-y")), List.of());
    syncService.syncProject(projectId, NOW.plusSeconds(120));
    assertThat(branchSearches())
        .containsExactly(
            "search=" + key + "&per_page=100",
            "search=" + key + "&per_page=100",
            "search=" + lower() + "&per_page=100");
    assertThat(kinds(issue2)).containsExactly("BRANCH");
    assertThat(branchLinkCount(issue1)).isZero();
  }

  // ---- 가짜 GitLab 응답 ----

  /**
   * 가짜 서버가 받은 목록 요청({@code suffix} 로 끝나는 경로)의 {@code since}/{@code updated_after} 값(디코딩, 받은 순서).
   */
  private List<String> sinces(String suffix) {
    String param = suffix.contains("commits") ? "since=" : "updated_after=";
    List<String> out = new ArrayList<>();
    for (FakeGitLab.Request r : gitlab.requests()) {
      if (!r.rawPath().endsWith(suffix) || r.rawQuery() == null) continue;
      for (String pair : r.rawQuery().split("&")) {
        if (pair.startsWith(param)) {
          out.add(URLDecoder.decode(pair.substring(param.length()), StandardCharsets.UTF_8));
        }
      }
    }
    return out;
  }

  /** 가짜 서버가 받은 브랜치 목록 요청의 쿼리(받은 순서). */
  private List<String> branchSearches() {
    return gitlab.requests().stream()
        .filter(r -> r.rawPath().endsWith("/repository/branches"))
        .map(FakeGitLab.Request::rawQuery)
        .toList();
  }

  private int branchLinkCount(long issueId) {
    return dsl.fetchCount(
        ISSUE_DEV_LINK, ISSUE_DEV_LINK.ISSUE_ID.eq(issueId).and(ISSUE_DEV_LINK.KIND.eq("BRANCH")));
  }

  /** MR·브랜치·커밋 목록과 MR 단건(파이프라인 success) 응답을 정한다. */
  private void serve(List<Mr> mrs, List<String> branches, List<String> commits) {
    List<String> mrJson = new ArrayList<>();
    for (Mr m : mrs) {
      mrJson.add(m.listJson());
      gitlab.json(API + "/merge_requests/" + m.iid(), m.detailJson());
    }
    gitlab.json(API + "/merge_requests", "[" + String.join(",", mrJson) + "]");
    gitlab.json(API + "/repository/branches", "[" + String.join(",", branches) + "]");
    gitlab.json(API + "/repository/commits", "[" + String.join(",", commits) + "]");
  }

  /** 가짜 MR 한 건 — 목록 응답 JSON 과 단건(파이프라인 포함) 응답 JSON. */
  private record Mr(long iid, String listJson, String detailJson) {}

  /** MR 응답을 만든다. */
  private static Mr mr(
      long iid, String title, String state, String source, String mergedAt, String closedAt) {
    return mr(iid, title, state, source, mergedAt, closedAt, "2026-12-03T02:00:00Z");
  }

  /** MR 응답을 만든다 — 갱신 시각(updated_at)을 정한다. */
  private static Mr mr(
      long iid,
      String title,
      String state,
      String source,
      String mergedAt,
      String closedAt,
      String updatedAt) {
    String base =
        "\"iid\":"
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
            + quoted(mergedAt)
            + ",\"closed_at\":"
            + quoted(closedAt);
    return new Mr(
        iid, "{" + base + "}", "{" + base + ",\"head_pipeline\":{\"status\":\"success\"}}");
  }

  private static String quoted(String v) {
    return v == null ? "null" : "\"" + v + "\"";
  }

  private static String branch(String name) {
    return "{\"name\":\""
        + name
        + "\",\"web_url\":\"https://gl/tree/"
        + name
        + "\",\"commit\":{\"committed_date\":\"2026-12-02T00:00:00Z\"}}";
  }

  private static String commit(String sha, String message) {
    return commit(sha, message, Instant.parse("2026-12-02T00:00:00Z"));
  }

  /** 커밋 응답 — committed_date 를 정한다. */
  private static String commit(String sha, String message, Instant committedAt) {
    return "{\"id\":\""
        + sha
        + "\",\"title\":\""
        + message
        + "\",\"message\":\""
        + message
        + "\",\"author_name\":\"개발자\",\"web_url\":\"https://gl/commit/"
        + sha
        + "\",\"committed_date\":\""
        + committedAt
        + "\"}";
  }

  // ---- 시드·조회 도우미 ----

  private String lower() {
    return key.toLowerCase(Locale.ROOT);
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private long newProject(String prefix) {
    String k = uniqueProjectKey(prefix);
    projectService.create(owner, new CreateProjectRequest(k, "기타 " + prefix, "x"));
    return projectIdOf(k);
  }

  private long projectIdOf(String projectKey) {
    return dsl.select(PROJECT.ID)
        .from(PROJECT)
        .where(PROJECT.KEY.eq(projectKey))
        .fetchOne(PROJECT.ID);
  }

  private void setRepository(long project, String url) {
    dsl.update(PROJECT).set(PROJECT.REPOSITORY_URL, url).where(PROJECT.ID.eq(project)).execute();
  }

  private int newIssue(String projectKey, String title) {
    return issueService
        .create(
            owner,
            projectKey,
            new CreateIssueRequest(title, null, null, null, null, null, null, null))
        .number();
  }

  private long issueId(int number) {
    return dsl.select(ISSUE.ID)
        .from(ISSUE)
        .where(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.NUMBER.eq(number))
        .fetchOne(ISSUE.ID);
  }

  private long registerToken(long agentUserId, String host, String token) {
    return credentialRepository
        .insert(agentUserId, "GITLAB", host, encryptionService.encrypt(token), owner)
        .id();
  }

  private List<String> kinds(long issueId) {
    return dsl.select(ISSUE_DEV_LINK.KIND)
        .from(ISSUE_DEV_LINK)
        .where(ISSUE_DEV_LINK.ISSUE_ID.eq(issueId))
        .fetch(ISSUE_DEV_LINK.KIND);
  }

  private String state(long issueId, String iid) {
    return dsl.select(ISSUE_DEV_LINK.STATE)
        .from(ISSUE_DEV_LINK)
        .where(ISSUE_DEV_LINK.ISSUE_ID.eq(issueId))
        .and(ISSUE_DEV_LINK.KIND.eq("MR"))
        .and(ISSUE_DEV_LINK.EXTERNAL_ID.eq(iid))
        .fetchOne(ISSUE_DEV_LINK.STATE);
  }

  private int linkCount() {
    return dsl.fetchCount(ISSUE_DEV_LINK, ISSUE_DEV_LINK.PROJECT_ID.eq(projectId));
  }

  /** 이슈의 MR 이력 이벤트(시각·id 순). */
  private List<String> mrHistory(long issueId) {
    return dsl.select(ISSUE_HISTORY.EVENT_TYPE)
        .from(ISSUE_HISTORY)
        .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId))
        .and(ISSUE_HISTORY.EVENT_TYPE.startsWith("MR_"))
        .orderBy(ISSUE_HISTORY.CREATED_AT, ISSUE_HISTORY.ID)
        .fetch(ISSUE_HISTORY.EVENT_TYPE);
  }

  private com.workplace.jooq.tables.records.ProjectDevSyncRecord syncRow() {
    return dsl.selectFrom(PROJECT_DEV_SYNC)
        .where(PROJECT_DEV_SYNC.PROJECT_ID.eq(projectId))
        .fetchOne();
  }

  /** 프로젝트 동기화 커서(last_synced_at)를 주어진 시각으로 옮긴다. */
  private void setCursor(Instant cursor) {
    dsl.update(PROJECT_DEV_SYNC)
        .set(
            PROJECT_DEV_SYNC.LAST_SYNCED_AT,
            OffsetDateTime.ofInstant(cursor, java.time.ZoneOffset.UTC))
        .where(PROJECT_DEV_SYNC.PROJECT_ID.eq(projectId))
        .execute();
  }

  /** 동기화 상태 행을 심는다 — 커서와 마지막으로 읽은 저장소 주소. */
  private void insertSync(Instant cursor, String syncedUrl) {
    dsl.insertInto(PROJECT_DEV_SYNC)
        .set(PROJECT_DEV_SYNC.PROJECT_ID, projectId)
        .set(
            PROJECT_DEV_SYNC.LAST_SYNCED_AT,
            OffsetDateTime.ofInstant(cursor, java.time.ZoneOffset.UTC))
        .set(PROJECT_DEV_SYNC.SYNCED_REPOSITORY_URL, syncedUrl)
        .execute();
  }

  private OffsetDateTime lastUsedAt() {
    return dsl.select(AGENT_REPO_CREDENTIAL.LAST_USED_AT)
        .from(AGENT_REPO_CREDENTIAL)
        .where(AGENT_REPO_CREDENTIAL.ID.eq(credentialId))
        .fetchOne(AGENT_REPO_CREDENTIAL.LAST_USED_AT);
  }
}
