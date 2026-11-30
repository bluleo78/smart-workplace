package com.workplace.mail;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.mail.dto.ParsedAttachment;
import com.workplace.mail.repository.ContentAttachmentRepository;
import com.workplace.mail.repository.EmailAttachmentRepository;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.service.MailExtractCopyStore;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 메일 content GC 와 첨부 텍스트 추출 사본 생성(MailAttachmentTextService.ensureCopyWith)의 동시성 검증(WP-2220).
 *
 * <p>클래스에 @Transactional 이 없다(커밋 모드) — 두 스레드가 각자 트랜잭션을 커밋·대기해야 잠금 직렬화를 볼 수 있다.
 */
class MailContentGcExtractCopyRaceTest extends IntegrationTestBase {

  private static final long T = 1L;

  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired ContentAttachmentRepository caRepo;
  @Autowired MailExtractCopyStore copyStore;
  @Autowired EmailAttachmentRepository attachmentRepo;

  private long userId;
  private long contentId;
  private long caId;
  private long accountId;
  private long folderId;
  private final List<Long> fileIds = new ArrayList<>();
  private final List<String> binaries = new ArrayList<>();
  private ExecutorService pool;

  @BeforeEach
  void setUp() {
    pool = Executors.newFixedThreadPool(2);
    // 어떤 email_message 도 참조하지 않는 content(= envelope 를 지운 고아)와 첨부 manifest 1행.
    callInTenant(
        T,
        () -> {
          userId = TestFixtures.createHuman(dsl);
          String msgId = "<gc-race-" + System.nanoTime() + "@test.local>";
          contentId =
              dsl.insertInto(EMAIL_CONTENT)
                  .set(EMAIL_CONTENT.MESSAGE_ID, msgId)
                  .set(EMAIL_CONTENT.THREAD_ID, msgId)
                  .set(EMAIL_CONTENT.TENANT_ID, T)
                  .returning(EMAIL_CONTENT.ID)
                  .fetchOne()
                  .getId();
          caId = caRepo.findOrCreate(contentId, 0, "spec.pdf", "application/pdf", 100L, null);
          // 동기화 흉내용 계정·폴더(email_message 삽입에 필요)
          accountId =
              dsl.insertInto(EMAIL_ACCOUNT)
                  .set(EMAIL_ACCOUNT.USER_ID, userId)
                  .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, "gc-race-" + System.nanoTime() + "@test.local")
                  .set(EMAIL_ACCOUNT.TENANT_ID, T)
                  .set(EMAIL_ACCOUNT.AI_ENABLED, false)
                  .returning(EMAIL_ACCOUNT.ID)
                  .fetchOne()
                  .getId();
          folderId =
              dsl.insertInto(EMAIL_FOLDER)
                  .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
                  .set(EMAIL_FOLDER.NAME, "INBOX")
                  .set(EMAIL_FOLDER.TENANT_ID, T)
                  .returning(EMAIL_FOLDER.ID)
                  .fetchOne()
                  .getId();
          return null;
        });
  }

  @AfterEach
  void tearDown() {
    pool.shutdownNow();
    cleanupInTenant(
        T,
        () -> {
          // FK 순서: email_attachment → email_message → content_attachment → email_content → 폴더·계정
          dsl.deleteFrom(EMAIL_ATTACHMENT)
              .where(
                  EMAIL_ATTACHMENT.MESSAGE_ID.in(
                      dsl.select(EMAIL_MESSAGE.ID)
                          .from(EMAIL_MESSAGE)
                          .where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId))))
              .execute();
          dsl.deleteFrom(EMAIL_MESSAGE).where(EMAIL_MESSAGE.ACCOUNT_ID.eq(accountId)).execute();
          dsl.deleteFrom(CONTENT_ATTACHMENT).where(CONTENT_ATTACHMENT.ID.eq(caId)).execute();
          dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(contentId)).execute();
          dsl.deleteFrom(EMAIL_FOLDER).where(EMAIL_FOLDER.ID.eq(folderId)).execute();
          dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(accountId)).execute();
          if (!fileIds.isEmpty()) {
            dsl.deleteFrom(FILE).where(FILE.ID.in(fileIds)).execute();
          }
          dsl.deleteFrom(com.workplace.jooq.Tables.USER)
              .where(com.workplace.jooq.Tables.USER.ID.eq(userId))
              .execute();
        });
    binaries.forEach(copyStore::deleteBinary);
  }

  /**
   * ③(ensureCopyWith) 흉내 — 사본 file 을 만들어 링크하고, 커밋 전에 신호한 뒤 release 를 기다린다.
   *
   * <p>잠금 순서(advisory → 키 공유 읽기 → 저장·링크)는 MailAttachmentTextService.ensureCopyWith 와 같게 유지해야 한다 —
   * 그쪽 순서를 바꾸면 이 흉내도 함께 바꾼다.
   */
  private void linkCopyThenWait(CountDownLatch linked, CountDownLatch release) {
    callInTenant(
        T,
        () -> {
          caRepo.lockForExtract(caId);
          Optional<ContentAttachmentRepository.ExtractTarget> target =
              caRepo.findExtractTargetForKeyShare(caId);
          assertThat(target).isPresent();
          long fileId =
              copyStore.store("%PDF-1.4 t".getBytes(), "spec.pdf", "application/pdf", userId);
          fileIds.add(fileId);
          copyStore.copyStoragePath(fileId).ifPresent(binaries::add);
          caRepo.linkExtractFile(caId, fileId);
          linked.countDown();
          await(release);
          return null;
        });
  }

  private static void await(CountDownLatch latch) {
    try {
      if (!latch.await(15, TimeUnit.SECONDS)) throw new IllegalStateException("latch timeout");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }

  /** 상대 트랜잭션의 잠금에 막혀 {@code f} 가 500ms 안에 끝나지 않는지 확인한다(끝나면 {@code message} 로 실패). */
  private static void assertBlocked(Future<?> f, String message) throws Exception {
    try {
      f.get(500, TimeUnit.MILLISECONDS);
      throw new AssertionError(message);
    } catch (TimeoutException expected) {
      // 정상 — 막힘
    }
  }

  @Test
  void gc_가_사본_링크_트랜잭션을_기다린_뒤_그_사본도_만료한다() throws Exception {
    CountDownLatch linked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    Future<?> a = pool.submit(() -> linkCopyThenWait(linked, release));
    assertThat(linked.await(10, TimeUnit.SECONDS)).isTrue();

    Future<?> b =
        pool.submit(
            () ->
                callInTenant(
                    T,
                    () -> {
                      contentRepo.deleteOrphans(List.of(contentId));
                      return null;
                    }));
    // 전제 확인: GC 가 A 커밋 전까지 끝나지 않는다(고치기 전에도 CASCADE 삭제에서 막히므로 이 확인만으로는 수정을 가려내지 못한다 —
    // 수정을 가려내는 것은 아래 만료 단언이다: 잠금이 없으면 만료 문장이 A 의 링크를 보지 못해 사본이 7일 TTL 로 남는다).
    assertBlocked(b, "GC 가 사본 링크 트랜잭션을 기다리지 않았다");
    release.countDown();
    a.get(10, TimeUnit.SECONDS);
    b.get(10, TimeUnit.SECONDS);

    long fileId = fileIds.get(0);
    boolean contentGone =
        callInTenant(
            T,
            () ->
                !dsl.fetchExists(
                    dsl.selectOne().from(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(contentId))));
    OffsetDateTime expires =
        callInTenant(
            T,
            () ->
                dsl.select(FILE.EXPIRES_AT)
                    .from(FILE)
                    .where(FILE.ID.eq(fileId))
                    .fetchOne(FILE.EXPIRES_AT));
    assertThat(contentGone).isTrue();
    assertThat(expires).isBeforeOrEqualTo(OffsetDateTime.now());
  }

  /**
   * 파일 정리(FileCleanupService)가 쥔 사본 file 행을 GC 가 기다리지 않는지(교착 방지) 확인한다.
   *
   * <p>F 는 FileCleanup 흉내 — 사본 X(만료 전)를 FOR UPDATE 로 쥐고 있다. GC 가 X 를 FOR UPDATE SKIP LOCKED 로 고르면
   * 건너뛰어 곧 끝나고, 아니면(예전 UPDATE) X 를 기다려 시간 초과로 실패한다. GC 는 FOR NO KEY UPDATE SKIP LOCKED 로 고르는데 F 의
   * FOR UPDATE 와는 충돌하므로 건너뛴다.
   */
  @Test
  void gc_는_파일_정리가_쥔_사본_file_행을_기다리지_않는다() throws Exception {
    long fileId =
        callInTenant(
            T,
            () -> {
              long id =
                  copyStore.store("%PDF-1.4 t".getBytes(), "spec.pdf", "application/pdf", userId);
              fileIds.add(id);
              copyStore.copyStoragePath(id).ifPresent(binaries::add);
              caRepo.linkExtractFile(caId, id);
              return id;
            });
    CountDownLatch held = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    Future<?> f =
        pool.submit(
            () ->
                callInTenant(
                    T,
                    () -> {
                      dsl.select(FILE.ID).from(FILE).where(FILE.ID.eq(fileId)).forUpdate().fetch();
                      held.countDown();
                      await(release);
                      return null;
                    }));
    assertThat(held.await(10, TimeUnit.SECONDS)).isTrue();

    Future<?> g =
        pool.submit(
            () ->
                callInTenant(
                    T,
                    () -> {
                      contentRepo.deleteOrphans(List.of(contentId));
                      return null;
                    }));
    try {
      g.get(10, TimeUnit.SECONDS); // F 가 아직 잠금을 쥔 채여도 끝나야 한다
    } finally {
      release.countDown();
    }
    f.get(10, TimeUnit.SECONDS);

    boolean contentGone =
        callInTenant(
            T,
            () ->
                !dsl.fetchExists(
                    dsl.selectOne().from(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(contentId))));
    assertThat(contentGone).isTrue();
  }

  /**
   * 사본 file 행을 FOR KEY SHARE 로 쥔 트랜잭션(보안 점검 행 삽입 등 FK 확인)이 있어도 GC 가 그 사본을 건너뛰지 않고 만료하는지 확인한다. 만료
   * 대상을 FOR UPDATE SKIP LOCKED 로 고르면 키 공유와 충돌해 살아 있는 사본을 건너뛰고 TTL 까지 남긴다 — FOR NO KEY UPDATE 여야 한다.
   */
  @Test
  void gc_는_키_공유로_잡힌_사본도_만료한다() throws Exception {
    long fileId =
        callInTenant(
            T,
            () -> {
              long id =
                  copyStore.store("%PDF-1.4 t".getBytes(), "spec.pdf", "application/pdf", userId);
              fileIds.add(id);
              copyStore.copyStoragePath(id).ifPresent(binaries::add);
              caRepo.linkExtractFile(caId, id);
              return id;
            });
    CountDownLatch held = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    Future<?> k =
        pool.submit(
            () ->
                callInTenant(
                    T,
                    () -> {
                      dsl.select(FILE.ID)
                          .from(FILE)
                          .where(FILE.ID.eq(fileId))
                          .forKeyShare()
                          .fetch();
                      held.countDown();
                      await(release);
                      return null;
                    }));
    assertThat(held.await(10, TimeUnit.SECONDS)).isTrue();
    try {
      callInTenant(
          T,
          () -> {
            contentRepo.deleteOrphans(List.of(contentId));
            return null;
          });
    } finally {
      release.countDown();
    }
    k.get(10, TimeUnit.SECONDS);

    OffsetDateTime expires =
        callInTenant(
            T,
            () ->
                dsl.select(FILE.EXPIRES_AT)
                    .from(FILE)
                    .where(FILE.ID.eq(fileId))
                    .fetchOne(FILE.EXPIRES_AT));
    assertThat(expires).isBeforeOrEqualTo(OffsetDateTime.now());
  }

  /**
   * GC 가 먼저 잠근 순서의 회귀 방지 — 커밋 전 삭제(CASCADE)도 행을 잠가 고치기 전에도 통과한다. ③ 이 GC 커밋 뒤 행을 못 찾아 사본을 만들지
   * 않는(404) 전제를 지킨다.
   */
  @Test
  void gc_가_먼저_잠그면_키_공유_읽기는_삭제_뒤_빈_결과다() throws Exception {
    CountDownLatch deleted = new CountDownLatch(1);
    CountDownLatch commit = new CountDownLatch(1);
    Future<?> b =
        pool.submit(
            () ->
                callInTenant(
                    T,
                    () -> {
                      contentRepo.deleteOrphans(List.of(contentId));
                      deleted.countDown();
                      await(commit);
                      return null;
                    }));
    assertThat(deleted.await(10, TimeUnit.SECONDS)).isTrue();

    Future<Optional<ContentAttachmentRepository.ExtractTarget>> a =
        pool.submit(() -> callInTenant(T, () -> caRepo.findExtractTargetForKeyShare(caId)));
    assertBlocked(a, "키 공유 읽기가 GC 의 잠금을 기다리지 않았다");
    commit.countDown();
    b.get(10, TimeUnit.SECONDS);
    assertThat(a.get(10, TimeUnit.SECONDS)).isEmpty();
  }

  /**
   * 메일 동기화 흉내(S)와 GC(G)의 교착 회귀 방지 — 잠금 순서가 email_content → content_attachment 여야 한다.
   *
   * <p>S 는 dedup 으로 고아 content C 를 재사용해 email_message(content_id=C)를 넣어 C 에 키 공유를 쥔 뒤(미커밋), G 가
   * 시작하고 나서 첨부(content_attachment 갱신·email_attachment 삽입)를 넣고 커밋한다. G 가 content_attachment 를 먼저 잡으면
   * S 의 첨부 삽입과 G 의 DELETE(C)가 서로를 기다려 deadlock_detected 가 난다.
   */
  private void runSyncVersusGc(Runnable gc) throws Exception {
    CountDownLatch messageInserted = new CountDownLatch(1);
    CountDownLatch proceed = new CountDownLatch(1);
    Future<?> s =
        pool.submit(
            () ->
                callInTenant(
                    T,
                    () -> {
                      long messageId =
                          dsl.insertInto(EMAIL_MESSAGE)
                              .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
                              .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
                              .set(EMAIL_MESSAGE.THREAD_ID, "<thread-race-" + contentId + ">")
                              .set(EMAIL_MESSAGE.MESSAGE_ID, "<race-" + contentId + "@test.local>")
                              .set(EMAIL_MESSAGE.FROM_ADDRESS, "from@test.local")
                              .set(EMAIL_MESSAGE.SEEN, false)
                              .set(EMAIL_MESSAGE.HAS_ATTACHMENT, true)
                              .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
                              .set(EMAIL_MESSAGE.TENANT_ID, T)
                              .returning(EMAIL_MESSAGE.ID)
                              .fetchOne()
                              .getId();
                      messageInserted.countDown();
                      await(proceed);
                      attachmentRepo.insert(
                          messageId,
                          contentId,
                          0,
                          new ParsedAttachment(
                              "spec.pdf", "application/pdf", 100L, "<cid-1@test.local>", null));
                      return null;
                    }));
    assertThat(messageInserted.await(10, TimeUnit.SECONDS)).isTrue();
    Future<?> g = pool.submit(gc);
    Thread.sleep(500); // G 가 잠금을 잡고 S 의 키 공유에서 기다리기 시작할 시간
    proceed.countDown();
    s.get(10, TimeUnit.SECONDS);
    g.get(10, TimeUnit.SECONDS);

    boolean intact =
        callInTenant(
            T,
            () ->
                dsl.fetchExists(
                        dsl.selectOne().from(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(contentId)))
                    && dsl.fetchExists(
                        dsl.selectOne()
                            .from(EMAIL_MESSAGE)
                            .where(EMAIL_MESSAGE.CONTENT_ID.eq(contentId)))
                    && dsl.fetchExists(
                        dsl.selectOne()
                            .from(EMAIL_ATTACHMENT)
                            .where(EMAIL_ATTACHMENT.CONTENT_ATTACHMENT_ID.eq(caId))));
    assertThat(intact).isTrue();
  }

  @Test
  void deleteAllOrphans_는_동기화의_첨부_삽입과_교착하지_않는다() throws Exception {
    runSyncVersusGc(
        () ->
            callInTenant(
                T,
                () -> {
                  // 묶음을 크게 — 같은 테넌트에 다른 테스트가 남긴 고아가 있어도 C 가 반드시 묶음에 든다(순서 없는 LIMIT)
                  contentRepo.deleteAllOrphans(100_000);
                  return null;
                }));
  }

  @Test
  void deleteOrphans_는_동기화의_첨부_삽입과_교착하지_않는다() throws Exception {
    runSyncVersusGc(
        () ->
            callInTenant(
                T,
                () -> {
                  contentRepo.deleteOrphans(List.of(contentId));
                  return null;
                }));
  }
}
