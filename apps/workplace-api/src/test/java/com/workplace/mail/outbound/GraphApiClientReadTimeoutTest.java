package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.mockito.Mockito.mock;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** Graph 조회의 제한 시간(WP-3441) — 응답이 멈추는 실제 로컬 서버로 확인한다. */
class GraphApiClientReadTimeoutTest {

  /** 시험용 제한 시간 — 운영값(60초)을 기다리지 않으려고 짧게 준다. */
  private static final Duration READ_TIMEOUT = Duration.ofMillis(300);

  /** 정상 응답이 섞인 시험의 제한 시간 — 부하가 높은 기계에서 오는 중인 응답을 끊지 않게 여유를 둔다. */
  private static final Duration PATIENT_TIMEOUT = Duration.ofSeconds(1);

  /** 조각 사이 간격 — {@link #PATIENT_TIMEOUT} 보다 훨씬 짧고, 10조각을 모두 보내면 그 제한을 넘는다. */
  private static final long CHUNK_GAP_MILLIS = 150;

  private static final int CHUNKS = 10;

  private static final String KOREAN_JSON = "{\"name\":\"한글메일제목입니다\"}";

  /** 멈춘 서버 처리기를 테스트 끝에 풀어 준다. */
  private final CountDownLatch release = new CountDownLatch(1);

  private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

  private final HttpClient http = HttpClient.newHttpClient();

  private final GraphApiClient client = clientWith(READ_TIMEOUT);

  private final GraphApiClient patientClient = clientWith(PATIENT_TIMEOUT);

  private HttpServer server;

  @BeforeEach
  void startServer() throws IOException {
    server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
    server.setExecutor(executor);
    server.start();
  }

  @AfterEach
  void stopServer() {
    release.countDown();
    server.stop(0);
    executor.shutdownNow();
    http.shutdownNow();
  }

  @Test
  @DisplayName("get: 헤더가 오지 않으면 네트워크 오류로 끝난다")
  void get_fails_with_network_error_when_headers_never_arrive() {
    String url = serve(ex -> await());

    assertNetworkError(() -> client.get("at", url, Map.class));
  }

  @Test
  @DisplayName("get: 본문이 중간에 멈추면 네트워크 오류로 끝난다")
  void get_fails_with_network_error_when_body_stalls() {
    String url = serve(ex -> stallAfter(ex, 200, "{\"value\":"));

    assertNetworkError(() -> client.get("at", url, Map.class));
  }

  @Test
  @DisplayName("get: 오류 응답의 본문이 멈춰도 받은 상태를 알린다")
  void get_keeps_status_when_error_body_stalls() {
    String url = serve(ex -> stallAfter(ex, 401, "{\"error\":"));

    assertStatus(401, () -> client.get("at", url, Map.class));
  }

  @Test
  @DisplayName("get: 조각이 계속 오면 제한보다 오래 걸려도 받는다(글자 중간에서 잘려도 깨지지 않는다)")
  void get_reads_whole_body_while_chunks_keep_arriving() {
    String url = serve(ex -> sendInChunks(ex, KOREAN_JSON.getBytes(StandardCharsets.UTF_8)));

    Map<?, ?> result = patientClient.get("at", url, Map.class);

    assertThat(result.get("name")).isEqualTo("한글메일제목입니다");
  }

  @Test
  @DisplayName("get: 깨진 UTF-8 바이트는 U+FFFD 로 바뀌고 실패하지 않는다")
  void get_replaces_broken_utf8_bytes() {
    byte[] body = "{\"name\":\"a?b\"}".getBytes(StandardCharsets.US_ASCII);
    body[10] = (byte) 0xff;
    String url =
        serve(
            ex -> {
              ex.sendResponseHeaders(200, body.length);
              try (OutputStream out = ex.getResponseBody()) {
                out.write(body);
              }
            });

    Map<?, ?> result = patientClient.get("at", url, Map.class);

    assertThat(result.get("name")).isEqualTo("a\uFFFDb");
  }

  @Test
  @DisplayName("get: 본문을 읽다가 중단되면 네트워크 오류가 아니라 중단으로 알리고 중단 표시를 남긴다")
  void get_reports_interruption_while_reading_body() {
    assertInterrupted(200, (slow, url) -> slow.get("at", url, Map.class));
  }

  @Test
  @DisplayName("get·openStream: 오류 응답의 본문을 읽다가 중단되면 상태가 아니라 중단으로 알린다")
  void reports_interruption_while_reading_error_body() {
    assertInterrupted(401, (slow, url) -> slow.get("at", url, Map.class));
    server.removeContext("/r");
    assertInterrupted(401, (slow, url) -> slow.openStream("at", url));
  }

  /** 본문을 읽는 도중 이 스레드를 중단시켜, 중단으로 끝나고 중단 표시가 남는지 본다. */
  private void assertInterrupted(int status, BiConsumer<GraphApiClient, String> call) {
    Thread reader = Thread.currentThread();
    String url =
        serve(
            ex -> {
              ex.sendResponseHeaders(status, 0);
              ex.getResponseBody().write('{');
              ex.getResponseBody().flush();
              // 읽는 쪽이 본문 대기에 들어간 뒤 중단시킨다
              try {
                Thread.sleep(300);
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
              reader.interrupt();
              await();
            });
    GraphApiClient slow = clientWith(Duration.ofSeconds(30));

    try {
      assertThatThrownBy(() -> call.accept(slow, url))
          .isInstanceOf(MailSyncException.class)
          .hasMessage("Graph API 요청이 중단됨");
      assertThat(reader.isInterrupted()).isTrue();
    } finally {
      // 다음 시험에 중단 표시가 남지 않게 지운다
      Thread.interrupted();
    }
  }

  @Test
  @DisplayName("get: 빈 본문의 오류는 상태만 담는다")
  void get_keeps_status_for_error_with_empty_body() {
    String url =
        serve(
            ex -> {
              ex.sendResponseHeaders(503, -1);
              ex.close();
            });

    assertThatThrownBy(() -> client.get("at", url, Map.class))
        .isInstanceOfSatisfying(
            GraphHttpException.class, e -> assertThat(e.status()).isEqualTo(503));
  }

  @Test
  @DisplayName("getBytes: 헤더가 오지 않으면 네트워크 오류로 끝난다")
  void getBytes_fails_with_network_error_when_headers_never_arrive() {
    String url = serve(ex -> await());

    assertNetworkError(() -> client.getBytes("at", url));
  }

  @Test
  @DisplayName("getBytes: 본문이 중간에 멈추면 네트워크 오류로 끝난다")
  void getBytes_fails_with_network_error_when_body_stalls() {
    String url = serve(ex -> stallAfter(ex, 200, "MIME-Version:"));

    assertNetworkError(() -> client.getBytes("at", url));
  }

  @Test
  @DisplayName("getBytes: 오류 응답은 상태를 담는다")
  void getBytes_keeps_status() {
    String url =
        serve(
            ex -> {
              ex.sendResponseHeaders(429, -1);
              ex.close();
            });

    assertStatus(429, () -> client.getBytes("at", url));
  }

  @Test
  @DisplayName("getBytes: 조각이 계속 오면 제한보다 오래 걸려도 받는다")
  void getBytes_reads_whole_body_while_chunks_keep_arriving() {
    byte[] body = KOREAN_JSON.getBytes(StandardCharsets.UTF_8);
    String url = serve(ex -> sendInChunks(ex, body));

    assertThat(patientClient.getBytes("at", url)).isEqualTo(body);
  }

  @Test
  @DisplayName("openStream: 헤더가 오지 않으면 네트워크 오류로 끝난다")
  void openStream_fails_with_network_error_when_headers_never_arrive() {
    String url = serve(ex -> await());

    assertNetworkError(() -> client.openStream("at", url));
  }

  @Test
  @DisplayName("openStream: 오류 응답의 본문이 멈춰도 받은 상태를 알린다")
  void openStream_keeps_status_when_error_body_stalls() {
    String url = serve(ex -> stallAfter(ex, 410, "{\"error\":"));

    assertStatus(410, () -> client.openStream("at", url));
  }

  @Test
  @DisplayName("openStream: 본문이 중간에 멈추면 받은 스트림을 읽을 때 IOException 이 난다")
  void openStream_body_read_fails_when_body_stalls() {
    String url = serve(ex -> stallAfter(ex, 200, "MIME-Version:"));

    GraphApiClient.GraphStream stream = patientClient.openStream("at", url);

    assertTimeoutPreemptively(
        Duration.ofSeconds(10),
        () -> {
          try (InputStream body = stream.body()) {
            assertThatThrownBy(body::readAllBytes).isInstanceOf(IOException.class);
          }
        });
  }

  /** 주어진 조회 제한 시간을 쓰는 클라이언트. */
  private GraphApiClient clientWith(Duration readTimeout) {
    return new GraphApiClient(
        http,
        JsonMapper.builderWithJackson2Defaults().build(),
        mock(M365GraphProperties.class),
        readTimeout);
  }

  /** 시간 초과가 네트워크 오류로 끝나는지 본다 — 고치기 전에도 테스트가 끝나도록 바깥 제한을 둔다. */
  private static void assertNetworkError(ThrowingCallable call) {
    assertTimeoutPreemptively(
        Duration.ofSeconds(10),
        () ->
            assertThatThrownBy(call)
                .isInstanceOf(MailSyncException.class)
                .isNotInstanceOf(GraphHttpException.class)
                .hasMessage("Graph API 네트워크 오류"));
  }

  /** 본문이 멈춰도 받은 상태가 예외에 실리는지 본다. */
  private static void assertStatus(int status, ThrowingCallable call) {
    assertTimeoutPreemptively(
        Duration.ofSeconds(10),
        () ->
            assertThatThrownBy(call)
                .isInstanceOfSatisfying(
                    GraphHttpException.class, e -> assertThat(e.status()).isEqualTo(status)));
  }

  /** 처리기를 붙이고 그 절대 주소를 돌려준다. */
  private String serve(HttpHandler handler) {
    server.createContext("/r", handler);
    return "http://localhost:" + server.getAddress().getPort() + "/r";
  }

  /** 본문 앞부분만 보내고 멈춘다. */
  private void stallAfter(HttpExchange ex, int status, String partial) throws IOException {
    ex.sendResponseHeaders(status, 0);
    OutputStream out = ex.getResponseBody();
    out.write(partial.getBytes(StandardCharsets.UTF_8));
    out.flush();
    await();
  }

  /** 본문을 10조각으로 나눠 간격을 두고 보낸다. */
  private void sendInChunks(HttpExchange ex, byte[] body) throws IOException {
    ex.sendResponseHeaders(200, 0);
    try (OutputStream out = ex.getResponseBody()) {
      for (int i = 0; i < CHUNKS; i++) {
        if (i > 0) {
          Thread.sleep(CHUNK_GAP_MILLIS);
        }
        out.write(
            Arrays.copyOfRange(body, i * body.length / CHUNKS, (i + 1) * body.length / CHUNKS));
        out.flush();
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  private void await() {
    try {
      release.await();
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }
}
