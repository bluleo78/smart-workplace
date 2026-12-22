package com.workplace.mail;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SHARE_LINK;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.icegreen.greenmail.configuration.GreenMailConfiguration;
import com.icegreen.greenmail.junit5.GreenMailExtension;
import com.workplace.drive.dto.CreateShareLinkRequest;
import com.workplace.drive.service.DriveShareLinkService;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.mail.dto.EmailAccountRequest;
import com.workplace.mail.dto.EmailMessageDetail;
import com.workplace.mail.dto.EmailMessageSummary;
import com.workplace.mail.dto.MailSecurity;
import com.workplace.mail.dto.MailSendRequest;
import com.workplace.mail.dto.SendResult;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.service.MailComposeService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import jakarta.mail.Part;
import jakarta.mail.internet.MimeMultipart;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-3172: 실제 발송 경로에서 앱 링크가 공유 범위대로 바뀌어 나가고, 보낸 사본에도 같은 본문이 남는다. 공유 링크 판정은 실제 빈으로 한다 — 렌더러가 바깥
 * 트랜잭션을 떼고 링크 워크스페이스에서 읽어야 하므로, 데이터를 커밋해 두고(테스트 트랜잭션 없음) 끝나면 지운다.
 */
class MailAppLinkSendIntegrationTest extends ExternalClientMockedTestBase {

  private static final long TENANT = 1L;
  private static final String APP = "http://localhost:6173";

  @RegisterExtension
  static GreenMailExtension greenMail =
      new MailTestGreenMail()
          .withConfiguration(
              GreenMailConfiguration.aConfig().withUser("me@test.local", "me@test.local", "pw"));

  @Autowired DSLContext dsl;
  @Autowired MailComposeService composeService;
  @Autowired DriveShareLinkService shareLinks;
  @Autowired EmailAccountRepository accountRepo;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired EncryptionService encryption;

  /** 정리할 시드 — 워크스페이스마다 드라이브 공간 하나. */
  private final Map<Long, Space> spaces = new LinkedHashMap<>();

  private long user;
  private long accountId;

  /** 드라이브 공간 하나와 그 주인. */
  private record Space(long ownerId, long spaceId) {}

  @BeforeEach
  void seed() {
    callInTenant(
        TENANT,
        () -> {
          user = TestFixtures.createHuman(dsl);
          accountId =
              accountRepo.insert(
                  user,
                  new EmailAccountRequest(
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
                      "pw",
                      false),
                  encryption.encrypt("pw"));
          return null;
        });
  }

  @AfterEach
  void cleanup() {
    spaces.forEach(
        (tenant, space) ->
            cleanupInTenant(
                tenant,
                () -> {
                  var files =
                      dsl.select(DRIVE_FILE.ID)
                          .from(DRIVE_FILE)
                          .where(DRIVE_FILE.SPACE_ID.eq(space.spaceId()));
                  var folders =
                      dsl.select(DRIVE_FOLDER.ID)
                          .from(DRIVE_FOLDER)
                          .where(DRIVE_FOLDER.SPACE_ID.eq(space.spaceId()));
                  dsl.deleteFrom(DRIVE_SHARE_LINK)
                      .where(
                          DRIVE_SHARE_LINK
                              .DRIVE_FILE_ID
                              .in(files)
                              .or(DRIVE_SHARE_LINK.DRIVE_FOLDER_ID.in(folders)))
                      .execute();
                  List<Long> coreFiles =
                      dsl.select(DRIVE_FILE.FILE_ID)
                          .from(DRIVE_FILE)
                          .where(DRIVE_FILE.SPACE_ID.eq(space.spaceId()))
                          .fetch(DRIVE_FILE.FILE_ID);
                  dsl.deleteFrom(DRIVE_FILE)
                      .where(DRIVE_FILE.SPACE_ID.eq(space.spaceId()))
                      .execute();
                  dsl.deleteFrom(FILE).where(FILE.ID.in(coreFiles)).execute();
                  dsl.deleteFrom(DRIVE_FOLDER)
                      .where(DRIVE_FOLDER.SPACE_ID.eq(space.spaceId()))
                      .execute();
                  dsl.deleteFrom(DRIVE_SPACE_MEMBER)
                      .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(space.spaceId()))
                      .execute();
                  dsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(space.spaceId())).execute();
                  dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(space.ownerId())).execute();
                  dsl.deleteFrom(USER).where(USER.ID.eq(space.ownerId())).execute();
                }));
    spaces.clear();
    cleanupInTenant(
        TENANT,
        () -> {
          dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.USER_ID.eq(user)).execute();
          dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user)).execute();
          dsl.deleteFrom(USER).where(USER.ID.eq(user)).execute();
        });
  }

  @Test
  void 공개_링크는_이름_줄_비공개_대상은_열기_줄로_나가고_보낸_사본에도_제목이_없다() throws Exception {
    String open = fileLink(TENANT, "공개 견적서.pdf", "EXTERNAL", null);
    String folder = folderLink(TENANT, "공개 자료실");
    String internal = fileLink(TENANT, "사내 인사안.pdf", "INTERNAL", null);
    String password = fileLink(TENANT, "비밀 계약서.pdf", "EXTERNAL", "secret");
    String expired = fileLink(TENANT, "만료 명단.pdf", "EXTERNAL", null);
    expire(expired);
    String trashed = fileLink(TENANT, "버린 초안.pdf", "EXTERNAL", null);
    trash("버린 초안.pdf");
    String issue = APP + "/projects/WP/issues/12";
    String page = APP + "/wiki/open/4";
    String issueTitle = "극비 인수 계획 검토";
    String pageTitle = "구조조정 회의록";

    StringBuilder html = new StringBuilder();
    StringBuilder text = new StringBuilder();
    // 칩 셋을 맨 앞에 둬 제목이 남으면 snippet 에도 드러나게 한다
    for (String[] chip :
        new String[][] {{issue, issueTitle}, {page, pageTitle}, {url(password), "비밀 계약서.pdf"}}) {
      html.append(
          "<p><a href=\"%s\" data-app-link=\"1\" title=\"%s\">%s</a></p>"
              .formatted(chip[0], chip[1], chip[1]));
      text.append(chip[1]).append('\n');
    }
    for (String token : List.of(open, folder, internal, expired, trashed)) {
      html.append("<p><a href=\"%s\">%s</a></p>".formatted(url(token), url(token)));
      text.append(url(token)).append('\n');
    }

    SendResult result = send(html.toString(), text.toString());

    Sent sent = sent(result);
    Received mail = received();
    for (String body : List.of(sent.detail().bodyHtml(), mail.html())) {
      Document d = Jsoup.parseBodyFragment(body);
      assertThat(row(d, url(open))).contains("PDF", "공개 견적서.pdf", "2.3MB");
      assertThat(row(d, url(folder))).contains("폴더", "공개 자료실", "파일 0개");
      assertThat(linkText(d, url(internal))).isEqualTo("Gen:iA Works 파일 열기 ›");
      assertThat(linkText(d, url(password))).isEqualTo("Gen:iA Works 파일 열기 ›");
      assertThat(linkText(d, url(expired))).isEqualTo("Gen:iA Works 파일 열기 ›");
      assertThat(linkText(d, url(trashed))).isEqualTo("Gen:iA Works 파일 열기 ›");
      assertThat(linkText(d, issue)).isEqualTo("Gen:iA Works 이슈 열기 ›");
      assertThat(linkText(d, page)).isEqualTo("Gen:iA Works 노트 열기 ›");
    }
    assertThat(
            List.of(
                sent.detail().bodyHtml(),
                sent.detail().bodyText(),
                sent.snippet(),
                mail.html(),
                mail.text()))
        .allSatisfy(
            body ->
                assertThat(body)
                    .doesNotContain(issueTitle, pageTitle, "사내 인사안", "비밀 계약서", "만료 명단", "버린 초안"));
    assertThat(mail.text()).contains(issue, page, url(password));
    assertThat(sent.snippet()).startsWith("이슈 Gen:iA Works 이슈 열기 › " + issue);
  }

  @Test
  void 바깥_트랜잭션_안에서_보내도_다른_워크스페이스_링크를_읽고_휴지통_링크가_커밋을_막지_않는다() throws Exception {
    long other = ensureFixtureTenant("mail-app-link-other");
    String open = fileLink(TENANT, "공개 견적서.pdf", "EXTERNAL", null);
    // 다른 워크스페이스 링크 — 바깥 트랜잭션에 합류하면 RLS 에 가려 이름을 읽지 못한다
    String foreign = fileLink(other, "협력사 안내서.pdf", "EXTERNAL", null);
    String trashed = fileLink(TENANT, "버린 초안.pdf", "EXTERNAL", null);
    trash("버린 초안.pdf");
    StringBuilder html = new StringBuilder();
    for (String token : List.of(open, foreign, trashed)) {
      html.append("<p><a href=\"%s\">%s</a></p>".formatted(url(token), url(token)));
    }

    // AI 확인카드처럼 호출자가 트랜잭션을 연 채 보낸다 — rollback-only 가 됐으면 커밋에서 던진다
    SendResult result =
        callInTenant(
            TENANT,
            () ->
                new TransactionTemplate(txManager).execute(status -> send(html.toString(), "본문")));

    Sent sent = sent(result);
    Document d = Jsoup.parseBodyFragment(sent.detail().bodyHtml());
    assertThat(row(d, url(open))).contains("공개 견적서.pdf");
    assertThat(row(d, url(foreign))).contains("협력사 안내서.pdf");
    assertThat(linkText(d, url(trashed))).isEqualTo("Gen:iA Works 파일 열기 ›");
    assertThat(sent.detail().bodyHtml()).doesNotContain("버린 초안");
    assertThat(received().html()).contains("공개 견적서.pdf", "협력사 안내서.pdf");
  }

  private SendResult send(String html, String text) {
    return composeService.send(
        user,
        accountId,
        new MailSendRequest(
            List.of("rcpt@test.local"), List.of(), List.of(), "안내", html, text, null));
  }

  /** 보낸 사본 — 상세 본문과 목록 snippet. */
  private record Sent(EmailMessageDetail detail, String snippet) {}

  private Sent sent(SendResult result) {
    return callInTenant(
        TENANT,
        () ->
            new Sent(
                messageRepo.findDetailByIdAndUser(user, result.localMessageId()).orElseThrow(),
                messageRepo.listByAccount(accountId, "SENT", null, 50).stream()
                    .filter(s -> s.id() == result.localMessageId())
                    .map(EmailMessageSummary::snippet)
                    .findFirst()
                    .orElseThrow()));
  }

  /** 받은 쪽이 보는 text/plain·text/html. */
  private record Received(String text, String html) {}

  private Received received() throws Exception {
    List<String> text = new ArrayList<>();
    List<String> html = new ArrayList<>();
    collect(greenMail.getReceivedMessages()[0], text, html);
    return new Received(String.join("\n", text), String.join("\n", html));
  }

  private static void collect(Part part, List<String> text, List<String> html) throws Exception {
    if (part.getContent() instanceof MimeMultipart multipart) {
      for (int i = 0; i < multipart.getCount(); i++) {
        collect(multipart.getBodyPart(i), text, html);
      }
    } else if (part.isMimeType("text/plain")) {
      text.add((String) part.getContent());
    } else if (part.isMimeType("text/html")) {
      html.add((String) part.getContent());
    }
  }

  private static String url(String token) {
    return APP + "/s/" + token;
  }

  private static String linkText(Document d, String href) {
    return d.select("a[href=\"" + href + "\"]").text();
  }

  /** 그 링크가 든 표 한 줄의 글자. */
  private static String row(Document d, String href) {
    return d.select("table:has(a[href=\"" + href + "\"])").text();
  }

  private Space space(long tenant) {
    return spaces.computeIfAbsent(
        tenant,
        t ->
            callInTenant(
                t,
                () -> {
                  long owner = TestFixtures.createHuman(dsl);
                  long id =
                      dsl.insertInto(DRIVE_SPACE)
                          .set(DRIVE_SPACE.TYPE, "TEAM")
                          .set(DRIVE_SPACE.NAME, "앱 링크 공간 " + UUID.randomUUID())
                          .set(DRIVE_SPACE.OWNER_ID, owner)
                          .returning(DRIVE_SPACE.ID)
                          .fetchOne()
                          .getId();
                  dsl.insertInto(DRIVE_SPACE_MEMBER)
                      .set(DRIVE_SPACE_MEMBER.SPACE_ID, id)
                      .set(DRIVE_SPACE_MEMBER.USER_ID, owner)
                      .set(DRIVE_SPACE_MEMBER.ROLE, "OWNER")
                      .execute();
                  return new Space(owner, id);
                }));
  }

  /** 파일 하나(2411724 바이트 PDF)를 만들어 공유 링크 토큰을 돌려준다. */
  private String fileLink(long tenant, String name, String audience, String password) {
    Space space = space(tenant);
    return callInTenant(
        tenant,
        () -> {
          String s = UUID.randomUUID().toString();
          long core =
              dsl.insertInto(FILE)
                  .set(FILE.ORIGINAL_NAME, name)
                  .set(FILE.STORED_NAME, "stored-" + s)
                  .set(FILE.STORAGE_PATH, "/tmp/applink-" + s)
                  .set(FILE.MIME_TYPE, "application/pdf")
                  .set(FILE.SIZE_BYTES, 2411724L)
                  .set(FILE.UPLOADED_BY, space.ownerId())
                  .returning(FILE.ID)
                  .fetchOne()
                  .getId();
          long driveFile =
              dsl.insertInto(DRIVE_FILE)
                  .set(DRIVE_FILE.SPACE_ID, space.spaceId())
                  .set(DRIVE_FILE.FILE_ID, core)
                  .set(DRIVE_FILE.NAME, name)
                  .returning(DRIVE_FILE.ID)
                  .fetchOne()
                  .getId();
          return shareLinks
              .create(
                  space.ownerId(), driveFile, new CreateShareLinkRequest(audience, password, null))
              .token();
        });
  }

  private String folderLink(long tenant, String name) {
    Space space = space(tenant);
    return callInTenant(
        tenant,
        () -> {
          long folder =
              dsl.insertInto(DRIVE_FOLDER)
                  .set(DRIVE_FOLDER.SPACE_ID, space.spaceId())
                  .set(DRIVE_FOLDER.NAME, name)
                  .returning(DRIVE_FOLDER.ID)
                  .fetchOne()
                  .getId();
          return shareLinks
              .create(
                  space.ownerId(),
                  new DriveShareLinkService.Target.Folder(folder),
                  new CreateShareLinkRequest("EXTERNAL", null, null))
              .token();
        });
  }

  /** 생성 검증(과거 만료일 금지)을 우회해 DB 로 만료시킨다. */
  private void expire(String token) {
    cleanupInTenant(
        TENANT,
        () ->
            dsl.update(DRIVE_SHARE_LINK)
                .set(DRIVE_SHARE_LINK.EXPIRES_AT, OffsetDateTime.now().minusDays(1))
                .where(DRIVE_SHARE_LINK.TOKEN_HASH.eq(CapabilityTokens.sha256Hex(token)))
                .execute());
  }

  private void trash(String name) {
    cleanupInTenant(
        TENANT,
        () ->
            dsl.update(DRIVE_FILE)
                .set(DRIVE_FILE.TRASHED_AT, OffsetDateTime.now())
                .where(DRIVE_FILE.SPACE_ID.eq(spaces.get(TENANT).spaceId()))
                .and(DRIVE_FILE.NAME.eq(name))
                .execute());
  }
}
