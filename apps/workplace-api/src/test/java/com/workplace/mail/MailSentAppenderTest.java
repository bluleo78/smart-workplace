package com.workplace.mail;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

import com.icegreen.greenmail.configuration.GreenMailConfiguration;
import com.icegreen.greenmail.junit5.GreenMailExtension;
import com.workplace.global.security.EncryptionService;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.dto.MailSecurity;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.service.ImapConnector;
import com.workplace.mail.service.MailAccountCredentials;
import com.workplace.mail.service.MailHostGuard;
import com.workplace.mail.service.MailSentAppender;
import jakarta.mail.Folder;
import jakarta.mail.Message;
import jakarta.mail.Session;
import jakarta.mail.Store;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import java.util.List;
import java.util.Optional;
import java.util.Properties;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * MailSentAppender — 서버 Sent 폴더가 있으면 APPEND, 없으면 조용히 skip(예외 없음). 비밀번호 복호화는 내부에서 처리하므로
 * repo/encryption 을 Mockito 로 주입한다.
 */
@ExtendWith(MockitoExtension.class)
class MailSentAppenderTest {

  @RegisterExtension
  static GreenMailExtension greenMail =
      new MailTestGreenMail()
          .withConfiguration(
              GreenMailConfiguration.aConfig().withUser("me@test.local", "me@test.local", "pw"));

  @Mock EmailAccountRepository accountRepo;
  @Mock EncryptionService encryption;

  /** 지난 동기화의 보낸편지함 이름 조회 — 목 기본값(empty)이면 폴더 탐지(SPECIAL-USE → 이름 후보)로 찾는다(WP-950). */
  @Mock EmailFolderRepository folderRepo;

  private MailSentAppender appender;

  @BeforeEach
  void setUp() {
    // 자격증명 조회는 실제 MailAccountCredentials 에 목 repo/encryption 을 넣어 쓴다(단위 테스트라 트랜잭션 프록시 없음).
    appender =
        new MailSentAppender(
            new MailAccountCredentials(accountRepo, folderRepo, encryption),
            // 테스트 서버가 루프백이라 허용 목록에 넣은 guard(WP-3495).
            new ImapConnector(
                new MailHostGuard(List.of("127.0.0.1")), MailTestPorts.IO_TIMEOUT_MS));
    // 비밀번호 스텁: findEncryptedPassword(1L, 1L) → "encrypted_pw" → decrypt → "pw"
    when(accountRepo.findEncryptedPassword(anyLong(), anyLong()))
        .thenReturn(Optional.of("encrypted_pw"));
    when(encryption.decrypt(eq("encrypted_pw"))).thenReturn("pw");
  }

  private EmailAccountResponse account() {
    return new EmailAccountResponse(
        1L,
        "me@test.local",
        "나",
        "127.0.0.1",
        MailTestPorts.IMAP,
        MailSecurity.NONE,
        "me@test.local",
        "127.0.0.1",
        MailTestPorts.SMTP,
        MailSecurity.NONE,
        "me@test.local",
        null,
        null,
        null,
        false,
        null,
        MailProvider.IMAP,
        "WORK");
  }

  private MimeMessage simpleMessage() throws Exception {
    MimeMessage m = new MimeMessage(Session.getInstance(new Properties()));
    m.setFrom(new InternetAddress("me@test.local"));
    m.setRecipient(Message.RecipientType.TO, new InternetAddress("rcpt@test.local"));
    m.setSubject("appended");
    m.setText("body");
    m.saveChanges();
    return m;
  }

  @Test
  void append_intoExistingSentFolder() throws Exception {
    // 서버에 Sent 폴더를 미리 생성.
    Store store = imapStore();
    Folder sent = store.getFolder("Sent");
    sent.create(Folder.HOLDS_MESSAGES);
    store.close();

    appender.appendQuietly(account(), 1L, simpleMessage());

    Store s2 = imapStore();
    Folder sentReopen = s2.getFolder("Sent");
    sentReopen.open(Folder.READ_ONLY);
    assertThat(sentReopen.getMessageCount()).isEqualTo(1);
    // APPEND된 메시지가 보낸 그 메시지(subject "appended")이고 \Seen 플래그가 설정됐는지 검증.
    jakarta.mail.Message appended = sentReopen.getMessage(1);
    assertThat(appended.getSubject()).isEqualTo("appended");
    assertThat(appended.isSet(jakarta.mail.Flags.Flag.SEEN)).isTrue();
    sentReopen.close(false);
    s2.close();
  }

  @Test
  void append_noSentFolder_doesNotThrow() throws Exception {
    // Sent 폴더가 없어도 예외 없이 조용히 종료.
    appender.appendQuietly(account(), 1L, simpleMessage());
  }

  private Store imapStore() throws Exception {
    Properties props = new Properties();
    props.put("mail.store.protocol", "imap");
    Session session = Session.getInstance(props);
    Store store = session.getStore("imap");
    store.connect("127.0.0.1", MailTestPorts.IMAP, "me@test.local", "pw");
    return store;
  }
}
