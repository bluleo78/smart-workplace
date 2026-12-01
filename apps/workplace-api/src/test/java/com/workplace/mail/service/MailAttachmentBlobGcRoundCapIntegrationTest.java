package com.workplace.mail.service;

import static com.workplace.jooq.Tables.MAIL_ATTACHMENT_BLOB;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.repository.MailAttachmentBlobRepository;
import com.workplace.mail.repository.MailAttachmentPreviewRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.tenant.repository.TenantRepository;
import java.nio.file.Files;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 첨부 blob GC 회차 상한(WP-2217) 통합 테스트 — 한 스케줄러 회차 전체가 {@code retention-max-batches} 묶음을 넘겨 지우지 않는지 본다.
 *
 * <p>묶음 크기를 1 로, 회차 상한을 3 으로 낮춰 시드량을 줄인다(기존 {@link MailAttachmentBlobGcIntegrationTest} 는 기본 설정 그대로
 * 쓰게 둔다 — 그 클래스의 다른 테스트가 상한에 걸리지 않도록 별도 컨텍스트). 설정은 {@code @TestPropertySource} 로 넣는다 — 이 코드베이스의 통합
 * 테스트 설정 주입 관례이고, {@code @SpringBootTest} 를 다시 달면 기반 클래스의 webEnvironment 설정이 덮어써지기 때문이다.
 *
 * <p>비-@Transactional: sweeper 가 자체 트랜잭션으로 커밋하므로 검증은 커밋 후 상태를 본다. 시드는 GUC 주입 트랜잭션 안에서만 한다(RLS
 * FORCE).
 *
 * <p>결정성 전제: 이 클래스의 정확 단언(예: 잔여 7건)은 같은 JVM 포크의 공유 DB 에 다른 테스트·클래스가 만든 만료 blob·미리보기 행이 섞이지 않는 데
 * 의존한다(notify 쪽 {@code NotificationArchiveJobRoundCapTest} 는 {@code TenantRepository} mock 으로 테넌트
 * 목록을 고정해 결정성을 확보하는데 기존 두 테스트는 그렇지 않다 — 몫 0 건너뜀 테스트만 같은 방식으로 테넌트 목록을 고정한다). 다만 테스트마다 시드한 해시·파일을
 * {@code @AfterEach} 에서 비우는 정리 관례 덕분에 잔여 행이 남을 현실적 위험은 낮다.
 *
 * <p>몫 0(예산 소진) 건너뜀 분기를 여기에도 고정하는 이유: 계획 Review Focus 4 — 아무것도 하지 않고 조용히 넘어가는 대신, 다음 회차로 넘기고 운영에서 알
 * 수 있게 warn 로그를 남기는지까지 봐야 한다(notify 쪽 {@code NotificationArchiveJobRoundCapTest} 와의 대칭).
 */
@ExtendWith(OutputCaptureExtension.class)
@TestPropertySource(
    properties = {
      "workplace.scheduler.retention-batch-size=1",
      "workplace.scheduler.retention-max-batches=3"
    })
class MailAttachmentBlobGcRoundCapIntegrationTest extends IntegrationTestBase {

  /** 기본 테넌트 — 첫 번째 테스트와 두 번째 테스트의 첫 시드 대상. */
  private static final long T = 1L;

  /** 두 번째 테넌트 slug — find-or-create 로 고정해 행 누적을 막는다(테스트 2 전용). */
  private static final String T2_SLUG = "wp-2217-round-cap";

  /** 시험용 회차 상한 — 위 {@code @TestPropertySource} 의 값과 반드시 같다. */
  private static final int CAP = 3;

  /** 시험용 묶음 크기 — 위 {@code @TestPropertySource} 의 값과 반드시 같다(한 묶음 = blob 1건). */
  private static final int BATCH_SIZE = 1;

  @Autowired private MailAttachmentBlobGcSweeper sweeper;
  @Autowired private MailAttachmentBlobRepository blobRepo;
  @Autowired private MailAttachmentBlobStore blobStore;
  @Autowired private MailAttachmentPreviewRepository previewRepo;
  @Autowired private DSLContext dsl;

  /** 만료 판정 기준 TTL(일) — 직접 만드는 sweeper 에도 같은 값을 넣기 위해 읽는다(기본 7). */
  @Value("${workplace.storage.mail.ttl-days:7}")
  private long ttlDays;

  /**
   * @AfterEach 에서 정리할 디스크 파일 ref(이미 지워졌으면 deleteIfExists 가 무시한다).
   */
  private final List<String> seededFileRefs = new ArrayList<>();

  /** 테넌트별 시드 해시 — 남은 blob 행을 테넌트별 GUC 트랜잭션으로 지운다. */
  private final Map<Long, List<String>> seededHashes = new HashMap<>();

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    for (Map.Entry<Long, List<String>> e : seededHashes.entrySet()) {
      if (e.getValue().isEmpty()) continue;
      List<String> hashes = e.getValue();
      // RLS 라 자기 트랜잭션(GUC 주입) 안에서만 지운다.
      cleanupInTenant(
          e.getKey(),
          () ->
              dsl.deleteFrom(MAIL_ATTACHMENT_BLOB)
                  .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.in(hashes))
                  .execute());
    }
    for (String ref : seededFileRefs) {
      try {
        Files.deleteIfExists(blobStore.resolve(ref));
      } catch (Exception ignored) {
        // best-effort — GC 가 이미 지운 파일은 무시
      }
    }
    seededFileRefs.clear();
    seededHashes.clear();
  }

  /**
   * 한 회차 스윕은 상한만큼만 evict 하고 나머지는 남는다 — 단독 진입점({@code sweepTenant()})도 상한 없는 회차가 되지 않아야 한다. 이후 연속
   * 스윕으로 남은 대상까지 빈틈없이 없어진다.
   */
  @Test
  @DisplayName("스윕 한 번은 회차 상한(묶음 3)만큼만 evict 하고 남은 대상은 남는다")
  void 스윕_한_번은_회차_상한만큼만_evict하고_남은_대상은_남는다() {
    TenantContext.clear();
    List<String> hashes = new ArrayList<>();
    for (int i = 0; i < 10; i++) {
      String h = "round-cap-gc-" + UUID.randomUUID();
      seedExpiredBlob(T, h);
      hashes.add(h);
    }
    assertThat(remaining(T, hashes)).as("시드 10건이 모두 들어가야 함").isEqualTo(10);

    sweep();

    assertThat(remaining(T, hashes)).as("한 회차는 상한(묶음 3)만큼만 지우고 나머지 7건은 남겨야 함").isEqualTo(7);

    // 연속 스윕으로 빈틈없이 남은 대상까지 없어진다(각 회차가 앞 회차의 잔여를 이어 받는다).
    int rounds = 0;
    while (remaining(T, hashes) > 0 && rounds < 20) {
      sweep();
      rounds++;
    }
    assertThat(remaining(T, hashes)).as("이어지는 회차로 남은 대상도 모두 정리된다").isZero();
  }

  /**
   * 회차 예산은 테넌트마다가 아니라 한 실행 전체의 몫이다 — 한 테넌트가 상한 3건을 다 가져가 다른 테넌트는 0 이 되지 않고, 두 테넌트 모두 최소 1건 이상
   * 받는다(전체 합계는 상한 3 을 넘지 않는다).
   */
  @Test
  @DisplayName("회차 상한이 테넌트마다 몫을 준다(한 테넌트가 전량을 가져가지 않는다)")
  void 회차_상한이_테넌트마다_몫을_준다() {
    TenantContext.clear();
    long t2 = ensureFixtureTenant(T2_SLUG);
    List<String> h1 = seedExpiredBlobs(T, 5);
    List<String> h2 = seedExpiredBlobs(t2, 5);

    sweepAll();

    int deletedT1 = 5 - remaining(T, h1);
    int deletedT2 = 5 - remaining(t2, h2);
    assertThat(deletedT1).as("테넌트 1 도 회차 몫(최소 1건)을 받는다").isGreaterThanOrEqualTo(1);
    assertThat(deletedT2).as("테넌트 2 도 회차 몫(최소 1건)을 받는다").isGreaterThanOrEqualTo(1);
    assertThat(deletedT1 + deletedT2)
        .as("한 회차 전체의 evict 합계는 상한(묶음 3)을 넘지 않는다")
        .isLessThanOrEqualTo(3);
  }

  /**
   * 몫 0(예산 소진) 테넌트는 아무것도 지우지 않고 조용히 넘어가되, 운영에서 알 수 있게 warn 을 남긴다(계획 Review Focus 4 — notify 쪽
   * {@code NotificationArchiveJobRoundCapTest} 와 대칭).
   *
   * <p>배분식(테넌트 4 · 상한 3, {@code max(1, left/remaining)}): 3/4→max(1,0)=1, 2/3→max(1,0)=1,
   * 1/2→max(1,0)=1, 0/1(left≤0)→0 — 앞 세 테넌트가 각자 몫 1(묶음 1 × 크기 1 = blob 1건)을 실제 만료 blob 삭제로 다 써 예산 3
   * 이 소진되면 마지막 테넌트는 몫 0 을 받아 warn 후 건너뛴다. 건너뛴 테넌트의 만료 blob 은 행이 그대로 남아야 하고(남은 양은 다음 회차가 이어한다), 앞 세
   * 테넌트는 자기 몫만큼 실제로 지워진다.
   */
  @Test
  @DisplayName("몫 0 테넌트는 evict 없이 건너뛰고 warn 로그를 남긴다")
  void 몫_0_테넌트는_건너뛰고_warn_로그를_남긴다(CapturedOutput output) {
    TenantContext.clear();
    long t2 = ensureFixtureTenant("wp-2217-blob-zero-2");
    long t3 = ensureFixtureTenant("wp-2217-blob-zero-3");
    long t4 = ensureFixtureTenant("wp-2217-blob-zero-4");
    MailAttachmentBlobGcSweeper testSweeper = newSweeper(List.of(T, t2, t3, t4));
    // 앞 세 테넌트는 각 몫(blob 1건)을 실제 삭제로 다 써 예산을 소진하게 1건씩, 건너뛸 마지막 테넌트는
    // 건너뛰지 않았다면 상한 안에서 걸려 지워졌을 만큼(2건 > 몫 1)만 시드한다.
    List<String> h1 = seedExpiredBlobs(T, 1);
    List<String> h2 = seedExpiredBlobs(t2, 1);
    List<String> h3 = seedExpiredBlobs(t3, 1);
    List<String> h4 = seedExpiredBlobs(t4, 2);

    TenantContext.clear();
    testSweeper.sweepAllTenants();

    // (다) 앞 세 테넌트가 각자 몫(blob 1건)을 실제 만료 blob 삭제로 다 써 예산 3 이 소진됐다.
    assertThat(remaining(T, h1)).as("테넌트 1 도 몫(blob 1건)을 실제 삭제로 쓴다").isZero();
    assertThat(remaining(t2, h2)).as("테넌트 2 도 몫(blob 1건)을 실제 삭제로 쓴다").isZero();
    assertThat(remaining(t3, h3)).as("테넌트 3 도 몫(blob 1건)을 실제 삭제로 쓴다").isZero();
    // (나) 몫 0 을 받은 4번째 테넌트는 아무것도 지우지 않아 만료 blob 행이 그대로 남는다(남은 양은 다음 회차가 이어한다).
    assertThat(remaining(t4, h4))
        .as("몫 0 테넌트의 만료 blob %d건이 그대로 남는다", h4.size())
        .isEqualTo(h4.size());
    // (가) 운영에서 알 수 있게 warn — 레벨과 실제 구현의 warn 문구(테넌트 id 포함)를 함께 고정한다.
    assertThat(output).containsPattern("WARN .*첨부 blob GC — 회차 예산 소진, 테넌트 " + t4 + " 건너뜀");
    // (다 보조) 앞 테넌트는 몫을 다 써 미리보기 정리도 다음 회차로 미룬다(info) — notify 쪽 정리 건너뜀과 대칭.
    assertThat(output).contains("테넌트 " + T + " 첨부 blob GC — 회차 몫 소진, 미리보기 정리 건너뜀(다음 회차로)");
  }

  /** 만료(TTL 8일 전 접근) blob 을 테넌트에 시드한다 — 파일·행 모두 AfterEach 정리 목록에 올린다. */
  private void seedExpiredBlob(long tenantId, String hash) {
    String ref = blobStore.store(tenantId, hash, "x".getBytes());
    seededFileRefs.add(ref);
    seededHashes.computeIfAbsent(tenantId, k -> new ArrayList<>()).add(hash);
    TenantContext.set(tenantId);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                blobRepo.insertIfAbsent(hash, ref, 1L);
                // TTL 만료 판정 대상이 되도록 마지막 접근을 8일 전으로 당긴다(기존 테스트의 ageBlob 과 같은 방식).
                ageBlob(hash, Duration.ofDays(8));
              });
    } finally {
      TenantContext.clear();
    }
  }

  /** {@link #seedExpiredBlob} 를 {@code count} 만큼 고유 해시로 시드한다. */
  private List<String> seedExpiredBlobs(long tenantId, int count) {
    List<String> hashes = new ArrayList<>();
    for (int i = 0; i < count; i++) {
      String h = "round-cap-gc-" + UUID.randomUUID();
      seedExpiredBlob(tenantId, h);
      hashes.add(h);
    }
    return hashes;
  }

  /** blob 의 마지막 접근 시각을 {@code ago} 만큼 앞으로 당긴다(트랜잭션 안에서 부른다). */
  private void ageBlob(String hash, Duration ago) {
    dsl.update(MAIL_ATTACHMENT_BLOB)
        .set(MAIL_ATTACHMENT_BLOB.LAST_ACCESSED_AT, OffsetDateTime.now().minus(ago))
        .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.eq(hash))
        .execute();
  }

  /** 시드 해시 중 해당 테넌트에 남아 있는 blob 행 수(RLS 라 GUC 주입 트랜잭션에서 센다). */
  private int remaining(long tenantId, List<String> hashes) {
    return callInTenant(
        tenantId,
        () ->
            dsl.fetchCount(
                dsl.selectFrom(MAIL_ATTACHMENT_BLOB)
                    .where(MAIL_ATTACHMENT_BLOB.CONTENT_HASH.in(hashes))));
  }

  /**
   * 몫 0 건너뜀 시험 전용 sweeper — {@code TenantRepository} 만 mock 으로 갈아끼운 인스턴스를 직접 만들어 활성 테넌트 목록(4개, 순서
   * 포함)을 고정한다(notify 쪽 {@code NotificationArchiveJobRoundCapTest} 의 newJob 과 같은 방식 — 스프링 빈은 바꾸지 않아
   * 컨텍스트 캐시가 갈리지 않는다).
   *
   * <p>blob GC 는 회차 예산의 테넌트 <b>수</b>를 sweeper 가({@code findActiveTenantIds().size()}), 테넌트
   * <b>순회</b>는 {@link TenantScopedRunner} 가({@code forEachActiveTenantWithoutTx}) 각각 읽는다 — 알림 잡이
   * 목록을 한 곳에서만 읽는 것과 달리 여기서 sweeper 만 mock 으로 갈아끼우면 공유 DB 의 다른 ACTIVE 테넌트가 순회에 섞여 몫 배분이 흔들리므로, 같은
   * mock 을 러너에도 넣어 두 목록을 같이 고정한다. RLS GUC 주입·파일 저장소·DB 는 전부 진짜다.
   */
  private MailAttachmentBlobGcSweeper newSweeper(List<Long> tenantIds) {
    TenantRepository tenantRepo = mock(TenantRepository.class);
    when(tenantRepo.findActiveTenantIds()).thenReturn(tenantIds);
    // 묶음 크기·회차 상한·문장 제한은 이 클래스 설정(@TestPropertySource)·기본값과 같은 값으로 넣는다.
    TenantScopedRunner runner =
        new TenantScopedRunner(tenantRepo, txManager, Duration.ofSeconds(30), BATCH_SIZE, CAP);
    return new MailAttachmentBlobGcSweeper(
        runner, tenantRepo, dsl, txManager, blobStore, previewRepo, ttlDays);
  }

  /** 기존 테스트와 같은 단독(테넌트 1) 스윕 진입점 — 상한은 이 호출 하나의 회차 예산으로 계산된다. */
  private void sweep() {
    TenantContext.set(T);
    try {
      sweeper.sweepTenant();
    } finally {
      TenantContext.clear();
    }
  }

  /** 스케줄러와 같은 전체 테넌트 스윕 — 회차 예산(RoundBudget)이 여기서 만들어져 테넌트들 사이에 나뉜다. */
  private void sweepAll() {
    TenantContext.clear();
    sweeper.sweepAllTenants();
  }
}
