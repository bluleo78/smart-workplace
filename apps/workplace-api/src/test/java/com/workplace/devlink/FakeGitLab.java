package com.workplace.devlink;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;

/**
 * 테스트용 가짜 GitLab 서버(WP-2340). JDK HttpServer 를 임의 포트로 띄워 GitLab REST 응답을 흉내 낸다 — 테스트 의존성을 늘리지 않는다.
 *
 * <p>경로(원본 인코딩 그대로, 예: {@code /api/v4/projects/team%2Frepo/merge_requests})별로 쪽({@code page} 쿼리, 기본
 * 1)마다 JSON·상태 코드·{@code X-Next-Page} 를 정한다. 받은 요청은 {@code PRIVATE-TOKEN} 헤더와 함께 기록한다. 등록되지 않은 경로는
 * 404 를 준다. 테스트마다 새로 만들고 {@link #close()} 로 정리한다.
 */
public final class FakeGitLab implements AutoCloseable {

  /** 기록된 요청 — 경로·쿼리는 디코딩하지 않은 원본이다. */
  public record Request(String method, String rawPath, String rawQuery, String token) {}

  /** 등록된 응답 한 건. */
  private record Reply(int status, String body, String nextPage, String location, boolean hang) {}

  private final HttpServer server;

  /** 커밋 한 건 — 응답 JSON 한 개와 그 커밋의 committed_date(since 비교용). */
  public record CommitEntry(String json, Instant committedAt) {}

  private final Map<String, Reply> replies = new HashMap<>();

  /**
   * 경로별 커밋 목록 — 요청의 {@code since} 쿼리를 committed_date 와 비교해 거른다(실제 GitLab 처럼 푸시 시각이 아니라 커밋 일시 기준).
   */
  private final Map<String, List<CommitEntry>> commitFeeds = new HashMap<>();

  private final List<Request> requests = new CopyOnWriteArrayList<>();
  private final CountDownLatch release = new CountDownLatch(1);

  public FakeGitLab() {
    try {
      server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
    // 데몬 스레드 — 무응답 흉내로 막힌 핸들러가 테스트 JVM 종료를 붙잡지 않게 한다.
    server.setExecutor(
        Executors.newCachedThreadPool(
            r -> {
              Thread t = new Thread(r, "fake-gitlab");
              t.setDaemon(true);
              return t;
            }));
    server.createContext("/", this::handle);
    server.start();
  }

  /** API 기준 주소 — {@code GitLabRepoRef.baseUrl} 로 쓴다. */
  public String baseUrl() {
    return "http://127.0.0.1:" + server.getAddress().getPort();
  }

  /** 기록된 요청 전체(받은 순서). */
  public List<Request> requests() {
    return requests;
  }

  /** 첫 쪽에 200 JSON 을 준다. */
  public FakeGitLab json(String rawPath, String body) {
    return page(rawPath, 1, body, null);
  }

  /** {@code pageNo} 쪽에 200 JSON 을 주고, {@code nextPage} 가 null 이 아니면 {@code X-Next-Page} 로 알린다. */
  public FakeGitLab page(String rawPath, int pageNo, String body, Integer nextPage) {
    replies.put(
        key(rawPath, pageNo),
        new Reply(200, body, nextPage == null ? "" : "" + nextPage, null, false));
    return this;
  }

  /**
   * 커밋 목록 경로를 등록한다 — 응답은 요청의 {@code since}(ISO-8601) 이후에 커밋된 항목만 담는다. 등록은 덮어쓰며, 나중에 항목을 바꿔 「늦게 푸시된
   * 오래된 커밋」을 흉내 낼 수 있다.
   */
  public FakeGitLab commits(String rawPath, List<CommitEntry> entries) {
    commitFeeds.put(rawPath, List.copyOf(entries));
    return this;
  }

  /** 첫 쪽에 지정한 상태 코드와 (응답 본문에 토큰이 새는지 보려는) 본문을 준다. */
  public FakeGitLab status(String rawPath, int status, String body) {
    replies.put(key(rawPath, 1), new Reply(status, body, "", null, false));
    return this;
  }

  /** 첫 쪽에 302 와 {@code Location} 을 준다. */
  public FakeGitLab redirect(String rawPath, String location) {
    replies.put(key(rawPath, 1), new Reply(302, "", "", location, false));
    return this;
  }

  /** 요청을 받고 응답하지 않는다 — 요청 시간 초과 재현. {@link #close()} 가 풀어 준다. */
  public FakeGitLab hang(String rawPath) {
    replies.put(key(rawPath, 1), new Reply(200, "", "", null, true));
    return this;
  }

  private static String key(String rawPath, int pageNo) {
    return rawPath + "#" + pageNo;
  }

  private void handle(HttpExchange ex) throws IOException {
    String rawPath = ex.getRequestURI().getRawPath();
    String rawQuery = ex.getRequestURI().getRawQuery();
    requests.add(
        new Request(
            ex.getRequestMethod(),
            rawPath,
            rawQuery,
            ex.getRequestHeaders().getFirst("PRIVATE-TOKEN")));
    Reply reply = commitFeedReply(rawPath, rawQuery);
    if (reply == null) reply = replies.get(key(rawPath, pageOf(rawQuery)));
    if (reply == null) reply = new Reply(404, "{\"message\":\"404 Not Found\"}", "", null, false);
    if (reply.hang()) {
      try {
        release.await();
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
      ex.close();
      return;
    }
    byte[] bytes = reply.body().getBytes(StandardCharsets.UTF_8);
    ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
    if (!reply.nextPage().isEmpty()) ex.getResponseHeaders().set("X-Next-Page", reply.nextPage());
    if (reply.location() != null) ex.getResponseHeaders().set("Location", reply.location());
    ex.sendResponseHeaders(reply.status(), bytes.length == 0 ? -1 : bytes.length);
    if (bytes.length > 0) {
      try (OutputStream os = ex.getResponseBody()) {
        os.write(bytes);
      }
    }
    ex.close();
  }

  /** 커밋 목록 경로면 since 로 거른 응답(첫 쪽만), 아니면 null. */
  private Reply commitFeedReply(String rawPath, String rawQuery) {
    List<CommitEntry> feed = commitFeeds.get(rawPath);
    if (feed == null || pageOf(rawQuery) != 1) return null;
    Instant since = Instant.MIN;
    if (rawQuery != null) {
      for (String pair : rawQuery.split("&")) {
        if (pair.startsWith("since=")) {
          since = Instant.parse(URLDecoder.decode(pair.substring(6), StandardCharsets.UTF_8));
        }
      }
    }
    final Instant from = since;
    String body =
        "["
            + String.join(
                ",",
                feed.stream()
                    .filter(c -> !c.committedAt().isBefore(from))
                    .map(CommitEntry::json)
                    .toList())
            + "]";
    return new Reply(200, body, "", null, false);
  }

  /** 쿼리의 {@code page} 값 — 없으면 1. */
  private static int pageOf(String rawQuery) {
    if (rawQuery == null) return 1;
    for (String pair : rawQuery.split("&")) {
      if (pair.startsWith("page=")) return Integer.parseInt(pair.substring(5));
    }
    return 1;
  }

  @Override
  public void close() {
    release.countDown();
    server.stop(0);
  }
}
