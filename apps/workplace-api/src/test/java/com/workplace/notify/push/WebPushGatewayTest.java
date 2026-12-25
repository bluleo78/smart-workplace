package com.workplace.notify.push;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;

import com.sun.net.httpserver.HttpServer;
import com.workplace.global.net.DripServers;
import com.workplace.global.net.GuardedDnsResolver;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

/** WebPushGateway — 헤더·본문 전달과 상태코드 그대로 반환(4xx/5xx 도 예외 없이), 예외 상황은 -1. 실패 사유는 구독 토큰 없이 돌려준다. */
class WebPushGatewayTest {

  MockRestServiceServer server;
  WebPushGateway gw;
  // 진짜 HTTP 클라이언트를 연 게이트웨이 — 테스트 뒤 풀·타이머를 닫는다.
  private final List<WebPushGateway> opened = new ArrayList<>();

  @AfterEach
  void closeRealClients() {
    opened.forEach(WebPushGateway::close);
  }

  private static PushProperties props(int timeoutSeconds) {
    return new PushProperties(true, true, null, Duration.ofSeconds(timeoutSeconds), null, null);
  }

  /** 운영과 같은 HTTP 클라이언트 구성에 이름 풀이만 바꿔 끼운 게이트웨이. */
  private WebPushGateway real(int timeoutSeconds, GuardedDnsResolver resolver) {
    WebPushGateway real = new WebPushGateway(props(timeoutSeconds), resolver);
    opened.add(real);
    return real;
  }

  /** 로컬 HTTP 서버(127.0.0.1)로 보낼 수 있게 그 주소만 검사에서 뺀다. */
  private WebPushGateway realTrustingLoopback(int timeoutSeconds) {
    return real(
        timeoutSeconds, new GuardedDnsResolver(InetAddress::getAllByName, Set.of("127.0.0.1")));
  }

  /** MockRestServiceServer 에 바인딩한 클라이언트로 게이트웨이를 만든다(실제 접속을 보는 테스트만 진짜 HTTP 클라이언트 사용). */
  @BeforeEach
  void setUp() {
    RestClient.Builder b = RestClient.builder();
    server = MockRestServiceServer.bindTo(b).build();
    gw = new WebPushGateway(b.build());
  }

  @Test
  void deliver_passesHeaders_andReturnsStatus() {
    server
        .expect(requestTo("https://push.example.com/sub/1"))
        .andExpect(method(HttpMethod.POST))
        .andExpect(header("TTL", "60"))
        .andExpect(header("Content-Encoding", "aes128gcm"))
        .andRespond(withStatus(HttpStatus.CREATED));
    server
        .expect(requestTo("https://push.example.com/sub/2"))
        .andRespond(withStatus(HttpStatus.GONE));

    PushGateway.Result ok =
        gw.deliver(
            "https://push.example.com/sub/1",
            new byte[] {1, 2},
            Map.of("TTL", "60", "Content-Encoding", "aes128gcm"));
    PushGateway.Result gone =
        gw.deliver("https://push.example.com/sub/2", new byte[] {1}, Map.of());

    assertThat(ok).isEqualTo(PushGateway.Result.of(201));
    assertThat(gone.status()).isEqualTo(410);
    server.verify();
  }

  @Test
  void deliver_returnsMinusOne_onIoFailure() {
    server
        .expect(requestTo("https://push.example.com/sub/3"))
        .andRespond(withException(new IOException("connection reset")));

    PushGateway.Result r = gw.deliver("https://push.example.com/sub/3", new byte[] {1}, Map.of());

    assertThat(r.status()).isEqualTo(-1);
  }

  /** 거부 응답(WP-152: Apple 403 BadJwtToken)은 응답 본문을 사유로 돌려준다. */
  @Test
  void deliver_returnsRejectionReason() {
    server
        .expect(requestTo("https://web.push.apple.com/secret-token"))
        .andRespond(
            withStatus(HttpStatus.FORBIDDEN)
                .contentType(MediaType.APPLICATION_JSON)
                .body("{\"reason\":\"BadJwtToken\"}"));

    PushGateway.Result r =
        gw.deliver("https://web.push.apple.com/secret-token", new byte[] {1}, Map.of());

    assertThat(r).isEqualTo(new PushGateway.Result(403, "{\"reason\":\"BadJwtToken\"}"));
  }

  /** 원격 본문(HTML 에러 페이지 등)의 개행·제어문자는 한 줄로 접는다 — 로그 줄 분리·주입 방지. */
  @Test
  void deliver_rejectionReason_isSingleLine() {
    server
        .expect(requestTo("https://push.example.com/sub/5"))
        .andRespond(
            withStatus(HttpStatus.BAD_GATEWAY)
                .body("<html>\r\n<h1>502</h1>\n\tBad\u0000Gateway</html>"));

    PushGateway.Result r = gw.deliver("https://push.example.com/sub/5", new byte[] {1}, Map.of());

    assertThat(r.reason()).isEqualTo("<html> <h1>502</h1> Bad Gateway</html>");
  }

  /** 네트워크 오류 사유는 근본 원인만 — RestClient 예외 메시지에 든 전체 URL(구독 토큰)은 담지 않는다. */
  @Test
  void deliver_networkFailureReason_excludesEndpointPath() {
    server
        .expect(requestTo("https://push.example.com/sub/4"))
        .andRespond(withException(new IOException("connection reset")));

    PushGateway.Result r = gw.deliver("https://push.example.com/sub/4", new byte[] {1}, Map.of());

    assertThat(r.status()).isEqualTo(-1);
    assertThat(r.reason()).isEqualTo("IOException connection reset").doesNotContain("/sub/4");
  }

  @Test
  void deliver_returnsMinusOne_onMalformedEndpoint() {
    PushGateway.Result r = gw.deliver("not a url", new byte[] {1}, Map.of());

    assertThat(r.status()).isEqualTo(-1);
  }

  /**
   * WP-2227 회귀 — 운영과 같은 구성으로 만든 클라이언트가 암호화 본문(byte[], application/octet-stream)을 그대로 보내야 한다. 공통
   * 빌더(OutboundJson)에서 기본 변환기가 빠지면 요청 전에 "No HttpMessageConverter" 로 -1 이 되는데,
   * MockRestServiceServer 기반 테스트는 다른 빌더를 써서 이를 잡지 못했다. 그래서 로컬 HTTP 서버로 실제 발송하고 받은 바이트·헤더까지 확인한다.
   */
  @Test
  void deliver_realClient_sendsOctetStreamBody() throws IOException {
    HttpServer server =
        HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    AtomicReference<byte[]> received = new AtomicReference<>();
    AtomicReference<String> contentType = new AtomicReference<>();
    server.createContext(
        "/sub",
        ex -> {
          received.set(ex.getRequestBody().readAllBytes());
          contentType.set(ex.getRequestHeaders().getFirst("Content-Type"));
          ex.sendResponseHeaders(201, -1);
          ex.close();
        });
    server.start();
    try {
      WebPushGateway real = realTrustingLoopback(2);
      String ep = "http://127.0.0.1:" + server.getAddress().getPort() + "/sub";
      byte[] body = {1, 2, 3, (byte) 0xff};

      // PushSender 가 실제로 붙이는 헤더 조합 그대로
      PushGateway.Result r =
          real.deliver(
              ep,
              body,
              Map.of(
                  "TTL", "60",
                  "Content-Encoding", "aes128gcm",
                  "Content-Type", "application/octet-stream"));

      assertThat(r).isEqualTo(PushGateway.Result.of(201));
      assertThat(received.get()).isEqualTo(body);
      assertThat(contentType.get()).isEqualTo("application/octet-stream");
    } finally {
      server.stop(0);
    }
  }

  /**
   * SSRF 방어 — 운영과 같은 구성으로 만든 클라이언트는 3xx 를 따라가지 않고 상태코드로 반환해야 한다. MockRestServiceServer 는 요청 팩토리를
   * 대체하므로 리다이렉트 동작을 검증할 수 없어, 로컬 HTTP 서버로 302 → 다른 경로를 실제로 응답시킨다.
   */
  @Test
  void deliver_doesNotFollowRedirects() throws IOException {
    HttpServer server =
        HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    AtomicInteger targetHits = new AtomicInteger();
    server.createContext(
        "/redirect",
        ex -> {
          ex.getRequestBody().readAllBytes();
          ex.getResponseHeaders().add("Location", "/target");
          ex.sendResponseHeaders(302, -1);
          ex.close();
        });
    server.createContext(
        "/target",
        ex -> {
          targetHits.incrementAndGet();
          ex.sendResponseHeaders(200, -1);
          ex.close();
        });
    server.start();
    try {
      WebPushGateway real = realTrustingLoopback(2);
      String ep = "http://127.0.0.1:" + server.getAddress().getPort() + "/redirect";

      PushGateway.Result r = real.deliver(ep, new byte[] {1}, Map.of("TTL", "60"));

      assertThat(r.status()).isEqualTo(302);
      assertThat(targetHits).hasValue(0);
    } finally {
      server.stop(0);
    }
  }

  /** 이름이 접속 순간 내부 주소로 풀리면 소켓을 열지 않는다(발송 전 검사를 지난 뒤 DNS 가 바뀐 경우). */
  @Test
  void deliver_resolvesToInternalAtConnect_blockedWithoutConnecting() throws Exception {
    try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
      listener.setSoTimeout(300);
      WebPushGateway real =
          real(
              2,
              new GuardedDnsResolver(
                  h -> new InetAddress[] {InetAddress.getLoopbackAddress()}, Set.of()));

      PushGateway.Result r =
          real.deliver(
              "https://push.test:" + listener.getLocalPort() + "/secret-token",
              new byte[] {1},
              Map.of());

      assertThat(r.status()).isEqualTo(PushGateway.BLOCKED);
      assertThat(r.reason()).doesNotContain("secret-token");
      assertThatThrownBy(listener::accept).isInstanceOf(SocketTimeoutException.class);
    }
  }

  /** 이름을 못 푼 것은 차단이 아니라 일반 실패 — 차단으로 보면 일시적 DNS 장애에 구독이 지워진다. */
  @Test
  void deliver_unresolvedHost_isPlainFailure() {
    WebPushGateway real =
        real(
            2,
            new GuardedDnsResolver(
                h -> {
                  throw new UnknownHostException(h);
                },
                Set.of()));

    PushGateway.Result r = real.deliver("https://push.test/secret-token", new byte[] {1}, Map.of());

    assertThat(r.status()).isEqualTo(-1);
    assertThat(r.reason()).doesNotContain("secret-token");
  }

  /** 응답 헤더를 한 글자씩 끝없이 흘리는 서버 — 읽기마다의 제한 시간에는 안 걸리므로 전체 상한이 끊어야 한다. */
  @Test
  void deliver_drippingResponse_endsWithinTotalTimeout() throws Exception {
    try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
      byte[] head = "HTTP/1.1 201 Created\r\nX-Drip: ".getBytes(StandardCharsets.US_ASCII);
      DripServers.start(listener, head, 'a', new AtomicInteger());
      WebPushGateway real = realTrustingLoopback(1);
      String ep = "http://127.0.0.1:" + listener.getLocalPort() + "/secret-token";

      PushGateway.Result r =
          assertTimeoutPreemptively(
              Duration.ofSeconds(3), () -> real.deliver(ep, new byte[] {1}, Map.of()));

      assertThat(r.status()).isEqualTo(-1);
      assertThat(r.reason()).doesNotContain("secret-token");
    }
  }

  /** 앞 요청의 상한 시각이 지나도 타이머가 풀에 남은 연결을 끊지 않는다 — 다음 발송이 그 연결을 그대로 쓴다. */
  @Test
  void deliver_reusesConnection_afterPreviousDeadlinePassed() throws Exception {
    List<Integer> clientPorts = new CopyOnWriteArrayList<>();
    HttpServer server = recordingServer(clientPorts);
    try {
      WebPushGateway real = realTrustingLoopback(1);
      String ep = "http://127.0.0.1:" + server.getAddress().getPort() + "/sub";

      PushGateway.Result first = real.deliver(ep, new byte[] {1}, Map.of());
      Thread.sleep(1300);
      PushGateway.Result second = real.deliver(ep, new byte[] {1}, Map.of());

      assertThat(List.of(first.status(), second.status())).containsExactly(201, 201);
      assertThat(clientPorts).hasSize(2);
      assertThat(clientPorts.get(1)).isEqualTo(clientPorts.get(0));
    } finally {
      server.stop(0);
    }
  }

  /** 주소가 여럿이면 전부 검사한다 — 접속에 쓰는 첫 주소 밖에 내부 주소가 있어도 막는다. */
  @Test
  void deliver_internalAddressAfterFirst_stillBlocked() throws Exception {
    InetAddress[] mixed = addresses("203.0.113.10", "203.0.113.11", "127.0.0.1");
    WebPushGateway real = real(2, new GuardedDnsResolver(h -> mixed, Set.of()));

    PushGateway.Result r = real.deliver("https://push.test/secret-token", new byte[] {1}, Map.of());

    assertThat(r.status()).isEqualTo(PushGateway.BLOCKED);
  }

  /** 접속은 첫 주소로만 한다 — 다음 주소로 넘어가면 이미 한 번 쓴 요청 취소가 닿지 않아 전체 상한이 깨진다. 첫 주소가 거절되면 뒤의 주소가 살아 있어도 실패다. */
  @Test
  void deliver_firstAddressRefused_doesNotTryOthers() throws IOException {
    List<Integer> clientPorts = new CopyOnWriteArrayList<>();
    // 서버는 127.0.0.1 에서만 듣는다 — 127.0.0.2 접속은 거절된다.
    HttpServer server = recordingServer(clientPorts);
    try {
      PushGateway.Result r = deliverToTrustedName(server, addresses("127.0.0.2", "127.0.0.1"));

      assertThat(r.status()).isEqualTo(-1);
      assertThat(clientPorts).isEmpty();
    } finally {
      server.stop(0);
    }
  }

  /** TLS 핸드셰이크 바이트를 조금씩 흘리는 주소가 여럿이어도 전체 상한 안에 끝난다 — 핸드셰이크 제한 시간은 읽기마다 새로 잰다. */
  @Test
  void deliver_drippingTlsHandshake_multipleAddresses_endsWithinTotalTimeout() throws Exception {
    try (ServerSocket first = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
        ServerSocket second = DripServers.listenOrSkip("127.0.0.2", first.getLocalPort())) {
      for (ServerSocket listener : List.of(first, second)) {
        DripServers.start(listener, DripServers.TLS_RECORD_HEAD, 0, new AtomicInteger());
      }
      InetAddress[] resolved = addresses("127.0.0.1", "127.0.0.2");
      WebPushGateway real = real(1, new GuardedDnsResolver(h -> resolved, Set.of("push.test")));
      String ep = "https://push.test:" + first.getLocalPort() + "/secret-token";

      PushGateway.Result r =
          assertTimeoutPreemptively(
              Duration.ofSeconds(3), () -> real.deliver(ep, new byte[] {1}, Map.of()));

      assertThat(r.status()).isEqualTo(-1);
      assertThat(r.reason()).doesNotContain("secret-token");
    }
  }

  /** 이름 풀이가 상한보다 오래 걸리면 취소 타이머는 소켓이 생기기 전에 이미 지나갔다 — 풀이가 끝난 뒤 접속하지 않고 끝내야 한다. */
  @Test
  void deliver_slowResolution_endsWithoutConnecting() throws Exception {
    try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
      AtomicInteger accepted = new AtomicInteger();
      DripServers.start(listener, DripServers.TLS_RECORD_HEAD, 0, accepted);
      WebPushGateway real =
          real(1, new GuardedDnsResolver(slowLoopback(1500), Set.of("push.test")));
      String ep = "https://push.test:" + listener.getLocalPort() + "/secret-token";

      PushGateway.Result r =
          assertTimeoutPreemptively(
              Duration.ofSeconds(4), () -> real.deliver(ep, new byte[] {1}, Map.of()));

      assertThat(r.status()).isEqualTo(-1);
      assertThat(r.reason()).contains("이름 풀이").doesNotContain("secret-token");
      assertThat(accepted).hasValue(0);
    }
  }

  /** 늦게 풀렸어도 내부 주소면 차단이 먼저다 — 일반 실패로 바뀌면 구독이 남는다. */
  @Test
  void deliver_slowResolutionToInternal_isStillBlocked() {
    WebPushGateway real = real(1, new GuardedDnsResolver(slowLoopback(1500), Set.of()));

    PushGateway.Result r = real.deliver("https://push.test/secret-token", new byte[] {1}, Map.of());

    assertThat(r.status()).isEqualTo(PushGateway.BLOCKED);
  }

  /** 지정한 시간 뒤에 루프백을 돌려주는 느린 이름 풀이. */
  private static GuardedDnsResolver.HostResolver slowLoopback(long millis) {
    return host -> {
      try {
        Thread.sleep(millis);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new UnknownHostException(host);
      }
      return new InetAddress[] {InetAddress.getLoopbackAddress()};
    };
  }

  /**
   * 한 푸시 서비스로 동시에 여럿 보내도 연결을 기다리다 실패하지 않는다. 서버는 모두 도착할 때까지 답하지 않으므로, 풀이 기본값(호스트당 5)이면 여섯 번째부터 접속하지
   * 못해 시간 초과가 된다.
   */
  @Test
  void deliver_manyConcurrentToOneHost_allConnect() throws Exception {
    int senders = 12;
    CountDownLatch arrived = new CountDownLatch(senders);
    HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), senders);
    ExecutorService threads = Executors.newCachedThreadPool();
    server.setExecutor(threads);
    server.createContext(
        "/sub",
        ex -> {
          ex.getRequestBody().readAllBytes();
          arrived.countDown();
          try {
            arrived.await(10, TimeUnit.SECONDS);
          } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
          }
          ex.sendResponseHeaders(201, -1);
          ex.close();
        });
    server.start();
    try {
      WebPushGateway real = realTrustingLoopback(3);
      String ep = "http://127.0.0.1:" + server.getAddress().getPort() + "/sub";
      List<Future<PushGateway.Result>> results = new ArrayList<>();
      for (int i = 0; i < senders; i++) {
        results.add(threads.submit(() -> real.deliver(ep, new byte[] {1}, Map.of())));
      }

      for (Future<PushGateway.Result> r : results) {
        assertThat(r.get(10, TimeUnit.SECONDS)).isEqualTo(PushGateway.Result.of(201));
      }
    } finally {
      server.stop(0);
      threads.shutdownNow();
    }
  }

  /** 상대가 유휴 연결을 닫은 직후의 발송 — 풀에 남은 죽은 연결을 다시 쓰지 않는다(자동 재시도를 꺼 두어 그대로 실패가 된다). */
  @Test
  void deliver_serverClosedIdleConnection_sendsOnNewConnection() throws Exception {
    try (ServerSocket listener = new ServerSocket(0, 2, InetAddress.getLoopbackAddress())) {
      Thread server = new Thread(() -> answerThenClose(listener));
      server.setDaemon(true);
      server.start();
      WebPushGateway real = realTrustingLoopback(2);
      String ep = "http://127.0.0.1:" + listener.getLocalPort() + "/sub";

      PushGateway.Result first = real.deliver(ep, new byte[] {1}, Map.of());
      Thread.sleep(200);
      PushGateway.Result second = real.deliver(ep, new byte[] {1}, Map.of());

      assertThat(List.of(first, second))
          .containsExactly(PushGateway.Result.of(201), PushGateway.Result.of(201));
    }
  }

  /** 연결마다 201 을 keep-alive 로 답한 뒤 곧바로 닫는다. 테스트가 서버 소켓을 닫으면 끝난다. */
  private static void answerThenClose(ServerSocket listener) {
    while (!listener.isClosed()) {
      try (Socket s = listener.accept()) {
        InputStream in = s.getInputStream();
        StringBuilder head = new StringBuilder();
        while (head.indexOf("\r\n\r\n") < 0) {
          int c = in.read();
          if (c < 0) break;
          head.append((char) c);
        }
        in.readNBytes(1); // 테스트가 보내는 본문 1바이트 — 안 읽고 닫으면 RST 가 간다.
        s.getOutputStream()
            .write(
                "HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n"
                    .getBytes(StandardCharsets.US_ASCII));
      } catch (IOException e) {
        // 서버 소켓이 닫혔다 — 루프 조건에서 끝난다.
      }
    }
  }

  /** IP 문자열들을 주소 배열로(이름 조회 없음). */
  private static InetAddress[] addresses(String... ips) throws UnknownHostException {
    InetAddress[] result = new InetAddress[ips.length];
    for (int i = 0; i < ips.length; i++) result[i] = InetAddress.getByName(ips[i]);
    return result;
  }

  /** 127.0.0.1 에서 듣고 /sub 요청마다 클라이언트 포트를 적으며 201 로 답하는 서버. */
  private static HttpServer recordingServer(List<Integer> clientPorts) throws IOException {
    HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext(
        "/sub",
        ex -> {
          clientPorts.add(ex.getRemoteAddress().getPort());
          ex.getRequestBody().readAllBytes();
          ex.sendResponseHeaders(201, -1);
          ex.close();
        });
    server.start();
    return server;
  }

  /** 주어진 주소들로 풀리는 신뢰 이름(push.test)으로 서버에 보낸다. */
  private PushGateway.Result deliverToTrustedName(HttpServer server, InetAddress[] resolved) {
    WebPushGateway real = real(2, new GuardedDnsResolver(h -> resolved, Set.of("push.test")));
    String ep = "http://push.test:" + server.getAddress().getPort() + "/sub";
    return real.deliver(ep, new byte[] {1}, Map.of());
  }
}
