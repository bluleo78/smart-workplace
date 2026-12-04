package com.workplace.devlink.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.devlink.FakeGitLab;
import com.workplace.devlink.config.DevLinkConfig;
import com.workplace.devlink.dto.GitLabBranch;
import com.workplace.devlink.dto.GitLabCommit;
import com.workplace.devlink.dto.GitLabMergeRequest;
import com.workplace.devlink.service.GitLabRepoRef;
import com.workplace.global.json.JsonMappers;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** GitLab 조회 클라이언트 테스트 — 가짜 GitLab(JDK HttpServer)을 상대로 요청 모양·쪽 넘김·실패 처리를 확인한다. */
class GitLabApiClientTest {

  private static final String TOKEN = "glpat-secret-token-123";
  private static final String MRS = "/api/v4/projects/team%2Fsub%2Frepo/merge_requests";
  private static final Instant SINCE = Instant.parse("2026-12-01T00:00:00Z");

  private FakeGitLab gitlab;
  private GitLabApiClient client;
  private GitLabRepoRef ref;

  @BeforeEach
  void setUp() {
    gitlab = new FakeGitLab();
    ref = new GitLabRepoRef(gitlab.baseUrl(), "team/sub/repo", "127.0.0.1");
    client =
        new GitLabApiClient(
            new DevLinkConfig().devLinkHttpClient(), JsonMappers.JACKSON2, Duration.ofSeconds(5));
  }

  @AfterEach
  void tearDown() {
    gitlab.close();
  }

  private static String mr(int iid) {
    return "{\"iid\":" + iid + ",\"title\":\"MR " + iid + "\"}";
  }

  @Test
  void MR_목록_두_쪽을_합치고_토큰과_updated_after_를_싣는다() {
    gitlab.page(MRS, 1, "[" + mr(1) + "," + mr(2) + "]", 2).page(MRS, 2, "[" + mr(3) + "]", null);

    GitLabPage<GitLabMergeRequest> page = client.mergeRequests(ref, TOKEN, SINCE);

    assertThat(page.items()).extracting(GitLabMergeRequest::iid).containsExactly(1L, 2L, 3L);
    assertThat(page.truncated()).isFalse();
    assertThat(gitlab.requests()).hasSize(2);
    assertThat(gitlab.requests()).allSatisfy(r -> assertThat(r.token()).isEqualTo(TOKEN));
    String query = gitlab.requests().get(0).rawQuery();
    assertThat(query)
        .contains("state=all", "order_by=updated_at", "sort=asc", "per_page=100")
        .contains("updated_after=2026-12-01T00%3A00%3A00Z");
    assertThat(gitlab.requests().get(1).rawQuery()).contains("page=2");
  }

  @Test
  void 열한_쪽째가_있으면_열_쪽까지만_받고_truncated_를_세운다() {
    for (int p = 1; p <= 11; p++) {
      gitlab.page(MRS, p, "[" + mr(p) + "]", p + 1);
    }

    GitLabPage<GitLabMergeRequest> page = client.mergeRequests(ref, TOKEN, SINCE);

    assertThat(page.items()).hasSize(10);
    assertThat(page.truncated()).isTrue();
    assertThat(gitlab.requests()).hasSize(10);
  }

  @Test
  void 정확히_열_쪽에서_끝나면_truncated_가_아니다() {
    for (int p = 1; p <= 10; p++) {
      gitlab.page(MRS, p, "[" + mr(p) + "]", p < 10 ? p + 1 : null);
    }

    GitLabPage<GitLabMergeRequest> page = client.mergeRequests(ref, TOKEN, SINCE);

    assertThat(page.items()).hasSize(10);
    assertThat(page.truncated()).isFalse();
  }

  @Test
  void 응답_401_은_토큰_문자열_없이_예외로_알린다() {
    gitlab.status(MRS, 401, "{\"message\":\"echo " + TOKEN + "\"}");

    assertThatThrownBy(() -> client.mergeRequests(ref, TOKEN, SINCE))
        .isInstanceOf(GitLabApiException.class)
        .hasMessageContaining("401")
        .hasMessageContaining("토큰이 거절됐습니다")
        .satisfies(
            e -> assertThat(e.getMessage()).doesNotContain(TOKEN).doesNotContain("updated_after"));
  }

  @Test
  void 응답_404_와_그_밖의_코드는_한국어_한_줄로_알린다() {
    assertThatThrownBy(() -> client.branches(ref, TOKEN))
        .isInstanceOf(GitLabApiException.class)
        .hasMessage(GitLabApiClient.NOT_FOUND_MESSAGE)
        .hasMessageContaining("저장소를 찾을 수 없습니다")
        .hasMessageContaining("하위 경로에 설치한 GitLab 은 지원하지 않습니다");

    gitlab.status("/api/v4/projects/team%2Fsub%2Frepo/repository/commits", 500, "boom");
    assertThatThrownBy(() -> client.commits(ref, TOKEN, SINCE))
        .isInstanceOf(GitLabApiException.class)
        .hasMessage("GitLab 응답 500");
  }

  @Test
  void 리다이렉트는_따라가지_않고_예외로_처리한다() {
    gitlab.redirect(MRS, gitlab.baseUrl() + "/other").json("/other", "[]");

    assertThatThrownBy(() -> client.mergeRequests(ref, TOKEN, SINCE))
        .isInstanceOf(GitLabApiException.class)
        .hasMessage("GitLab 응답 302 — 저장소 주소가 다른 주소로 옮겨졌습니다(프로젝트 설정의 저장소 주소를 확인하세요)")
        .hasMessageNotContaining(TOKEN)
        .hasMessageNotContaining("/other");
    assertThat(gitlab.requests()).extracting(FakeGitLab.Request::rawPath).doesNotContain("/other");
  }

  @Test
  void 서버가_응답하지_않으면_연결_실패_예외다() {
    gitlab.hang(MRS);
    GitLabApiClient quick =
        new GitLabApiClient(
            new DevLinkConfig().devLinkHttpClient(), JsonMappers.JACKSON2, Duration.ofMillis(300));

    assertThatThrownBy(() -> quick.mergeRequests(ref, TOKEN, SINCE))
        .isInstanceOf(GitLabApiException.class)
        .hasMessage("GitLab 에 연결하지 못했습니다");
  }

  @Test
  void 제어문자가_든_토큰은_토큰_노출_없이_예외로_알린다() {
    String bad = "glpat-leak-me\n";

    assertThatThrownBy(() -> client.mergeRequests(ref, bad, SINCE))
        .isInstanceOf(GitLabApiException.class)
        .hasMessage("GitLab 토큰 형식이 올바르지 않습니다")
        .hasNoCause()
        .satisfies(e -> assertThat(e.getMessage()).doesNotContain("glpat-leak-me"));
    assertThat(gitlab.requests()).isEmpty();
  }

  @Test
  void null_과_빈_토큰도_예외로_알린다() {
    assertThatThrownBy(() -> client.branches(ref, null))
        .isInstanceOf(GitLabApiException.class)
        .hasNoCause();
    assertThatThrownBy(() -> client.branches(ref, "  "))
        .isInstanceOf(GitLabApiException.class)
        .hasNoCause();
  }

  @Test
  void 프로젝트_경로의_슬래시를_인코딩해_호출한다() {
    gitlab.json(MRS, "[]");

    client.mergeRequests(ref, TOKEN, SINCE);

    assertThat(gitlab.requests().get(0).rawPath()).isEqualTo(MRS);
  }

  @Test
  void MR_필드를_매핑한다_파이프라인이_없으면_null() {
    gitlab.json(
        MRS,
        """
        [{"iid":7,"title":"로그인 수정","state":"merged","source_branch":"feat/wp-7",
          "target_branch":"main","web_url":"https://gl.example.com/team/sub/repo/-/merge_requests/7",
          "author":{"name":"홍길동"},"created_at":"2026-12-01T01:00:00.000Z",
          "updated_at":"2026-12-02T02:00:00.000+09:00","merged_at":"2026-12-02T03:00:00.000Z",
          "closed_at":null}]
        """);

    GitLabMergeRequest m = client.mergeRequests(ref, TOKEN, SINCE).items().get(0);

    assertThat(m.iid()).isEqualTo(7L);
    assertThat(m.title()).isEqualTo("로그인 수정");
    assertThat(m.state()).isEqualTo("merged");
    assertThat(m.sourceBranch()).isEqualTo("feat/wp-7");
    assertThat(m.targetBranch()).isEqualTo("main");
    assertThat(m.webUrl()).endsWith("/merge_requests/7");
    assertThat(m.authorName()).isEqualTo("홍길동");
    assertThat(m.createdAt()).isEqualTo(Instant.parse("2026-12-01T01:00:00Z"));
    assertThat(m.updatedAt()).isEqualTo(Instant.parse("2026-12-01T17:00:00Z"));
    assertThat(m.mergedAt()).isEqualTo(Instant.parse("2026-12-02T03:00:00Z"));
    assertThat(m.closedAt()).isNull();
    assertThat(m.pipelineStatus()).isNull();
  }

  @Test
  void MR_단건은_head_pipeline_상태를_담는다() {
    gitlab.json(
        MRS + "/7",
        "{\"iid\":7,\"title\":\"t\",\"state\":\"opened\",\"head_pipeline\":{\"status\":\"success\"}}");

    GitLabMergeRequest m = client.mergeRequest(ref, TOKEN, 7);

    assertThat(m.pipelineStatus()).isEqualTo("success");
    assertThat(m.state()).isEqualTo("opened");
  }

  /** 리뷰 후속: 브랜치는 search 로 이름에 키가 든 것만 받는다(전체를 이름순 상한까지만 읽다 뒤쪽을 놓치지 않게). */
  @Test
  void 브랜치_조회는_search_로_좁힐_수_있다() {
    String base = "/api/v4/projects/team%2Fsub%2Frepo/repository";
    gitlab.json(base + "/branches", "[]");

    client.branches(ref, TOKEN, " WP ");
    client.branches(ref, TOKEN, null);
    client.branches(ref, TOKEN);

    assertThat(gitlab.requests().get(0).rawQuery()).isEqualTo("search=WP&per_page=100");
    assertThat(gitlab.requests().get(1).rawQuery()).isEqualTo("per_page=100");
    assertThat(gitlab.requests().get(2).rawQuery()).isEqualTo("per_page=100");
  }

  @Test
  void 브랜치와_커밋_필드를_매핑한다() {
    String base = "/api/v4/projects/team%2Fsub%2Frepo/repository";
    gitlab.json(
        base + "/branches",
        "[{\"name\":\"feat/wp-7\",\"web_url\":\"https://gl/b\",\"commit\":{\"committed_date\":\"2026-12-02T03:00:00.000Z\"}}]");
    gitlab.json(
        base + "/commits",
        "[{\"id\":\"abc123\",\"title\":\"WP-7 수정\",\"message\":\"WP-7 수정\\n\\n본문\",\"author_name\":\"홍길동\",\"web_url\":\"https://gl/c\",\"committed_date\":\"2026-12-02T03:00:00.000Z\"}]");

    GitLabBranch b = client.branches(ref, TOKEN).items().get(0);
    GitLabCommit c = client.commits(ref, TOKEN, SINCE).items().get(0);

    assertThat(b.name()).isEqualTo("feat/wp-7");
    assertThat(b.webUrl()).isEqualTo("https://gl/b");
    assertThat(b.committedAt()).isEqualTo(Instant.parse("2026-12-02T03:00:00Z"));
    assertThat(c.sha()).isEqualTo("abc123");
    assertThat(c.title()).isEqualTo("WP-7 수정");
    assertThat(c.message()).isEqualTo("WP-7 수정\n\n본문");
    assertThat(c.authorName()).isEqualTo("홍길동");
    assertThat(c.webUrl()).isEqualTo("https://gl/c");
    assertThat(c.committedAt()).isEqualTo(Instant.parse("2026-12-02T03:00:00Z"));
    assertThat(gitlab.requests().get(1).rawQuery())
        .contains("all=true", "since=2026-12-01T00%3A00%3A00Z", "per_page=100");
  }
}
