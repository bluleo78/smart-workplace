package com.workplace.mail.service;

import static com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.FILE_EXTRACTION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.BDDMockito.willAnswer;
import static org.mockito.BDDMockito.willReturn;
import static org.mockito.BDDMockito.willThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.WorkspaceAssistantRepository;
import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.chat.exception.InvalidChatAttachmentException;
import com.workplace.chat.service.ChatMessageAttachmentService;
import com.workplace.file.exception.FileNotFoundException;
import com.workplace.file.service.FileUploadService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.exception.HomeAttachmentInvalidException;
import com.workplace.home.service.HomeAttachmentService;
import com.workplace.mail.MailTestPorts;
import com.workplace.mail.exception.EmailAttachmentNotFoundException;
import com.workplace.mail.repository.ContentAttachmentRepository;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.service.MailAttachmentService.AttachmentDownload;
import com.workplace.messaging.exception.InvalidMessageAttachmentException;
import com.workplace.messaging.service.MessageAttachmentService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 메일 첨부 추출 텍스트(WP-358) — 첫 요청에 바이트를 가져와 평문 사본 file + 추출 요청(PENDING), 이후 요청은 fetch 없이 공용 구간 읽기. 바이트
 * 확보는 {@link MailAttachmentService} 를 mock 해 provider fetch 횟수를 센다(캐시·IMAP 경로는
 * MailAttachmentDedupIntegrationTest 가 검증). 클래스 트랜잭션 롤백으로 공유 DB 를 오염시키지 않는다.
 */
@Transactional
class MailAttachmentTextTest extends IntegrationTestBase {

  /** 공통 spy(IntegrationTestBase) — 원본 내려받기(download)만 스텁해 IMAP 에 붙지 않는다. */
  @Autowired MailAttachmentService attachmentService;

  @Autowired MailAttachmentTextService textService;
  @Autowired ContentAttachmentRepository contentAttachmentRepo;
  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired FileUploadService fileUploadService;
  @Autowired MessageAttachmentService messageAttachmentService;
  @Autowired ChatMessageAttachmentService chatAttachmentService;
  @Autowired HomeAttachmentService homeAttachmentService;
  @Autowired AccountPurgeService accountPurgeService;
  @Autowired EmailContentRepository contentRepo;
  @Autowired WorkspaceAssistantRepository workspaceAssistantRepo;
  @Autowired AiAgentCredentialService credentialService;
  @Autowired MailExtractCopyStore copyStore;

  private static final long T = 1L;

  private long userA;
  private long userB;
  private long attA;
  private long attB;
  private long caId;
  private long contentId;
  private long fldA;
  private long accA;
  private long accB;

  /** NOT_SUPPORTED 테스트가 커밋한 사본 file id — tearDown 이 지운다(클래스 트랜잭션 테스트는 롤백되므로 비어 있다). */
  private final List<Long> committedFileIds = new ArrayList<>();

  /** 시드·비서 지정이 만든 사용자 id — NOT_SUPPORTED(커밋) 테스트의 tearDown 이 지운다(클래스 트랜잭션 테스트는 롤백). */
  private final List<Long> committedUserIds = new ArrayList<>();

  /** NOT_SUPPORTED(커밋) 테스트에서 true — tearDown 이 시드를 직접 지운다. */
  private boolean committedMode;

  /** 공용 비서를 커밋해 둔 테스트에서 true — tearDown 이 지정을 되돌린다(WP-2213 보안 점검 요청 테스트). */
  private boolean assistantSeeded;

  @BeforeEach
  void setUp() {
    TenantContext.set(T); // FilePathBuilder 가 테넌트 컨텍스트로 사본 경로를 만든다
    // 시드는 트랜잭션 템플릿으로 — 클래스 트랜잭션 안에서는 합류(롤백), NOT_SUPPORTED 테스트(WP-2213)에서는 이 시드만 커밋된다.
    inTx(this::seed);
    willReturn(new AttachmentDownload("%PDF-1.4 test".getBytes(), "spec.pdf", "application/pdf"))
        .given(attachmentService)
        .download(anyLong(), anyLong());
  }

  /** 짧은 트랜잭션에서 실행 — 클래스 트랜잭션이 있으면 합류, 없으면(NOT_SUPPORTED 테스트) 커밋한다. */
  private void inTx(Runnable body) {
    new TransactionTemplate(txManager).executeWithoutResult(s -> body.run());
  }

  /** {@link #inTx(Runnable)} 의 값 돌려주는 판 — 커밋 테스트에서 조회 결과를 트랜잭션 안에서 읽어 돌려준다. */
  private <V> V inTx(Supplier<V> body) {
    return new TransactionTemplate(txManager).execute(s -> body.get());
  }

  /** 두 사용자가 같은 메일(content_attachment 1행 공유)을 받은 상태를 만든다 — setUp 이 inTx 로 부른다. */
  private void seed() {
    userA = TestFixtures.createHuman(dsl);
    userB = TestFixtures.createHuman(dsl);
    committedUserIds.add(userA);
    committedUserIds.add(userB);
    long nano = System.nanoTime();
    accA = account(userA, "a-" + nano);
    accB = account(userB, "b-" + nano);
    fldA = folder(accA);
    long fldB = folder(accB);
    String msgId = "<text-" + nano + "@test.local>";
    contentId =
        dsl.insertInto(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.MESSAGE_ID, msgId)
            .set(EMAIL_CONTENT.THREAD_ID, msgId)
            .set(EMAIL_CONTENT.TENANT_ID, T)
            .returning(EMAIL_CONTENT.ID)
            .fetchOne()
            .getId();
    // 같은 메일을 받은 두 사용자가 content_attachment(manifest) 1행을 공유한다.
    caId =
        contentAttachmentRepo.findOrCreate(contentId, 0, "spec.pdf", "application/pdf", 100L, null);
    attA = attachment(message(accA, fldA, msgId, 100L), caId);
    attB = attachment(message(accB, fldB, msgId, 200L), caId);
  }

  /**
   * NOT_SUPPORTED(커밋) 테스트가 남긴 시드·사본을 지운다(클래스 트랜잭션 테스트는 롤백되므로 하는 일이 없다). 정리는 RLS GUC 가 주입된 {@link
   * #cleanupInTenant} 로 한다 — 트랜잭션 밖 삭제는 RLS 가 행을 가려 지워지지 않을 수 있다(WP-2213 리뷰 후속).
   */
  @AfterEach
  void tearDown() {
    if (assistantSeeded) {
      cleanupInTenant(T, workspaceAssistantRepo::deleteAssistant);
    }
    if (committedMode) {
      List<String> binaries = new ArrayList<>();
      cleanupInTenant(
          T,
          () -> {
            Long linked = extractFileId();
            if (linked != null) committedFileIds.add(linked);
            dsl.deleteFrom(EMAIL_ATTACHMENT).where(EMAIL_ATTACHMENT.ID.in(attA, attB)).execute();
            dsl.deleteFrom(EMAIL_MESSAGE).where(EMAIL_MESSAGE.CONTENT_ID.eq(contentId)).execute();
            dsl.deleteFrom(EMAIL_FOLDER).where(EMAIL_FOLDER.ACCOUNT_ID.in(accA, accB)).execute();
            dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.in(accA, accB)).execute();
            dsl.deleteFrom(CONTENT_ATTACHMENT).where(CONTENT_ATTACHMENT.ID.eq(caId)).execute();
            dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(contentId)).execute();
            if (!committedFileIds.isEmpty()) {
              // 바이너리 경로는 file 행이 있을 때만 알 수 있어 지우기 전에 모아 두고, 삭제가 커밋된 뒤 지운다(롤백·재시도 때 행만 남지 않게).
              binaries.clear();
              for (long fileId : committedFileIds) {
                copyStore.copyStoragePath(fileId).ifPresent(binaries::add);
              }
              dsl.deleteFrom(FILE_EXTRACTION)
                  .where(FILE_EXTRACTION.FILE_ID.in(committedFileIds))
                  .execute();
              dsl.deleteFrom(FILE).where(FILE.ID.in(committedFileIds)).execute();
            }
          });
      // 사본 평문 바이너리(tenant-*/mail-extract/) — 행 삭제가 커밋된 뒤 지운다.
      binaries.forEach(copyStore::deleteBinary);
      // 시드·비서 사용자는 따로 지운다 — 알지 못한 FK 로 실패해도 위 메일·사본 정리는 이미 커밋돼 있다.
      cleanupInTenant(
          T,
          () -> {
            for (long id : committedUserIds) {
              dsl.deleteFrom(AI_AGENT_CREDENTIAL)
                  .where(
                      AI_AGENT_CREDENTIAL.USER_ID.eq(id).or(AI_AGENT_CREDENTIAL.CREATED_BY.eq(id)))
                  .execute();
              dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(id)).execute();
            }
            dsl.deleteFrom(USER).where(USER.ID.in(committedUserIds)).execute();
          });
    }
    TenantContext.clear();
  }

  private long account(long userId, String tag) {
    return dsl.insertInto(EMAIL_ACCOUNT)
        .set(EMAIL_ACCOUNT.USER_ID, userId)
        .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, tag + "@test.local")
        .set(EMAIL_ACCOUNT.IMAP_HOST, "127.0.0.1")
        .set(EMAIL_ACCOUNT.IMAP_PORT, MailTestPorts.IMAP)
        .set(EMAIL_ACCOUNT.IMAP_SECURITY, "NONE")
        .set(EMAIL_ACCOUNT.IMAP_USERNAME, tag + "@test.local")
        .set(EMAIL_ACCOUNT.ENCRYPTED_PASSWORD, "x")
        .set(EMAIL_ACCOUNT.AI_ENABLED, false)
        .set(EMAIL_ACCOUNT.TENANT_ID, T)
        .returning(EMAIL_ACCOUNT.ID)
        .fetchOne()
        .getId();
  }

  private long folder(long accountId) {
    return dsl.insertInto(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
        .set(EMAIL_FOLDER.NAME, "INBOX")
        .set(EMAIL_FOLDER.TENANT_ID, T)
        .returning(EMAIL_FOLDER.ID)
        .fetchOne()
        .getId();
  }

  private long message(long accountId, long folderId, String msgId, long uid) {
    return dsl.insertInto(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
        .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
        .set(EMAIL_MESSAGE.MESSAGE_ID, msgId)
        .set(EMAIL_MESSAGE.THREAD_ID, msgId)
        .set(EMAIL_MESSAGE.IMAP_UID, uid)
        .set(EMAIL_MESSAGE.SEEN, false)
        .set(EMAIL_MESSAGE.HAS_ATTACHMENT, true)
        .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
        .set(EMAIL_MESSAGE.TENANT_ID, T)
        .returning(EMAIL_MESSAGE.ID)
        .fetchOne()
        .getId();
  }

  private long attachment(long messageId, Long contentAttachmentId) {
    return dsl.insertInto(EMAIL_ATTACHMENT)
        .set(EMAIL_ATTACHMENT.MESSAGE_ID, messageId)
        .set(EMAIL_ATTACHMENT.ORDINAL, 0)
        .set(EMAIL_ATTACHMENT.CONTENT_ATTACHMENT_ID, contentAttachmentId)
        .set(EMAIL_ATTACHMENT.TENANT_ID, T)
        .returning(EMAIL_ATTACHMENT.ID)
        .fetchOne()
        .getId();
  }

  private Long extractFileId() {
    return inTx(
        () ->
            dsl.select(CONTENT_ATTACHMENT.EXTRACT_FILE_ID)
                .from(CONTENT_ATTACHMENT)
                .where(CONTENT_ATTACHMENT.ID.eq(caId))
                .fetchOne(CONTENT_ATTACHMENT.EXTRACT_FILE_ID));
  }

  private void markDone(long fileId, String text) {
    dsl.update(FILE_EXTRACTION)
        .set(FILE_EXTRACTION.STATUS, "DONE")
        .set(FILE_EXTRACTION.EXTRACTED_TEXT, text)
        .set(FILE_EXTRACTION.CHAR_COUNT, text.codePointCount(0, text.length()))
        .where(FILE_EXTRACTION.FILE_ID.eq(fileId))
        .execute();
  }

  @Test
  void 첫_요청은_사본을_만들고_PENDING_응답_fileId_는_attachmentId() {
    var s = textService.readText(userA, attA, 0, 100);

    assertThat(s.status()).isEqualTo("PENDING");
    assertThat(s.fileId()).isEqualTo(attA);
    Long fileId = extractFileId();
    assertThat(fileId).isNotNull();
    var file =
        dsl.select(FILE.MIME_TYPE, FILE.EXPIRES_AT, FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(fileId))
            .fetchOne();
    assertThat(file.get(FILE.MIME_TYPE)).isEqualTo("application/pdf");
    // 만료가 달린 사본 — FileCleanupService 가 회수한다. 메일 blob GC 고아 스윕(tenant-*/mail) 밖에 저장한다.
    assertThat(file.get(FILE.EXPIRES_AT)).isAfter(OffsetDateTime.now().plusDays(6));
    assertThat(file.get(FILE.STORAGE_PATH)).startsWith("tenant-1/mail-extract/");
    assertThat(categoryOf(fileId)).isEqualTo("MAIL_EXTRACT");
    verify(attachmentService, times(1)).download(userA, attA);
  }

  // ── WP-2213: 원본 받기를 트랜잭션 밖에서. 클래스 트랜잭션을 끄고(NOT_SUPPORTED) 시드만 커밋해 확인한다. ──

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void readText_첫요청은_원본을_트랜잭션_밖에서_받는다() {
    committedMode = true;
    AtomicBoolean txActive = new AtomicBoolean(true);
    willAnswer(
            inv -> {
              txActive.set(TransactionSynchronizationManager.isActualTransactionActive());
              return new AttachmentDownload(
                  "%PDF-1.4 test".getBytes(), "spec.pdf", "application/pdf");
            })
        .given(attachmentService)
        .download(anyLong(), anyLong());

    var s = textService.readText(userA, attA, 0, 100);

    assertThat(txActive.get()).isFalse();
    assertThat(s.status()).isEqualTo("PENDING");
    assertThat(extractFileId()).isNotNull();
  }

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void readText_원본_받기_실패면_예외이고_사본이_없다() {
    committedMode = true;
    willThrow(new RuntimeException("boom")).given(attachmentService).download(anyLong(), anyLong());

    assertThatThrownBy(() -> textService.readText(userA, attA, 0, 100))
        .isInstanceOf(RuntimeException.class);
    assertThat(extractFileId()).isNull();
  }

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void readText_받는_사이_다른_요청이_만든_사본을_쓴다() {
    committedMode = true;
    long copiesBefore = mailExtractCount();
    textService.readText(userB, attB, 0, 100);
    Long first = extractFileId();
    committedFileIds.add(first);
    inTx(
        () ->
            dsl.update(CONTENT_ATTACHMENT)
                .setNull(CONTENT_ATTACHMENT.EXTRACT_FILE_ID)
                .where(CONTENT_ATTACHMENT.ID.eq(caId))
                .execute());
    willAnswer(
            inv -> {
              // 받는 사이 다른 요청이 사본을 만들어 링크한 상황.
              inTx(
                  () ->
                      dsl.update(CONTENT_ATTACHMENT)
                          .set(CONTENT_ATTACHMENT.EXTRACT_FILE_ID, first)
                          .where(CONTENT_ATTACHMENT.ID.eq(caId))
                          .execute());
              return new AttachmentDownload(
                  "%PDF-1.4 test".getBytes(), "spec.pdf", "application/pdf");
            })
        .given(attachmentService)
        .download(anyLong(), anyLong());

    textService.readText(userA, attA, 0, 100);

    assertThat(extractFileId()).isEqualTo(first);
    assertThat(mailExtractCount()).isEqualTo(copiesBefore + 1);
  }

  /** 받는 사이 원본 content 가 purge 로 지워지면(content_attachment 행 없음) 사본을 만들지 않고 404 다(WP-2213 리뷰 후속). */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void readText_받는_사이_원본_content_가_지워지면_사본_없이_404() {
    committedMode = true;
    long copiesBefore = mailExtractCount();
    willAnswer(
            inv -> {
              // 받는 사이 계정 purge 가 첨부 행과 공유 manifest 를 지운 상황(email_attachment → content_attachment
              // RESTRICT 순서).
              inTx(
                  () -> {
                    dsl.deleteFrom(EMAIL_ATTACHMENT)
                        .where(EMAIL_ATTACHMENT.ID.in(attA, attB))
                        .execute();
                    dsl.deleteFrom(CONTENT_ATTACHMENT)
                        .where(CONTENT_ATTACHMENT.ID.eq(caId))
                        .execute();
                  });
              return new AttachmentDownload(
                  "%PDF-1.4 test".getBytes(), "spec.pdf", "application/pdf");
            })
        .given(attachmentService)
        .download(anyLong(), anyLong());

    assertThatThrownBy(() -> textService.readText(userA, attA, 0, 100))
        .isInstanceOf(EmailAttachmentNotFoundException.class);
    assertThat(mailExtractCount()).isEqualTo(copiesBefore);
  }

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void requestSecurityCheck_원본을_트랜잭션_밖에서_받는다() {
    committedMode = true;
    // AI(공용 비서)가 있는 워크스페이스 — 없으면 원본을 받기 전에 NO_AI 로 끝난다.
    assistantSeeded = true;
    inTx(
        () -> {
          long agentId = TestFixtures.createAgentWithToken(dsl, credentialService, userA);
          committedUserIds.add(agentId);
          workspaceAssistantRepo.upsert(agentId, userA);
        });
    AtomicBoolean txActive = new AtomicBoolean(true);
    willAnswer(
            inv -> {
              txActive.set(TransactionSynchronizationManager.isActualTransactionActive());
              return new AttachmentDownload(
                  "%PDF-1.4 test".getBytes(), "spec.pdf", "application/pdf");
            })
        .given(attachmentService)
        .download(anyLong(), anyLong());

    var view = textService.requestSecurityCheck(userA, attA);

    assertThat(txActive.get()).isFalse();
    assertThat(view.status()).isEqualTo("SKIPPED");
    assertThat(extractFileId()).isNotNull();
  }

  private long mailExtractCount() {
    return inTx(
        () ->
            dsl.selectCount()
                .from(FILE)
                .where(FILE.CATEGORY.eq("MAIL_EXTRACT"))
                .fetchOne(0, long.class));
  }

  @Test
  void 두번째_요청과_같은_메일을_받은_다른_사용자는_fetch_없이_읽는다() {
    textService.readText(userA, attA, 0, 100);
    textService.readText(userA, attA, 0, 100);
    var other = textService.readText(userB, attB, 0, 100);

    assertThat(other.status()).isEqualTo("PENDING");
    assertThat(other.fileId()).isEqualTo(attB);
    verify(attachmentService, times(1)).download(anyLong(), anyLong());
  }

  @Test
  void 추출이_끝나면_구간_읽기() {
    textService.readText(userA, attA, 0, 100);
    markDone(extractFileId(), "가나다라마");

    var s = textService.readText(userA, attA, 1, 2);
    assertThat(s.status()).isEqualTo("READY");
    assertThat(s.fileId()).isEqualTo(attA);
    assertThat(s.text()).isEqualTo("나다");
    assertThat(s.totalChars()).isEqualTo(5);
    assertThat(s.nextOffset()).isEqualTo(3);
  }

  @Test
  void 타인_첨부는_404() {
    assertThatThrownBy(() -> textService.readText(userB, attA, 0, 10))
        .isInstanceOf(EmailAttachmentNotFoundException.class);
    verify(attachmentService, never()).download(anyLong(), anyLong());
  }

  @Test
  void manifest_없는_레거시_첨부는_NONE() {
    long legacy =
        attachment(message(accA, fldA, "<legacy-" + System.nanoTime() + "@t>", 300L), null);
    var s = textService.readText(userA, legacy, 0, 10);
    assertThat(s.status()).isEqualTo("NONE");
    verify(attachmentService, never()).download(anyLong(), anyLong());
  }

  @Test
  void 추출_불가_형식은_fetch_없이_SKIPPED() {
    long imgCa =
        contentAttachmentRepo.findOrCreate(contentId, 1, "photo.png", "image/png", 10L, null);
    long img = attachment(message(accA, fldA, "<img-" + System.nanoTime() + "@t>", 400L), imgCa);

    var s = textService.readText(userA, img, 0, 10);
    assertThat(s.status()).isEqualTo("SKIPPED");
    assertThat(s.reasonCode()).isEqualTo("IMAGE");
    verify(attachmentService, never()).download(anyLong(), anyLong());
  }

  @Test
  void 파라미터가_붙은_대문자_Content_Type_도_정규화() {
    assertThat(MailAttachmentResolver.normalizeMime("a.pdf", "Application/PDF; name=\"a.pdf\""))
        .isEqualTo("application/pdf");
    assertThat(MailAttachmentResolver.normalizeMime("보고서.hwp", "application/octet-stream"))
        .isEqualTo("application/x-hwp");
  }

  @Test
  void 엔드포인트는_ExtractedTextSlice_를_돌려주고_타인은_404() throws Exception {
    String url = "/api/v1/mail/attachments/" + attA + "/text";
    mvc.perform(get(url).header("Authorization", "Bearer " + tokenFor(userA)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.fileId").value(attA))
        .andExpect(jsonPath("$.status").value("PENDING"));
    mvc.perform(get(url).header("Authorization", "Bearer " + tokenFor(userB)))
        .andExpect(status().isNotFound());
  }

  private String categoryOf(long fileId) {
    return dsl.select(FILE.CATEGORY).from(FILE).where(FILE.ID.eq(fileId)).fetchOne(FILE.CATEGORY);
  }

  /** 사본이 지금 만료 처리됐는지(FileCleanupService 회수 대상). */
  private boolean expiredNow(long fileId) {
    OffsetDateTime exp =
        dsl.select(FILE.EXPIRES_AT).from(FILE).where(FILE.ID.eq(fileId)).fetchOne(FILE.EXPIRES_AT);
    return exp != null && !exp.isAfter(OffsetDateTime.now());
  }

  @Test
  void 사본은_만료가_읽기로_연장되지_않는다() {
    textService.readText(userA, attA, 0, 10);
    long fileId = extractFileId();
    OffsetDateTime first =
        dsl.select(FILE.EXPIRES_AT).from(FILE).where(FILE.ID.eq(fileId)).fetchOne(FILE.EXPIRES_AT);
    textService.readText(userA, attA, 0, 10);
    assertThat(
            dsl.select(FILE.EXPIRES_AT)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchOne(FILE.EXPIRES_AT))
        .isEqualTo(first);
  }

  @Test
  void 만료된_사본은_새로_만든다() {
    textService.readText(userA, attA, 0, 10);
    long old = extractFileId();
    dsl.update(FILE)
        .set(FILE.EXPIRES_AT, OffsetDateTime.now().minusMinutes(1))
        .where(FILE.ID.eq(old))
        .execute();
    var s = textService.readText(userA, attA, 0, 10);
    assertThat(s.status()).isEqualTo("PENDING");
    assertThat(extractFileId()).isNotEqualTo(old);
    verify(attachmentService, times(2)).download(userA, attA);
  }

  @Test
  void 사본은_코어_업로더_경로로_내려받을_수_없다() {
    textService.readText(userA, attA, 0, 10);
    long copy = extractFileId();
    assertThatThrownBy(() -> fileUploadService.getFileContent(copy, userA))
        .isInstanceOf(FileNotFoundException.class);
    assertThatThrownBy(() -> fileUploadService.getFileInfo(copy, userA))
        .isInstanceOf(FileNotFoundException.class);
  }

  @Test
  void 사본은_메시징_챗_홈_첨부로_바인딩할_수_없다() {
    textService.readText(userA, attA, 0, 10);
    long copy = extractFileId();
    assertThatThrownBy(() -> messageAttachmentService.bindToMessage(userA, 1L, List.of(copy)))
        .isInstanceOf(InvalidMessageAttachmentException.class);
    assertThatThrownBy(() -> chatAttachmentService.bindToMessage(userA, 1L, List.of(copy)))
        .isInstanceOf(InvalidChatAttachmentException.class);
    assertThatThrownBy(() -> homeAttachmentService.precheck(userA, null, List.of(copy), true))
        .isInstanceOf(HomeAttachmentInvalidException.class);
    // 바인딩 시도가 사본을 영구화하지 않았다
    assertThat(
            dsl.select(FILE.EXPIRES_AT)
                .from(FILE)
                .where(FILE.ID.eq(copy))
                .fetchOne(FILE.EXPIRES_AT))
        .isNotNull();
  }

  @Test
  void 계정_purge_로_원본_content_가_사라지면_사본을_즉시_만료한다() {
    textService.readText(userA, attA, 0, 10);
    long copy = extractFileId();
    // A 만 purge — 같은 메일을 받은 B 가 남아 content 가 살아 있으므로 사본도 유지된다.
    accountPurgeService.purgeAccount(userA, accA);
    assertThat(expiredNow(copy)).isFalse();
    // B 까지 purge — content 가 고아가 되어 삭제되고, 사본은 지금 만료(FileCleanupService 회수)된다.
    accountPurgeService.purgeAccount(userB, accB);
    assertThat(expiredNow(copy)).isTrue();
  }

  @Test
  void content_GC_스윕이_고아_content_를_지우면_사본을_즉시_만료한다() {
    textService.readText(userA, attA, 0, 10);
    long copy = extractFileId();
    dsl.deleteFrom(EMAIL_ATTACHMENT)
        .where(EMAIL_ATTACHMENT.CONTENT_ATTACHMENT_ID.eq(caId))
        .execute();
    dsl.deleteFrom(EMAIL_MESSAGE).where(EMAIL_MESSAGE.CONTENT_ID.eq(contentId)).execute();
    assertThat(contentRepo.deleteAllOrphans(1000)).isGreaterThanOrEqualTo(1);
    assertThat(expiredNow(copy)).isTrue();
  }

  private String tokenFor(long uid) {
    // WP-420: tenant 토큰은 그 테넌트 ACTIVE 멤버일 때만 인증된다 — 실제 워크스페이스 선택과 같은 전제를 맞춘다.
    TestFixtures.ensureActiveMember(dsl, uid, T);
    return jwtTokenProvider.generateAccessToken(uid, "user-" + uid, T);
  }
}
