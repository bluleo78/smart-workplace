package com.workplace.mail.service;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_BLOB;
import static com.workplace.jooq.tables.EmailContent.EMAIL_CONTENT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.withSettings;

import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.MailTestPorts;
import com.workplace.mail.exception.EmailAttachmentNotFoundException;
import com.workplace.mail.repository.ContentAttachmentRepository;
import com.workplace.mail.repository.EmailAttachmentRepository;
import com.workplace.mail.repository.EmailAttachmentRepository.AttachmentDownloadContext;
import com.workplace.mail.repository.MailAttachmentBlobRepository;
import com.workplace.mail.service.MailAttachmentService.AttachmentDownload;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import jakarta.mail.Folder;
import jakarta.mail.Message;
import jakarta.mail.Store;
import jakarta.mail.UIDFolder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.jooq.Record2;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * MailAttachmentService.download 캐시 로직 머지 게이트.
 *
 * <p>provider fetch 횟수에 teeth 를 두어 캐싱이 실제로 동작함을 검증한다. IMAP 경로로 통일하고 {@link ImapConnector} + {@link
 * MailMessageParser} 를 mock 해 fetch 횟수를 카운트한다.
 *
 * <p>max-cache-bytes=1024 로 낮춰 25MB knob 테스트(테스트5)에서 1KB 초과 바이트로 캐시 미저장을 검증한다. 테스트1~4 는 1024 바이트
 * 이하의 고정 페이로드를 사용해 정상 캐싱이 동작하도록 한다.
 */
@TestPropertySource(properties = "workplace.storage.mail.max-cache-bytes=1024")
class MailAttachmentDedupIntegrationTest extends IntegrationTestBase {

  // ─── mock 대상: IMAP 연결 + 파서 ───────────────────────────────────────────
  @MockitoBean ImapConnector imapConnector;
  @MockitoBean MailMessageParser parser;

  // ─── autowired 실 빈 ──────────────────────────────────────────────────────
  @Autowired MailAttachmentService attachmentService;
  @Autowired MailAttachmentTextService textService;
  // WP-2210: touch 직전에 GC 가 blob 행을 지운 경합을 재현하려고 spy 로 둔다(테스트마다 자동 리셋).
  @MockitoSpyBean MailAttachmentBlobRepository blobRepo;
  @Autowired MailAttachmentBlobStore blobStore;
  @Autowired ContentAttachmentRepository contentAttachmentRepo;
  @Autowired EmailAttachmentRepository emailAttachmentRepo;
  @Autowired EncryptionService encryption;
  @Autowired DSLContext dsl;

  // ─── 테스트 픽스처 ─────────────────────────────────────────────────────────
  /** 테스트용 테넌트 ID. seed 행이 모두 이 테넌트에 속한다. */
  private static final long T = 1L;

  /** 고정 페이로드 (<=1024B → 캐시 가능). */
  private static final byte[] SMALL_PAYLOAD = "Hello, dedup attachment!".getBytes();

  /** 25MB knob 테스트용 페이로드: max-cache-bytes(1024) 초과 → 캐시 불가. */
  private static final byte[] LARGE_PAYLOAD = new byte[2048];

  static {
    Arrays.fill(LARGE_PAYLOAD, (byte) 0x42);
  }

  // 두 사용자
  private long userA;
  private long userB;

  // 각 사용자의 계정·폴더·메시지·첨부
  private long accA;
  private long accB;
  private long msgA;
  private long msgB;
  private long attA;
  private long attB;

  // 공유 content_attachment id
  private long sharedCaId;

  // 공유 email_content id (tearDown 에서 정리)
  private long sharedContentId;

  // jakarta.mail mock 객체 (per-test)
  private Store mockStore;
  private Folder mockFolderA; // UIDFolder
  private Folder mockFolderB; // UIDFolder
  private Message mockMessage;

  @BeforeEach
  void setUp() throws Exception {
    // ─── TenantContext 설정 ────────────────────────────────────────────────
    TenantContext.set(T);

    // ─── 사용자 생성 ──────────────────────────────────────────────────────
    userA = TestFixtures.createHuman(baseDsl);
    userB = TestFixtures.createHuman(baseDsl);

    // ─── seed: IMAP 계정 + 폴더 + 공유 메시지 + 공유 content_attachment ──
    // 비-@Transactional 이므로 commit 이 필요 → TransactionTemplate.executeWithoutResult 사용
    // (setRollbackOnly 없음 = 실제 커밋).
    // 패턴: cleanupInTenant 와 동일 — TenantContext + TransactionTemplate.
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              long nano = System.nanoTime();
              String encPw = encryption.encrypt("pw");
              String sharedMsgId = "<dedup-attach-" + nano + "@test.local>";
              String threadId = "<thread-" + nano + "@test.local>";

              // 계정 A (IMAP, tenant=T)
              accA =
                  baseDsl
                      .insertInto(EMAIL_ACCOUNT)
                      .set(EMAIL_ACCOUNT.USER_ID, userA)
                      .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, "acca-" + nano + "@test.local")
                      .set(EMAIL_ACCOUNT.IMAP_HOST, "127.0.0.1")
                      .set(EMAIL_ACCOUNT.IMAP_PORT, MailTestPorts.IMAP)
                      .set(EMAIL_ACCOUNT.IMAP_SECURITY, "NONE")
                      .set(EMAIL_ACCOUNT.IMAP_USERNAME, "acca-" + nano + "@test.local")
                      .set(EMAIL_ACCOUNT.ENCRYPTED_PASSWORD, encPw)
                      .set(EMAIL_ACCOUNT.AI_ENABLED, false)
                      .set(EMAIL_ACCOUNT.TENANT_ID, T)
                      .returning(EMAIL_ACCOUNT.ID)
                      .fetchOne()
                      .getId();

              // 계정 B (IMAP, tenant=T)
              accB =
                  baseDsl
                      .insertInto(EMAIL_ACCOUNT)
                      .set(EMAIL_ACCOUNT.USER_ID, userB)
                      .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, "accb-" + nano + "@test.local")
                      .set(EMAIL_ACCOUNT.IMAP_HOST, "127.0.0.1")
                      .set(EMAIL_ACCOUNT.IMAP_PORT, MailTestPorts.IMAP)
                      .set(EMAIL_ACCOUNT.IMAP_SECURITY, "NONE")
                      .set(EMAIL_ACCOUNT.IMAP_USERNAME, "accb-" + nano + "@test.local")
                      .set(EMAIL_ACCOUNT.ENCRYPTED_PASSWORD, encPw)
                      .set(EMAIL_ACCOUNT.AI_ENABLED, false)
                      .set(EMAIL_ACCOUNT.TENANT_ID, T)
                      .returning(EMAIL_ACCOUNT.ID)
                      .fetchOne()
                      .getId();

              // 폴더 A, B
              long fldA =
                  baseDsl
                      .insertInto(EMAIL_FOLDER)
                      .set(EMAIL_FOLDER.ACCOUNT_ID, accA)
                      .set(EMAIL_FOLDER.NAME, "INBOX")
                      .set(EMAIL_FOLDER.TENANT_ID, T)
                      .returning(EMAIL_FOLDER.ID)
                      .fetchOne()
                      .getId();
              long fldB =
                  baseDsl
                      .insertInto(EMAIL_FOLDER)
                      .set(EMAIL_FOLDER.ACCOUNT_ID, accB)
                      .set(EMAIL_FOLDER.NAME, "INBOX")
                      .set(EMAIL_FOLDER.TENANT_ID, T)
                      .returning(EMAIL_FOLDER.ID)
                      .fetchOne()
                      .getId();

              // 공유 email_content (같은 message_id → 1행)
              long contentId =
                  baseDsl
                      .insertInto(EMAIL_CONTENT)
                      .set(EMAIL_CONTENT.MESSAGE_ID, sharedMsgId)
                      .set(EMAIL_CONTENT.THREAD_ID, threadId)
                      .set(EMAIL_CONTENT.TENANT_ID, T)
                      .returning(com.workplace.jooq.tables.EmailContent.EMAIL_CONTENT.ID)
                      .fetchOne()
                      .getId();
              sharedContentId = contentId;

              // email_message A (imap_uid=100)
              msgA =
                  baseDsl
                      .insertInto(EMAIL_MESSAGE)
                      .set(EMAIL_MESSAGE.ACCOUNT_ID, accA)
                      .set(EMAIL_MESSAGE.FOLDER_ID, fldA)
                      .set(EMAIL_MESSAGE.MESSAGE_ID, sharedMsgId)
                      .set(EMAIL_MESSAGE.THREAD_ID, threadId)
                      .set(EMAIL_MESSAGE.IMAP_UID, 100L)
                      .set(EMAIL_MESSAGE.SEEN, false)
                      .set(EMAIL_MESSAGE.HAS_ATTACHMENT, true)
                      .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
                      .set(EMAIL_MESSAGE.TENANT_ID, T)
                      .returning(EMAIL_MESSAGE.ID)
                      .fetchOne()
                      .getId();

              // email_message B (imap_uid=200)
              msgB =
                  baseDsl
                      .insertInto(EMAIL_MESSAGE)
                      .set(EMAIL_MESSAGE.ACCOUNT_ID, accB)
                      .set(EMAIL_MESSAGE.FOLDER_ID, fldB)
                      .set(EMAIL_MESSAGE.MESSAGE_ID, sharedMsgId)
                      .set(EMAIL_MESSAGE.THREAD_ID, threadId)
                      .set(EMAIL_MESSAGE.IMAP_UID, 200L)
                      .set(EMAIL_MESSAGE.SEEN, false)
                      .set(EMAIL_MESSAGE.HAS_ATTACHMENT, true)
                      .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
                      .set(EMAIL_MESSAGE.TENANT_ID, T)
                      .returning(EMAIL_MESSAGE.ID)
                      .fetchOne()
                      .getId();

              // 공유 content_attachment (ordinal=0)
              sharedCaId =
                  contentAttachmentRepo.findOrCreate(
                      contentId, 0, "file.txt", "text/plain", 24L, null);

              // email_attachment A → sharedCaId
              attA =
                  baseDsl
                      .insertInto(EMAIL_ATTACHMENT)
                      .set(EMAIL_ATTACHMENT.MESSAGE_ID, msgA)
                      .set(EMAIL_ATTACHMENT.ORDINAL, 0)
                      .set(EMAIL_ATTACHMENT.CONTENT_ATTACHMENT_ID, sharedCaId)
                      .set(EMAIL_ATTACHMENT.TENANT_ID, T)
                      .returning(EMAIL_ATTACHMENT.ID)
                      .fetchOne()
                      .getId();

              // email_attachment B → sharedCaId
              attB =
                  baseDsl
                      .insertInto(EMAIL_ATTACHMENT)
                      .set(EMAIL_ATTACHMENT.MESSAGE_ID, msgB)
                      .set(EMAIL_ATTACHMENT.ORDINAL, 0)
                      .set(EMAIL_ATTACHMENT.CONTENT_ATTACHMENT_ID, sharedCaId)
                      .set(EMAIL_ATTACHMENT.TENANT_ID, T)
                      .returning(EMAIL_ATTACHMENT.ID)
                      .fetchOne()
                      .getId();
            });

    // ─── Mock jakarta.mail 스택 ─────────────────────────────────────────────
    mockStore = mock(Store.class);
    mockMessage = mock(Message.class);

    // Folder 는 UIDFolder 인터페이스를 추가로 구현해야 `((UIDFolder) folder)` 캐스트를 통과한다.
    mockFolderA = mock(Folder.class, withSettings().extraInterfaces(UIDFolder.class));
    mockFolderB = mock(Folder.class, withSettings().extraInterfaces(UIDFolder.class));

    // imapConnector.connect 는 항상 mockStore 반환
    given(imapConnector.connect(any(), anyString())).willReturn(mockStore);

    // store.getFolder → 각 폴더 mock (폴더 이름 무관하게 같은 mock 반환)
    given(mockStore.getFolder(anyString()))
        .willReturn(mockFolderA) // 첫 번째 호출 = A
        .willReturn(mockFolderB) // 두 번째 호출 = B
        .willReturn(mockFolderA) // 이후 반복
        .willReturn(mockFolderB);

    // UIDFolder.getMessageByUID → mockMessage
    given(((UIDFolder) mockFolderA).getMessageByUID(anyLong())).willReturn(mockMessage);
    given(((UIDFolder) mockFolderB).getMessageByUID(anyLong())).willReturn(mockMessage);

    // folder.isOpen → false (closeQuietly 에서 close 생략)
    given(mockFolderA.isOpen()).willReturn(false);
    given(mockFolderB.isOpen()).willReturn(false);

    // 기본 parser stub: SMALL_PAYLOAD 반환
    given(parser.extractAttachmentBytes(any(), anyInt())).willReturn(SMALL_PAYLOAD);
  }

  @AfterEach
  void tearDown() {
    // ─── FK 역순 정리: email_attachment → email_message → email_folder
    //     → email_account → content_attachment → email_content
    //     → mail_attachment_blob (tenant_id GUC 필요 — cleanupInTenant 사용)
    cleanupInTenant(
        T,
        () -> {
          baseDsl.deleteFrom(EMAIL_ATTACHMENT).where(EMAIL_ATTACHMENT.ID.in(attA, attB)).execute();
          baseDsl.deleteFrom(EMAIL_MESSAGE).where(EMAIL_MESSAGE.ID.in(msgA, msgB)).execute();
          baseDsl.deleteFrom(EMAIL_FOLDER).where(EMAIL_FOLDER.ACCOUNT_ID.in(accA, accB)).execute();
          baseDsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.in(accA, accB)).execute();
          baseDsl
              .deleteFrom(CONTENT_ATTACHMENT)
              .where(CONTENT_ATTACHMENT.ID.eq(sharedCaId))
              .execute();
          // email_content: content_attachment FK 삭제 후 제거 가능
          baseDsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(sharedContentId)).execute();
          // mail_attachment_blob: content_hash 기반 정리
          baseDsl.deleteFrom(MAIL_ATTACHMENT_BLOB).execute(); // 테스트 격리 — 테넌트 전체 삭제(GUC 스코프)
        });

    TenantContext.clear();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 테스트 1: dedup N→1 — 두 수신자(A, B)가 같은 첨부를 요청해도 provider fetch 1회
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * 같은 메일을 받은 두 사용자 A·B 가 첨부를 다운로드할 때, provider fetch 는 첫 번째 다운로드(A)에서만 1회 발생하고 B 는 캐시에서 서빙된다.
   *
   * <p>teeth: {@code verify(parser, times(1)).extractAttachmentBytes(any(), anyInt())}.
   */
  @Test
  void dedup_N_to_1_provider_fetch_1회만() throws Exception {
    // A 다운로드 → provider fetch 1회, blob 생성
    AttachmentDownload a = attachmentService.download(userA, attA);
    // B 다운로드 → fetch 추가 없이 캐시 서빙
    AttachmentDownload b = attachmentService.download(userB, attB);

    assertThat(b.content()).isEqualTo(a.content());
    // teeth: provider fetch 는 딱 1회
    verify(parser, times(1)).extractAttachmentBytes(any(), anyInt());

    // blob 행 수 확인 — 같은 hash → 1행
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              long blobCount =
                  baseDsl.selectCount().from(MAIL_ATTACHMENT_BLOB).fetchOneInto(long.class);
              assertThat(blobCount).as("content_hash 공유 → blob 1행").isEqualTo(1L);
              status.setRollbackOnly();
            });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 테스트 2: cache-twice — A 가 두 번 다운로드해도 fetch 총 1회
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * 같은 사용자 A 가 동일 첨부를 두 번 다운로드할 때, 두 번째 요청은 캐시에서 즉시 서빙되어 provider fetch 는 총 1회에 그친다.
   *
   * <p>teeth: {@code verify(parser, times(1)).extractAttachmentBytes(any(), anyInt())}.
   */
  @Test
  void cache_twice_두번째_다운로드는_fetch_없음() throws Exception {
    attachmentService.download(userA, attA); // 1회 fetch + blob 저장
    attachmentService.download(userA, attA); // 캐시 hit → fetch 없음

    // teeth: 두 번 다운로드해도 provider fetch 는 1회
    verify(parser, times(1)).extractAttachmentBytes(any(), anyInt());
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 테스트 3: 비소유자 거부 — B 가 A 의 attachmentId 로 download 시 404
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * userB 가 userA 의 email_attachment(attA)를 요청하면 소유 검증(RLS + userId 필터)에 의해 {@link
   * EmailAttachmentNotFoundException} 이 던져져야 한다.
   */
  @Test
  void 비소유자는_타인_attachmentId_다운로드_불가() throws Exception {
    assertThatThrownBy(() -> attachmentService.download(userB, attA))
        .isInstanceOf(EmailAttachmentNotFoundException.class);

    // fetch 가 시도되지 않았음을 확인 — 소유 검증 먼저 통과 실패
    verify(parser, times(0)).extractAttachmentBytes(any(), anyInt());
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 테스트 4: TTL evict 후 요청자 좌표로 재fetch
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * A 가 첨부를 다운로드해 blob 이 생성된 후, blob 행과 파일만 삭제해 evict 를 시뮬레이션한다. content_hash 는 유지한다.
   *
   * <p>이후 B 가 다운로드하면: hash 존재 → cache 블록 진입 → findByHash empty(blob 없음) → provider 재fetch(evict
   * 분기). B 의 IMAP 좌표로 재fetch 가 발생해 총 2회 fetch 가 검증된다.
   *
   * <p>teeth: {@code verify(parser, times(2)).extractAttachmentBytes(any(), anyInt())}.
   */
  @Test
  void TTL_evict후_요청자좌표로_재fetch() throws Exception {
    // 1차 다운로드: A → fetch 1회, blob 저장
    attachmentService.download(userA, attA);

    // evict 시뮬레이션: blob 행 + 파일 삭제
    cleanupInTenant(
        T,
        () -> {
          // 현재 blob 조회 후 파일 삭제
          baseDsl
              .select(MAIL_ATTACHMENT_BLOB.FILE_REF)
              .from(MAIL_ATTACHMENT_BLOB)
              .fetch()
              .forEach(
                  r -> {
                    try {
                      // 스토어에서 파일 삭제 (best-effort)
                      var blobStore =
                          getField(attachmentService, "blobStore", MailAttachmentBlobStore.class);
                      blobStore.delete(r.get(MAIL_ATTACHMENT_BLOB.FILE_REF));
                    } catch (Exception ignored) {
                      // 파일이 없어도 행 삭제는 계속
                    }
                  });
          // blob 행만 삭제 — content_hash 는 유지해야 진짜 evict 분기를 통과함.
          // (hash 있음 → cache 블록 진입 → findByHash empty → provider 재fetch)
          baseDsl.deleteFrom(MAIL_ATTACHMENT_BLOB).execute();
        });

    // 2차 다운로드: B → miss → B 좌표로 재fetch
    // store.getFolder 는 셋업에서 A-B-A-B 순서로 설정됨 → 두 번째 imapConnector.connect 는 B 계정으로
    AttachmentDownload again = attachmentService.download(userB, attB);
    assertThat(again.content()).isNotEmpty();

    // teeth: 총 2회 fetch(첫 A + evict 후 B)
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 테스트 5: 25MB knob — 페이로드 > max-cache-bytes 이면 blob 미생성, 매번 fetch
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * max-cache-bytes=1024(테스트 속성) 조건에서 2048B 페이로드를 반환하도록 stub 을 덮어쓴다. 첫 다운로드 후 blob 행이 없어야 하고, 두 번째
   * 다운로드도 provider 를 재호출해 총 2회 fetch 가 발생해야 한다.
   *
   * <p>teeth: {@code verify(parser, times(2)).extractAttachmentBytes(any(), anyInt())}, blob 0행.
   */
  @Test
  void 크기_초과_첨부는_캐시_안함() throws Exception {
    // LARGE_PAYLOAD(2048B > max-cache-bytes 1024)를 반환하도록 stub 재설정
    Mockito.reset(parser);
    given(parser.extractAttachmentBytes(any(), anyInt())).willReturn(LARGE_PAYLOAD);

    // 1차 다운로드 — 크기 초과 → blob 미저장
    AttachmentDownload first = attachmentService.download(userA, attA);
    assertThat(first.content()).hasSize(2048);

    // blob 행 없음 검증
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              long blobCount =
                  baseDsl.selectCount().from(MAIL_ATTACHMENT_BLOB).fetchOneInto(long.class);
              assertThat(blobCount).as("크기 초과 → blob 미저장 → 0행").isEqualTo(0L);
              status.setRollbackOnly();
            });

    // 2차 다운로드 — 캐시 없으므로 또 fetch
    attachmentService.download(userA, attA);

    // teeth: 캐시가 없으므로 두 번 모두 fetch
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());
  }

  // ─────────────────────────────────────────────────────────────────────────
  // WP-2210: 캐시 blob 이 사라진 경합 — 원본에서 다시 받는다
  // ─────────────────────────────────────────────────────────────────────────

  /** 캐시된 blob 의 (file_ref, content_hash) 를 읽는다. */
  private Record2<String, String> cachedBlob() {
    var holder = new AtomicReference<Record2<String, String>>();
    cleanupInTenant(
        T,
        () ->
            holder.set(
                baseDsl
                    .select(MAIL_ATTACHMENT_BLOB.FILE_REF, MAIL_ATTACHMENT_BLOB.CONTENT_HASH)
                    .from(MAIL_ATTACHMENT_BLOB)
                    .fetchOne()));
    return holder.get();
  }

  /** blob 행은 있는데 파일이 GC 로 지워졌으면(행 조회 후 파일 삭제 경합) 원본에서 다시 받아 성공한다. */
  @Test
  void download_cachedFileMissing_refetchesFromProvider() throws Exception {
    attachmentService.download(userA, attA);
    Files.delete(blobStore.resolve(cachedBlob().value1()));

    AttachmentDownload again = attachmentService.download(userA, attA);

    assertThat(again.content()).isEqualTo(SMALL_PAYLOAD);
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());

    // 남은 행이 새 파일로 바뀌어 세 번째는 캐시에서 서빙 — 원본을 더 부르지 않는다
    attachmentService.download(userA, attA);
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());
    assertThat(Files.exists(blobStore.resolve(cachedBlob().value1()))).isTrue();
  }

  /** findByHash 뒤 touch 전에 GC 가 행을 지우면(touch=false) 재fetch 하고 다시 캐시에 등록한다. */
  @Test
  void download_rowDeletedBeforeTouch_refetchesAndRecaches() throws Exception {
    attachmentService.download(userA, attA);
    String hash = cachedBlob().value2();
    // touch 가 불리면 먼저 그 해시의 행을 지운 뒤(같은 트랜잭션) 실제 메서드를 부른다 → false
    deleteRowOnTouch(hash);

    AttachmentDownload second = attachmentService.download(userA, attA);
    assertThat(second.content()).isEqualTo(SMALL_PAYLOAD);
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());

    // 세 번째는 새로 등록된 blob 에서 서빙 — provider 를 더 부르지 않는다
    Mockito.reset(blobRepo);
    attachmentService.download(userA, attA);
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());
    assertThat(cachedBlob()).isNotNull();
  }

  /** 파일이 있으나 손상(복호화 실패)이면 재fetch 하지 않고 예외가 그대로 올라간다. */
  @Test
  void download_cachedFileCorrupted_propagates() throws Exception {
    attachmentService.download(userA, attA);
    Files.write(
        blobStore.resolve(cachedBlob().value1()),
        "not-a-valid-ciphertext-bytes-xxxxxxxxxxxxxxxx".getBytes());

    assertThatThrownBy(() -> attachmentService.download(userA, attA))
        .isInstanceOf(RuntimeException.class);
    verify(parser, times(1)).extractAttachmentBytes(any(), anyInt());
  }

  /** 미리보기 받기에 넘길 컨텍스트를 테넌트 트랜잭션 안에서 읽는다(호출 자체는 트랜잭션 밖). */
  private AttachmentDownloadContext previewCtx() {
    var holder = new AtomicReference<AttachmentDownloadContext>();
    cleanupInTenant(
        T, () -> holder.set(emailAttachmentRepo.findContextForDownload(userA, attA).orElseThrow()));
    return holder.get();
  }

  /** 미리보기 경로: 행은 있는데 파일이 사라졌으면 원본에서 다시 받아 성공한다(WP-2210). */
  @Test
  void downloadForPreview_cachedFileMissing_refetchesFromProvider() throws Exception {
    attachmentService.download(userA, attA);
    var blob = cachedBlob();
    Files.delete(blobStore.resolve(blob.value1()));

    AttachmentDownload again = attachmentService.downloadForPreview(userA, previewCtx());

    assertThat(again.content()).isEqualTo(SMALL_PAYLOAD);
    assertThat(again.contentHash()).isEqualTo(blob.value2());
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());

    // 남은 행이 새 파일로 바뀌어 다음 미리보기 받기는 캐시에서 읽는다
    attachmentService.downloadForPreview(userA, previewCtx());
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());
  }

  /** 미리보기 경로: touch 가 false 면 재fetch 하고, 캐시에서 읽지 않으므로 beforeCachedLoad 는 불리지 않는다(WP-2210). */
  @Test
  void downloadForPreview_rowDeletedBeforeTouch_refetches() throws Exception {
    attachmentService.download(userA, attA);
    String hash = cachedBlob().value2();
    deleteRowOnTouch(hash);
    var called = new AtomicBoolean(false);

    AttachmentDownload second =
        attachmentService.downloadForPreview(userA, previewCtx(), size -> called.set(true));

    assertThat(second.content()).isEqualTo(SMALL_PAYLOAD);
    assertThat(called).as("캐시에서 읽지 않았으니 크기 확인 콜백은 불리지 않는다").isFalse();
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());
    assertThat(cachedBlob()).as("재fetch 뒤 blob 행이 다시 등록된다").isNotNull();
  }

  /** 미리보기 경로: 파일이 없고 원본 재받기가 실패해도 죽은 행 삭제는 이미 커밋돼 있어야 한다(WP-2210). */
  @Test
  void downloadForPreview_refetchFails_deadRowStillDeleted() throws Exception {
    attachmentService.download(userA, attA);
    Files.delete(blobStore.resolve(cachedBlob().value1()));
    var ctx = previewCtx();
    given(parser.extractAttachmentBytes(any(), anyInt())).willThrow(new RuntimeException("boom"));

    assertThatThrownBy(() -> attachmentService.downloadForPreview(userA, ctx))
        .isInstanceOf(RuntimeException.class);

    assertThat(cachedBlob()).as("재받기 실패여도 죽은 행은 지워져 있다").isNull();
  }

  /** 다운로드 경로: 파일이 없고 원본 재받기가 실패해도 죽은 행 삭제는 이미 커밋돼 있어야 한다(WP-2210). */
  @Test
  void download_refetchFails_deadRowStillDeleted() throws Exception {
    attachmentService.download(userA, attA);
    Files.delete(blobStore.resolve(cachedBlob().value1()));
    given(parser.extractAttachmentBytes(any(), anyInt())).willThrow(new RuntimeException("boom"));

    assertThatThrownBy(() -> attachmentService.download(userA, attA))
        .isInstanceOf(RuntimeException.class);

    assertThat(cachedBlob()).as("재받기 실패여도 죽은 행은 지워져 있다").isNull();
  }

  /**
   * 텍스트 보기 경로(WP-2213): 원본 받기를 트랜잭션 밖으로 빼서, 파일이 없고 원본 재받기가 실패해도 죽은 행 삭제가 커밋돼 있어야 한다. 대상
   * 첨부(file.txt, text/plain)는 추출 가능 형식이라 readText 가 사본이 없으면 원본을 받는다.
   */
  @Test
  void readText_refetchFails_deadRowStillDeleted() throws Exception {
    attachmentService.download(userA, attA);
    java.nio.file.Files.delete(blobStore.resolve(cachedBlob().value1()));
    given(parser.extractAttachmentBytes(any(), anyInt())).willThrow(new RuntimeException("boom"));

    assertThatThrownBy(() -> textService.readText(userA, attA, 0, 10))
        .isInstanceOf(RuntimeException.class);

    assertThat(cachedBlob()).as("텍스트 보기의 재받기가 실패해도 죽은 행은 지워져 있다").isNull();
  }

  /** 다운로드 경로: provider 에서 원본을 받는 동안 트랜잭션을 잡지 않는다(WP-2210, WP-432). */
  @Test
  void download_fetchesProviderOutsideTransaction() throws Exception {
    AtomicBoolean txActive = new AtomicBoolean(true);
    given(parser.extractAttachmentBytes(any(), anyInt()))
        .willAnswer(
            inv -> {
              txActive.set(
                  org.springframework.transaction.support.TransactionSynchronizationManager
                      .isActualTransactionActive());
              return SMALL_PAYLOAD;
            });

    attachmentService.download(userA, attA);

    assertThat(txActive.get()).as("원본 받는 동안 트랜잭션 없음").isFalse();
  }

  /**
   * 미리보기 경로: 죽은 행 삭제는 접속 정보 읽기(providerLogin)와 다른 트랜잭션으로 커밋돼야 한다(WP-2210). 접속 정보 읽기가 404 로 롤백돼도 삭제가
   * 남는지 본다 — 같은 트랜잭션이면 삭제도 함께 롤백돼 blob 행이 남는다.
   */
  @Test
  void downloadForPreview_providerLoginFails_deadRowStillDeleted() throws Exception {
    attachmentService.download(userA, attA);
    Files.delete(blobStore.resolve(cachedBlob().value1()));
    var real = previewCtx();
    // 존재하지 않는 계정 좌표 — providerLogin 이 EmailAttachmentNotFoundException 을 던진다
    var ctx =
        new AttachmentDownloadContext(
            real.attachmentId(),
            real.contentAttachmentId(),
            real.contentHash(),
            real.filename(),
            real.contentType(),
            real.ordinal(),
            -1L,
            real.imapUid(),
            real.folderName(),
            real.provider(),
            real.providerMessageId(),
            real.providerAttachmentId());

    assertThatThrownBy(() -> attachmentService.downloadForPreview(userA, ctx))
        .isInstanceOf(EmailAttachmentNotFoundException.class);

    assertThat(cachedBlob()).as("접속 정보 읽기가 404 여도 죽은 행 삭제는 커밋돼 있다").isNull();
  }

  /**
   * 다시 받은 원본의 해시가 기록된(불변) content_hash 와 다르면 캐시하지 않는다(WP-2214) — content_hash 는 바뀌지 않으므로 새 해시의 blob
   * 은 아무도 참조하지 못해 받을 때마다 고아 행·파일이 쌓인다. 두 번 받아도 행·파일 수가 그대로여야 한다.
   */
  @Test
  void 원본_해시가_기록과_다르면_캐시하지_않고_반복_다운로드도_고아를_남기지_않는다() throws Exception {
    String recorded = MailAttachmentService.sha256Hex("다른 바이트".getBytes());
    String fetched = MailAttachmentService.sha256Hex(SMALL_PAYLOAD);
    // 기록된 해시를 provider 바이트와 다른 값으로 두고 그 해시의 blob 행은 없게 한다(캐시 miss)
    cleanupInTenant(
        T,
        () ->
            baseDsl
                .update(CONTENT_ATTACHMENT)
                .set(CONTENT_ATTACHMENT.CONTENT_HASH, recorded)
                .where(CONTENT_ATTACHMENT.ID.eq(sharedCaId))
                .execute());
    long filesBefore = blobFileCount(fetched);

    AttachmentDownload first = attachmentService.downloadForPreview(userA, previewCtx());
    AttachmentDownload second = attachmentService.download(userA, attA);

    assertThat(first.content()).isEqualTo(SMALL_PAYLOAD);
    assertThat(first.contentHash()).isEqualTo(fetched);
    assertThat(second.content()).isEqualTo(SMALL_PAYLOAD);
    verify(parser, times(2)).extractAttachmentBytes(any(), anyInt());
    // 테넌트 전체 행 수가 아니라 받은 해시의 행만 본다 — 다른 테스트·스윕이 같은 테넌트에 쓰는 행에 흔들리지 않게
    assertThat(blobRowCount(fetched)).as("받은 해시로 고아 blob 행을 만들지 않는다").isZero();
    assertThat(blobFileCount(fetched)).as("고아 blob 파일을 만들지 않는다").isEqualTo(filesBefore);
    assertThat(recordedContentHash()).as("content_hash 는 불변").isEqualTo(recorded);
  }

  /**
   * 첫 기록에 진 쪽(WP-2222) — 컨텍스트를 읽은 뒤 다른 요청이 다른 해시를 먼저 기록하면, 받은 해시의 blob 행·파일은 아무 첨부도 참조하지 못하는 고아다.
   * 등록을 되돌리고 파일도 지워야 한다.
   */
  @Test
  void 첫_기록에_진_쪽은_받은_해시의_blob_행과_파일을_남기지_않는다() throws Exception {
    AttachmentDownloadContext ctx = previewCtx();
    assertThat(ctx.contentHash()).isNull();
    String fetched = MailAttachmentService.sha256Hex(SMALL_PAYLOAD);
    otherRequestRecordedFirst();
    long filesBefore = blobFileCount(fetched);

    AttachmentDownload d = attachmentService.downloadForPreview(userA, ctx);

    assertThat(d.content()).isEqualTo(SMALL_PAYLOAD);
    assertThat(d.contentHash()).isEqualTo(fetched);
    assertThat(blobRowCount(fetched)).as("진 쪽 해시의 고아 blob 행을 남기지 않는다").isZero();
    assertThat(blobFileCount(fetched)).as("진 쪽 파일을 지운다").isEqualTo(filesBefore);
    assertThat(recordedContentHash()).isEqualTo(LOST_RACE_WINNER);
  }

  /** 첫 기록에 져도 같은 해시를 다른 첨부가 이미 쓰는 기존 blob 행은 남긴다(WP-2222) — 지우는 건 내가 만든 행·파일뿐. */
  @Test
  void 첫_기록에_져도_같은_해시를_다른_첨부가_쓰는_기존_blob_은_남긴다() throws Exception {
    AttachmentDownloadContext ctx = previewCtx();
    String fetched = MailAttachmentService.sha256Hex(SMALL_PAYLOAD);
    String existingRef = "tenant-" + T + "/mail/" + fetched.substring(0, 2) + "/existing.enc";
    otherRequestRecordedFirst();
    cleanupInTenant(
        T,
        () ->
            baseDsl
                .insertInto(MAIL_ATTACHMENT_BLOB)
                .set(MAIL_ATTACHMENT_BLOB.CONTENT_HASH, fetched)
                .set(MAIL_ATTACHMENT_BLOB.FILE_REF, existingRef)
                .set(MAIL_ATTACHMENT_BLOB.SIZE_BYTES, (long) SMALL_PAYLOAD.length)
                .execute());
    long filesBefore = blobFileCount(fetched);

    attachmentService.downloadForPreview(userA, ctx);

    var ref = new AtomicReference<String>();
    cleanupInTenant(
        T,
        () ->
            ref.set(
                baseDsl
                    .select(MAIL_ATTACHMENT_BLOB.FILE_REF)
                    .from(MAIL_ATTACHMENT_BLOB)
                    .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(fetched))
                    .fetchOne(MAIL_ATTACHMENT_BLOB.FILE_REF)));
    assertThat(blobRowCount(fetched)).isEqualTo(1);
    assertThat(ref.get()).isEqualTo(existingRef);
    assertThat(blobFileCount(fetched)).as("내 파일은 지워진다").isEqualTo(filesBefore);
    // 기존 행은 tearDown 이 테넌트 전체 blob 행을 지울 때 함께 지워진다
  }

  /** 동시 첫 열람에서 이 요청보다 먼저 기록된 다른 해시(WP-2222). */
  private static final String LOST_RACE_WINNER =
      MailAttachmentService.sha256Hex("먼저 기록된 다른 바이트".getBytes());

  /** 컨텍스트를 읽은 뒤 다른 요청이 다른 해시를 먼저 기록한 상황을 만든다(WP-2222 — 동시 첫 열람에서 짐). */
  private void otherRequestRecordedFirst() {
    cleanupInTenant(
        T,
        () ->
            baseDsl
                .update(CONTENT_ATTACHMENT)
                .set(CONTENT_ATTACHMENT.CONTENT_HASH, LOST_RACE_WINNER)
                .where(CONTENT_ATTACHMENT.ID.eq(sharedCaId))
                .execute());
  }

  /** 테넌트에서 이 해시의 mail_attachment_blob 행 수. */
  private long blobRowCount(String contentHash) {
    var holder = new AtomicReference<Long>();
    cleanupInTenant(
        T,
        () ->
            holder.set(
                (long)
                    baseDsl.fetchCount(
                        MAIL_ATTACHMENT_BLOB, MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(contentHash))));
    return holder.get();
  }

  /**
   * 이 해시의 blob 파일이 놓이는 폴더({@code tenant-T/mail/<해시 앞2>})의 파일 수(폴더가 없으면 0).
   *
   * <p>테넌트 전체가 아니라 해시 경로로 좁힌다 — 같은 테넌트에 쓰는 다른 테스트·스윕의 파일 수에 흔들리지 않게(WP-2214 리뷰 후속).
   */
  private long blobFileCount(String contentHash) throws Exception {
    Path dir = blobStore.baseDir().resolve("tenant-" + T + "/mail/" + contentHash.substring(0, 2));
    if (!Files.exists(dir)) {
      return 0;
    }
    try (var files = Files.walk(dir)) {
      return files.filter(Files::isRegularFile).count();
    }
  }

  /** 공유 content_attachment 에 기록된 content_hash. */
  private String recordedContentHash() {
    var holder = new AtomicReference<String>();
    cleanupInTenant(
        T,
        () ->
            holder.set(
                baseDsl
                    .select(CONTENT_ATTACHMENT.CONTENT_HASH)
                    .from(CONTENT_ATTACHMENT)
                    .where(CONTENT_ATTACHMENT.ID.eq(sharedCaId))
                    .fetchOne(CONTENT_ATTACHMENT.CONTENT_HASH)));
    return holder.get();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 헬퍼
  // ─────────────────────────────────────────────────────────────────────────

  /** touch 가 불리면 먼저 그 해시의 blob 행을 지운 뒤 실제 메서드를 부르게 한다 — GC 가 먼저 커밋한 경합(WP-2210) 재현. */
  private void deleteRowOnTouch(String hash) {
    doAnswer(
            inv -> {
              dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
                  .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(hash))
                  .execute();
              return inv.callRealMethod();
            })
        .when(blobRepo)
        .touch(anyString());
  }

  /** 리플렉션으로 private final 필드를 꺼낸다. TTL evict 시뮬레이션에서 blobStore.delete 를 호출하기 위해 사용한다. */
  @SuppressWarnings("unchecked")
  private static <T> T getField(Object target, String fieldName, Class<T> type) {
    try {
      var field = target.getClass().getDeclaredField(fieldName);
      field.setAccessible(true);
      return type.cast(field.get(target));
    } catch (Exception e) {
      throw new RuntimeException("리플렉션 필드 접근 실패: " + fieldName, e);
    }
  }
}
