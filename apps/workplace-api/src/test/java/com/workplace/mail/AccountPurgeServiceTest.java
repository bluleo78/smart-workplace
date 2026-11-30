package com.workplace.mail;

import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.CALENDAR_EVENT_TAG;
import static com.workplace.jooq.Tables.CALENDAR_TAG;
import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_BLOB;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_PREVIEW;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.repository.CalendarTagRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.repository.MailAttachmentPreviewRepository;
import com.workplace.mail.repository.MailPreviewKey;
import com.workplace.mail.service.AccountPurgeService;
import com.workplace.mail.service.MailAttachmentBlobStore;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** 계정 purge 가 cascade + 공유 콘텐츠/blob GC + 교차계정 보존을 올바르게 수행하는지 검증. */
// 경합 테스트가 B 트랜잭션·purge·폴링 세 커넥션을 동시에 쥐므로 테스트 풀(기본 2)을 넓힌다.
@org.springframework.test.context.TestPropertySource(
    properties = "spring.datasource.hikari.maximum-pool-size=4")
class AccountPurgeServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AccountPurgeService purgeService;
  @Autowired com.workplace.mail.repository.MailAttachmentBlobRepository blobRepo;
  @Autowired org.springframework.transaction.PlatformTransactionManager txManager;
  @Autowired MailAttachmentPreviewRepository previewRepo;
  @Autowired MailAttachmentBlobStore blobStore;
  @Autowired CalendarTagRepository tagRepo;

  private static final long TENANT_ID = 1L;

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("purge 는 계정·메시지·캘린더·일정·미공유 본문·고아 blob 을 삭제하되 타 계정이 공유하는 본문/blob 은 보존한다")
  void purgeAccount_cascadesAndGcsButPreservesShared() {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);

    // 1) 셋업은 commit 되는 트랜잭션 안에서(=GUC 주입). purge 는 별도 tx 에서 이 행들을 봐야 하므로 rollback 금지.
    String soloHash = "solohash-" + System.nanoTime();
    String sharedHash = "sharedhash-" + System.nanoTime();
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long keepAcc = insertAccount(owner, null); // 활성 — 공유 본문/blob 보존 확인용
              long delAcc = insertAccount(owner, OffsetDateTime.now()); // soft-deleted — purge 대상
              long folderDel = insertFolder(delAcc);
              long folderKeep = insertFolder(keepAcc);
              long sharedContent = insertContent("shared-msgid"); // keepAcc·delAcc 둘 다 참조 → 보존
              insertMessage(delAcc, folderDel, sharedContent);
              insertMessage(keepAcc, folderKeep, sharedContent);
              long soloContent = insertContent("solo-msgid"); // delAcc 만 참조 → GC 삭제
              insertMessage(delAcc, folderDel, soloContent);

              // blob GC 커버리지: solo 콘텐츠는 soloHash 첨부만 참조 → blob GC 삭제,
              // shared 콘텐츠는 sharedHash 첨부 참조 → 보존(타 계정 메시지가 여전히 shared 콘텐츠 참조).
              insertAttachment(soloContent, 0, soloHash);
              insertAttachment(sharedContent, 0, sharedHash);
              // 최근 접근 유예(WP-2212)에 걸리지 않게 2시간 전 접근으로 둔다.
              insertBlob(
                  soloHash, "blob/solo-" + System.nanoTime(), OffsetDateTime.now().minusHours(2));
              insertBlob(sharedHash, "blob/shared-" + System.nanoTime());

              long extCal = insertCalendar(owner, delAcc); // cascade 삭제 대상
              long evt = insertEvent(owner, extCal);
              return new long[] {owner, keepAcc, delAcc, sharedContent, soloContent, extCal, evt};
            });
    long owner = ids[0], keepAcc = ids[1], delAcc = ids[2];
    long sharedContent = ids[3], soloContent = ids[4], extCal = ids[5], evt = ids[6];

    // 2) purge (자체 트랜잭션)
    purgeService.purgeAccount(owner, delAcc);

    // 3) 검증도 GUC 트랜잭션 안에서(트랜잭션 밖 bare fetch 는 fail-closed 로 false 위장 위험).
    tx.executeWithoutResult(
        status -> {
          assertThat(
                  dsl.fetchExists(
                      dsl.selectOne().from(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(delAcc))))
              .as("purge 후 계정 행 삭제")
              .isFalse();
          assertThat(
                  dsl.fetchExists(
                      dsl.selectOne().from(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(keepAcc))))
              .as("타 계정 보존")
              .isTrue();
          assertThat(dsl.fetchCount(EMAIL_MESSAGE, EMAIL_MESSAGE.ACCOUNT_ID.eq(delAcc)))
              .as("purge 계정 메시지 0")
              .isZero();
          assertThat(dsl.fetchExists(dsl.selectOne().from(CALENDAR).where(CALENDAR.ID.eq(extCal))))
              .as("외부 캘린더 삭제")
              .isFalse();
          assertThat(
                  dsl.fetchExists(
                      dsl.selectOne().from(CALENDAR_EVENT).where(CALENDAR_EVENT.ID.eq(evt))))
              .as("일정 cascade 삭제")
              .isFalse();
          assertThat(
                  dsl.fetchExists(
                      dsl.selectOne().from(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(soloContent))))
              .as("단독 본문 GC")
              .isFalse();
          assertThat(
                  dsl.fetchExists(
                      dsl.selectOne()
                          .from(EMAIL_CONTENT)
                          .where(EMAIL_CONTENT.ID.eq(sharedContent))))
              .as("공유 본문 보존(타 계정 메시지가 여전히 참조)")
              .isTrue();
          assertThat(
                  dsl.fetchExists(
                      dsl.selectOne()
                          .from(MAIL_ATTACHMENT_BLOB)
                          .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(soloHash))))
              .as("고아 blob GC(참조하던 content_attachment 가 cascade 로 사라짐)")
              .isFalse();
          assertThat(
                  dsl.fetchExists(
                      dsl.selectOne()
                          .from(MAIL_ATTACHMENT_BLOB)
                          .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(sharedHash))))
              .as("공유 blob 보존(공유 본문의 content_attachment 가 여전히 참조)")
              .isTrue();
        });

    // 4) 정리: 테스트 DB 누적/공유상태 오염 방지(#512). purge 후 보존된 공유 본문·공유 blob 은
    //    user cascade 로 정리되지 않으므로(mail_attachment_blob 은 user FK 없음) 명시 삭제한다.
    //    순서: owner 사용자 삭제(→ keepAcc·메시지·캘린더 cascade) → 잔존 공유 content(+content_attachment cascade)
    //    → 잔존 공유/단독 blob(hash 키).
    cleanupInTenant(
        TENANT_ID,
        () -> {
          dsl.deleteFrom(com.workplace.jooq.Tables.USER)
              .where(com.workplace.jooq.Tables.USER.ID.eq(owner))
              .execute();
          dsl.deleteFrom(EMAIL_CONTENT)
              .where(EMAIL_CONTENT.ID.in(sharedContent, soloContent))
              .execute();
          dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
              .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.in(soloHash, sharedHash))
              .execute();
        });
  }

  /**
   * 미리보기(WP-432) 는 해시를 참조하는 content_attachment 가 하나도 없을 때만 지운다. 계정 A·B 가 서로 다른 메일(본문)로 같은 바이트의 첨부를
   * 받았으면 A 를 purge 해도 B 가 참조하므로 남고, B 까지 purge 하면 행과 파일이 함께 사라진다.
   */
  @Test
  void 계정_purge_는_마지막_참조일_때만_미리보기를_지운다() throws Exception {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    String hash = (UUID.randomUUID().toString() + UUID.randomUUID()).replace("-", "");
    MailPreviewKey key = new MailPreviewKey(TENANT_ID, hash);
    Path file = blobStore.resolve(key.previewRef());
    blobStore.storePreview(new MailPreviewKey(TENANT_ID, hash), "%PDF-1.7 shared".getBytes());

    // 참조(첨부 2벌)와 READY 행을 한 트랜잭션에서 커밋 — 시간별 GC 가 사이에 끼어 지우지 못하게.
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long accA = insertAccount(owner, OffsetDateTime.now());
              long accB = insertAccount(owner, OffsetDateTime.now());
              long contentA = insertContent("pv-a");
              long contentB = insertContent("pv-b");
              insertMessage(accA, insertFolder(accA), contentA);
              insertMessage(accB, insertFolder(accB), contentB);
              insertAttachment(contentA, 0, hash);
              insertAttachment(contentB, 0, hash);
              OffsetDateTime token =
                  previewRepo
                      .claim(
                          key,
                          TENANT_ID,
                          "v1",
                          Duration.ofMinutes(3),
                          3,
                          Duration.ofMinutes(10),
                          true)
                      .orElseThrow();
              assertThat(previewRepo.markReady(key, token, 1)).isTrue();
              return new long[] {owner, accA, accB, contentA, contentB};
            });
    long owner = ids[0], accA = ids[1], accB = ids[2];

    try {
      purgeService.purgeAccount(owner, accA);

      assertThat(Boolean.TRUE.equals(tx.execute(s -> previewRepo.find(key).isPresent())))
          .as("B 가 아직 참조 — 미리보기 행 보존")
          .isTrue();
      assertThat(file).as("B 가 아직 참조 — 미리보기 파일 보존").exists();

      purgeService.purgeAccount(owner, accB);

      assertThat(Boolean.TRUE.equals(tx.execute(s -> previewRepo.find(key).isPresent())))
          .as("마지막 참조 소멸 — 미리보기 행 삭제")
          .isFalse();
      assertThat(file).as("마지막 참조 소멸 — 미리보기 파일 삭제 (teeth)").doesNotExist();
    } finally {
      cleanupInTenant(
          TENANT_ID,
          () -> {
            dsl.deleteFrom(com.workplace.jooq.Tables.USER)
                .where(com.workplace.jooq.Tables.USER.ID.eq(owner))
                .execute();
            dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.in(ids[3], ids[4])).execute();
            dsl.deleteFrom(MAIL_ATTACHMENT_PREVIEW)
                .where(MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH.eq(hash))
                .execute();
          });
      Files.deleteIfExists(file);
    }
  }

  /** 방금 접근한 고아 blob 은 purge 의 blob 정리에서 유예로 남는다(WP-2212). */
  @Test
  void purge_는_최근_접근한_고아_blob_을_남긴다() {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    String recentHash = "recent-" + UUID.randomUUID();
    String oldHash = "old-" + UUID.randomUUID();
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long acc = insertAccount(owner, OffsetDateTime.now());
              long content = insertContent("grace");
              insertMessage(acc, insertFolder(acc), content);
              insertAttachment(content, 0, recentHash);
              insertAttachment(content, 1, oldHash);
              insertBlob(recentHash, "blob/recent-" + System.nanoTime(), OffsetDateTime.now());
              insertBlob(
                  oldHash, "blob/old-" + System.nanoTime(), OffsetDateTime.now().minusHours(2));
              return new long[] {owner, acc, content};
            });
    try {
      purgeService.purgeAccount(ids[0], ids[1]);
      tx.executeWithoutResult(
          s -> {
            assertThat(blobExists(recentHash)).as("최근 접근 — 유예로 blob 행 보존").isTrue();
            assertThat(blobExists(oldHash)).as("오래 전 접근 고아 — 삭제").isFalse();
          });
    } finally {
      cleanupAfterGrace(ids[0], ids[2], recentHash, oldHash);
    }
  }

  /**
   * 경합: 트랜잭션 B 가 blob 을 touch 하고 같은 해시 content_attachment 를 넣은 채 미커밋이면, purge 의 blob 정리는 그 행을 기다리지
   * 않고 건너뛴다(SKIP LOCKED, WP-2216). 건너뛴 blob 과 B 의 참조는 B 커밋 뒤에도 그대로 살아 있어야 한다(WP-2212).
   */
  @Test
  void purge_의_blob_삭제가_touch_한_트랜잭션과_경합해도_blob_을_남긴다() throws Exception {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    String hash = "race-" + UUID.randomUUID();
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long acc = insertAccount(owner, OffsetDateTime.now());
              long content = insertContent("race-a"); // purge 대상 계정의 본문(곧 GC 됨)
              insertMessage(acc, insertFolder(acc), content);
              insertAttachment(content, 0, hash);
              insertBlob(
                  hash, "blob/race-" + System.nanoTime(), OffsetDateTime.now().minusHours(2));
              long contentB = insertContent("race-b"); // B 가 새로 참조를 붙일 다른 본문
              return new long[] {owner, acc, content, contentB};
            });
    var executor = java.util.concurrent.Executors.newFixedThreadPool(2);
    var bUncommitted = new java.util.concurrent.CountDownLatch(1);
    var bMayCommit = new java.util.concurrent.CountDownLatch(1);
    try {
      // B: touch + 참조 insert 후 미커밋으로 대기
      var bFuture =
          executor.submit(
              () -> {
                TenantContext.set(TENANT_ID);
                try {
                  tx.executeWithoutResult(
                      s -> {
                        dsl.update(MAIL_ATTACHMENT_BLOB)
                            .set(MAIL_ATTACHMENT_BLOB.LAST_ACCESSED_AT, OffsetDateTime.now())
                            .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(hash))
                            .execute();
                        insertAttachment(ids[3], 0, hash);
                        bUncommitted.countDown();
                        try {
                          if (!bMayCommit.await(60, java.util.concurrent.TimeUnit.SECONDS)) {
                            throw new IllegalStateException("B 커밋 신호 타임아웃");
                          }
                        } catch (InterruptedException e) {
                          Thread.currentThread().interrupt();
                          throw new IllegalStateException(e);
                        }
                      });
                } finally {
                  TenantContext.clear();
                }
              });
      assertThat(bUncommitted.await(30, java.util.concurrent.TimeUnit.SECONDS)).isTrue();

      var purgeFuture =
          executor.submit(
              () -> {
                TenantContext.set(TENANT_ID);
                try {
                  purgeService.purgeAccount(ids[0], ids[1]);
                } finally {
                  TenantContext.clear();
                }
              });

      // purge 는 B 가 쥔 blob 행을 기다리지 않고 건너뛰므로 B 가 미커밋인 채로 끝난다(WP-2216).
      purgeFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);

      bMayCommit.countDown();
      bFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);

      tx.executeWithoutResult(
          s -> {
            assertThat(blobExists(hash)).as("경합에서도 blob 행 보존").isTrue();
            assertThat(
                    dsl.fetchCount(
                        CONTENT_ATTACHMENT,
                        CONTENT_ATTACHMENT.CONTENT_ID.eq(ids[3]),
                        CONTENT_ATTACHMENT.CONTENT_HASH.eq(hash)))
                .as("B 의 참조가 살아 있는 blob 을 가리킨다")
                .isEqualTo(1);
          });
    } finally {
      bMayCommit.countDown();
      executor.shutdownNow();
      // 아직 도는 purge 스레드와 아래 정리 SQL 이 겹치지 않게 스레드 종료를 기다린다.
      executor.awaitTermination(30, java.util.concurrent.TimeUnit.SECONDS);
      cleanupAfterGrace(ids[0], ids[2], hash);
      cleanupInTenant(
          TENANT_ID,
          () -> dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(ids[3])).execute());
    }
  }

  /**
   * 다른 트랜잭션이 행만 잠근(유예에는 걸리지 않는) 고아 blob 은 purge 가 기다리지 않고 건너뛴다(WP-2216). 건너뛴 blob 은 정기 GC 가 지운다.
   */
  @Test
  void purge_의_blob_정리는_다른_트랜잭션이_쥔_blob_행을_기다리지_않고_건너뛴다() throws Exception {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    String hash = "skip-" + UUID.randomUUID();
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long acc = insertAccount(owner, OffsetDateTime.now());
              long content = insertContent("skip");
              insertMessage(acc, insertFolder(acc), content);
              insertAttachment(content, 0, hash);
              // 2시간 전 접근 — 유예에는 걸리지 않고 행잠금으로만 막힌다.
              insertBlob(
                  hash, "blob/skip-" + System.nanoTime(), OffsetDateTime.now().minusHours(2));
              return new long[] {owner, acc, content};
            });
    var executor = java.util.concurrent.Executors.newFixedThreadPool(2);
    var locked = new java.util.concurrent.CountDownLatch(1);
    var mayCommit = new java.util.concurrent.CountDownLatch(1);
    try {
      var bFuture =
          executor.submit(
              () -> {
                TenantContext.set(TENANT_ID);
                try {
                  tx.executeWithoutResult(
                      s -> {
                        // 행만 잠근다(last_accessed_at 은 건드리지 않는다).
                        dsl.select(MAIL_ATTACHMENT_BLOB.ID)
                            .from(MAIL_ATTACHMENT_BLOB)
                            .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(hash))
                            .forUpdate()
                            .fetch();
                        locked.countDown();
                        awaitOrThrow(mayCommit);
                      });
                } finally {
                  TenantContext.clear();
                }
              });
      assertThat(locked.await(30, java.util.concurrent.TimeUnit.SECONDS)).isTrue();

      var purgeFuture =
          executor.submit(
              () -> {
                TenantContext.set(TENANT_ID);
                try {
                  purgeService.purgeAccount(ids[0], ids[1]);
                } finally {
                  TenantContext.clear();
                }
              });
      // B 가 커밋하지 않았는데도 purge 가 끝나야 한다 — 잠금을 기다리면 여기서 시간 초과.
      purgeFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);

      mayCommit.countDown();
      bFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);
      tx.executeWithoutResult(s -> assertThat(blobExists(hash)).as("건너뛴 blob 행 보존").isTrue());
    } finally {
      mayCommit.countDown();
      executor.shutdownNow();
      executor.awaitTermination(30, java.util.concurrent.TimeUnit.SECONDS);
      cleanupAfterGrace(ids[0], ids[2], hash);
    }
  }

  /**
   * 교착 회귀(WP-2216): 보낸 메일 기록처럼 blob 여럿을 차례로 잠그는 트랜잭션이 purge 와 반대 순서로 잠가도 purge 가 기다리지 않으므로
   * 교착(40P01)이 나지 않는다. 잠금 순서는 비결정적이라 "둘 다 예외 없이 끝남"을 핵심으로 단언한다.
   */
  @Test
  void purge_와_보낸_메일_기록이_blob_을_반대_순서로_잠가도_교착_없이_끝난다() throws Exception {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    String suffix = UUID.randomUUID().toString();
    String hashA = "dl-a-" + suffix;
    String hashB = "dl-b-" + suffix;
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long acc = insertAccount(owner, OffsetDateTime.now());
              long content = insertContent("dl");
              insertMessage(acc, insertFolder(acc), content);
              insertAttachment(content, 0, hashA);
              insertAttachment(content, 1, hashB);
              insertBlob(
                  hashA, "blob/dl-a-" + System.nanoTime(), OffsetDateTime.now().minusHours(2));
              insertBlob(
                  hashB, "blob/dl-b-" + System.nanoTime(), OffsetDateTime.now().minusHours(2));
              return new long[] {owner, acc, content};
            });
    var executor = java.util.concurrent.Executors.newFixedThreadPool(2);
    var bLocked = new java.util.concurrent.CountDownLatch(1);
    var purgeSettled = new java.util.concurrent.CountDownLatch(1);
    try {
      // 스레드 1: B 를 먼저 잠그고, purge 가 진행될 시간을 준 뒤 A 를 잠근다(purge 와 반대 순서일 수 있다).
      var t1 =
          executor.submit(
              () -> {
                TenantContext.set(TENANT_ID);
                try {
                  tx.executeWithoutResult(
                      s -> {
                        lockBlob(hashB);
                        bLocked.countDown();
                        awaitOrThrow(purgeSettled);
                        lockBlob(hashA);
                      });
                } finally {
                  TenantContext.clear();
                }
              });
      assertThat(bLocked.await(30, java.util.concurrent.TimeUnit.SECONDS)).isTrue();

      var purgeFuture =
          executor.submit(
              () -> {
                TenantContext.set(TENANT_ID);
                try {
                  purgeService.purgeAccount(ids[0], ids[1]);
                } finally {
                  TenantContext.clear();
                }
              });
      // 스레드 1 이 B 를 쥔 채(아직 A 를 요청하지 않음) purge 가 끝나야 한다 — 반대 순서가 강제된다. 잠금을 기다리는 구현이면 여기서
      // 시간 초과로 실패한다.
      purgeFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);
      tx.executeWithoutResult(
          s -> assertThat(blobExists(hashA)).as("스레드 1 이 쥐지 않은 A 는 purge 가 지운다").isFalse());
      purgeSettled.countDown();

      // 교착이 나면 둘 중 하나가 40P01 로 예외를 던진다.
      t1.get(30, java.util.concurrent.TimeUnit.SECONDS);
      purgeFuture.get(30, java.util.concurrent.TimeUnit.SECONDS);

      tx.executeWithoutResult(
          s -> assertThat(blobExists(hashB)).as("스레드 1 이 쥐고 있던 B 는 건너뛰어 남는다").isTrue());
    } finally {
      purgeSettled.countDown();
      executor.shutdownNow();
      executor.awaitTermination(30, java.util.concurrent.TimeUnit.SECONDS);
      cleanupAfterGrace(ids[0], ids[2], hashA, hashB);
    }
  }

  /**
   * 바깥 DELETE 의 재확인(WP-2216 리뷰 후속): SELECT FOR UPDATE 로 잠근 뒤 DELETE 전에 다른 트랜잭션이 같은 해시 참조를 커밋하면, 새
   * 문장의 새 스냅숏이 그것을 보고 blob 을 지우지 않아야 한다.
   */
  @Test
  void 잠근_뒤_새_참조가_커밋되면_바깥_DELETE_재확인이_blob_을_지키지_않고_남긴다() throws Exception {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    String hash = "recheck-" + UUID.randomUUID();
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long contentB = insertContent("recheck-b");
              insertBlob(
                  hash, "blob/recheck-" + System.nanoTime(), OffsetDateTime.now().minusHours(2));
              return new long[] {owner, contentB};
            });
    var executor = java.util.concurrent.Executors.newSingleThreadExecutor();
    try {
      List<String> deleted =
          tx.execute(
              status -> {
                // 1단계: 고아로 보여 잠근다(참조 없음, 유예 지남).
                List<Long> locked = blobRepo.lockPurgeableBlobIds(List.of(hash));
                assertThat(locked).hasSize(1);
                // 두 문장 사이에 다른 트랜잭션이 새 참조를 커밋한다(blob 행 잠금과 무관하므로 기다리지 않는다).
                try {
                  executor
                      .submit(
                          () -> {
                            TenantContext.set(TENANT_ID);
                            try {
                              tx.executeWithoutResult(s -> insertAttachment(ids[1], 0, hash));
                            } finally {
                              TenantContext.clear();
                            }
                          })
                      .get(30, java.util.concurrent.TimeUnit.SECONDS);
                } catch (Exception e) {
                  throw new IllegalStateException(e);
                }
                // 2단계: 새 스냅숏이 새 참조를 보므로 지우지 않아야 한다.
                return blobRepo.deleteLockedBlobsIfStillPurgeable(locked);
              });
      assertThat(deleted).as("새 참조가 생겼으니 삭제 없음").isEmpty();
      tx.executeWithoutResult(s -> assertThat(blobExists(hash)).as("blob 보존").isTrue());
    } finally {
      executor.shutdownNow();
      cleanupAfterGrace(ids[0], ids[1], hash);
    }
  }

  /** 해시로 blob 행을 {@code FOR UPDATE} 로 잠근다(행이 없으면 아무것도 잠그지 않는다). */
  private void lockBlob(String hash) {
    dsl.select(MAIL_ATTACHMENT_BLOB.ID)
        .from(MAIL_ATTACHMENT_BLOB)
        .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(hash))
        .forUpdate()
        .fetch();
  }

  private static void awaitOrThrow(java.util.concurrent.CountDownLatch latch) {
    try {
      if (!latch.await(60, java.util.concurrent.TimeUnit.SECONDS)) {
        throw new IllegalStateException("래치 타임아웃");
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }

  private boolean blobExists(String hash) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(MAIL_ATTACHMENT_BLOB)
            .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(hash)));
  }

  private void cleanupAfterGrace(long owner, long contentId, String... hashes) {
    cleanupInTenant(
        TENANT_ID,
        () -> {
          dsl.deleteFrom(com.workplace.jooq.Tables.USER)
              .where(com.workplace.jooq.Tables.USER.ID.eq(owner))
              .execute();
          dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.ID.eq(contentId)).execute();
          dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
              .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.in(hashes))
              .execute();
        });
  }

  @Test
  @DisplayName(
      "purge 는 일정이 하나도 남지 않은 Outlook 범주 태그만 지우고, 사용자 태그·다른 일정이 남은 태그·구독 주소가 있는 태그는 남긴다(WP-1220)")
  void purgeAccount_deletesOrphanCategoryTagsOnly() {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long other = TestFixtures.createHuman(dsl);
              long keepAcc = insertAccount(owner, null);
              long delAcc = insertAccount(owner, OffsetDateTime.now());
              long delEvt = insertEvent(owner, insertCalendar(owner, delAcc));
              long keepEvt = insertEvent(owner, insertCalendar(owner, keepAcc));

              long pure = insertTag(owner, "pure", "OUTLOOK", null); // 끊은 계정의 범주에서만 → 지움
              link(pure, delEvt, "OUTLOOK");
              long userMade =
                  insertTag(owner, "userMade", "APP", null); // 사용자가 만든 태그를 동기화가 재사용 → 남김
              link(userMade, delEvt, "OUTLOOK");
              long otherAcc = insertTag(owner, "otherAcc", "OUTLOOK", null); // 다른 계정 일정에도 붙음 → 남김
              link(otherAcc, delEvt, "OUTLOOK");
              link(otherAcc, keepEvt, "OUTLOOK");
              long appLinked = insertTag(owner, "appLinked", "OUTLOOK", null); // 앱에서 다른 일정에 붙임 → 남김
              link(appLinked, delEvt, "OUTLOOK");
              link(appLinked, keepEvt, "APP");
              long withFeed =
                  insertTag(
                      owner, "withFeed", "OUTLOOK", "feed-" + UUID.randomUUID()); // 구독 주소 → 남김
              link(withFeed, delEvt, "OUTLOOK");
              long othersTag = insertTag(other, "others", "OUTLOOK", null); // 다른 사람 태그 → 건드리지 않음
              return new long[] {
                owner, delAcc, pure, userMade, otherAcc, appLinked, withFeed, othersTag
              };
            });

    purgeService.purgeAccount(ids[0], ids[1]);

    tx.executeWithoutResult(
        status -> {
          List<Long> left =
              dsl.select(CALENDAR_TAG.ID)
                  .from(CALENDAR_TAG)
                  .where(CALENDAR_TAG.ID.in(ids[2], ids[3], ids[4], ids[5], ids[6], ids[7]))
                  .fetch(CALENDAR_TAG.ID);
          assertThat(left)
              .as("범주에서만 온 태그만 지워진다")
              .containsExactlyInAnyOrder(ids[3], ids[4], ids[5], ids[6], ids[7]);
        });
  }

  @Test
  @DisplayName(
      "범주 동기화가 새로 만든 태그만 출처가 OUTLOOK 이고, 같은 이름의 사용자 태그는 APP 그대로, 사용자가 손보면 APP 이 된다(WP-1220)")
  void categoryTagOrigin() {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    tx.executeWithoutResult(
        status -> {
          long owner = TestFixtures.createHuman(dsl);
          long mine = tagRepo.insert(owner, "Mine", "blue");
          Map<String, Long> ids =
              tagRepo.findOrCreateByNames(owner, List.of("mine", "Fresh"), n -> "red");
          assertThat(ids.get("mine")).as("같은 이름 사용자 태그 재사용").isEqualTo(mine);
          assertThat(originOf(mine)).isEqualTo("APP");
          long fresh = ids.get("Fresh");
          assertThat(originOf(fresh)).isEqualTo("OUTLOOK");
          tagRepo.update(fresh, null, "green");
          assertThat(originOf(fresh)).as("사용자가 색을 바꾸면 사용자 태그").isEqualTo("APP");
        });
  }

  private String originOf(long tagId) {
    return dsl.select(CALENDAR_TAG.ORIGIN)
        .from(CALENDAR_TAG)
        .where(CALENDAR_TAG.ID.eq(tagId))
        .fetchOne(CALENDAR_TAG.ORIGIN);
  }

  private long insertTag(long userId, String name, String origin, String feedToken) {
    return dsl.insertInto(CALENDAR_TAG)
        .set(CALENDAR_TAG.USER_ID, userId)
        .set(CALENDAR_TAG.NAME, name + "-" + System.nanoTime())
        .set(CALENDAR_TAG.COLOR, "blue")
        .set(CALENDAR_TAG.ORIGIN, origin)
        .set(CALENDAR_TAG.FEED_TOKEN, feedToken)
        .returning(CALENDAR_TAG.ID)
        .fetchOne()
        .getId();
  }

  private void link(long tagId, long eventId, String source) {
    dsl.insertInto(CALENDAR_EVENT_TAG)
        .set(CALENDAR_EVENT_TAG.TAG_ID, tagId)
        .set(CALENDAR_EVENT_TAG.EVENT_ID, eventId)
        .set(CALENDAR_EVENT_TAG.SOURCE, source)
        .execute();
  }

  /**
   * 메시지·본문·첨부 해시가 드라이버 바인드 한도(65535)를 넘는 계정도 purge 가 끝나야 한다(WP-2218). 본문 id·후보 해시·잠근 blob id 목록이 모두
   * 한도를 넘도록 메시지마다 본문·첨부·오래된 고아 blob 을 하나씩 두고, 같은 해시마다 첨부 미리보기 행도 시드한다. purge 는 이 목록들을 모두 배열 바인드 하나로
   * 보내므로(WP-2218) 건수와 상관없이 끝나야 한다 — 누가 IN 목록으로 되돌려 한도를 넘기면 이 테스트가 잡는다.
   */
  @Test
  void purge_는_첨부_해시가_바인드_한도를_넘는_계정도_끝낸다() {
    var tx = new org.springframework.transaction.support.TransactionTemplate(txManager);
    int n = 66_000;
    String tag = "bulk-" + UUID.randomUUID();
    long[] ids =
        tx.execute(
            status -> {
              long owner = TestFixtures.createHuman(dsl);
              long acc = insertAccount(owner, OffsetDateTime.now());
              long folder = insertFolder(acc);
              // 대량 시드는 집합 SQL 한 문장씩 — 자바 반복으로 넣으면 수십 초가 걸린다.
              dsl.execute(
                  "with c as (insert into email_content (tenant_id, message_id, thread_id, body_text)"
                      + " select ?, ? || '-' || g, ? || '-' || g, 'b' from generate_series(1, ?) g"
                      + " returning id, message_id)"
                      + " insert into email_message (account_id, folder_id, imap_uid, message_id,"
                      + " thread_id, content_id, seen)"
                      + " select ?, ?, row_number() over (), c.message_id, c.message_id, c.id, false"
                      + " from c",
                  TENANT_ID,
                  tag,
                  tag,
                  n,
                  acc,
                  folder);
              dsl.execute(
                  "insert into content_attachment (content_id, ordinal, filename, content_hash)"
                      + " select m.content_id, 0, 'a.bin', m.message_id from email_message m"
                      + " where m.account_id = ?",
                  acc);
              // 최근 접근 유예(1시간) 밖이라 purge 가 지울 대상 — 잠금·삭제 문장의 id 목록도 한도를 넘게 한다.
              dsl.execute(
                  "insert into mail_attachment_blob (content_hash, file_ref, size_bytes,"
                      + " last_accessed_at) select m.message_id, 'blob/' || m.message_id, 10,"
                      + " now() - interval '2 hours' from email_message m where m.account_id = ?",
                  acc);
              // 같은 해시마다 미리보기 행 — 참조 0 이 되는 미리보기 정리의 후보 해시도 한도를 넘게 한다(tenant_id 는 기본값).
              dsl.execute(
                  "insert into mail_attachment_preview (content_hash, status)"
                      + " select m.message_id, 'PENDING' from email_message m"
                      + " where m.account_id = ?",
                  acc);
              return new long[] {owner, acc};
            });
    try {
      purgeService.purgeAccount(ids[0], ids[1]);
      tx.executeWithoutResult(
          s -> {
            assertThat(dsl.fetchCount(EMAIL_ACCOUNT, EMAIL_ACCOUNT.ID.eq(ids[1]))).isZero();
            assertThat(
                    dsl.fetchCount(
                        MAIL_ATTACHMENT_PREVIEW,
                        MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH.startsWith(tag)))
                .as("참조 0 미리보기 정리")
                .isZero();
            assertThat(dsl.fetchCount(EMAIL_CONTENT, EMAIL_CONTENT.MESSAGE_ID.startsWith(tag)))
                .as("고아 본문 정리")
                .isZero();
            assertThat(
                    dsl.fetchCount(
                        MAIL_ATTACHMENT_BLOB, MAIL_ATTACHMENT_BLOB.CONTENT_HASH.startsWith(tag)))
                .as("고아 blob 정리")
                .isZero();
          });
    } finally {
      // 실패해 롤백됐으면 시드가 남는다 — 공유 테스트 DB 를 비운다.
      cleanupInTenant(
          TENANT_ID,
          () -> {
            dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(ids[1])).execute();
            dsl.deleteFrom(com.workplace.jooq.Tables.USER)
                .where(com.workplace.jooq.Tables.USER.ID.eq(ids[0]))
                .execute();
            dsl.deleteFrom(EMAIL_CONTENT).where(EMAIL_CONTENT.MESSAGE_ID.startsWith(tag)).execute();
            dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
                .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.startsWith(tag))
                .execute();
            dsl.deleteFrom(MAIL_ATTACHMENT_PREVIEW)
                .where(MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH.startsWith(tag))
                .execute();
          });
    }
  }

  // --- fixtures ---
  private long insertAccount(long userId, OffsetDateTime disabledAt) {
    return dsl.insertInto(EMAIL_ACCOUNT)
        .set(EMAIL_ACCOUNT.USER_ID, userId)
        .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, "acc-" + System.nanoTime() + "@example.com")
        .set(EMAIL_ACCOUNT.DISPLAY_NAME, "acc")
        .set(EMAIL_ACCOUNT.PROVIDER, "M365_GRAPH")
        .set(EMAIL_ACCOUNT.DISABLED_AT, disabledAt)
        .returning(EMAIL_ACCOUNT.ID)
        .fetchOne()
        .getId();
  }

  private long insertFolder(long accountId) {
    return dsl.insertInto(com.workplace.jooq.Tables.EMAIL_FOLDER)
        .set(com.workplace.jooq.Tables.EMAIL_FOLDER.ACCOUNT_ID, accountId)
        .set(com.workplace.jooq.Tables.EMAIL_FOLDER.NAME, "INBOX-" + System.nanoTime())
        .returning(com.workplace.jooq.Tables.EMAIL_FOLDER.ID)
        .fetchOne()
        .getId();
  }

  /** email_content: tenant_id(NO DEFAULT)·thread_id(NOT NULL) 모두 명시. */
  private long insertContent(String messageId) {
    return dsl.insertInto(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.TENANT_ID, TENANT_ID)
        .set(EMAIL_CONTENT.MESSAGE_ID, messageId + "-" + System.nanoTime())
        .set(EMAIL_CONTENT.THREAD_ID, "t-" + System.nanoTime())
        .set(EMAIL_CONTENT.BODY_TEXT, "body")
        .returning(EMAIL_CONTENT.ID)
        .fetchOne()
        .getId();
  }

  /** email_message: subject 컬럼 없음(본문에 있음). thread_id NOT NULL. */
  private long insertMessage(long accountId, long folderId, long contentId) {
    return dsl.insertInto(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.ACCOUNT_ID, accountId)
        .set(EMAIL_MESSAGE.FOLDER_ID, folderId)
        .set(EMAIL_MESSAGE.IMAP_UID, System.nanoTime())
        .set(EMAIL_MESSAGE.MESSAGE_ID, "m-" + System.nanoTime())
        .set(EMAIL_MESSAGE.THREAD_ID, "th-" + System.nanoTime())
        .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
        .set(EMAIL_MESSAGE.SEEN, false)
        .returning(EMAIL_MESSAGE.ID)
        .fetchOne()
        .getId();
  }

  /** content_attachment: content_id·ordinal NOT NULL, content_hash 로 blob 연결. */
  private void insertAttachment(long contentId, int ordinal, String contentHash) {
    dsl.insertInto(CONTENT_ATTACHMENT)
        .set(CONTENT_ATTACHMENT.CONTENT_ID, contentId)
        .set(CONTENT_ATTACHMENT.ORDINAL, ordinal)
        .set(CONTENT_ATTACHMENT.FILENAME, "att.bin")
        .set(CONTENT_ATTACHMENT.CONTENT_HASH, contentHash)
        .execute();
  }

  private void insertBlob(String contentHash, String fileRef, OffsetDateTime lastAccessedAt) {
    dsl.insertInto(MAIL_ATTACHMENT_BLOB)
        .set(MAIL_ATTACHMENT_BLOB.LAST_ACCESSED_AT, lastAccessedAt)
        .set(MAIL_ATTACHMENT_BLOB.CONTENT_HASH, contentHash)
        .set(MAIL_ATTACHMENT_BLOB.FILE_REF, fileRef)
        .set(MAIL_ATTACHMENT_BLOB.SIZE_BYTES, 10L)
        .execute();
  }

  private void insertBlob(String contentHash, String fileRef) {
    dsl.insertInto(MAIL_ATTACHMENT_BLOB)
        .set(MAIL_ATTACHMENT_BLOB.CONTENT_HASH, contentHash)
        .set(MAIL_ATTACHMENT_BLOB.FILE_REF, fileRef)
        .set(MAIL_ATTACHMENT_BLOB.SIZE_BYTES, 10L)
        .execute();
  }

  private long insertCalendar(long ownerId, long externalAccountId) {
    return dsl.insertInto(CALENDAR)
        .set(CALENDAR.OWNER_ID, ownerId)
        .set(CALENDAR.NAME, "cal")
        .set(CALENDAR.COLOR, "#3b82f6")
        .set(CALENDAR.IS_DEFAULT, false)
        .set(CALENDAR.POSITION, 0)
        .set(CALENDAR.EXTERNAL_ACCOUNT_ID, externalAccountId)
        .set(CALENDAR.EXTERNAL_ID, "ext-" + System.nanoTime())
        .returning(CALENDAR.ID)
        .fetchOne()
        .getId();
  }

  private long insertEvent(long ownerId, long calendarId) {
    return dsl.insertInto(CALENDAR_EVENT)
        .set(CALENDAR_EVENT.OWNER_ID, ownerId)
        .set(CALENDAR_EVENT.CALENDAR_ID, calendarId)
        .set(CALENDAR_EVENT.TITLE, "evt")
        .set(CALENDAR_EVENT.STARTS_AT, OffsetDateTime.parse("2026-06-15T10:00:00Z"))
        .set(CALENDAR_EVENT.ENDS_AT, OffsetDateTime.parse("2026-06-15T11:00:00Z"))
        .set(CALENDAR_EVENT.ALL_DAY, false)
        .returning(CALENDAR_EVENT.ID)
        .fetchOne()
        .getId();
  }
}
