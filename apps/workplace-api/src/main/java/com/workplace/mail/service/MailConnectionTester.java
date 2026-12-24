package com.workplace.mail.service;

import com.workplace.mail.dto.ConnectionTestResult;
import com.workplace.mail.dto.MailSecurity;
import jakarta.mail.AuthenticationFailedException;
import jakarta.mail.MessagingException;
import jakarta.mail.Session;
import jakarta.mail.Store;
import jakarta.mail.Transport;
import java.net.ConnectException;
import java.net.UnknownHostException;
import java.util.Properties;
import javax.net.ssl.SSLException;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * IMAP/SMTP 에 실제 접속해 호스트·포트·보안·자격증명을 검증한다. 메일 페치/발송은 하지 않고 connect/close 만 수행한다. 행(hang) 방지를 위해
 * 연결·읽기 타임아웃을 설정값(기본 10초)으로 제한한다. 접속 전에 {@link MailHostGuard} 로 내부망 호스트를 거르고(WP-740), 접속 순간에도 검사한다
 * — 그 사이 이름이 내부 주소로 바뀌어도 접속하지 않는다(WP-3495). 단위 테스트는 허용 목록을 준 MailHostGuard 와 함께 직접 new 로 생성한다.
 */
@Component
@RequiredArgsConstructor
public class MailConnectionTester {

  /** 내부망 호스트 차단 — 막히면 접속하지 않고 그 문구를 해당 프로토콜 오류로 돌려준다. */
  private final MailHostGuard hostGuard;

  /**
   * 연결·읽기 타임아웃(ms) — 행 방지. 설정 {@code workplace.mail.io-timeout-ms}, 기본 10초(운영). test 프로필은 2분으로 올려
   * 테스트 JVM 이 잠시 멈춰도 메일 테스트가 시간 제한으로 깨지지 않게 한다(WP-1641).
   */
  @Value(ImapConnector.IO_TIMEOUT_PROPERTY)
  private final int ioTimeoutMs;

  /** 적용 중인 연결·읽기 타임아웃(ms) — 설정 주입 검증용. */
  int ioTimeoutMs() {
    return ioTimeoutMs;
  }

  /** IMAP·SMTP 를 각각 검증해 합쳐서 반환. */
  public ConnectionTestResult test(
      String imapHost,
      int imapPort,
      MailSecurity imapSecurity,
      String imapUsername,
      String smtpHost,
      int smtpPort,
      MailSecurity smtpSecurity,
      String smtpUsername,
      String password) {
    String imapError = testImap(imapHost, imapPort, imapSecurity, imapUsername, password);
    String smtpError = testSmtp(smtpHost, smtpPort, smtpSecurity, smtpUsername, password);
    return new ConnectionTestResult(imapError == null, imapError, smtpError == null, smtpError);
  }

  /** IMAP 접속 시도. 성공이면 null, 실패면 사용자 친화 에러 메시지 반환. */
  private String testImap(
      String host, int port, MailSecurity security, String username, String password) {
    String blocked = hostGuard.check(host);
    if (blocked != null) return blocked;
    String protocol = security == MailSecurity.SSL_TLS ? "imaps" : "imap";
    Properties props = new Properties();
    props.put("mail.store.protocol", protocol);
    props.put("mail." + protocol + ".connectiontimeout", String.valueOf(ioTimeoutMs));
    props.put("mail." + protocol + ".timeout", String.valueOf(ioTimeoutMs));
    if (security == MailSecurity.STARTTLS) {
      props.put("mail.imap.starttls.enable", "true");
      props.put("mail.imap.starttls.required", "true");
    }
    hostGuard.protect(props, protocol, host);
    Session session = Session.getInstance(props);
    Store store = null;
    try {
      store = session.getStore(protocol);
      store.connect(host, port, username, password);
      return null;
    } catch (AuthenticationFailedException e) {
      return "인증 실패 — 사용자명 또는 비밀번호를 확인하세요";
    } catch (MessagingException e) {
      return classify(e);
    } finally {
      try {
        if (store != null) {
          store.close();
        }
      } catch (MessagingException ignored) {
        // 연결 검증 목적상 close 실패는 무시
      }
    }
  }

  /** SMTP 접속 시도. 성공이면 null, 실패면 사용자 친화 에러 메시지 반환. */
  private String testSmtp(
      String host, int port, MailSecurity security, String username, String password) {
    String blocked = hostGuard.check(host);
    if (blocked != null) return blocked;
    Properties props = new Properties();
    props.put("mail.transport.protocol", "smtp");
    props.put("mail.smtp.auth", "true");
    props.put("mail.smtp.connectiontimeout", String.valueOf(ioTimeoutMs));
    props.put("mail.smtp.timeout", String.valueOf(ioTimeoutMs));
    if (security == MailSecurity.SSL_TLS) {
      props.put("mail.smtp.ssl.enable", "true");
    } else if (security == MailSecurity.STARTTLS) {
      props.put("mail.smtp.starttls.enable", "true");
      props.put("mail.smtp.starttls.required", "true");
    }
    hostGuard.protect(props, "smtp", host);
    Session session = Session.getInstance(props);
    Transport transport = null;
    try {
      transport = session.getTransport("smtp");
      transport.connect(host, port, username, password);
      return null;
    } catch (AuthenticationFailedException e) {
      return "인증 실패 — 사용자명 또는 비밀번호를 확인하세요";
    } catch (MessagingException e) {
      return classify(e);
    } finally {
      try {
        if (transport != null) {
          transport.close();
        }
      } catch (MessagingException ignored) {
        // 연결 검증 목적상 close 실패는 무시
      }
    }
  }

  /** 예외 원인을 사용자 친화 메시지로 분류. */
  private String classify(MessagingException e) {
    Throwable cause = e.getCause();
    // 접속 순간에 막힌 것(WP-3495) — 접속 전 검사와 같은 문구를 보인다.
    if (cause instanceof GuardedMailSocketFactory.BlockedMailHostException) {
      return MailHostGuard.INTERNAL_MESSAGE;
    }
    if (cause instanceof UnknownHostException) {
      return "호스트를 찾을 수 없습니다 — 주소를 확인하세요";
    }
    if (cause instanceof ConnectException) {
      return "서버에 연결할 수 없습니다 — 호스트/포트를 확인하세요";
    }
    if (cause instanceof SSLException) {
      return "TLS/SSL 오류 — 보안 방식을 확인하세요";
    }
    if (cause instanceof java.net.SocketTimeoutException) {
      return "연결 시간 초과 — 호스트/포트를 확인하세요";
    }
    return "연결 실패 — 서버 오류가 발생했습니다";
  }
}
