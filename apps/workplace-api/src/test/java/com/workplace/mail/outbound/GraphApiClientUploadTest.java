package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.json.JsonMapper;

/** GraphApiClient 업로드 호출(WP-3310) 단위 테스트 — HttpClient 를 모킹해 요청 모양·응답 해석·주소 비노출을 검증한다. */
class GraphApiClientUploadTest {

  /** 사전 인증 업로드 주소 — 쿼리의 비밀 값이 예외·로그에 새면 안 된다. */
  private static final String UPLOAD_URL =
      "https://contoso.sharepoint.com/_api/v2.0/up?tempauth=SECRET-UPLOAD";

  private final M365GraphProperties props = new M365GraphProperties(null, null, null, null);

  private final ListAppender<ILoggingEvent> logs = new ListAppender<>();
  private final Logger logger = (Logger) LoggerFactory.getLogger(GraphApiClient.class);
  private Level previousLevel;

  /** 모든 수준의 로그를 모은다 — debug 로도 주소가 남지 않아야 한다. */
  @BeforeEach
  void captureLogs() {
    previousLevel = logger.getLevel();
    logger.setLevel(Level.DEBUG);
    logs.start();
    logger.addAppender(logs);
  }

  @AfterEach
  void releaseLogs() {
    logger.detachAppender(logs);
    logger.setLevel(previousLevel);
  }

  /** 지정 상태코드·바디를 돌려주는 HttpClient 스텁. */
  @SuppressWarnings("unchecked")
  private static HttpClient clientReturning(int status, String body) throws Exception {
    HttpResponse<String> resp = mock(HttpResponse.class);
    doReturn(status).when(resp).statusCode();
    doReturn(body).when(resp).body();
    HttpClient http = mock(HttpClient.class);
    doReturn(resp).when(http).send(any(), any());
    return http;
  }

  private GraphApiClient api(HttpClient http) {
    return new GraphApiClient(http, JsonMapper.builderWithJackson2Defaults().build(), props);
  }

  /** 보낸 요청 1건을 캡처한다. */
  private static HttpRequest captured(HttpClient http) throws Exception {
    ArgumentCaptor<HttpRequest> cap = ArgumentCaptor.forClass(HttpRequest.class);
    verify(http).send(cap.capture(), any());
    return cap.getValue();
  }

  /** BodyPublisher 를 구독해 요청 본문 바이트를 모은다. */
  private static byte[] bodyOf(HttpRequest req) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    CompletableFuture<Void> done = new CompletableFuture<>();
    req.bodyPublisher()
        .orElseThrow()
        .subscribe(
            new Flow.Subscriber<ByteBuffer>() {
              @Override
              public void onSubscribe(Flow.Subscription s) {
                s.request(Long.MAX_VALUE);
              }

              @Override
              public void onNext(ByteBuffer item) {
                byte[] b = new byte[item.remaining()];
                item.get(b);
                out.writeBytes(b);
              }

              @Override
              public void onError(Throwable t) {
                done.completeExceptionally(t);
              }

              @Override
              public void onComplete() {
                done.complete(null);
              }
            });
    done.get(5, TimeUnit.SECONDS);
    return out.toByteArray();
  }

  @Test
  void chunk_put_sends_content_range_without_authorization() throws Exception {
    HttpClient http = clientReturning(202, "{\"nextExpectedRanges\":[]}");
    api(http).putUploadChunk(UPLOAD_URL, new byte[10], 10_485_760L, 10_485_770L);
    HttpRequest req = captured(http);
    assertThat(req.method()).isEqualTo("PUT");
    assertThat(req.uri().toString()).isEqualTo(UPLOAD_URL);
    assertThat(req.headers().firstValue("Content-Range"))
        .contains("bytes 10485760-10485769/10485770");
    assertThat(req.headers().firstValue("Authorization")).isEmpty();
    assertThat(req.timeout()).contains(GraphApiClient.UPLOAD_TIMEOUT);
    assertThat(bodyOf(req)).hasSize(10);
  }

  @Test
  void chunk_202_returns_next_offset() throws Exception {
    HttpClient http =
        clientReturning(
            202,
            "{\"expirationDateTime\":\"2026-12-24T00:00:00Z\",\"nextExpectedRanges\":[\"26-\"]}");
    var progress = api(http).putUploadChunk(UPLOAD_URL, new byte[26], 0, 128);
    assertThat(progress.nextOffset()).isEqualTo(26L);
    assertThat(progress.item()).isNull();
  }

  @Test
  void empty_ranges_mean_all_received() throws Exception {
    HttpClient http = clientReturning(202, "{\"nextExpectedRanges\":[]}");
    var progress = api(http).putUploadChunk(UPLOAD_URL, new byte[1], 0, 1);
    assertThat(progress.nextOffset()).isNull();
    assertThat(progress.item()).isNull();
  }

  @Test
  void chunk_201_returns_drive_item() throws Exception {
    HttpClient http = clientReturning(201, "{\"id\":\"I1\",\"name\":\"a.txt\"}");
    var progress = api(http).putUploadChunk(UPLOAD_URL, new byte[1], 0, 1);
    assertThat(progress.nextOffset()).isNull();
    assertThat(progress.item().path("id").asString("")).isEqualTo("I1");
  }

  @Test
  void upload_status_reads_200_ranges_as_progress() throws Exception {
    HttpClient http = clientReturning(200, "{\"nextExpectedRanges\":[\"26-99\"]}");
    var progress = api(http).uploadStatus(UPLOAD_URL);
    assertThat(progress.nextOffset()).isEqualTo(26L);
    assertThat(progress.item()).isNull();
    HttpRequest req = captured(http);
    assertThat(req.method()).isEqualTo("GET");
    assertThat(req.headers().firstValue("Authorization")).isEmpty();
    assertThat(req.timeout()).contains(Duration.ofSeconds(30));
  }

  @Test
  void duplicate_range_is_416() throws Exception {
    HttpClient http = clientReturning(416, "{\"error\":{\"code\":\"invalidRange\"}}");
    assertThatThrownBy(() -> api(http).putUploadChunk(UPLOAD_URL, new byte[1], 0, 2))
        .isInstanceOfSatisfying(
            GraphHttpException.class, e -> assertThat(e.status()).isEqualTo(416));
  }

  @Test
  void complete_posts_empty_body_over_http11_without_authorization() throws Exception {
    HttpClient http = clientReturning(201, "{\"id\":\"I1\"}");
    assertThat(api(http).completeUpload(UPLOAD_URL).path("id").asString("")).isEqualTo("I1");
    HttpRequest req = captured(http);
    assertThat(req.method()).isEqualTo("POST");
    assertThat(req.version()).contains(HttpClient.Version.HTTP_1_1);
    assertThat(req.headers().firstValue("Authorization")).isEmpty();
    assertThat(bodyOf(req)).isEmpty();
    // 큰 파일 확정은 오래 걸릴 수 있어 5분 — 인그레스 대기(600초)보다는 짧아야 한다(WP-1519)
    assertThat(req.timeout()).contains(Duration.ofMinutes(5));
  }

  @Test
  void last_chunk_202_without_ranges_means_all_received() throws Exception {
    // 마지막 조각(offset+길이 == 전체)의 202 는 본문이나 nextExpectedRanges 가 없어도 「다 받음」이다
    for (String body :
        new String[] {"", "{}", "{\"expirationDateTime\":\"2026-12-24T00:00:00Z\"}"}) {
      var progress = api(clientReturning(202, body)).putUploadChunk(UPLOAD_URL, new byte[4], 6, 10);
      assertThat(progress.nextOffset()).isNull();
      assertThat(progress.item()).isNull();
    }
  }

  @Test
  void middle_chunk_202_without_ranges_is_unreadable() throws Exception {
    // 마지막이 아닌데 다음 위치를 알 수 없으면 지금처럼 오류
    for (String body : new String[] {"", "{}"}) {
      HttpClient http = clientReturning(202, body);
      assertThatThrownBy(() -> api(http).putUploadChunk(UPLOAD_URL, new byte[4], 0, 10))
          .isExactlyInstanceOf(MailSyncException.class);
    }
  }

  @Test
  void complete_409_carries_status_and_error_code() throws Exception {
    // 오류 본문에 업로드 주소가 섞여 와도 예외·로그로 새지 않는다
    HttpClient http =
        clientReturning(
            409, "{\"error\":{\"code\":\"nameAlreadyExists\",\"message\":\"" + UPLOAD_URL + "\"}}");
    Throwable thrown = catchThrowable(() -> api(http).completeUpload(UPLOAD_URL));
    assertThat(thrown)
        .isInstanceOfSatisfying(
            GraphHttpException.class,
            e -> {
              assertThat(e.status()).isEqualTo(409);
              assertThat(e.errorCode()).isEqualTo("nameAlreadyExists");
            });
    assertNoSecret(thrown);
  }

  @Test
  void finished_status_without_ranges_means_all_received() throws Exception {
    // 바이트를 모두 받은 세션의 상태 응답은 본문이나 nextExpectedRanges 없이 올 수 있다 — 「다 받음」으로 보아 확정부터 잇는다.
    // 항목은 없다 — 파일이 생겼는지는 확정 응답(id)만 말해 준다
    for (String body :
        new String[] {"", "{}", "{\"expirationDateTime\":\"2026-12-24T00:00:00Z\"}"}) {
      var progress = api(clientReturning(200, body)).uploadStatus(UPLOAD_URL);
      assertThat(progress.nextOffset()).isNull();
      assertThat(progress.item()).isNull();
    }
  }

  @Test
  void status_with_unreadable_body_is_an_error() throws Exception {
    // JSON 이 아닌 응답(중간 장비의 안내 화면 등)은 「다 받음」으로 보지 않는다
    HttpClient http = clientReturning(200, "<html></html>");
    assertThatThrownBy(() -> api(http).uploadStatus(UPLOAD_URL))
        .isExactlyInstanceOf(MailSyncException.class);
  }

  @Test
  void finished_chunk_without_drive_item_id_is_unreadable() throws Exception {
    // 조각 응답은 다르다 — nextExpectedRanges 도 id 도 없는 200·201 은 완료로 보지 않는다
    for (int status : new int[] {200, 201}) {
      HttpClient http = clientReturning(status, "{}");
      assertThatThrownBy(() -> api(http).putUploadChunk(UPLOAD_URL, new byte[4], 6, 10))
          .isExactlyInstanceOf(MailSyncException.class);
    }
  }

  @Test
  void complete_without_drive_item_id_is_unreadable() throws Exception {
    // 빈 객체·아직 받을 범위가 남았다는 202 는 파일이 생겼다는 뜻이 아니다
    for (var answer :
        List.of(
            new Object[] {200, "{}"},
            new Object[] {201, "{\"id\":\"\"}"},
            new Object[] {202, "{\"nextExpectedRanges\":[\"26-\"]}"})) {
      HttpClient http = clientReturning((int) answer[0], (String) answer[1]);
      Throwable thrown = catchThrowable(() -> api(http).completeUpload(UPLOAD_URL));
      assertThat(thrown).isExactlyInstanceOf(MailSyncException.class);
      assertNoSecret(thrown);
    }
  }

  @Test
  void put_content_without_drive_item_id_is_unreadable() throws Exception {
    HttpClient http = clientReturning(201, "{}");
    assertThatThrownBy(
            () -> api(http).putContent("tok", "/drives/d/root:/empty.txt:/content", new byte[0]))
        .isExactlyInstanceOf(MailSyncException.class);
  }

  @Test
  void cancel_404_is_not_warn_logged() throws Exception {
    api(clientReturning(404, "{\"error\":{\"code\":\"itemNotFound\"}}")).cancelUpload(UPLOAD_URL);

    assertThat(logs.list).isEmpty();
  }

  @Test
  void cancel_deletes_and_treats_404_as_success() throws Exception {
    HttpClient http = clientReturning(404, "{\"error\":{\"code\":\"itemNotFound\"}}");
    api(http).cancelUpload(UPLOAD_URL);
    HttpRequest req = captured(http);
    assertThat(req.method()).isEqualTo("DELETE");
    assertThat(req.headers().firstValue("Authorization")).isEmpty();
    HttpClient failing = clientReturning(500, "{}");
    assertThatThrownBy(() -> api(failing).cancelUpload(UPLOAD_URL))
        .isInstanceOf(GraphHttpException.class);
  }

  @Test
  void create_session_sends_conflict_behavior_and_defer_commit() throws Exception {
    HttpClient http =
        clientReturning(
            200,
            "{\"uploadUrl\":\""
                + UPLOAD_URL
                + "\",\"expirationDateTime\":\"2026-12-24T01:02:03.5Z\"}");
    var session =
        api(http).createUploadSession("tok", "/drives/d/root:/a:/createUploadSession", "fail");
    assertThat(session.uploadUrl()).isEqualTo(UPLOAD_URL);
    assertThat(session.toString()).doesNotContain("SECRET-UPLOAD");
    HttpRequest req = captured(http);
    assertThat(req.method()).isEqualTo("POST");
    assertThat(req.uri().toString())
        .isEqualTo("https://graph.microsoft.com/v1.0/drives/d/root:/a:/createUploadSession");
    assertThat(req.headers().firstValue("Authorization")).contains("Bearer tok");
    assertThat(req.timeout()).contains(Duration.ofSeconds(30));
    var json = JsonMapper.builder().build().readTree(bodyOf(req));
    assertThat(json.path("item").path("@microsoft.graph.conflictBehavior").asString(""))
        .isEqualTo("fail");
    assertThat(json.path("deferCommit").asBoolean(false)).isTrue();
  }

  @Test
  void create_session_without_upload_url_fails() throws Exception {
    HttpClient http = clientReturning(200, "{}");
    assertThatThrownBy(() -> api(http).createUploadSession("tok", "/p", "fail"))
        .isInstanceOf(MailSyncException.class);
  }

  @Test
  void put_content_uses_bearer_octet_stream_over_http11() throws Exception {
    HttpClient http = clientReturning(201, "{\"id\":\"E1\"}");
    var item = api(http).putContent("tok", "/drives/d/root:/empty.txt:/content", new byte[0]);
    assertThat(item.path("id").asString("")).isEqualTo("E1");
    HttpRequest req = captured(http);
    assertThat(req.method()).isEqualTo("PUT");
    assertThat(req.version()).contains(HttpClient.Version.HTTP_1_1);
    assertThat(req.headers().firstValue("Authorization")).contains("Bearer tok");
    assertThat(req.headers().firstValue("Content-Type")).contains("application/octet-stream");
    assertThat(req.timeout()).contains(Duration.ofSeconds(30));
  }

  @Test
  void get_all_returns_results_in_request_order() throws Exception {
    HttpClient http =
        clientReturning(
            200,
            "{\"responses\":[{\"id\":\"2\",\"status\":404,\"body\":{\"error\":{}}},"
                + "{\"id\":\"0\",\"status\":200,\"body\":{\"name\":\"a\"}}]}");
    var results = api(http).getAll("tok", List.of("/a", "/b", "/c"));
    assertThat(results).extracting(GraphApiClient.GetResult::status).containsExactly(200, 0, 404);
    assertThat(results.get(0).body().path("name").asString("")).isEqualTo("a");
    assertThat(results.get(1).body()).isNull();
    HttpRequest req = captured(http);
    assertThat(req.uri().toString()).isEqualTo("https://graph.microsoft.com/v1.0/$batch");
    assertThat(req.headers().firstValue("Authorization")).contains("Bearer tok");
    var sent = JsonMapper.builder().build().readTree(bodyOf(req)).path("requests");
    assertThat(sent.size()).isEqualTo(3);
    assertThat(sent.get(1).path("method").asString("")).isEqualTo("GET");
    assertThat(sent.get(1).path("url").asString("")).isEqualTo("/b");
  }

  @Test
  void get_all_top_level_401_is_graph_http_exception() throws Exception {
    HttpClient http = clientReturning(401, "{\"error\":{\"code\":\"InvalidAuthenticationToken\"}}");
    assertThatThrownBy(() -> api(http).getAll("tok", List.of("/a")))
        .isInstanceOfSatisfying(
            GraphHttpException.class, e -> assertThat(e.status()).isEqualTo(401));
  }

  @Test
  void get_all_splits_into_batches_of_20_and_skips_empty() throws Exception {
    // 묶음마다 id 는 0 부터 다시 센다 — 둘째 묶음의 0번이 전체 21번째 자리로 간다
    HttpClient http =
        clientReturning(200, "{\"responses\":[{\"id\":\"0\",\"status\":200,\"body\":{}}]}");
    assertThat(api(http).getAll("tok", List.of())).isEmpty();
    verify(http, never()).send(any(), any());

    List<String> many = new ArrayList<>();
    for (int i = 0; i < 21; i++) {
      many.add("/p" + i);
    }
    List<GraphApiClient.GetResult> results = api(http).getAll("tok", many);

    assertThat(results).hasSize(21);
    assertThat(results.get(0).status()).isEqualTo(200);
    assertThat(results.get(19).status()).isZero();
    assertThat(results.get(20).status()).isEqualTo(200);
    verify(http, times(2)).send(any(), any());
  }

  @Test
  void invalid_upload_url_does_not_leak() throws Exception {
    HttpClient http = mock(HttpClient.class);
    // 공백(URI 문법 오류)과 http 가 아닌 스킴(요청 빌더 거절) — 둘 다 JDK 문구에 원문이 들어간다
    for (String bad : List.of("https://x/ SECRET-UPLOAD", "ftp://x/SECRET-UPLOAD")) {
      Throwable thrown = catchThrowable(() -> api(http).uploadStatus(bad));
      assertThat(thrown).isInstanceOf(MailSyncException.class);
      assertNoSecret(thrown);
    }
  }

  @Test
  void io_failure_does_not_leak_upload_url() throws Exception {
    HttpClient http = mock(HttpClient.class);
    doThrow(new IOException("connect failed: " + UPLOAD_URL)).when(http).send(any(), any());
    for (Throwable thrown :
        List.of(
            catchThrowable(() -> api(http).putUploadChunk(UPLOAD_URL, new byte[1], 0, 1)),
            catchThrowable(() -> api(http).uploadStatus(UPLOAD_URL)),
            catchThrowable(() -> api(http).completeUpload(UPLOAD_URL)),
            catchThrowable(() -> api(http).cancelUpload(UPLOAD_URL)))) {
      assertThat(thrown).isExactlyInstanceOf(MailSyncException.class);
      assertNoSecret(thrown);
    }
  }

  @Test
  void unreadable_response_does_not_leak() throws Exception {
    HttpClient http = clientReturning(200, UPLOAD_URL);
    Throwable thrown = catchThrowable(() -> api(http).createUploadSession("tok", "/p", "fail"));
    assertThat(thrown).isInstanceOf(MailSyncException.class);
    assertNoSecret(thrown);
  }

  /** 예외(원인 사슬 포함 스택)와 로그 어디에도 업로드 주소의 비밀 값이 없어야 한다. */
  private void assertNoSecret(Throwable thrown) {
    if (thrown != null) {
      StringWriter trace = new StringWriter();
      thrown.printStackTrace(new PrintWriter(trace));
      assertThat(trace.toString()).doesNotContain("SECRET-UPLOAD");
    }
    assertThat(logs.list)
        .allSatisfy(
            e -> {
              assertThat(e.getFormattedMessage()).doesNotContain("SECRET-UPLOAD");
              assertThat(e.getThrowableProxy()).isNull();
            });
  }
}
