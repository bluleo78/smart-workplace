package com.workplace.wiki.recording.engine;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import com.workplace.filepreview.outbound.ConverterProperties;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * AudioConverterClient 단위 테스트(WP-3231) — 로컬 HttpServer 로 {@code POST /convert/audio} 를 흉내 내 요청 형태와
 * 일시/영구 실패 구분을 검증한다. Spring 컨텍스트·DB 없이 돈다.
 */
class AudioConverterClientTest {

  private HttpServer server;
  private final AtomicReference<String> uri = new AtomicReference<>();
  private final AtomicReference<String> auth = new AtomicReference<>();
  private final AtomicReference<byte[]> reqBody = new AtomicReference<>();

  private volatile int status = 200;
  private volatile String duration = "3000";
  private volatile byte[] body = "m4a-bytes".getBytes(StandardCharsets.UTF_8);
  private volatile long delayMs;

  @TempDir Path tmp;

  @BeforeEach
  void setUp() throws Exception {
    server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/convert/audio",
        ex -> {
          uri.set(ex.getRequestURI().toString());
          auth.set(ex.getRequestHeaders().getFirst("Authorization"));
          reqBody.set(ex.getRequestBody().readAllBytes());
          if (duration != null) ex.getResponseHeaders().add("X-Duration-Ms", duration);
          ex.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
          if (body.length > 0) {
            // 본문 앞 한 바이트만 먼저 보내고 멈춰, 헤더 뒤 본문 수신이 늘어지는 상황을 만든다.
            ex.getResponseBody().write(body, 0, 1);
            ex.getResponseBody().flush();
            sleep(delayMs);
            ex.getResponseBody().write(body, 1, body.length - 1);
          }
          ex.close();
        });
    server.start();
  }

  @AfterEach
  void tearDown() {
    server.stop(0);
  }

  private static void sleep(long ms) {
    try {
      Thread.sleep(ms);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  private static AudioConverterClient client(int port, Duration timeout) {
    var props =
        new ConverterProperties(
            "http://127.0.0.1:" + port,
            "tok",
            true,
            5,
            10,
            0,
            0,
            new ConverterProperties.Preview("test-engine", Duration.ofMinutes(3), 3, 4, 1, null));
    return new AudioConverterClient(props, timeout);
  }

  private AudioConverterClient client() {
    return client(server.getAddress().getPort(), Duration.ofSeconds(10));
  }

  private Path source() throws IOException {
    // 문서 변환 상한(maxBytes=10)보다 큰 원본 — 소리 변환은 그 상한을 쓰지 않는다.
    return Files.writeString(tmp.resolve("source.webm"), "original-audio-bytes");
  }

  /** 결과를 받을 파일. */
  private Path target() {
    return tmp.resolve("result.m4a");
  }

  @Test
  void 성공이면_m4a_파일과_길이를_준다() throws Exception {
    AudioOutcome out = client().convert(source(), target());

    assertThat(out).isEqualTo(new AudioOutcome.Success(3000));
    assertThat(target()).hasContent("m4a-bytes");
    assertThat(uri.get()).isEqualTo("/convert/audio");
    assertThat(auth.get()).isEqualTo("Internal tok");
    assertThat(new String(reqBody.get(), StandardCharsets.UTF_8)).isEqualTo("original-audio-bytes");
  }

  @ParameterizedTest(name = "{0} {1} → ({2}, {3})")
  @CsvSource({
    "422, NOT_AUDIO, NOT_AUDIO, false",
    "422, TOO_LONG, TOO_LONG, false",
    "413, TOO_LARGE, TOO_LARGE, false",
    "429, BUSY, BUSY, true",
    "504, TIMEOUT, TIMEOUT, true",
    "503, UNAVAILABLE, UNAVAILABLE, true",
    "503, , OUTAGE, true",
    "500, INTERNAL, UNAVAILABLE, true",
    "401, UNAUTHORIZED, UNAVAILABLE, true",
    "422, SOMETHING, UNAVAILABLE, true",
  })
  void 오류를_일시_영구로_나눈다(int http, String code, String expected, boolean retryable) throws Exception {
    status = http;
    duration = null;
    body = ("{\"detail\":{\"code\":\"" + code + "\"}}").getBytes(StandardCharsets.UTF_8);

    assertThat(client().convert(source(), target()))
        .isEqualTo(new AudioOutcome.Failure(expected, retryable));
  }

  @Test
  void 길이_헤더가_없으면_일시_실패() throws Exception {
    duration = null;

    assertThat(client().convert(source(), target()))
        .isEqualTo(new AudioOutcome.Failure("UNAVAILABLE", true));
  }

  @Test
  void 연결_실패는_UNREACHABLE_일시_실패() throws Exception {
    int port;
    try (var socket = new ServerSocket(0, 0, InetAddress.getLoopbackAddress())) {
      port = socket.getLocalPort();
    }

    assertThat(client(port, Duration.ofSeconds(10)).convert(source(), target()))
        .isEqualTo(new AudioOutcome.Failure("UNREACHABLE", true));
  }

  @Test
  void 변환_중에_연결이_끊기면_OUTAGE() throws Exception {
    // 변환기 재시작 — 원본을 받고 변환하다가 응답 없이 연결이 닫힌다.
    assertThat(convertAgainst("")).isEqualTo(new AudioOutcome.Failure("OUTAGE", true));
  }

  @Test
  void 결과를_받다가_실패하면_세는_실패다() throws Exception {
    // 변환은 끝났다 — 이때의 실패는 우리 쪽 디스크 문제일 수 있어 하루 내내 다시 하지 않고 센다.
    String head = "HTTP/1.1 200 OK\r\nX-Duration-Ms: 3000\r\nContent-Length: 100\r\n\r\nabc";
    assertThat(convertAgainst(head)).isEqualTo(new AudioOutcome.Failure("UNAVAILABLE", true));
  }

  /** 요청을 받고 {@code response} 만 보낸 뒤 연결을 닫는 서버로 변환한 결과. */
  private AudioOutcome convertAgainst(String response) throws Exception {
    try (var socket = new ServerSocket(0, 0, InetAddress.getLoopbackAddress())) {
      var served =
          CompletableFuture.runAsync(
              () -> {
                try (Socket peer = socket.accept()) {
                  readHead(peer);
                  peer.getOutputStream()
                      .write("HTTP/1.1 100 Continue\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                  peer.getInputStream().readNBytes("original-audio-bytes".length());
                  peer.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
                  peer.getOutputStream().flush();
                } catch (IOException e) {
                  throw new java.io.UncheckedIOException(e);
                }
              });
      AudioOutcome out =
          client(socket.getLocalPort(), Duration.ofSeconds(10)).convert(source(), target());
      served.get();
      return out;
    }
  }

  @Test
  void 응답_본문이_늘어지면_전체_시간_제한으로_TIMEOUT() throws Exception {
    delayMs = 3000;

    AudioOutcome out =
        client(server.getAddress().getPort(), Duration.ofMillis(500)).convert(source(), target());

    assertThat(out).isEqualTo(new AudioOutcome.Failure("TIMEOUT", true));
  }

  @Test
  void 본문을_받기_전에_온_429_도_BUSY_로_읽는다() throws Exception {
    // 변환 서비스는 바쁘면 100 Continue 없이 바로 429 를 낸다 — 큰 원본을 보내지 않고 응답을 읽어야 한다.
    try (var socket = new ServerSocket(0, 0, InetAddress.getLoopbackAddress())) {
      var received = CompletableFuture.supplyAsync(() -> rejectEarly(socket));
      Path big = tmp.resolve("big.wav");
      Files.write(big, new byte[8 * 1024 * 1024]);

      AudioOutcome out =
          client(socket.getLocalPort(), Duration.ofSeconds(10)).convert(big, target());

      assertThat(out).isEqualTo(new AudioOutcome.Failure("BUSY", true));
      assertThat(received.get()).containsIgnoringCase("Expect: 100-continue");
    }
  }

  /** 요청 헤더만 읽고 429 를 낸 뒤 연결을 닫는다. 읽은 헤더를 돌려준다. */
  private static String rejectEarly(ServerSocket socket) {
    try (Socket peer = socket.accept()) {
      String head = readHead(peer);
      String json = "{\"detail\":{\"code\":\"BUSY\"}}";
      peer.getOutputStream()
          .write(
              ("HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\n"
                      + "Content-Length: "
                      + json.length()
                      + "\r\nConnection: close\r\n\r\n"
                      + json)
                  .getBytes(StandardCharsets.US_ASCII));
      peer.getOutputStream().flush();
      return head;
    } catch (IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }

  /** 요청 헤더 끝(빈 줄)까지 읽는다. */
  private static String readHead(Socket peer) throws IOException {
    var head = new StringBuilder();
    var in = peer.getInputStream();
    while (!head.toString().endsWith("\r\n\r\n")) {
      head.append((char) in.read());
    }
    return head.toString();
  }
}
