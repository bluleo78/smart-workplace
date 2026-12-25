package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.icegreen.greenmail.util.GreenMail;
import com.icegreen.greenmail.util.ServerSetup;
import com.icegreen.greenmail.util.ServerSetupTest;
import com.workplace.mail.dto.ConnectionTestResult;
import com.workplace.mail.dto.MailSecurity;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.List;
import java.util.Properties;
import javax.net.SocketFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * 접속 순간의 주소 검사(WP-3495 — DNS 재바인딩). 스프링 없이, 루프백 서버 소켓이 실제로 연결을 받았는지까지 확인한다. 재바인딩은 guard 의 resolver
 * 가 공인 주소를 돌려주게 해 흉내 낸다 — 검사는 지나가고 실제 접속(JVM 의 이름 풀이)은 루프백으로 간다.
 */
class MailHostGuardSocketTest {

  /** 막히지 않는 경로가 생겨도 테스트가 오래 매달리지 않는 접속·읽기 제한(ms). 차단 경로는 이 시간을 쓰지 않는다. */
  private static final int TIMEOUT_MS = 10_000;

  /** 검사 때는 어떤 이름이든 공인 주소로 풀리는 guard(허용 목록 없음). */
  private final MailHostGuard rebinding =
      new MailHostGuard(
          List.of(), host -> new InetAddress[] {InetAddress.getByName("93.184.216.34")});

  /** 내부망 서버 역할 — 여기에 연결이 오면 차단이 뚫린 것이다. */
  private LoopbackServer server;

  /** 테스트마다 내부망 서버를 새로 연다. */
  @BeforeEach
  void openServer() throws IOException {
    server = new LoopbackServer();
  }

  /** 연 서버를 닫는다. */
  @AfterEach
  void closeServer() throws IOException {
    server.close();
  }

  /** 테스트 서버의 접속 주소. */
  private InetSocketAddress loopback() {
    return new InetSocketAddress("127.0.0.1", server.port());
  }

  /** IMAP·SMTP 에 같은 호스트·보안 방식으로 연결 테스트를 돌린다. */
  private static ConnectionTestResult test(
      MailHostGuard guard, String host, int imapPort, int smtpPort, MailSecurity security) {
    return new MailConnectionTester(guard, TIMEOUT_MS)
        .test(host, imapPort, security, "u", host, smtpPort, security, "u", "pw");
  }

  /** 검사 뒤 이름이 내부 주소로 바뀌어도 IMAP·SMTP 모두 접속하지 않는다. */
  @ParameterizedTest
  @EnumSource(MailSecurity.class)
  void rebind_afterCheck_isBlockedAtConnect_imapAndSmtp(MailSecurity security) throws IOException {
    assertThat(rebinding.check("127.0.0.1")).isNull();

    ConnectionTestResult r = test(rebinding, "127.0.0.1", server.port(), server.port(), security);

    assertThat(r.imapError()).isEqualTo(MailHostGuard.INTERNAL_MESSAGE);
    assertThat(r.smtpError()).isEqualTo(MailHostGuard.INTERNAL_MESSAGE);
    assertThat(server.acceptedConnections()).isZero();
  }

  /** 검사 소켓 factory 를 넣고 일반 소켓 폴백을 끈다. */
  @Test
  void protect_setsFactoryAndDisablesFallback() {
    Properties props = new Properties();

    rebinding.protect(props, "imaps", "mail.example.com");

    assertThat(props.get("mail.imaps.socketFactory")).isInstanceOf(GuardedMailSocketFactory.class);
    assertThat(props.getProperty("mail.imaps.socketFactory.fallback")).isEqualTo("false");
  }

  /** 호스트가 null 이면 허용하지 않은 것으로 보고 내부 주소를 막는다. */
  @Test
  void protect_nullHost_isNotAllowed() throws IOException {
    Properties props = new Properties();

    new MailHostGuard(List.of("127.0.0.1")).protect(props, "imap", null);

    SocketFactory factory = (SocketFactory) props.get("mail.imap.socketFactory");
    try (Socket socket = factory.createSocket()) {
      assertThatThrownBy(() -> socket.connect(loopback()))
          .isInstanceOf(GuardedMailSocketFactory.BlockedMailHostException.class);
    }
    assertThat(server.acceptedConnections()).isZero();
  }

  /** 빈 소켓의 connect 는 내부 주소를 막고, 만들면서 접속하는 형태는 아예 받지 않는다. */
  @Test
  void internalAddress_isBlocked_andConnectingOverloadsAreRejected() throws IOException {
    SocketFactory factory = new GuardedMailSocketFactory(false);
    InetAddress address = loopback().getAddress();
    int port = server.port();

    try (Socket socket = factory.createSocket()) {
      assertThatThrownBy(() -> socket.connect(loopback()))
          .isInstanceOf(GuardedMailSocketFactory.BlockedMailHostException.class)
          .hasMessage(MailHostGuard.INTERNAL_MESSAGE);
    }
    assertThatThrownBy(() -> factory.createSocket("127.0.0.1", port))
        .isInstanceOf(UnsupportedOperationException.class);
    assertThatThrownBy(() -> factory.createSocket(address, port))
        .isInstanceOf(UnsupportedOperationException.class);
    assertThatThrownBy(() -> factory.createSocket("127.0.0.1", port, address, 0))
        .isInstanceOf(UnsupportedOperationException.class);
    assertThatThrownBy(() -> factory.createSocket(address, port, address, 0))
        .isInstanceOf(UnsupportedOperationException.class);
    assertThat(server.acceptedConnections()).isZero();
  }

  /** IPv4 를 담은 IPv6(6to4·IPv4 호환·SIIT·Teredo)로 이름이 바뀌어도 접속 전 검사와 같은 기준으로 막는다(WP-3492). */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "2002:7f00:1::", // 6to4 — 127.0.0.1
        "2002:a9fe:a9fe::1", // 6to4 — 169.254.169.254(클라우드 메타데이터)
        "::7f00:1", // IPv4 호환 — 127.0.0.1
        "::ffff:0:7f00:1", // SIIT — 127.0.0.1
        "2001:0:4136:e378:8000:63bf:3fff:fdd2" // Teredo
      })
  void ipv6CarryingIpv4_isBlocked(String address) throws IOException {
    InetSocketAddress target = new InetSocketAddress(InetAddress.getByName(address), server.port());

    try (Socket socket = new GuardedMailSocketFactory(false).createSocket()) {
      assertThatThrownBy(() -> socket.connect(target, 1_000))
          .isInstanceOf(GuardedMailSocketFactory.BlockedMailHostException.class);
    }
  }

  /** 운영자가 허용한 호스트는 내부 주소여도 접속한다. */
  @Test
  void allowedInternalHost_connects() throws IOException {
    MailHostGuard guard = new MailHostGuard(List.of("127.0.0.1"));
    Properties props = new Properties();

    guard.protect(props, "imap", " 127.0.0.1 ");

    SocketFactory factory = (SocketFactory) props.get("mail.imap.socketFactory");
    try (Socket socket = factory.createSocket()) {
      socket.connect(loopback());
      assertThat(socket.isConnected()).isTrue();
    }
    assertThat(server.acceptedConnections()).isEqualTo(1);
  }

  /** 풀리지 않는 이름은 차단 문구가 아니라 「호스트를 찾을 수 없습니다」다. */
  @ParameterizedTest
  @EnumSource(MailSecurity.class)
  void unresolvedHost_reportsUnknownHost(MailSecurity security) {
    ConnectionTestResult r = test(rebinding, "no-such.invalid", 143, 25, security);

    assertThat(r.imapError()).isEqualTo(MailHostGuard.UNKNOWN_HOST_MESSAGE);
    assertThat(r.smtpError()).isEqualTo(MailHostGuard.UNKNOWN_HOST_MESSAGE);
  }

  /** 허용 목록은 내부 주소만 통과시킨다 — TLS 인증서 검증은 그대로여야 한다. */
  @Test
  void allowedHost_untrustedCertificate_stillFailsTls() {
    GreenMail greenMail =
        new GreenMail(
            new ServerSetup[] {
              ServerSetupTest.IMAPS.dynamicPort(), ServerSetupTest.SMTPS.dynamicPort()
            });
    greenMail.start();
    try {
      ConnectionTestResult r =
          test(
              new MailHostGuard(List.of("127.0.0.1")),
              "127.0.0.1",
              greenMail.getImaps().getPort(),
              greenMail.getSmtps().getPort(),
              MailSecurity.SSL_TLS);

      assertThat(r.imapError()).isEqualTo("TLS/SSL 오류 — 보안 방식을 확인하세요");
      assertThat(r.smtpError()).isEqualTo("TLS/SSL 오류 — 보안 방식을 확인하세요");
    } finally {
      greenMail.stop();
    }
  }
}
