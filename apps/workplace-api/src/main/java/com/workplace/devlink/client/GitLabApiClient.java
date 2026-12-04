package com.workplace.devlink.client;

import com.workplace.devlink.dto.GitLabBranch;
import com.workplace.devlink.dto.GitLabCommit;
import com.workplace.devlink.dto.GitLabMergeRequest;
import com.workplace.devlink.service.GitLabRepoRef;
import com.workplace.global.util.Texts;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * GitLab REST v4 읽기 전용 조회 클라이언트(WP-2340) — 머지 리퀘스트·브랜치·커밋을 가져온다.
 *
 * <p>인증은 {@code PRIVATE-TOKEN} 헤더. 호출자가 넘긴 {@link HttpClient} 는 리다이렉트를 따라가지 않아야 한다(토큰이 다른 곳으로 새지 않게
 * — {@code DevLinkConfig}). 목록은 {@code X-Next-Page} 를 따라 최대 {@value #MAX_PAGES} 쪽까지 받고, 넘기면 {@link
 * GitLabPage#truncated()} 로 알린다. 실패는 {@link GitLabApiException} 한 종류로 묶는다.
 */
@Component
public class GitLabApiClient {

  /** 한 번의 목록 조회에서 따라가는 최대 쪽 수 — 한 동기화가 GitLab 을 오래 붙들지 않게 한다. */
  static final int MAX_PAGES = 10;

  /** 토큰 형식 오류 메시지 — 토큰 값은 절대 담지 않는다. */
  private static final String INVALID_TOKEN_MESSAGE = "GitLab 토큰 형식이 올바르지 않습니다";

  /**
   * 404 문구 — 저장소 주소가 틀렸거나 토큰이 그 저장소를 볼 수 없을 때 외에, 하위 경로(https://호스트/gitlab/그룹/저장소)에 설치한 GitLab 도
   * 여기로 온다 (API 기준 주소를 호스트까지만 잡는다 — {@link GitLabRepoRef}). 원인을 한 줄에 함께 알린다.
   */
  static final String NOT_FOUND_MESSAGE =
      "GitLab 응답 404 — 저장소를 찾을 수 없습니다(저장소 주소·토큰 권한을 확인하세요. 하위 경로에 설치한 GitLab 은 지원하지 않습니다)";

  /** 요청 하나의 기본 시간 초과. */
  private static final Duration DEFAULT_REQUEST_TIMEOUT = Duration.ofSeconds(15);

  private final HttpClient http;
  private final ObjectMapper objectMapper;
  private final Duration requestTimeout;

  @Autowired
  public GitLabApiClient(
      @Qualifier("gitlabHttpClient") HttpClient http, ObjectMapper objectMapper) {
    this(http, objectMapper, DEFAULT_REQUEST_TIMEOUT);
  }

  /** 요청 시간 초과를 정해 만든다(테스트에서 짧게 줄이는 용도). */
  public GitLabApiClient(HttpClient http, ObjectMapper objectMapper, Duration requestTimeout) {
    this.http = http;
    this.objectMapper = objectMapper;
    this.requestTimeout = requestTimeout;
  }

  /** {@code updatedAfter} 이후 갱신된 MR 을 오래된 갱신 순으로 받는다(목록 응답에는 파이프라인 상태가 없다). */
  public GitLabPage<GitLabMergeRequest> mergeRequests(
      GitLabRepoRef ref, String token, Instant updatedAfter) {
    String query =
        "state=all&order_by=updated_at&sort=asc&updated_after=" + enc(updatedAfter.toString());
    return list(ref, token, "/merge_requests", query, GitLabApiClient::toMergeRequest);
  }

  /** MR 한 건 — 목록에 없는 {@code head_pipeline.status} 까지 담는다. */
  public GitLabMergeRequest mergeRequest(GitLabRepoRef ref, String token, long iid) {
    HttpResponse<String> res = send(URI.create(projectUrl(ref, "/merge_requests/" + iid)), token);
    return toMergeRequest(parse(res.body()));
  }

  /** 브랜치 목록(이름순) — 전체. 저장소가 크면 {@link #branches(GitLabRepoRef, String, String)} 로 좁힌다. */
  public GitLabPage<GitLabBranch> branches(GitLabRepoRef ref, String token) {
    return branches(ref, token, null);
  }

  /**
   * 이름에 {@code search} 가 든 브랜치만(GitLab {@code search} 파라미터 — 부분 일치, 대소문자 무시). 이름순 쪽 상한({@value
   * #MAX_PAGES} 쪽)에서 뒤쪽 브랜치가 잘리지 않게 이슈 키(프로젝트 키)로 좁히는 데 쓴다. {@code search} 가 비면 전체.
   */
  public GitLabPage<GitLabBranch> branches(GitLabRepoRef ref, String token, String search) {
    String term = Texts.stripToNull(search);
    String query = term == null ? null : "search=" + enc(term);
    return list(ref, token, "/repository/branches", query, GitLabApiClient::toBranch);
  }

  /** {@code since} 이후 모든 브랜치의 커밋. */
  public GitLabPage<GitLabCommit> commits(GitLabRepoRef ref, String token, Instant since) {
    String query = "all=true&since=" + enc(since.toString());
    return list(ref, token, "/repository/commits", query, GitLabApiClient::toCommit);
  }

  /** 쪽 넘김 목록 공통 — {@code X-Next-Page} 가 비어 있을 때까지, 최대 {@link #MAX_PAGES} 쪽. */
  private <T> GitLabPage<T> list(
      GitLabRepoRef ref, String token, String suffix, String query, Function<JsonNode, T> mapper) {
    List<T> items = new ArrayList<>();
    int pageNo = 1;
    while (true) {
      HttpResponse<String> res = send(listUrl(ref, suffix, query, pageNo), token);
      JsonNode body = parse(res.body());
      if (!body.isArray()) throw new GitLabApiException("GitLab 응답을 해석하지 못했습니다");
      body.forEach(n -> items.add(mapper.apply(n)));
      String next = res.headers().firstValue("X-Next-Page").orElse("").trim();
      if (next.isEmpty()) return new GitLabPage<>(items, false);
      // 상한에 닿았는데 다음 쪽이 더 있으면 일부만 받은 것이다.
      if (pageNo >= MAX_PAGES) return new GitLabPage<>(items, true);
      pageNo++;
    }
  }

  /** 프로젝트 경로(슬래시 포함)를 한 세그먼트로 인코딩해 프로젝트 하위 API 주소(쿼리 없음)를 만든다. */
  private static String projectUrl(GitLabRepoRef ref, String suffix) {
    return ref.baseUrl() + "/api/v4/projects/" + enc(ref.projectPath()) + suffix;
  }

  /** 목록 API 주소 — 프로젝트 주소에 호출자 쿼리·{@code per_page}·(2쪽부터) {@code page} 를 붙인다. */
  private static URI listUrl(GitLabRepoRef ref, String suffix, String query, int pageNo) {
    StringBuilder sb = new StringBuilder(projectUrl(ref, suffix)).append('?');
    if (query != null) sb.append(query).append('&');
    sb.append("per_page=100");
    if (pageNo > 1) sb.append("&page=").append(pageNo);
    return URI.create(sb.toString());
  }

  /** 쿼리·경로 값 인코딩 — 공백이 '+' 가 아니라 %20 이 되게 한다. */
  private static String enc(String value) {
    return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
  }

  /** 요청을 보내고 2xx 가 아니면 상태별 한국어 메시지로 예외를 던진다. 토큰·URL·본문은 메시지에 넣지 않는다. */
  private HttpResponse<String> send(URI uri, String token) {
    // 토큰을 먼저 검사한다 — 헤더 값 검증 예외는 메시지에 토큰 원문을 담기 때문이다.
    if (!isValidToken(token)) throw new GitLabApiException(INVALID_TOKEN_MESSAGE);
    HttpResponse<String> res;
    try {
      HttpRequest req =
          HttpRequest.newBuilder(uri)
              .GET()
              .timeout(requestTimeout)
              .header("PRIVATE-TOKEN", token)
              .header("Accept", "application/json")
              .build();
      res = http.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new GitLabApiException("GitLab 에 연결하지 못했습니다");
    } catch (IllegalArgumentException e) {
      // 요청 생성·검증 실패 — 메시지에 토큰이 든 채로 올라오므로 원인 예외를 붙이지 않는다.
      throw new GitLabApiException(INVALID_TOKEN_MESSAGE);
    } catch (IOException e) {
      // 연결 거부·시간 초과·DNS 실패 — 원인 예외 메시지에는 URL 이 들어 있을 수 있어 cause 로만 남긴다.
      throw new GitLabApiException("GitLab 에 연결하지 못했습니다", e);
    }
    int status = res.statusCode();
    if (status >= 200 && status < 300) return res;
    if (status == 401) throw new GitLabApiException("GitLab 응답 401 — 토큰이 거절됐습니다");
    if (status == 404) throw new GitLabApiException(NOT_FOUND_MESSAGE);
    // 3xx — 저장소 이동·이름 변경 등. 리다이렉트는 따라가지 않으므로(토큰이 다른 호스트로 새지 않게) 안내 문구만 준다. Location 값은 싣지 않는다.
    if (status >= 300 && status < 400) {
      throw new GitLabApiException(
          "GitLab 응답 " + status + " — 저장소 주소가 다른 주소로 옮겨졌습니다(프로젝트 설정의 저장소 주소를 확인하세요)");
    }
    throw new GitLabApiException("GitLab 응답 " + status);
  }

  /** 토큰이 null·빈 값이거나 줄바꿈 등 제어문자를 포함하면 헤더로 보낼 수 없다(복사하다 끝에 개행이 붙은 경우 등). */
  private static boolean isValidToken(String token) {
    if (token == null || token.isBlank()) return false;
    return token.chars().noneMatch(c -> c < 0x20 || c == 0x7f);
  }

  private JsonNode parse(String body) {
    try {
      return objectMapper.readTree(body);
    } catch (JacksonException e) {
      throw new GitLabApiException("GitLab 응답을 해석하지 못했습니다");
    }
  }

  private static GitLabMergeRequest toMergeRequest(JsonNode n) {
    return new GitLabMergeRequest(
        n.path("iid").asLong(),
        text(n, "title"),
        text(n, "state"),
        text(n, "source_branch"),
        text(n, "target_branch"),
        text(n, "web_url"),
        text(n.path("author"), "name"),
        instant(n, "created_at"),
        instant(n, "updated_at"),
        instant(n, "merged_at"),
        instant(n, "closed_at"),
        text(n.path("head_pipeline"), "status"));
  }

  private static GitLabBranch toBranch(JsonNode n) {
    return new GitLabBranch(
        text(n, "name"), text(n, "web_url"), instant(n.path("commit"), "committed_date"));
  }

  private static GitLabCommit toCommit(JsonNode n) {
    return new GitLabCommit(
        text(n, "id"),
        text(n, "title"),
        text(n, "message"),
        text(n, "author_name"),
        text(n, "web_url"),
        instant(n, "committed_date"));
  }

  /** 문자열 필드 — 없거나 null 이면 null. */
  private static String text(JsonNode n, String field) {
    JsonNode v = n.path(field);
    return v.isNull() || v.isMissingNode() ? null : v.asString();
  }

  /**
   * ISO-8601 시각 필드 — GitLab 은 {@code Z} 또는 {@code +09:00} 오프셋을 주므로 OffsetDateTime 으로 읽는다. 없으면 null.
   */
  private static Instant instant(JsonNode n, String field) {
    String v = Texts.blankToNull(text(n, field));
    if (v == null) return null;
    try {
      return OffsetDateTime.parse(v).toInstant();
    } catch (RuntimeException e) {
      throw new GitLabApiException("GitLab 응답을 해석하지 못했습니다");
    }
  }
}
