package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.dto.MailSecurity;
import com.workplace.mail.dto.OutgoingMail;
import com.workplace.mail.exception.MailSendException;
import jakarta.mail.Message;
import jakarta.mail.Session;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import java.io.IOException;
import java.time.Instant;
import java.util.List;
import java.util.Properties;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/**
 * 메일 받기·보내기·보낸 메일함 넣기의 접속 순간 주소 검사(WP-3495). 스프링 없이, 루프백 서버 소켓에 연결이 한 번도 오지 않는지 확인한다 — 저장된 계정의 호스트가
 * 나중에 내부 주소로 풀리는 상황이다.
 */
class MailConnectGuardTest {

  /** 차단이 뚫려도 테스트가 오래 매달리지 않는 접속·읽기 제한(ms). 차단 경로는 이 시간을 쓰지 않는다. */
  private static final int TIMEOUT_MS = 2_000;

  /** 허용 목록이 없는 guard — 루프백은 내부망이다. */
  private final MailHostGuard guard = new MailHostGuard(List.of());

  /** 비밀번호 조회만 대신한다(DB 없이). */
  private final MailAccountCredentials credentials = mock(MailAccountCredentials.class);

  /** 내부망 서버 역할 — 여기에 연결이 오면 차단이 뚫린 것이다. */
  private LoopbackServer server;

  /** 테스트마다 내부망 서버를 새로 열고 비밀번호 조회를 대신한다. */
  @BeforeEach
  void setUp() throws IOException {
    server = new LoopbackServer();
    when(credentials.password(1L, 1L)).thenReturn("pw");
  }

  /** 연 서버를 닫는다. */
  @AfterEach
  void tearDown() throws IOException {
    server.close();
  }

  /** 받기(IMAP 연결)는 내부 주소에 접속하지 않고 차단 원인을 담아 실패한다. */
  @ParameterizedTest
  @EnumSource(MailSecurity.class)
  void imapConnector_internalHost_neverConnects(MailSecurity security) throws IOException {
    ImapConnector connector = new ImapConnector(guard, TIMEOUT_MS);

    assertThatThrownBy(() -> connector.connect(account(security), "pw"))
        .hasCauseInstanceOf(GuardedMailSocketFactory.BlockedMailHostException.class);
    assertThat(server.acceptedConnections()).isZero();
  }

  /** 보내기(SMTP)는 쓰기 타임아웃 래퍼를 거쳐도 내부 주소에 접속하지 않고 발송 실패가 된다. */
  @ParameterizedTest
  @EnumSource(MailSecurity.class)
  void smtpTransport_internalHost_neverConnects(MailSecurity security) throws Exception {
    SmtpMailTransport transport = new SmtpMailTransport(credentials, guard, TIMEOUT_MS);
    MimeMessage message = message();

    assertThatThrownBy(() -> transport.transmit(1L, account(security), message, mail()))
        .isInstanceOf(MailSendException.class)
        .hasRootCauseInstanceOf(GuardedMailSocketFactory.BlockedMailHostException.class);
    assertThat(server.acceptedConnections()).isZero();
  }

  /** 보낸 메일함 넣기는 best-effort 라 던지지 않되, 내부 주소에는 접속하지 않는다. */
  @ParameterizedTest
  @EnumSource(MailSecurity.class)
  void sentAppender_internalHost_neverConnects_andDoesNotThrow(MailSecurity security)
      throws Exception {
    MailSentAppender appender =
        new MailSentAppender(credentials, new ImapConnector(guard, TIMEOUT_MS));
    MimeMessage message = message();

    assertThatCode(() -> appender.appendQuietly(account(security), 1L, message))
        .doesNotThrowAnyException();
    assertThat(server.acceptedConnections()).isZero();
  }

  /** IMAP·SMTP 가 모두 루프백 서버 소켓을 가리키는 계정. */
  private EmailAccountResponse account(MailSecurity security) {
    int port = server.port();
    return new EmailAccountResponse(
        1L,
        "me@test.local",
        "나",
        "127.0.0.1",
        port,
        security,
        "me@test.local",
        "127.0.0.1",
        port,
        security,
        "me@test.local",
        null,
        null,
        null,
        false,
        null,
        MailProvider.IMAP,
        "WORK");
  }

  /** 보낼 MIME 메시지. */
  private static MimeMessage message() throws Exception {
    MimeMessage m = new MimeMessage(Session.getInstance(new Properties()));
    m.setFrom(new InternetAddress("me@test.local"));
    m.setRecipient(Message.RecipientType.TO, new InternetAddress("rcpt@test.local"));
    m.setText("body");
    m.saveChanges();
    return m;
  }

  /** 봉투 수신자만 있으면 되는 발송 정보. */
  private static OutgoingMail mail() {
    return new OutgoingMail(
        "id@test.local",
        "id@test.local",
        "me@test.local",
        "나",
        List.of("rcpt@test.local"),
        List.of(),
        List.of(),
        "제목",
        "body",
        null,
        null,
        null,
        "body",
        Instant.EPOCH,
        List.of(),
        List.of());
  }
}
