package com.workplace.mail;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.dto.MailSecurity;
import com.workplace.mail.dto.OutgoingMail;
import com.workplace.mail.dto.OutgoingMail.AttachmentPart;
import com.workplace.mail.dto.OutgoingMail.InlineImagePart;
import com.workplace.mail.dto.ParsedAttachment;
import com.workplace.mail.dto.ParsedBody;
import com.workplace.mail.service.MailMessageParser;
import com.workplace.mail.service.MailMimeBuilder;
import jakarta.mail.BodyPart;
import jakarta.mail.Message;
import jakarta.mail.Part;
import jakarta.mail.Session;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import jakarta.mail.internet.MimeMultipart;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Properties;
import org.assertj.core.groups.Tuple;
import org.junit.jupiter.api.Test;

/** MailMimeBuilder 순수 단위 — Message-ID/스레딩 헤더 보존 + 직렬화 바이트에 헤더 포함. */
class MailMimeBuilderTest {

  private final MailMimeBuilder builder = new MailMimeBuilder();

  /** 테스트용 계정 픽스처. EmailAccountResponse 실제 필드 순서(17개) 그대로 사용. */
  private EmailAccountResponse account() {
    return new EmailAccountResponse(
        1L,
        "me@iacloud.kr",
        "나",
        "imap",
        993,
        MailSecurity.SSL_TLS,
        "me@iacloud.kr",
        "smtp",
        587,
        MailSecurity.STARTTLS,
        "me@iacloud.kr",
        null, // lastTestedAt
        null, // createdAt
        null, // updatedAt
        false, // aiEnabled
        null, // lastSyncedAt
        MailProvider.M365_GRAPH,
        "WORK");
  }

  /** 테스트용 답장 메일 픽스처. OutgoingMail 실제 필드 순서(14개) 그대로 사용. */
  private OutgoingMail reply() {
    return new OutgoingMail(
        "new-id@iacloud.kr",
        "thread-root@iacloud.kr",
        "me@iacloud.kr",
        "나",
        List.of("peer@example.com"),
        List.of(),
        List.of(),
        "RE: 안건",
        "본문",
        "<p>본문</p>",
        "parent-id@example.com",
        "<root@example.com> <parent-id@example.com>",
        "본문",
        Instant.parse("2026-06-26T00:00:00Z"),
        List.of(),
        List.of());
  }

  @Test
  void build_preservesMessageIdAndThreadingHeaders() throws Exception {
    MimeMessage msg = builder.build(account(), reply());
    assertThat(msg.getHeader("Message-ID")[0]).isEqualTo("<new-id@iacloud.kr>");
    assertThat(msg.getHeader("In-Reply-To")[0]).isEqualTo("<parent-id@example.com>");
    assertThat(msg.getHeader("References")[0]).contains("parent-id@example.com");
  }

  @Test
  void build_serializesWithThreadingHeaders() throws Exception {
    MimeMessage msg = builder.build(account(), reply());
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    msg.writeTo(out);
    String raw = out.toString();
    assertThat(raw).contains("In-Reply-To:").contains("parent-id@example.com");
    assertThat(raw).contains("References:");
  }

  // ---- WP-574: 일반 첨부 multipart/mixed ----

  /** CRLF·LF 가 섞인 텍스트 — base64 고정이 아니면 줄바꿈 정규화로 바이트가 바뀐다. */
  private static final byte[] TEXT_BYTES = "줄1\r\n줄2\n끝".getBytes(StandardCharsets.UTF_8);

  private static final byte[] BIN_BYTES = {0, 1, 2, (byte) 0xFF, (byte) 0xFE, 10, 13};

  private OutgoingMail withAttachments(
      List<InlineImagePart> inline, List<AttachmentPart> attachments) {
    OutgoingMail r = reply();
    return new OutgoingMail(
        r.messageId(),
        r.threadId(),
        r.fromAddress(),
        r.fromName(),
        r.to(),
        r.cc(),
        r.bcc(),
        r.subject(),
        r.bodyText(),
        r.bodyHtml(),
        r.inReplyTo(),
        r.references(),
        r.snippet(),
        r.sentAt(),
        inline,
        attachments);
  }

  /** 직렬화 후 다시 읽는다 — 수신 측이 보는 그대로 검증한다. */
  private static MimeMessage roundTrip(MimeMessage msg) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    msg.writeTo(out);
    return new MimeMessage(
        Session.getInstance(new Properties()), new ByteArrayInputStream(out.toByteArray()));
  }

  private static String raw(MimeMessage msg) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    msg.writeTo(out);
    return out.toString(StandardCharsets.US_ASCII);
  }

  @Test
  void build_withAttachments_wrapsAlternativeInMixed_andKeepsBytes() throws Exception {
    OutgoingMail mail =
        withAttachments(
            List.of(),
            List.of(
                new AttachmentPart("보고서 최종.txt", "text/plain", TEXT_BYTES),
                new AttachmentPart("data.bin", null, BIN_BYTES)));

    MimeMessage parsed = roundTrip(builder.build(account(), mail));

    assertThat(parsed.isMimeType("multipart/mixed")).isTrue();
    MimeMultipart mixed = (MimeMultipart) parsed.getContent();
    assertThat(mixed.getCount()).isEqualTo(3);
    // 첫 파트는 기존 본문 구조(alternative) 그대로
    assertThat(mixed.getBodyPart(0).isMimeType("multipart/alternative")).isTrue();

    BodyPart txt = mixed.getBodyPart(1);
    assertThat(txt.getDisposition()).isEqualToIgnoringCase(Part.ATTACHMENT);
    assertThat(txt.getFileName()).isEqualTo("보고서 최종.txt");
    assertThat(txt.isMimeType("text/plain")).isTrue();
    assertThat(txt.getInputStream().readAllBytes()).isEqualTo(TEXT_BYTES);

    BodyPart bin = mixed.getBodyPart(2);
    // 타입을 모르면 application/octet-stream
    assertThat(bin.isMimeType("application/octet-stream")).isTrue();
    assertThat(bin.getFileName()).isEqualTo("data.bin");
    assertThat(bin.getInputStream().readAllBytes()).isEqualTo(BIN_BYTES);
  }

  /** 한글 파일명 — Content-Disposition 은 RFC 2231, Content-Type name 은 RFC 2047 로 실린다. */
  @Test
  void build_koreanFilename_encodesRfc2231AndRfc2047() throws Exception {
    OutgoingMail mail =
        withAttachments(
            List.of(), List.of(new AttachmentPart("한글.pdf", "application/pdf", BIN_BYTES)));

    String raw = raw(builder.build(account(), mail));

    assertThat(raw).contains("filename*=UTF-8''%ED%95%9C%EA%B8%80.pdf");
    assertThat(raw).contains("name=\"=?UTF-8?B?");
    assertThat(raw).doesNotContain("한글");
  }

  /** 인라인 이미지와 첨부가 함께면 mixed[ related[ alternative, 이미지 ], 첨부 ]. */
  @Test
  void build_withInlineAndAttachments_keepsRelatedInsideMixed() throws Exception {
    OutgoingMail mail =
        withAttachments(
            List.of(new InlineImagePart("img1", "a.png", "image/png", BIN_BYTES)),
            List.of(new AttachmentPart("b.txt", "text/plain", TEXT_BYTES)));

    MimeMessage parsed = roundTrip(builder.build(account(), mail));

    MimeMultipart mixed = (MimeMultipart) parsed.getContent();
    assertThat(mixed.getCount()).isEqualTo(2);
    assertThat(mixed.getBodyPart(0).isMimeType("multipart/related")).isTrue();
    MimeMultipart related = (MimeMultipart) mixed.getBodyPart(0).getContent();
    assertThat(related.getBodyPart(0).isMimeType("multipart/alternative")).isTrue();
    assertThat(related.getBodyPart(1).getHeader("Content-ID")[0]).isEqualTo("<img1>");
    assertThat(mixed.getBodyPart(1).getFileName()).isEqualTo("b.txt");
  }

  /** 받은 메일 파서로 다시 읽으면 첨부 메타가 그대로 나온다 — IMAP Sent APPEND 사본도 같은 MIME 이다. */
  @Test
  void build_withAttachments_reparsesAsAttachmentsByMailParser() throws Exception {
    OutgoingMail mail =
        withAttachments(
            List.of(),
            List.of(
                new AttachmentPart("한글 문서.hwp", "application/x-hwp", BIN_BYTES),
                new AttachmentPart("b.txt", "text/plain", TEXT_BYTES)));
    MimeMessage parsed = roundTrip(builder.build(account(), mail));
    MailMessageParser parser = new MailMessageParser();

    ParsedBody body = parser.parseBody(parsed);

    assertThat(body.hasAttachment()).isTrue();
    assertThat(body.attachments())
        .extracting(ParsedAttachment::filename, ParsedAttachment::contentType)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple("한글 문서.hwp", "application/x-hwp"),
            org.assertj.core.groups.Tuple.tuple("b.txt", "text/plain"));
    assertThat(body.bodyHtml()).contains("<p>본문</p>");
    assertThat(parser.extractAttachmentBytes(parsed, 0)).isEqualTo(BIN_BYTES);
    assertThat(parser.extractAttachmentBytes(parsed, 1)).isEqualTo(TEXT_BYTES);
  }

  /** 첨부가 없으면 기존 구조(alternative) 그대로 — 회귀 방지. */
  @Test
  void build_withoutAttachments_staysAlternative() throws Exception {
    MimeMessage parsed = roundTrip(builder.build(account(), reply()));
    assertThat(parsed.isMimeType("multipart/alternative")).isTrue();
  }

  /** WP-1364: 보내는 모든 메일에 X-Mailer(제품명+버전)가 붙는다. 기본 버전은 dev, 설정하면 그 값. */
  @Test
  void build_setsXMailerWithProductAndVersion() throws Exception {
    assertThat(builder.build(account(), reply()).getHeader("X-Mailer")[0])
        .isEqualTo("Gen:iA Works dev");

    MailMimeBuilder versioned = new MailMimeBuilder();
    versioned.setAppVersion("0.9.46");
    assertThat(versioned.build(account(), reply()).getHeader("X-Mailer")[0])
        .isEqualTo("Gen:iA Works 0.9.46");
  }

  /** 제목과 기밀 여부만 바꾼 reply() 사본(WP-2029). */
  private OutgoingMail withSubject(String subject, boolean confidential) {
    OutgoingMail r = reply();
    return new OutgoingMail(
        r.messageId(),
        r.threadId(),
        r.fromAddress(),
        r.fromName(),
        r.to(),
        r.cc(),
        r.bcc(),
        subject,
        r.bodyText(),
        r.bodyHtml(),
        r.inReplyTo(),
        r.references(),
        r.snippet(),
        r.sentAt(),
        r.inlineImages(),
        r.attachments(),
        confidential);
  }

  /** WP-2029: 기밀 발송은 Sensitivity 헤더를 단다. 머리말은 buildMail 이 붙인 제목을 그대로 쓴다(두 번 붙이지 않는다). */
  @Test
  void build_confidential_setsSensitivityAndKeepsPrefixedSubject() throws Exception {
    MimeMessage msg = builder.build(account(), withSubject("[기밀] 단가 협상안", true));
    assertThat(msg.getSubject()).isEqualTo("[기밀] 단가 협상안");
    assertThat(msg.getHeader("Sensitivity")[0]).isEqualTo("Company-Confidential");
  }

  /** WP-2029: 기밀이 아니면 제목·헤더가 그대로다. */
  @Test
  void build_notConfidential_keepsSubjectAndNoSensitivity() throws Exception {
    MimeMessage msg = builder.build(account(), withSubject("단가 협상안", false));
    assertThat(msg.getSubject()).isEqualTo("단가 협상안");
    assertThat(msg.getHeader("Sensitivity")).isNull();
  }

  /** WP-1364: 초대 응답 메일에도 X-Mailer 가 붙는다. */
  @Test
  void buildCalendarReply_setsXMailer() throws Exception {
    String ics = "BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nEND:VCALENDAR\r\n";
    assertThat(builder.buildCalendarReply(account(), reply(), ics).getHeader("X-Mailer")[0])
        .isEqualTo("Gen:iA Works dev");

    MailMimeBuilder versioned = new MailMimeBuilder();
    versioned.setAppVersion("0.9.46");
    assertThat(versioned.buildCalendarReply(account(), reply(), ics).getHeader("X-Mailer")[0])
        .isEqualTo("Gen:iA Works 0.9.46");
  }

  // ---- WP-3580: 받는 사람·참조의 한글 이름 인코딩 ----

  /** To·Cc 만 바꾼 reply() 사본. */
  private OutgoingMail withRecipients(List<String> to, List<String> cc) {
    OutgoingMail r = reply();
    return new OutgoingMail(
        r.messageId(),
        r.threadId(),
        r.fromAddress(),
        r.fromName(),
        to,
        cc,
        r.bcc(),
        r.subject(),
        r.bodyText(),
        r.bodyHtml(),
        r.inReplyTo(),
        r.references(),
        r.snippet(),
        r.sentAt(),
        r.inlineImages(),
        r.attachments());
  }

  /** 직렬화한 바이트의 머리(첫 빈 줄 앞)가 모두 ASCII 인지 확인한다. */
  private static void assertAsciiHeaders(MimeMessage msg) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    msg.writeTo(out);
    String bytes = out.toString(StandardCharsets.ISO_8859_1);
    String head = bytes.substring(0, bytes.indexOf("\r\n\r\n"));
    assertThat(head.chars().allMatch(c -> c < 0x80)).isTrue();
  }

  /** 받는 쪽이 읽는 그대로 — 해당 수신 칸의 (이름, 주소) 목록. */
  private static List<Tuple> recipients(MimeMessage msg, Message.RecipientType type)
      throws Exception {
    return Arrays.stream(roundTrip(msg).getRecipients(type))
        .map(InternetAddress.class::cast)
        .map(a -> Tuple.tuple(a.getPersonal(), a.getAddress()))
        .toList();
  }

  /** 한글 이름은 To·Cc 모두 UTF-8 인코딩 — 따옴표 안 쉼표 이름도 한 사람이다. */
  @Test
  void build_koreanRecipientNames_areEncodedAndReadBack() throws Exception {
    MimeMessage msg =
        builder.build(
            account(),
            withRecipients(
                List.of("홍길동 <hong@example.com>"), List.of("\"김, 철수\" <kim@example.com>")));

    assertAsciiHeaders(msg);
    assertThat(msg.getHeader("To", null)).contains("=?UTF-8?");
    assertThat(msg.getHeader("Cc", null)).contains("=?UTF-8?");
    assertThat(recipients(msg, Message.RecipientType.TO))
        .containsExactly(Tuple.tuple("홍길동", "hong@example.com"));
    assertThat(recipients(msg, Message.RecipientType.CC))
        .containsExactly(Tuple.tuple("김, 철수", "kim@example.com"));
  }

  /** 이미 인코딩된 이름은 다시 인코딩하지 않는다 — Q 방식·다른 문자셋은 풀었다 다시 인코딩하면 글자가 달라져 드러난다. */
  @Test
  void build_alreadyEncodedName_isKeptAsIs() throws Exception {
    for (String to :
        List.of(
            "=?UTF-8?B?7ZmN6ri464+Z?= <hong@example.com>",
            "=?UTF-8?Q?=ED=99=8D?= <hong@example.com>",
            "=?EUC-KR?B?yKux5rW/?= <hong@example.com>")) {
      MimeMessage msg = builder.build(account(), withRecipients(List.of(to), List.of()));

      assertThat(msg.getHeader("To", null)).isEqualTo(to);
    }
  }

  /** 인코딩된 조각에 날 한글이 섞여도 한 번만 인코딩되어 온전한 이름이 된다. */
  @Test
  void build_mixedEncodedAndRawName_isEncodedOnce() throws Exception {
    MimeMessage msg =
        builder.build(
            account(),
            withRecipients(List.of("=?UTF-8?B?7ZmN6ri464+Z?= 부장 <hong@example.com>"), List.of()));

    assertAsciiHeaders(msg);
    assertThat(recipients(msg, Message.RecipientType.TO))
        .containsExactly(Tuple.tuple("홍길동 부장", "hong@example.com"));
  }

  /** 이름 안의 줄바꿈은 공백이 되고, 새 헤더 줄을 만들지 못한다. */
  @Test
  void build_lineBreakInKoreanName_becomesSpace() throws Exception {
    MimeMessage msg =
        builder.build(
            account(),
            withRecipients(
                List.of("\"홍\r\n Bcc: evil@example.com\" <hong@example.com>"), List.of()));

    assertAsciiHeaders(msg);
    assertThat(roundTrip(msg).getHeader("Bcc")).isNull();
    assertThat(recipients(msg, Message.RecipientType.TO))
        .containsExactly(Tuple.tuple("홍 Bcc: evil@example.com", "hong@example.com"));
  }

  /** ASCII 밖 글자가 주소에만 있으면 인코딩된 이름은 그대로다 — 풀린 채 나가지 않는다. */
  @Test
  void build_nonAsciiOnlyInAddress_keepsEncodedName() throws Exception {
    MimeMessage msg =
        builder.build(
            account(), withRecipients(List.of("=?UTF-8?B?SG9uZw==?= <한@example.com>"), List.of()));

    assertThat(msg.getHeader("To", null)).startsWith("=?UTF-8?B?SG9uZw==?= <");
  }

  /** 아주 긴 한글 이름은 여러 조각으로 접혀도 다시 읽으면 같은 이름이다. */
  @Test
  void build_veryLongKoreanName_survivesFolding() throws Exception {
    String name = "가".repeat(60);

    MimeMessage msg =
        builder.build(account(), withRecipients(List.of(name + " <hong@example.com>"), List.of()));

    assertAsciiHeaders(msg);
    assertThat(recipients(msg, Message.RecipientType.TO))
        .containsExactly(Tuple.tuple(name, "hong@example.com"));
  }

  /** ASCII 뿐인 수신인의 헤더는 그대로다. */
  @Test
  void build_asciiRecipients_headerUnchanged() throws Exception {
    MimeMessage msg =
        builder.build(
            account(),
            withRecipients(List.of("Hong <hong@example.com>", "plain@example.com"), List.of()));

    assertThat(msg.getHeader("To", null)).isEqualTo("Hong <hong@example.com>, plain@example.com");
  }

  /** 초대 응답 메일의 To 한글 이름도 인코딩된다. */
  @Test
  void buildCalendarReply_koreanRecipientName_isEncoded() throws Exception {
    String ics = "BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nEND:VCALENDAR\r\n";

    MimeMessage msg =
        builder.buildCalendarReply(
            account(), withRecipients(List.of("홍길동 <hong@example.com>"), List.of()), ics);

    assertAsciiHeaders(msg);
    assertThat(msg.getHeader("To", null)).contains("=?UTF-8?");
    assertThat(recipients(msg, Message.RecipientType.TO))
        .containsExactly(Tuple.tuple("홍길동", "hong@example.com"));
  }

  /**
   * WP-986: 초대 응답 — alternative[text/plain, text/calendar; method=REPLY] + 스레딩 헤더, iCalendar 원문 보존.
   */
  @Test
  void buildCalendarReply_hasTextAndCalendarReplyParts() throws Exception {
    String ics = "BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nSUMMARY:회의\r\nEND:VCALENDAR\r\n";
    MimeMessage msg = builder.buildCalendarReply(account(), reply(), ics);
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
    msg.writeTo(out);
    MimeMessage parsed =
        new MimeMessage(
            jakarta.mail.Session.getInstance(new java.util.Properties()),
            new java.io.ByteArrayInputStream(out.toByteArray()));

    assertThat(parsed.getHeader("In-Reply-To")[0]).isEqualTo("<parent-id@example.com>");
    assertThat(parsed.getContentType()).startsWith("multipart/alternative");
    jakarta.mail.Multipart mp = (jakarta.mail.Multipart) parsed.getContent();
    assertThat(mp.getCount()).isEqualTo(2);
    assertThat(mp.getBodyPart(0).isMimeType("text/plain")).isTrue();
    jakarta.mail.BodyPart cal = mp.getBodyPart(1);
    assertThat(cal.getContentType()).contains("text/calendar").contains("method=REPLY");
    try (java.io.InputStream is = cal.getInputStream()) {
      assertThat(new String(is.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8))
          .isEqualTo(ics);
    }
  }
}
