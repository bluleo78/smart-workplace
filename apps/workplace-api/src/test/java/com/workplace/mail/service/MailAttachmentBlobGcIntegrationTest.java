package com.workplace.mail.service;

import static com.workplace.jooq.Tables.CONTENT_ATTACHMENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_BLOB;
import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_PREVIEW;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.repository.ContentAttachmentRepository;
import com.workplace.mail.repository.MailAttachmentBlobRepository;
import com.workplace.mail.repository.MailAttachmentPreviewRepository;
import com.workplace.mail.repository.MailPreviewKey;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import com.workplace.support.TestFixtures;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.sql.Connection;
import java.sql.DriverManager;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * MailAttachmentBlobGcSweeper 통합 테스트.
 *
 * <p>비-@Transactional: sweeper 가 자체 트랜잭션(txTemplate)으로 커밋하므로, 검증은 커밋 후 상태를 보아야 한다.
 *
 * <p>Teeth(진짜 이빨): 파일 삭제까지 검증 — DB 행만 지우고 디스크가 남으면 FAIL.
 *
 * <p>seed 직전 {@code TenantContext.clear()} 로 ambient GUC 마스킹 방지(슬라이스② 교훈). RLS FORCE 테이블이므로 GUC 없이
 * autocommit INSERT 하면 tenant_id 기본값(NULL)이 들어가거나 RLS WITH CHECK 에 걸린다 — 따라서 seed 도 txTemplate(GUC
 * 주입) 안에서 실행한다.
 */
class MailAttachmentBlobGcIntegrationTest extends IntegrationTestBase {

  private static final long T = 1L;

  /**
   * 경합 테스트에서 다른 스레드가 행 잠금을 쥘 수 있는 최대 시간(ms). 스윕이 끝나면 바로 놓으므로 정상 경로는 이만큼 기다리지 않는다 — GC 가 잠긴 행을
   * 기다리면(회귀) 이 시간이 지나야 잠금이 풀려 「스윕이 끝나기 전에 잠금 시간이 다 됨」으로 잡힌다(WP-2211). 걸린 시간을 재지 않아 느린 CI 에서도 흔들리지
   * 않는다.
   */
  private static final long LOCK_HOLD_MS = 10_000L;

  @Autowired private MailAttachmentBlobGcSweeper sweeper;
  @Autowired private MailAttachmentBlobRepository blobRepo;
  @Autowired private MailAttachmentBlobStore blobStore;
  @Autowired private ContentAttachmentRepository contentAttachmentRepo;
  @Autowired private DSLContext dsl;
  @Autowired private MailAttachmentPreviewRepository previewRepo;

  /**
   * @AfterEach 에서 정리할 미리보기 해시(행 + 파일).
   */
  private final List<String> seededPreviewHashes = new ArrayList<>();

  /**
   * @AfterEach 에서 정리할 content_hash 목록.
   */
  private final List<String> seededHashes = new ArrayList<>();

  /**
   * @AfterEach 에서 정리할 디스크 파일 ref.
   */
  private final List<String> seededFileRefs = new ArrayList<>();

  /**
   * @AfterEach 에서 정리할 content_attachment id 목록.
   */
  private final List<Long> seededContentAttachmentIds = new ArrayList<>();

  /**
   * @AfterEach 에서 정리할 email_content id 목록.
   */
  private final List<Long> seededEmailContentIds = new ArrayList<>();

  /**
   * @AfterEach 에서 정리할 email_account id 목록(폴더·메일 행은 cascade).
   */
  private final List<Long> seededAccountIds = new ArrayList<>();

  /**
   * @AfterEach 에서 정리할 user id 목록(seedMailbox 가 만든 계정 주인 — 계정을 지운 뒤 지운다).
   */
  private final List<Long> seededUserIds = new ArrayList<>();

  @AfterEach
  void cleanup() {
    // ambient GUC 마스킹 방지
    TenantContext.clear();

    // DB 행 정리 — cleanupInTenant(IntegrationTestBase 헬퍼): GUC 주입 트랜잭션 안에서 삭제
    // FK 역순: content_attachment → email_content 순으로 정리
    if (!seededHashes.isEmpty()
        || !seededContentAttachmentIds.isEmpty()
        || !seededEmailContentIds.isEmpty()
        || !seededAccountIds.isEmpty()) {
      cleanupInTenant(
          T,
          () -> {
            if (!seededHashes.isEmpty()) {
              dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
                  .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.in(seededHashes))
                  .execute();
            }
            if (!seededContentAttachmentIds.isEmpty()) {
              dsl.deleteFrom(CONTENT_ATTACHMENT)
                  .where(CONTENT_ATTACHMENT.ID.in(seededContentAttachmentIds))
                  .execute();
            }
            if (!seededAccountIds.isEmpty()) {
              // email_message 가 email_content 를 참조하므로 먼저 지운다(계정 삭제가 폴더·메일 행을 cascade).
              dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.in(seededAccountIds)).execute();
            }
            if (!seededUserIds.isEmpty()) {
              dsl.deleteFrom(USER).where(USER.ID.in(seededUserIds)).execute();
            }
            if (!seededEmailContentIds.isEmpty()) {
              dsl.deleteFrom(EMAIL_CONTENT)
                  .where(EMAIL_CONTENT.ID.in(seededEmailContentIds))
                  .execute();
            }
          });
    }
    // 미리보기 행·파일 정리
    if (!seededPreviewHashes.isEmpty()) {
      cleanupInTenant(
          T,
          () ->
              dsl.deleteFrom(MAIL_ATTACHMENT_PREVIEW)
                  .where(MAIL_ATTACHMENT_PREVIEW.CONTENT_HASH.in(seededPreviewHashes))
                  .execute());
      for (String h : seededPreviewHashes) {
        seededFileRefs.add(new MailPreviewKey(T, h).previewRef());
      }
      seededPreviewHashes.clear();
    }
    // 디스크 파일 best-effort 정리
    for (String ref : seededFileRefs) {
      try {
        Files.deleteIfExists(blobStore.resolve(ref));
      } catch (Exception ignored) {
      }
    }
    seededHashes.clear();
    seededFileRefs.clear();
    seededContentAttachmentIds.clear();
    seededEmailContentIds.clear();
    seededAccountIds.clear();
    seededUserIds.clear();
  }

  /** refcount-0 blob — content_attachment 미참조 → sweepTenant 후 DB 행 + 디스크 파일 모두 삭제됨. */
  @Test
  @DisplayName("refcount-0 blob: DB 행 + 디스크 파일 삭제(teeth)")
  void refcount0_blob_행과_파일_삭제() {
    // ── seed: ambient GUC 마스킹 방지 → 먼저 clear
    TenantContext.clear();

    // blobStore.store 는 디스크 파일 기록 → 이후 DB insertIfAbsent(GUC 필요)
    String ref = blobStore.store(T, "orphan-gc-hash", "x".getBytes());
    seededFileRefs.add(ref); // AfterEach 백스톱

    // GUC 주입 트랜잭션 안에서 DB 행 삽입
    TenantContext.set(T);
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              blobRepo.insertIfAbsent("orphan-gc-hash", ref, 1L);
              // 참조 0 퇴거는 최근 접근이 없을 때만이라(WP-2209) 유예 시간보다 오래전으로 당긴다.
              ageBlob("orphan-gc-hash", Duration.ofHours(2));
            });
    seededHashes.add("orphan-gc-hash");

    // blob 행 + 파일 존재 사전 확인
    assertThat(blobRepo.findByHash("orphan-gc-hash")).isPresent();
    assertThat(Files.exists(blobStore.resolve(ref))).isTrue();

    // ── sweepTenant 실행 (GUC 주입 필요)
    // sweepTenant 내부가 txTemplate 으로 GUC 를 자체 주입하므로 TenantContext.set 은 TenantContext 레지스트리용
    TenantContext.set(T);
    try {
      sweeper.sweepTenant();
    } finally {
      TenantContext.clear();
    }

    // ── 검증: DB 행 삭제
    assertThat(blobRepo.findByHash("orphan-gc-hash")).as("refcount-0 blob DB 행이 삭제되어야 함").isEmpty();

    // ── 검증: 디스크 파일 삭제 (teeth)
    assertThat(Files.exists(blobStore.resolve(ref)))
        .as("refcount-0 blob 디스크 파일이 삭제되어야 함 (teeth)")
        .isFalse();

    // 이미 지워졌으므로 AfterEach 정리 목록에서 제거
    seededHashes.remove("orphan-gc-hash");
    seededFileRefs.remove(ref);
  }

  /** 묶음 크기보다 많은 refcount-0 blob 도 한 회차에 행·파일이 모두 지워진다(WP-2205 — 묶음 크기 2 로 3건). */
  @Test
  void 묶음보다_많은_대상도_한_회차에_모두_지운다() {
    TenantContext.clear();
    List<String> hashes = new ArrayList<>();
    List<String> refs = new ArrayList<>();
    for (int i = 0; i < 3; i++) {
      String h = "batch-gc-" + UUID.randomUUID();
      String ref = blobStore.store(T, h, "x".getBytes());
      hashes.add(h);
      refs.add(ref);
      seededFileRefs.add(ref);
      seededHashes.add(h);
    }
    TenantContext.set(T);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                for (int i = 0; i < 3; i++) {
                  blobRepo.insertIfAbsent(hashes.get(i), refs.get(i), 1L);
                  ageBlob(hashes.get(i), Duration.ofHours(2)); // 참조 0 유예 시간보다 오래전
                }
              });
      sweeper.sweepTenant(2);
    } finally {
      TenantContext.clear();
    }

    for (int i = 0; i < 3; i++) {
      assertThat(blobRepo.findByHash(hashes.get(i))).as("묶음을 넘는 blob 행도 삭제").isEmpty();
      assertThat(Files.exists(blobStore.resolve(refs.get(i)))).as("묶음을 넘는 blob 파일도 삭제").isFalse();
    }
  }

  /**
   * 참조 있고(content_attachment.content_hash = H) 최근 접근된 blob → sweepTenant 후 반드시 보존.
   *
   * <p>이 테스트는 "GC 가 살아있는 blob 을 지우면 안 된다"는 핵심 불변을 검증한다. refcount predicate 가 항상-true 버그를 가지거나, TTL
   * 계산이 잘못되어 최근 blob 을 만료시키면 이 테스트가 FAIL 한다.
   *
   * <p>Teeth: blobRepo.findByHash(H) present + Files.exists(file) true.
   */
  @Test
  @DisplayName("참조있고_최근접근_blob_은_보존된다")
  void 참조있고_최근접근_blob_은_보존된다() {
    TenantContext.clear();

    final String H = "retained-referenced-gc-hash-" + System.nanoTime();
    final byte[] data = "keep-me".getBytes();

    // ── 디스크 파일 먼저 기록 (blobStore.store 는 GUC 불필요) ──────────────
    String ref = blobStore.store(T, H, data);
    seededFileRefs.add(ref);

    // ── GUC 주입 트랜잭션 안에서 DB 행 삽입 ──────────────────────────────────
    TenantContext.set(T);
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              // 1) email_content 행 (content_attachment FK 부모)
              long contentId =
                  dsl.insertInto(EMAIL_CONTENT)
                      .set(EMAIL_CONTENT.TENANT_ID, T)
                      .set(EMAIL_CONTENT.MESSAGE_ID, "msg-" + H + "@test.local")
                      .set(EMAIL_CONTENT.THREAD_ID, "thread-" + H)
                      .returning(EMAIL_CONTENT.ID)
                      .fetchOne()
                      .getId();
              seededEmailContentIds.add(contentId);

              // 2) content_attachment 행 — content_hash = H (refcount > 0 의 근거)
              long caId =
                  contentAttachmentRepo.findOrCreate(
                      contentId, 0, "keep.txt", "text/plain", (long) data.length, null);
              contentAttachmentRepo.setContentHashIfNull(caId, H);
              seededContentAttachmentIds.add(caId);

              // 3) mail_attachment_blob 행 — last_accessed_at = now() (TTL 미만)
              blobRepo.insertIfAbsent(H, ref, (long) data.length);
            });
    seededHashes.add(H);

    // 사전 확인: blob 행 + 파일 존재
    assertThat(blobRepo.findByHash(H)).as("sweep 전 blob 행 존재").isPresent();
    assertThat(Files.exists(blobStore.resolve(ref))).as("sweep 전 파일 존재").isTrue();

    // ── sweepTenant 실행 ───────────────────────────────────────────────────
    TenantContext.set(T);
    try {
      sweeper.sweepTenant();
    } finally {
      TenantContext.clear();
    }

    // ── 검증: 참조 있고 최근 접근된 blob 은 보존되어야 함 ──────────────────
    assertThat(blobRepo.findByHash(H)).as("참조 있는 최근 blob — DB 행이 보존되어야 함 (teeth)").isPresent();
    assertThat(Files.exists(blobStore.resolve(ref)))
        .as("참조 있는 최근 blob — 디스크 파일이 보존되어야 함 (teeth)")
        .isTrue();
  }

  /**
   * 회귀: orphan-file 백스톱은 <b>메일 세그먼트 안</b>만 훑어야 한다.
   *
   * <p>baseDir 가 통합 스토리지 루트(`workplace.storage.root-dir`)라, 스윕 루트를 `tenant-{id}` 로 잡으면 Drive·메시징·위키
   * 첨부까지 "DB(mail_attachment_blob)에 없는 고아"로 판정돼 삭제된다. 운영에서 업로드 파일 전량이 업로드 약 1시간 뒤 소실됐다.
   *
   * <p>Teeth: mtime 을 유예(1시간) 밖으로 backdate 한다. backdate 없이는 유예 때문에 버그가 있어도 파일이 살아남아 가짜 통과가 난다.
   */
  @Test
  @DisplayName("메일 세그먼트 밖 파일(tenant-N/files/...)은 orphan 스윕이 삭제하지 않는다")
  void 메일_세그먼트_밖_파일은_보존된다() throws Exception {
    TenantContext.clear();

    // 통합 스토리지 루트 하위 · 메일 세그먼트 밖 — Drive 업로드 모사
    Path outside =
        blobStore.baseDir().resolve("tenant-" + T).resolve("files/2026-07-25/drive-blob.bin");
    Files.createDirectories(outside.getParent());
    Files.write(outside, "drive-file".getBytes());
    Files.setLastModifiedTime(outside, FileTime.from(Instant.now().minusSeconds(7200)));

    try {
      assertThat(Files.exists(outside)).as("sweep 전 파일 존재").isTrue();

      TenantContext.set(T);
      try {
        sweeper.sweepTenant();
      } finally {
        TenantContext.clear();
      }

      assertThat(Files.exists(outside)).as("메일 첨부 GC 는 메일 세그먼트 밖 파일을 건드리면 안 됨 (teeth)").isTrue();
    } finally {
      Files.deleteIfExists(outside);
    }
  }

  /** TTL 초과(last_accessed_at 8일 전) blob → evict. */
  @Test
  @DisplayName("TTL 초과 blob(8일 전 접근): DB 행 + 디스크 파일 삭제")
  void ttl_초과_blob_evict() {
    TenantContext.clear();

    String ref = blobStore.store(T, "ttl-expired-gc-hash", "old".getBytes());
    seededFileRefs.add(ref);

    TenantContext.set(T);
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              blobRepo.insertIfAbsent("ttl-expired-gc-hash", ref, 3L);
              // last_accessed_at 을 8일 전으로 강제 업데이트
              dsl.execute(
                  "UPDATE mail_attachment_blob SET last_accessed_at = now() - interval '8 days'"
                      + " WHERE content_hash = 'ttl-expired-gc-hash'");
            });
    seededHashes.add("ttl-expired-gc-hash");

    // 파일·DB 행 사전 확인
    assertThat(blobRepo.findByHash("ttl-expired-gc-hash")).isPresent();
    assertThat(Files.exists(blobStore.resolve(ref))).isTrue();

    TenantContext.set(T);
    try {
      sweeper.sweepTenant();
    } finally {
      TenantContext.clear();
    }

    // DB 행 삭제
    assertThat(blobRepo.findByHash("ttl-expired-gc-hash")).as("TTL 초과 blob DB 행 삭제").isEmpty();
    // 디스크 파일 삭제 (teeth)
    assertThat(Files.exists(blobStore.resolve(ref))).as("TTL 초과 blob 디스크 파일 삭제 (teeth)").isFalse();

    seededHashes.remove("ttl-expired-gc-hash");
    seededFileRefs.remove(ref);
  }

  /**
   * 다른 트랜잭션이 blob 을 접근(touch)해 행 잠금을 쥐고 있으면, GC 는 그 행을 기다리지 않고 건너뛰어 지우지 않아야 한다(WP-2209 → WP-2211 부터
   * 건너뜀).
   *
   * <p>예전 구현은 SELECT 가 잠금 없이 대상을 고르고 id DELETE 가 잠금을 기다린 뒤 그대로 지워, 방금 쓰인 blob 의 행·파일을 잃었다.
   */
  @Test
  @DisplayName("고른 뒤 접근된 blob 은 행과 파일이 남는다")
  void 고른_뒤_접근된_blob_은_행과_파일이_남는다() throws Exception {
    TenantContext.clear();
    final String hash = "race-touched-gc-hash-" + System.nanoTime();
    String ref = blobStore.store(T, hash, "racy".getBytes());
    seededFileRefs.add(ref);

    seededHashes.add(hash); // 시드가 중간에 실패해도 커밋된 행이 정리되게 먼저 올린다
    TenantContext.set(T);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                // refcount-0 로 지워지지 않게 이 해시를 참조하는 content_attachment 를 둔다 — TTL 만으로 대상이 된다.
                seedReferencingContent(hash);
                blobRepo.insertIfAbsent(hash, ref, 4L);
                ageBlob(hash, Duration.ofDays(8));
              });
    } finally {
      TenantContext.clear();
    }

    // 다른 스레드가 touch 로 행 잠금을 쥔 채 기다렸다가 커밋하는 동안 스윕한다 — GC 는 잠긴 행을 기다리지 않고 건너뛴다(WP-2211).
    boolean skipped = sweepWhileLocked(() -> blobRepo.touch(hash));
    assertThat(skipped).as("GC 는 잠긴 행을 기다리지 않고 건너뛴다(WP-2211)").isTrue();

    TenantContext.set(T);
    try {
      assertThat(blobRepo.findByHash(hash)).as("고른 뒤 접근된 blob 행은 남아야 함").isPresent();
    } finally {
      TenantContext.clear();
    }
    assertThat(Files.exists(blobStore.resolve(ref))).as("고른 뒤 접근된 blob 파일은 남아야 함").isTrue();
  }

  /**
   * 참조가 0 인 blob 을 다른 트랜잭션이 touch 하고 같은 트랜잭션에서 그 해시를 새로 참조하면(보낸 메일 기록 {@code
   * MailSentAttachmentRecorder.record} 의 순서), GC 는 그 잠긴 행을 건너뛰어 지우지 않아야 한다(WP-2209 리뷰 지적 → WP-2211
   * 부터 건너뜀).
   *
   * <p>잠금이 풀린 뒤 회차에서는 touch 로 바뀐 마지막 접근이 참조 0 유예에 걸리고 새 참조도 보여 판정에서 빠진다.
   */
  @Test
  @DisplayName("참조 0 blob 을 고른 뒤 touch·새 참조가 생기면 행과 파일이 남는다")
  void 참조0_blob_을_고른_뒤_touch_와_새_참조가_생기면_남는다() throws Exception {
    TenantContext.clear();
    final String hash = "race-ref0-gc-hash-" + System.nanoTime();
    String ref = seedAgedUnreferencedBlob(hash);

    boolean skipped =
        sweepWhileLocked(
            () -> {
              // 보낸 메일 기록처럼 touch 뒤 같은 트랜잭션에서 그 해시를 참조하는 첨부를 만든다.
              blobRepo.touch(hash);
              seedReferencingContent(hash);
            });

    assertRaceSurvived(hash, ref, skipped);
  }

  /**
   * 참조가 0 인 blob 과 같은 바이트를 새 첨부가 저장해 {@code insertIfAbsent} 로 같은 해시를 다시 등록하고 그 해시를 참조하면(첫 다운로드
   * {@code MailAttachmentService.registerCache}·보낸 메일 기록의 새 파일 갈래), GC 는 그 잠긴 행을 건너뛰어 지우지 않아야
   * 한다(WP-2209 리뷰 반려 — 이슈 본문의 바로 그 경합, WP-2211 부터 건너뜀).
   *
   * <p>등록이 「충돌 시 아무것도 안 함」이면 행을 잠그지 않아 GC 가 건너뛰지 않는다. 그래서 등록 충돌 때도 마지막 접근 시각을 갱신해(행 잠금) touch 와 같은
   * 경로에 태운다.
   */
  @Test
  @DisplayName("참조 0 blob 을 고른 뒤 같은 해시가 다시 등록·참조되면 행과 파일이 남는다")
  void 참조0_blob_을_고른_뒤_같은_해시가_다시_등록되고_참조되면_남는다() throws Exception {
    TenantContext.clear();
    final String hash = "race-reinsert-gc-hash-" + System.nanoTime();
    String ref = seedAgedUnreferencedBlob(hash);

    boolean skipped =
        sweepWhileLocked(
            () -> {
              // 새 첨부가 같은 바이트를 저장한 뒤 등록하고(충돌 — 기존 행) 그 해시를 참조한다.
              blobRepo.insertIfAbsent(hash, ref, 4L);
              seedReferencingContent(hash);
            });

    assertRaceSurvived(hash, ref, skipped);
  }

  /**
   * 여러 blob 을 차례로 잠그는 트랜잭션(보낸 메일 기록 {@code MailSentAttachmentRecorder.record} — A 를 touch 한 뒤 B 를
   * touch·등록)과 GC 묶음 삭제가 동시에 돌아도 교착(40P01)이 나지 않아야 한다(WP-2211).
   *
   * <p>예전 한 문장 DELETE 는 먼저 읽힌 B 를 잠근 뒤 A 에서 기록 트랜잭션을 기다리고, 기록 트랜잭션은 B 에서 DELETE 를 기다려 교착 고리가 생겼다. 그
   * 문장은 (tenant_id, content_hash) 고유 인덱스를 따라 해시 순서로 행을 읽으므로, B 의 해시가 A 보다 앞서게 짓고 먼저 시드해(힙·id 순서로도
   * 앞) 어느 계획이든 B 가 먼저 잠기게 한다. 기록 쪽은 GC 가 끝났거나 잠금 대기에 들어간 것을 {@code pg_stat_activity} 로 확인한 뒤에야 B 를
   * 건드린다 — 고정 대기 없이 두 순서를 정확히 맞춘다.
   */
  @Test
  @DisplayName("여러 blob 을 잠그는 트랜잭션과 GC 묶음 삭제가 교착하지 않는다")
  void 여러_blob_을_잠그는_트랜잭션과_GC_묶음_삭제가_교착하지_않는다() throws Exception {
    TenantContext.clear();
    long seq = System.nanoTime();
    // B 의 해시를 A 보다 앞서게 짓는다("1" < "2") — 수정 전 DELETE 가 해시 인덱스 순서로 읽어 B 를 먼저 잠그게.
    final String hashB = "deadlock-gc-hash-" + seq + "-1";
    final String hashA = "deadlock-gc-hash-" + seq + "-2";
    // B 를 먼저 넣어 힙(그리고 id·마지막 접근) 순서에서도 앞에 둔다 — 계획이 바뀌어도 B 가 먼저 읽히게.
    seedAgedUnreferencedBlob(hashB);
    String refA = seedAgedUnreferencedBlob(hashA);

    AtomicReference<Throwable> recorderError = new AtomicReference<>();
    AtomicReference<Throwable> gcError = new AtomicReference<>();
    AtomicReference<String> restoredRefB = new AtomicReference<>();
    CountDownLatch touchedA = new CountDownLatch(1);
    CountDownLatch proceed = new CountDownLatch(1);

    // 기록 트랜잭션: A 를 잠근 채 메인 신호를 기다렸다가 B 를 touch(없으면 다시 저장·등록) 하고 커밋 — record() 의 갈래와 같다.
    Thread recorder =
        new Thread(
            () -> {
              TenantContext.set(T); // 스레드 로컬이라 이 스레드에서 따로 세운다
              try {
                new TransactionTemplate(txManager)
                    .executeWithoutResult(
                        status -> {
                          blobRepo.touch(hashA);
                          touchedA.countDown();
                          try {
                            if (!proceed.await(15, TimeUnit.SECONDS)) {
                              throw new IllegalStateException("메인 신호를 받지 못함");
                            }
                          } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(e);
                          }
                          if (!blobRepo.touch(hashB)) {
                            String ref = blobStore.store(T, hashB, "racy".getBytes());
                            restoredRefB.set(ref);
                            blobRepo.insertIfAbsent(hashB, ref, 4L);
                          }
                        });
              } catch (Throwable t) {
                recorderError.set(t);
              } finally {
                touchedA.countDown();
                TenantContext.clear();
              }
            });
    Thread gc =
        new Thread(
            () -> {
              try {
                sweep();
              } catch (Throwable t) {
                gcError.set(t);
              }
            });

    recorder.start();
    // 테스트 풀은 최대 2개라 기록·GC 두 스레드가 다 쓴다 — 대기 관측은 풀 밖의 소유자 롤 커넥션으로 한다(RowLockWaits 와 같은 이유).
    var db = PostgresTestContainer.INSTANCE;
    try (Connection observer =
        DriverManager.getConnection(db.getJdbcUrl(), db.getUsername(), db.getPassword())) {
      assertThat(touchedA.await(10, TimeUnit.SECONDS)).as("기록 트랜잭션이 A 를 잠가야 함").isTrue();
      gc.start();
      // GC 가 끝나거나 blob 잠금 대기에 들 때까지 50ms 간격으로 본다(최대 10초).
      long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
      while (gc.isAlive() && !blobLockWaitExists(observer) && System.nanoTime() < deadline) {
        Thread.sleep(50);
      }
    } finally {
      proceed.countDown();
      recorder.join(30_000);
      gc.join(30_000); // 시작 전 스레드의 join 은 바로 돌아온다
    }
    assertThat(recorder.isAlive()).as("기록 스레드가 끝나야 함").isFalse();
    assertThat(gc.isAlive()).as("GC 스레드가 끝나야 함").isFalse();
    if (restoredRefB.get() != null) {
      seededFileRefs.add(restoredRefB.get()); // 다시 저장한 B 파일도 정리
    }

    assertThat(recorderError.get()).as("기록 트랜잭션은 교착(40P01) 없이 끝나야 함").isNull();
    assertThat(gcError.get()).as("GC 는 교착(40P01) 없이 끝나야 함").isNull();
    TenantContext.set(T);
    try {
      assertThat(blobRepo.findByHash(hashA)).as("기록 트랜잭션이 잠근 A 행은 남아야 함").isPresent();
      // 지워졌다면 기록 트랜잭션이 다시 등록했으므로 어느 쪽이든 행이 있어야 한다.
      assertThat(blobRepo.findByHash(hashB)).as("B 행은 남았거나 다시 등록돼야 함").isPresent();
    } finally {
      TenantContext.clear();
    }
    assertThat(Files.exists(blobStore.resolve(refA))).as("A 파일은 남아야 함").isTrue();
  }

  /**
   * 이 DB 에서 다른 세션이 blob 표 문장으로(소유자 롤 관측 커넥션이라 모든 세션의 대기가 보인다) 행 잠금을 기다리는지 본다 — 다른 스케줄 작업의 무관한 대기에
   * 속지 않게 blob 표를 건드리는 활성 문장만 센다.
   */
  private static boolean blobLockWaitExists(Connection observer) {
    return DSL.using(observer, SQLDialect.POSTGRES)
        .fetchExists(
            DSL.selectOne()
                .from(DSL.table(DSL.name("pg_catalog", "pg_stat_activity")))
                .where(DSL.field(DSL.name("wait_event_type")).eq("Lock"))
                .and(DSL.field(DSL.name("state")).eq("active"))
                .and(DSL.field(DSL.name("datname")).eq(DSL.field("current_database()")))
                .and(DSL.field(DSL.name("pid")).ne(DSL.field("pg_backend_pid()")))
                .and(
                    DSL.field(DSL.name("query"), String.class)
                        .likeIgnoreCase("%mail_attachment_blob%")));
  }

  /**
   * 참조 없는 blob 을 저장·등록하고 마지막 접근을 참조 0 유예(1시간)보다 오래전(2시간 전)으로 당긴다 — 참조 0 으로 퇴거 대상이 된다.
   *
   * @return 저장한 파일 ref
   */
  private String seedAgedUnreferencedBlob(String hash) {
    String ref = blobStore.store(T, hash, "racy".getBytes());
    seededFileRefs.add(ref);
    seededHashes.add(hash);
    TenantContext.set(T);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                blobRepo.insertIfAbsent(hash, ref, 4L);
                ageBlob(hash, Duration.ofHours(2));
              });
    } finally {
      TenantContext.clear();
    }
    return ref;
  }

  /** 경합 테스트 공통 단언 — GC 가 잠긴 행을 기다리지 않고 건너뛰었고(WP-2211), 그 뒤에도 행·파일이 남았다. */
  private void assertRaceSurvived(String hash, String ref, boolean skipped) {
    assertThat(skipped).as("GC 는 잠긴 행을 기다리지 않고 건너뛴다(WP-2211)").isTrue();
    TenantContext.set(T);
    try {
      assertThat(blobRepo.findByHash(hash)).as("새로 참조된 blob 행은 남아야 함").isPresent();
    } finally {
      TenantContext.clear();
    }
    assertThat(Files.exists(blobStore.resolve(ref))).as("새로 참조된 blob 파일은 남아야 함").isTrue();
  }

  /**
   * 다른 스레드에서 한 트랜잭션으로 {@code writesInTx}(blob 행을 잠그는 쓰기 — touch·등록 등)를 한 뒤, 스윕이 끝날 때까지(최대 {@link
   * #LOCK_HOLD_MS}) 잠금을 쥐었다가 커밋한다. 그 잠금 구간 안에서 스윕을 돌린다.
   *
   * @return 스윕이 잠금을 쥔 채로 끝났는지 — true 면 GC 가 잠긴 행을 기다리지 않고 건너뛴 것이다. GC 가 기다리면 스윕이 끝나지 않아 잠금 시간이 다 된
   *     뒤에야 커밋되므로 false 다(WP-2211). 시간을 재지 않아 느린 실행에도 흔들리지 않는다.
   */
  private boolean sweepWhileLocked(Runnable writesInTx) throws InterruptedException {
    AtomicReference<Throwable> toucherError = new AtomicReference<>();
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch swept = new CountDownLatch(1);
    AtomicBoolean releasedBySweep = new AtomicBoolean();
    Thread toucher =
        new Thread(
            () -> {
              TenantContext.set(T); // 스레드 로컬이라 이 스레드에서 따로 세운다
              try {
                new TransactionTemplate(txManager)
                    .executeWithoutResult(
                        status -> {
                          writesInTx.run();
                          locked.countDown();
                          try {
                            // 스윕이 끝났다는 신호를 받아야 놓는다 — 시간 안에 못 받으면 GC 가 이 잠금을 기다린 것이다.
                            releasedBySweep.set(swept.await(LOCK_HOLD_MS, TimeUnit.MILLISECONDS));
                          } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                          }
                        });
              } catch (Throwable t) {
                toucherError.set(t); // 스레드 안 실패가 "행 없음" 으로만 보이지 않게 담아 둔다
              } finally {
                locked.countDown();
                TenantContext.clear();
              }
            });
    toucher.start();
    try {
      assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
      sweep();
    } finally {
      swept.countDown();
      toucher.join();
    }
    assertThat(toucherError.get()).as("touch 스레드는 예외 없이 끝나야 함").isNull();
    return releasedBySweep.get();
  }

  /**
   * {@code hash} 를 참조하는 메일 본문(email_content)과 첨부(content_attachment) 한 쌍을 만들고 정리 목록에 올린다(트랜잭션 안에서
   * 부른다).
   *
   * @return 만든 email_content id
   */
  private long seedReferencingContent(String hash) {
    long contentId =
        dsl.insertInto(EMAIL_CONTENT)
            .set(EMAIL_CONTENT.TENANT_ID, T)
            .set(EMAIL_CONTENT.MESSAGE_ID, "msg-" + hash + "@test.local")
            .set(EMAIL_CONTENT.THREAD_ID, "thread-" + hash)
            .returning(EMAIL_CONTENT.ID)
            .fetchOne()
            .getId();
    seededEmailContentIds.add(contentId);
    long caId = contentAttachmentRepo.findOrCreate(contentId, 0, "a.txt", "text/plain", 4L, null);
    contentAttachmentRepo.setContentHashIfNull(caId, hash);
    seededContentAttachmentIds.add(caId);
    return contentId;
  }

  /** blob 의 마지막 접근 시각을 {@code ago} 만큼 앞으로 당긴다(트랜잭션 안에서 부른다). */
  private void ageBlob(String hash, Duration ago) {
    dsl.update(MAIL_ATTACHMENT_BLOB)
        .set(MAIL_ATTACHMENT_BLOB.LAST_ACCESSED_AT, OffsetDateTime.now().minus(ago))
        .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(hash))
        .execute();
  }

  /**
   * 로컬 보낸 메일(imap_uid·provider_message_id 모두 NULL)의 첨부 blob 은 TTL 이 지나도 남는다(WP-574) — 원본 서버에 다시 받을
   * 좌표가 없는 유일 사본이라서. localSent() 가 삭제 문장의 안쪽 선택·바깥 조건 양쪽에서 같은 표를 상관 참조하므로, 잘못 풀리면 유일 사본을 영영 잃는다.
   */
  @Test
  @DisplayName("로컬 보낸 메일 첨부 blob 은 TTL 초과여도 행과 파일이 남는다")
  void 로컬_보낸_메일_첨부_blob_은_TTL_초과여도_남는다() {
    String hash = "local-sent-gc-hash-" + System.nanoTime();
    String ref = seedExpiredBlobWithMessage(hash, null);

    sweep();

    TenantContext.set(T);
    try {
      assertThat(blobRepo.findByHash(hash)).as("로컬 보낸 메일 blob 행은 남아야 함 (teeth)").isPresent();
    } finally {
      TenantContext.clear();
    }
    assertThat(Files.exists(blobStore.resolve(ref))).as("로컬 보낸 메일 blob 파일은 남아야 함").isTrue();
  }

  /** 대조군: 같은 구성에서 imap_uid 가 있으면(서버에서 다시 받을 수 있음) TTL 초과 blob 은 퇴거된다 — 위 테스트가 이빨이 있음을 보인다. */
  @Test
  @DisplayName("수신 메일(imap_uid 있음) 첨부 blob 은 TTL 초과면 퇴거된다")
  void 수신_메일_첨부_blob_은_TTL_초과면_퇴거된다() {
    String hash = "received-gc-hash-" + System.nanoTime();
    String ref = seedExpiredBlobWithMessage(hash, 777L);

    sweep();

    TenantContext.set(T);
    try {
      assertThat(blobRepo.findByHash(hash)).as("수신 메일 TTL 초과 blob 행은 삭제").isEmpty();
    } finally {
      TenantContext.clear();
    }
    assertThat(Files.exists(blobStore.resolve(ref))).as("수신 메일 TTL 초과 blob 파일은 삭제").isFalse();
  }

  /**
   * 메일 한 통(imapUid 가 null 이면 로컬 보낸 메일) + 그 첨부(content_attachment, 해시 참조) + 8일 전 접근한 blob 을 만들고
   * file_ref 를 돌려준다.
   */
  private String seedExpiredBlobWithMessage(String hash, Long imapUid) {
    TenantContext.clear();
    String ref = blobStore.store(T, hash, "sent".getBytes());
    seededFileRefs.add(ref);
    seededHashes.add(hash);

    TenantContext.set(T);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                long[] box = TestFixtures.seedMailbox(dsl, hash + "@corp.test");
                seededUserIds.add(box[0]);
                seededAccountIds.add(box[1]);
                long contentId = seedReferencingContent(hash);
                dsl.insertInto(EMAIL_MESSAGE)
                    .set(EMAIL_MESSAGE.TENANT_ID, T)
                    .set(EMAIL_MESSAGE.ACCOUNT_ID, box[1])
                    .set(EMAIL_MESSAGE.FOLDER_ID, box[2])
                    .set(EMAIL_MESSAGE.IMAP_UID, imapUid)
                    .set(EMAIL_MESSAGE.THREAD_ID, "t-" + hash)
                    .set(EMAIL_MESSAGE.FROM_ADDRESS, "me@corp.test")
                    .set(EMAIL_MESSAGE.TO_ADDRESSES, "you@corp.test")
                    .set(EMAIL_MESSAGE.SENT_AT, OffsetDateTime.now())
                    .set(EMAIL_MESSAGE.CONTENT_ID, contentId)
                    .execute();
                blobRepo.insertIfAbsent(hash, ref, 4L);
                ageBlob(hash, Duration.ofDays(8));
              });
    } finally {
      TenantContext.clear();
    }
    return ref;
  }

  // ── 미리보기 PDF(WP-432) ──

  /**
   * 미리보기 PDF 는 mail 세그먼트 밖({@code mail-preview})이라 고아 파일 스윕(mail_attachment_blob 에 없는 파일 삭제)이 지우지
   * 않는다. 지우면 READY 행이 "PDF 유실 → 재변환"을 끝없이 반복한다.
   *
   * <p>Teeth: mtime 을 유예(1시간) 밖으로 backdate.
   */
  @Test
  void 고아_파일_스윕은_미리보기_파일을_지우지_않는다() throws Exception {
    TenantContext.clear();
    String h = newPreviewHash();
    blobStore.storePreview(new MailPreviewKey(T, h), "%PDF-1.7 keep".getBytes());
    Path file = blobStore.resolve(new MailPreviewKey(T, h).previewRef());
    Files.setLastModifiedTime(file, FileTime.from(Instant.now().minusSeconds(7200)));

    TenantContext.set(T);
    try {
      sweeper.sweepOrphanFiles(T);
    } finally {
      TenantContext.clear();
    }

    assertThat(file).as("고아 파일 스윕이 미리보기 파일을 지우면 안 됨 (teeth)").exists();
  }

  @Test
  void 참조가_없어진_해시의_미리보기는_GC_가_행과_파일을_지운다() {
    TenantContext.clear();
    String h = newPreviewHash();
    seedReadyPreview(h, false);
    Path file = blobStore.resolve(new MailPreviewKey(T, h).previewRef());
    assertThat(file).exists();

    sweep();

    assertThat(previewRow(h)).as("참조 없는 미리보기 행 삭제").isFalse();
    assertThat(file).as("참조 없는 미리보기 파일 삭제 (teeth)").doesNotExist();
  }

  @Test
  void 참조가_남은_해시의_미리보기는_GC_가_남긴다() {
    TenantContext.clear();
    String h = newPreviewHash();
    seedReadyPreview(h, true);
    Path file = blobStore.resolve(new MailPreviewKey(T, h).previewRef());

    sweep();

    assertThat(previewRow(h)).as("참조가 남은 미리보기 행 보존").isTrue();
    assertThat(file).as("참조가 남은 미리보기 파일 보존").exists();
  }

  /** 묶음 크기보다 많은 참조 없는 미리보기가 한 회차에 모두 지워지고, 참조 있는 행·유효 리스 CONVERTING 행은 남는다(WP-2205 리뷰 후속). */
  @Test
  void 묶음보다_많은_참조_없는_미리보기도_한_회차에_모두_지운다() {
    TenantContext.clear();
    List<String> gone = new ArrayList<>();
    for (int i = 0; i < 5; i++) {
      String h = newPreviewHash();
      seedReadyPreview(h, false);
      gone.add(h);
    }
    String kept = newPreviewHash();
    seedReadyPreview(kept, true);
    String converting = newPreviewHash();
    TenantContext.set(T);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status ->
                  assertThat(
                          previewRepo.claim(
                              new MailPreviewKey(T, converting),
                              T,
                              "v1",
                              Duration.ofMinutes(3),
                              3,
                              Duration.ofMinutes(10),
                              true))
                      .isPresent());
      sweeper.sweepTenant(2);
    } finally {
      TenantContext.clear();
    }

    for (String h : gone) {
      assertThat(previewRow(h)).as("참조 없는 미리보기 행 삭제").isFalse();
      assertThat(blobStore.resolve(new MailPreviewKey(T, h).previewRef())).doesNotExist();
    }
    assertThat(previewRow(kept)).as("참조 있는 행 보존").isTrue();
    assertThat(previewRow(converting)).as("유효 리스 CONVERTING 보존").isTrue();
  }

  /** blob 행 수가 묶음 크기보다 많아도 DB 에 있는 파일은 남고 고아 파일만 지운다(키셋 페이징, WP-2205 리뷰 후속). */
  @Test
  void blob_행이_묶음보다_많아도_DB_파일은_남고_고아_파일만_지운다() throws Exception {
    TenantContext.clear();
    List<String> refs = new ArrayList<>();
    for (int i = 0; i < 5; i++) {
      String h = "page-gc-" + UUID.randomUUID();
      String ref = blobStore.store(T, h, "x".getBytes());
      Files.setLastModifiedTime(
          blobStore.resolve(ref), FileTime.from(Instant.now().minusSeconds(7200)));
      refs.add(ref);
      seededFileRefs.add(ref);
      seededHashes.add(h);
    }
    String orphanRef = blobStore.store(T, "page-gc-orphan-" + UUID.randomUUID(), "o".getBytes());
    seededFileRefs.add(orphanRef);
    Path orphan = blobStore.resolve(orphanRef);
    Files.setLastModifiedTime(orphan, FileTime.from(Instant.now().minusSeconds(7200)));
    TenantContext.set(T);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                for (int i = 0; i < 5; i++) {
                  blobRepo.insertIfAbsent(
                      seededHashes.get(seededHashes.size() - 5 + i), refs.get(i), 1L);
                }
              });
      sweeper.sweepOrphanFiles(T, 2);
    } finally {
      TenantContext.clear();
    }

    for (String ref : refs) {
      assertThat(blobStore.resolve(ref)).as("DB 에 있는 파일 보존").exists();
    }
    assertThat(orphan).as("고아 파일 삭제").doesNotExist();
  }

  /** 테스트마다 다른 64자 hex 해시 — 정리 목록에 올린다. */
  private String newPreviewHash() {
    String h = (UUID.randomUUID().toString() + UUID.randomUUID()).replace("-", "");
    seededPreviewHashes.add(h);
    return h;
  }

  /**
   * READY 미리보기 행 + 암호화 파일을 만든다. {@code referenced} 면 같은 트랜잭션에서 해시를 참조하는 content_attachment 도
   * 만든다(동시에 도는 다른 GC 가 사이에 지우지 못하게).
   */
  private void seedReadyPreview(String h, boolean referenced) {
    MailPreviewKey key = new MailPreviewKey(T, h);
    blobStore.storePreview(new MailPreviewKey(T, h), "%PDF-1.7 preview".getBytes());
    TenantContext.set(T);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                if (referenced) {
                  long contentId =
                      dsl.insertInto(EMAIL_CONTENT)
                          .set(EMAIL_CONTENT.TENANT_ID, T)
                          .set(EMAIL_CONTENT.MESSAGE_ID, "msg-pv-" + h + "@test.local")
                          .set(EMAIL_CONTENT.THREAD_ID, "thread-pv-" + h)
                          .returning(EMAIL_CONTENT.ID)
                          .fetchOne()
                          .getId();
                  seededEmailContentIds.add(contentId);
                  long caId =
                      contentAttachmentRepo.findOrCreate(
                          contentId, 0, "보고서.hwp", "application/x-hwp", 100L, null);
                  contentAttachmentRepo.setContentHashIfNull(caId, h);
                  seededContentAttachmentIds.add(caId);
                }
                OffsetDateTime token =
                    previewRepo
                        .claim(key, T, "v1", Duration.ofMinutes(3), 3, Duration.ofMinutes(10), true)
                        .orElseThrow();
                assertThat(previewRepo.markReady(key, token, 1)).isTrue();
              });
    } finally {
      TenantContext.clear();
    }
  }

  private boolean previewRow(String h) {
    TenantContext.set(T);
    try {
      return Boolean.TRUE.equals(
          new TransactionTemplate(txManager)
              .execute(status -> previewRepo.find(new MailPreviewKey(T, h)).isPresent()));
    } finally {
      TenantContext.clear();
    }
  }

  private void sweep() {
    TenantContext.set(T);
    try {
      sweeper.sweepTenant();
    } finally {
      TenantContext.clear();
    }
  }
}
