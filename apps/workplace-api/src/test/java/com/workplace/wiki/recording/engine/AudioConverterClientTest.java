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

  @Test
  void 성공이면_m4a_파일과_길이를_준다() throws Exception {
    AudioOutcome out = client().convert(source());

    assertThat(out).isInstanceOf(AudioOutcome.Success.class);
    var ok = (AudioOutcome.Success) out;
    try {
      assertThat(Files.readString(ok.m4a())).isEqualTo("m4a-bytes");
      assertThat(ok.durationMs()).isEqualTo(3000);
    } finally {
      Files.deleteIfExists(ok.m4a());
    }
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
    "500, INTERNAL, UNAVAILABLE, true",
    "401, UNAUTHORIZED, UNAVAILABLE, true",
    "422, SOMETHING, UNAVAILABLE, true",
  })
  void 오류를_일시_영구로_나눈다(int http, String code, String expected, boolean retryable) throws Exception {
    status = http;
    duration = null;
    body = ("{\"detail\":{\"code\":\"" + code + "\"}}").getBytes(StandardCharsets.UTF_8);

    assertThat(client().convert(source())).isEqualTo(new AudioOutcome.Failure(expected, retryable));
  }

  @Test
  void 길이_헤더가_없으면_일시_실패() throws Exception {
    duration = null;

    assertThat(client().convert(source())).isEqualTo(new AudioOutcome.Failure("UNAVAILABLE", true));
  }

  @Test
  void 연결_실패는_UNREACHABLE_일시_실패() throws Exception {
    int port;
    try (var socket = new ServerSocket(0, 0, InetAddress.getLoopbackAddress())) {
      port = socket.getLocalPort();
    }

    assertThat(client(port, Duration.ofSeconds(10)).convert(source()))
        .isEqualTo(new AudioOutcome.Failure("UNREACHABLE", true));
  }

  @Test
  void 응답_본문이_늘어지면_전체_시간_제한으로_TIMEOUT() throws Exception {
    delayMs = 3000;

    AudioOutcome out =
        client(server.getAddress().getPort(), Duration.ofMillis(500)).convert(source());

    assertThat(out).isEqualTo(new AudioOutcome.Failure("TIMEOUT", true));
  }

  @Test
  void 본문을_받기_전에_온_429_도_BUSY_로_읽는다() throws Exception {
    // 변환 서비스는 바쁘면 100 Continue 없이 바로 429 를 낸다 — 큰 원본을 보내지 않고 응답을 읽어야 한다.
    try (var socket = new ServerSocket(0, 0, InetAddress.getLoopbackAddress())) {
      var received = CompletableFuture.supplyAsync(() -> rejectEarly(socket));
      Path big = tmp.resolve("big.wav");
      Files.write(big, new byte[8 * 1024 * 1024]);

      AudioOutcome out = client(socket.getLocalPort(), Duration.ofSeconds(10)).convert(big);

      assertThat(out).isEqualTo(new AudioOutcome.Failure("BUSY", true));
      assertThat(received.get()).containsIgnoringCase("Expect: 100-continue");
    }
  }

  /** 요청 헤더만 읽고 429 를 낸 뒤 연결을 닫는다. 읽은 헤더를 돌려준다. */
  private static String rejectEarly(ServerSocket socket) {
    try (Socket peer = socket.accept()) {
      var head = new StringBuilder();
      var in = peer.getInputStream();
      while (!head.toString().endsWith("\r\n\r\n")) {
        head.append((char) in.read());
      }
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
      return head.toString();
    } catch (IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }
}
