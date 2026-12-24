package com.workplace.mail;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.drive.dto.DriveSpaceResponse;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.repository.ContentAttachmentRepository;
import com.workplace.mail.repository.EmailAttachmentRepository;
import com.workplace.mail.repository.MailAttachmentBlobRepository;
import com.workplace.mail.repository.PersonalContextRepository;
import com.workplace.mail.service.MailAttachmentBlobStore;
import com.workplace.mail.service.MailExtractCopyStore;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.util.HexFormat;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 받은 메일 첨부의 원본 이름(보낸 사람이 지은 그대로)이 저장돼 있어도 보여 주고 내려받게 할 때는 정리된 이름이 나가는지 본다(WP-3474). DB 에는 원본 이름을
 * 그대로 심는다(이미 받아 둔 메일). 내려받기는 캐시 blob 을 심어 메일 서버 없이 실제 경로를 탄다.
 */
@Transactional
class MailAttachmentNameSanitizeTest extends IntegrationTestBase {

  private static final long T = 1L;
  private static final byte[] BYTES = "%PDF-1.4 name sanitize".getBytes();

  /** 오른쪽→왼쪽 뒤집기 문자를 넣어 "invoiceexe.pdf" 처럼 보이게 한 이름. */
  private static final String RAW = "invoice\u202Efdp.exe";

  private static final String CLEAN = "invoice_fdp.exe";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ContentAttachmentRepository contentAttachmentRepo;
  @Autowired EmailAttachmentRepository attachmentRepo;
  @Autowired PersonalContextRepository contextRepo;
  @Autowired MailAttachmentBlobStore blobStore;
  @Autowired MailAttachmentBlobRepository blobRepo;
  @Autowired MailExtractCopyStore copyStore;
  @Autowired DriveSpaceService spaceService;

  private final ObjectMapper json = new ObjectMapper();

  private long userId;
  private long contentId;
  private long messageId;
  private int ordinal;
  private String hash;
  private String blobRef;

  @BeforeEach
  void setUp() throws Exception {
    TenantContext.set(T);
    userId = TestFixtures.createHuman(dsl);
    TestFixtures.ensureActiveMember(dsl, userId, T);
    String tag = "name-" + System.nanoTime();
    long accountId =
        dsl.insertInto(EMAIL_ACCOUNT)
            .set(EMAIL_ACCOUNT.USER_ID, userId)
            .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, tag + "@test.local")
            .set(EMAIL_ACCOUNT.AI_ENABLED, false)
            .set(EMAIL_ACCOUNT.TENANT_ID, T)
            .returning(EMAIL_ACCOUNT.ID)
            .fetchOne()
            .getId();
    long folderId =
        dsl.insertInto(EMAIL_FOLDER)
            .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
            .set(EMAIL_FOLDER.NAME, "INBOX")
            .set(EMAIL_FOLDER.TENANT_ID, T)
            .returning(EMAIL_FOLDER.ID)
            .fetchOne()
            .getId();
    String msgId = "<" + tag + "@test.local>";
    contentId =
        dsl.insertInto(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.MESSAGE_ID, msgId)
            .set(EMAIL_CONTENT.THREAD_ID, msgId)
            .set(EMAIL_CONTENT.TENANT_ID, T)
            .returning(EMAIL_CONTENT.ID)
            .fetchOne()
            .getId();
    // 본문 적재 완료(FETCHED_AT)로 심어 상세 조회가 메일 서버에 가지 않게 한다.
    messageId =
        dsl.insertInto(EMAIL_MESSAGE)
            .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
            .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
            .set(EMAIL_MESSAGE.MESSAGE_ID, msgId)
            .set(EMAIL_MESSAGE.THREAD_ID, msgId)
            .set(EMAIL_MESSAGE.IMAP_UID, 100L)
            .set(EMAIL_MESSAGE.SEEN, true)
            .set(EMAIL_MESSAGE.HAS_ATTACHMENT, true)
            .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
            .set(EMAIL_MESSAGE.FETCHED_AT, OffsetDateTime.now())
            .set(EMAIL_MESSAGE.TENANT_ID, T)
            .returning(EMAIL_MESSAGE.ID)
            .fetchOne()
            .getId();
    hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(BYTES));
    blobRef = blobStore.store(T, hash, BYTES);
    blobRepo.insertIfAbsent(hash, blobRef, BYTES.length);
  }

  @AfterEach
  void tearDown() {
    // DB 행은 롤백되지만 blob 파일은 남으므로 지운다.
    blobStore.deleteQuietly(blobRef);
    TenantContext.clear();
  }

  @Test
  void 상세_내려받기_드라이브_저장이_모두_정리된_이름을_쓰고_바이트는_그대로다() throws Exception {
    long att = attachment(RAW);
    // 요청 필터가 테넌트 컨텍스트를 지우므로 서비스 직접 호출은 API 호출보다 먼저 한다.
    DriveSpaceResponse space = spaceService.createTeamSpace(userId, "이름-" + System.nanoTime());

    assertThat(detailName(att).asText()).isEqualTo(CLEAN);

    MockHttpServletResponse res = download(att);
    assertThat(downloadName(res)).isEqualTo(CLEAN);
    assertThat(res.getContentAsByteArray()).isEqualTo(BYTES);

    String saved =
        mvc.perform(
                post("/api/v1/mail/attachments/" + att + "/save-to-drive")
                    .header("Authorization", bearer())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("{\"spaceId\":" + space.id() + "}"))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString(StandardCharsets.UTF_8);
    assertThat(json.readTree(saved).get("name").asText()).isEqualTo(CLEAN);
  }

  @Test
  void 전달_원본_메타와_AI_맥락의_첨부_이름도_정리된다() {
    long att = attachment(RAW);

    assertThat(attachmentRepo.findOwnedMetas(userId, List.of(att)).get(att).filename())
        .isEqualTo(CLEAN);
    assertThat(contextRepo.listAttachments(messageId))
        .singleElement()
        .extracting(PersonalContextRepository.AttachmentRow::filename)
        .isEqualTo(CLEAN);
  }

  @Test
  void 이름이_없거나_보이지_않는_글자뿐이면_상세는_null_내려받기는_attachment_id_다() throws Exception {
    long unnamed = attachment(null);
    long invisible = attachment("\u200B");

    for (long att : new long[] {unnamed, invisible}) {
      assertThat(detailName(att).isNull()).isTrue();
      assertThat(downloadName(download(att))).isEqualTo("attachment-" + att);
    }
  }

  @Test
  void 긴_이름은_상세와_내려받기가_같은_255자_이름이다() throws Exception {
    long att = attachment("a".repeat(300) + ".exe");

    String name = detailName(att).asText();

    assertThat(name).hasSize(255).endsWith(".exe");
    assertThat(downloadName(download(att))).isEqualTo(name);
  }

  @Test
  void 추출_사본_file_의_이름도_정리된다() {
    long fileId = copyStore.store(BYTES, RAW, "application/octet-stream", userId);

    assertThat(
            dsl.select(FILE.ORIGINAL_NAME)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchSingle(FILE.ORIGINAL_NAME))
        .isEqualTo(CLEAN);
  }

  @Test
  void 저장된_원본_이름은_그대로라_다른_수신자와_같은_manifest_를_공유한다() {
    long first =
        contentAttachmentRepo.findOrCreate(
            contentId, 0, RAW, "application/pdf", (long) BYTES.length, null, null);
    long second =
        contentAttachmentRepo.findOrCreate(
            contentId, 0, RAW, "application/pdf", (long) BYTES.length, null, null);

    assertThat(second).isEqualTo(first);
    assertThat(
            dsl.select(CONTENT_ATTACHMENT.FILENAME)
                .from(CONTENT_ATTACHMENT)
                .where(CONTENT_ATTACHMENT.ID.eq(first))
                .fetchSingle(CONTENT_ATTACHMENT.FILENAME))
        .isEqualTo(RAW);
  }

  // ── 픽스처 ──

  /** 원본 이름 그대로인 첨부 하나(캐시 해시 포함)를 메일에 단다. */
  private long attachment(String filename) {
    int ord = ordinal++;
    long caId =
        contentAttachmentRepo.findOrCreate(
            contentId, ord, filename, "application/pdf", (long) BYTES.length, null, hash);
    return dsl.insertInto(EMAIL_ATTACHMENT)
        .set(EMAIL_ATTACHMENT.MESSAGE_ID, messageId)
        .set(EMAIL_ATTACHMENT.ORDINAL, ord)
        .set(EMAIL_ATTACHMENT.CONTENT_ATTACHMENT_ID, caId)
        .set(EMAIL_ATTACHMENT.TENANT_ID, T)
        .returning(EMAIL_ATTACHMENT.ID)
        .fetchOne()
        .getId();
  }

  /** 메일 상세 API 응답에서 해당 첨부의 filename 노드. */
  private JsonNode detailName(long attachmentId) throws Exception {
    String body =
        mvc.perform(
                get("/api/v1/mail/messages/{m}", messageId)
                    .param("markSeen", "false")
                    .header("Authorization", bearer()))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString(StandardCharsets.UTF_8);
    for (JsonNode a : json.readTree(body).get("attachments")) {
      if (a.get("id").asLong() == attachmentId) {
        return a.path("filename").isMissingNode() ? json.nullNode() : a.get("filename");
      }
    }
    throw new AssertionError("상세 응답에 첨부가 없습니다: " + attachmentId);
  }

  private MockHttpServletResponse download(long attachmentId) throws Exception {
    return mvc.perform(
            get("/api/v1/mail/attachments/{id}/content", attachmentId)
                .header("Authorization", bearer()))
        .andExpect(status().isOk())
        .andReturn()
        .getResponse();
  }

  private static String downloadName(MockHttpServletResponse res) {
    return ContentDisposition.parse(res.getHeader(HttpHeaders.CONTENT_DISPOSITION)).getFilename();
  }

  private String bearer() {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, T);
  }
}
