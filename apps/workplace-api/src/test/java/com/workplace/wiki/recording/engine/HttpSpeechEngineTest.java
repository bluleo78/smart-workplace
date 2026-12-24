package com.workplace.wiki.recording.engine;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import com.workplace.wiki.recording.engine.SpeechEngineException.Reason;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.env.MockEnvironment;

/** 음성 변환 엔진 HTTP 규격과 기동 때 주소 검사(WP-3231) — 로컬 HttpServer 로 엔진을 흉내 낸다. */
class HttpSpeechEngineTest {

  private HttpServer server;
  private volatile int status = 200;
  private volatile String body = "{}";
  private volatile long delayMs;
  private volatile String request;
  private volatile String auth;
  private volatile String key;
  private volatile String sent;

  @TempDir Path tmp;

  @BeforeEach
  void setUp() throws Exception {
    server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/",
        ex -> {
          request = ex.getRequestMethod() + " " + ex.getRequestURI();
          auth = ex.getRequestHeaders().getFirst("Authorization");
          key = ex.getRequestHeaders().getFirst("Idempotency-Key");
          sent = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
          try {
            Thread.sleep(delayMs);
          } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
          }
          byte[] out = body.getBytes(StandardCharsets.UTF_8);
          ex.sendResponseHeaders(status, out.length == 0 ? -1 : out.length);
          ex.getResponseBody().write(out);
          ex.close();
        });
    server.start();
  }

  @AfterEach
  void tearDown() {
    server.stop(0);
  }

  private HttpSpeechEngine engine() {
    return engine(server.getAddress().getPort());
  }

  private static HttpSpeechEngine engine(int port) {
    return new HttpSpeechEngine(
        "http://127.0.0.1:" + port + "/", "k1", Duration.ofSeconds(1), Duration.ofSeconds(1));
  }

  private String submit(Integer speakers) throws Exception {
    Path audio = Files.writeString(tmp.resolve("a.m4a"), "m4a");
    return engine().submit("7-0", audio, new SpeechRequest("ko", speakers, List.of()));
  }

  private static void assertReason(
      org.assertj.core.api.ThrowableAssert.ThrowingCallable call, Reason reason) {
    assertThatThrownBy(call)
        .isInstanceOfSatisfying(
            SpeechEngineException.class, e -> assertThat(e.reason()).isEqualTo(reason));
  }

  @Test
  void 접수는_키와_소리를_보내고_번호를_받는다() throws Exception {
    status = 202;
    body = "{\"id\":\"j 1\"}";
    assertThat(submit(null)).isEqualTo("j 1");
    assertThat(request).isEqualTo("POST /v1/jobs?language=ko");
    assertThat(auth).isEqualTo("Bearer k1");
    assertThat(key).isEqualTo("7-0");
    assertThat(sent).isEqualTo("m4a");

    submit(3);
    assertThat(request).isEqualTo("POST /v1/jobs?language=ko&speakers=3");
  }

  @Test
  void 접수_번호가_없거나_너무_길면_ERROR() {
    status = 202;
    body = "{}";
    assertReason(() -> submit(null), Reason.ERROR);
    body = "{\"id\":\"" + "x".repeat(201) + "\"}";
    assertReason(() -> submit(null), Reason.ERROR);
    body = "글";
    assertReason(() -> submit(null), Reason.ERROR);
  }

  @ParameterizedTest
  @CsvSource({
    "400,REJECTED",
    "401,REJECTED",
    "403,REJECTED",
    "404,REJECTED",
    "302,ERROR",
    "408,ERROR",
    "429,ERROR",
    "500,ERROR",
    "503,ERROR"
  })
  void 접수_오류를_나눈다(int http, Reason reason) {
    status = http;
    assertReason(() -> submit(null), reason);
  }

  @Test
  void 조회_결과를_읽는다() {
    body = "{\"status\":\"queued\"}";
    assertThat(engine().poll("j 1")).isEqualTo(new SpeechResult.Running());
    assertThat(request).isEqualTo("GET /v1/jobs/j%201");
    assertThat(auth).isEqualTo("Bearer k1");
    body = "{\"status\":\"running\"}";
    assertThat(engine().poll("j")).isEqualTo(new SpeechResult.Running());

    body =
        "{\"status\":\"done\",\"diarized\":true,\"utterances\":["
            + "{\"startMs\":1,\"endMs\":2,\"speaker\":1,\"text\":\"가\"},"
            + "{\"startMs\":3,\"endMs\":4,\"speaker\":null,\"text\":\"나\"}]}";
    assertThat(engine().poll("j"))
        .isEqualTo(
            new SpeechResult.Done(
                true, List.of(new Utterance(1, 1, 2, 1, "가"), new Utterance(2, 3, 4, null, "나"))));

    body = "{\"status\":\"failed\",\"error\":{\"code\":\"OOM\",\"retryable\":true}}";
    assertThat(engine().poll("j")).isEqualTo(new SpeechResult.Failed("OOM", true));
  }

  @ParameterizedTest
  @ValueSource(strings = {"", ",\"error\":{}", ",\"error\":{\"retryable\":null}"})
  void 다시_해도_되는지_알려_주지_않은_실패는_다시_해_본다(String error) {
    body = "{\"status\":\"failed\"" + error + "}";
    assertThat(engine().poll("j")).isEqualTo(new SpeechResult.Failed("", true));
  }

  @Test
  void 다시_해도_안_된다고_알린_실패만_영구_실패다() {
    body = "{\"status\":\"failed\",\"error\":{\"code\":\"BAD\",\"retryable\":false}}";
    assertThat(engine().poll("j")).isEqualTo(new SpeechResult.Failed("BAD", false));
  }

  /** 조회가 4xx 여도 접수한 작업은 멀쩡할 수 있다 — 거절로 끝내지 않고 기다린다(404 만 접수 번호 없음). */
  @ParameterizedTest
  @CsvSource({
    "400,ERROR",
    "401,ERROR",
    "403,ERROR",
    "409,ERROR",
    "410,ERROR",
    "422,ERROR",
    "503,ERROR"
  })
  void 조회_오류는_거절로_끝내지_않는다(int http, Reason reason) {
    status = http;
    assertReason(() -> engine().poll("j"), reason);
  }

  @Test
  void 조회_오류를_나눈다() {
    status = 404;
    assertReason(() -> engine().poll("j"), Reason.UNKNOWN_JOB);
    status = 200;
    for (String bad : List.of("", "글", "{\"status\":\"??\"}", "{\"status\":\"done\"}")) {
      body = bad;
      assertReason(() -> engine().poll("j"), Reason.ERROR);
    }
  }

  @Test
  void 연결할_수_없으면_UNREACHABLE_이고_늦으면_ERROR() throws Exception {
    int port;
    try (var socket = new ServerSocket(0, 0, InetAddress.getLoopbackAddress())) {
      port = socket.getLocalPort();
    }
    assertReason(() -> engine(port).poll("j"), Reason.UNREACHABLE);
    delayMs = 2000;
    assertReason(() -> engine().poll("j"), Reason.ERROR);
  }

  @Test
  void 삭제는_실패해도_예외를_내지_않는다() {
    status = 204;
    body = "";
    engine().discard("j");
    assertThat(request).isEqualTo("DELETE /v1/jobs/j");
    status = 500;
    assertThatCode(() -> engine().discard("j")).doesNotThrowAnyException();
  }

  // ── 설정 ────────────────────────────────────────────────────────────────

  private static SpeechEngine configure(String type, String url, String key, String... profiles) {
    MockEnvironment env = new MockEnvironment();
    env.setActiveProfiles(profiles);
    return new SpeechEngineConfig().speechEngine(type, url, key, env);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "http://example.com",
        "http://8.8.8.8",
        "http://[64:ff9b::808:808]", // NAT64 — 바깥에 닿을 수 있어 내부로 보지 않는다
        "ftp://10.0.0.1",
        "stt",
        ""
      })
  void 공인_http_주소는_기동을_막는다(String url) {
    assertThatThrownBy(() -> configure("http", url, "k")).isInstanceOf(IllegalStateException.class);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "https://example.com",
        "http://localhost:9000",
        "http://127.0.0.1",
        "http://10.1.2.3:8000",
        "http://192.168.0.5"
      })
  void https_와_내부_http_주소는_허용한다(String url) {
    assertThat(configure("http", url, "k")).isInstanceOf(HttpSpeechEngine.class);
  }

  @Test
  void 키가_없거나_모르는_종류면_기동을_막는다() {
    assertThatThrownBy(() -> configure("http", "https://example.com", " "))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> configure("whisper", "", ""))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void 가짜_엔진은_운영에서_기동을_막는다() {
    assertThat(configure("fake", "", "", "test")).isInstanceOf(FakeSpeechEngine.class);
    assertThatThrownBy(() -> configure("fake", "", "", "prod"))
        .isInstanceOf(IllegalStateException.class);
  }

  @ParameterizedTest
  @ValueSource(strings = {"", " ", "none", "NONE"})
  void 엔진이_없으면_연결_불가로_답한다(String type) {
    SpeechEngine none = configure(type, "", "");
    assertReason(() -> none.poll("j"), Reason.UNREACHABLE);
  }
}
