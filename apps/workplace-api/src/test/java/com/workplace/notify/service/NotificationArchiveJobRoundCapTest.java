package com.workplace.notify.service;

import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.notify.dto.NotificationType;
import com.workplace.notify.repository.NotificationRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.tenant.repository.TenantRepository;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.test.context.TestPropertySource;

/**
 * 알림 보관·정리 회차 상한(WP-2217) 통합 테스트 — 한 스케줄러 회차 전체가 {@code workplace.scheduler.retention-max-batches}
 * 묶음을 넘겨 보관·정리하지 않고, 상한에 걸려 남은 양은 다음 실행이 이어 처리하는지 본다.
 *
 * <p>회차 상한을 3 으로 낮추고 묶음 크기를 2 로 줄여 시드량을 줄인다(기존 {@link NotificationArchiveJobTest} 는 상한 없이 도는 회귀를
 * 그대로 검증하는 클래스라 설정을 건드리지 않는다 — 별도 컨텍스트로 갈라진다). 설정은 {@code @TestPropertySource} 로 넣는다 — 이 코드베이스의 통합
 * 테스트 설정 주입 관례이고, {@code @SpringBootTest} 를 다시 달면 기반 클래스의 webEnvironment 설정이 덮어써지기 때문이다.
 *
 * <p>비-@Transactional: 러너가 자체 트랜잭션으로 커밋하므로 검증은 커밋 후 상태를 본다. 시드는 GUC 주입 트랜잭션 안에서만 한다(RLS FORCE).
 *
 * <p>테넌트 목록 고정(결정성): {@code findActiveTenantIds()} 는 <b>모든 ACTIVE 테넌트</b>를 id 순으로 돌려주는데, 이 스위트는 같은
 * JVM 포크의 공유 DB 를 쓋(fixture 테넌트는 find-or-create 로 남고 정리가 없다) — N 이 2 이상이 되는 순간 {@code RoundBudget}
 * 의 첫 몫이 줄어 정확 단언(6/4 등)이 클래스 실행 순서에 기댈 수 있다. 그래서 스프링 빈은 그대로 두고(컨텍스트 캐시를 갈리지 않게) {@code
 * TenantRepository} 만 mock 으로 갈아끼운 잡 인스턴스를 직접 만들어 테스트가 원하는 테넌트 목록으로 N 을 고정한다. {@code
 * tenantRunner}·{@code repo} 는 실제 빈이므로 실제 DB 삭제·RLS GUC 주입은 전부 진짜로 돈다(선례: {@code
 * MailSendQueueSchedulerBudgetTest}).
 *
 * <p>몫 0(예산 소진) 건너뜀 분기의 테스트가 필요한 이유: 계획 Review Focus 4 — 아무것도 하지 않고 조용히 넘어가는 대신, 다음 회차로 넘기고 운영에서 알
 * 수 있게 warn 로그를 남기는지까지 검증해야 한다.
 */
@ExtendWith(OutputCaptureExtension.class)
@TestPropertySource(properties = "workplace.scheduler.retention-max-batches=3")
class NotificationArchiveJobRoundCapTest extends IntegrationTestBase {

  /** 시험용 회차 상한 — 위 {@code @TestPropertySource} 의 값과 반드시 같다. */
  private static final int CAP = 3;

  /** 시험용 묶음 크기 — 상한(묶음 수)과 곱해 보관 건수 상한을 계산할 때 쓴다. */
  private static final int BATCH_SIZE = 2;

  /** 실제 러너 — RLS GUC 주입·트랜잭션은 진짜로 돈다(잡만 새로 만든다). */
  @Autowired TenantScopedRunner tenantRunner;

  /** 실제 알림 저장소 — 보관·정리 삭제는 진짜 DB 에서 일어난다. */
  @Autowired NotificationRepository notificationRepo;

  private long tenant2;
  private long tenant3;
  private long tenant4;
  private long user;

  /**
   * 테넌트 목록을 고정한 잡 인스턴스 — {@code TenantRepository} 만 mock 으로 갈아끼워 {@code findActiveTenantIds()} 가
   * 원하는 목록·순서를 돌려주게 한다(공유 DB 의 다른 ACTIVE 테넌트가 몫을 나누지 못하게). 스프링 빈은 바꾸지 않는다(컨텍스트 캐시 보호).
   */
  private NotificationArchiveJob newJob(List<Long> tenantIds) {
    TenantRepository tenantRepo = mock(TenantRepository.class);
    when(tenantRepo.findActiveTenantIds()).thenReturn(tenantIds);
    // @RequiredArgsConstructor 는 필드 순서(tenantRunner, tenantRepository, repo)대로 인자를 받는다.
    NotificationArchiveJob job =
        new NotificationArchiveJob(tenantRunner, tenantRepo, notificationRepo);
    job.batchSize = BATCH_SIZE;
    return job;
  }

  /** 시험이 남긴 알림을 시드한 테넌트에서 비운다(tenant 행은 지울 수 없어 남긴다) — 새 테스트가 쓴 fixture 테넌트까지 포함. */
  @AfterEach
  void cleanup() {
    for (long t : new long[] {1L, tenant2, tenant3, tenant4}) {
      if (t == 0) continue;
      cleanupInTenant(t, () -> baseDsl.deleteFrom(NOTIFICATION).execute());
    }
  }

  private long seedUser() {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    return baseDsl
        .insertInto(USER)
        .set(USER.USERNAME, "nrc_" + s)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, "Nrc" + s)
        .set(USER.EMAIL, "nrc_" + s + "@example.com")
        .set(USER.KIND, "HUMAN")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /** 지정 테넌트에 알림 1건을 read_at·archived_at(일 전, null 이면 비움)과 함께 커밋해 넣고 id 를 돌려준다. */
  private long seed(long tenantId, Integer readDaysAgo, Integer archivedDaysAgo) {
    OffsetDateTime now = OffsetDateTime.now();
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .insertInto(NOTIFICATION)
                .set(NOTIFICATION.RECIPIENT_ID, user)
                .set(NOTIFICATION.ACTOR_ID, user)
                .set(NOTIFICATION.TYPE, NotificationType.PERSONAL_ASSISTANT_REVOKED.name())
                .set(NOTIFICATION.READ_AT, readDaysAgo == null ? null : now.minusDays(readDaysAgo))
                .set(
                    NOTIFICATION.ARCHIVED_AT,
                    archivedDaysAgo == null ? null : now.minusDays(archivedDaysAgo))
                .returning(NOTIFICATION.ID)
                .fetchOne()
                .getId());
  }

  /** 지정 테넌트에 읽은 지 8일 지난 미보관 알림을 count 건 시드하고 id 목록을 돌려준다(자동 보관 대상). */
  private List<Long> seedToArchive(long tenantId, int count) {
    List<Long> ids = new ArrayList<>();
    for (int i = 0; i < count; i++) ids.add(seed(tenantId, 8, null));
    return ids;
  }

  private OffsetDateTime archivedAt(long tenantId, long id) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(NOTIFICATION.ARCHIVED_AT)
                .from(NOTIFICATION)
                .where(NOTIFICATION.ID.eq(id))
                .fetchOne(NOTIFICATION.ARCHIVED_AT));
  }

  /** 시드한 알림 중 보관된 수. */
  private int countArchived(long tenantId, List<Long> ids) {
    int n = 0;
    for (long id : ids) {
      if (archivedAt(tenantId, id) != null) n++;
    }
    return n;
  }

  /**
   * 회차 상한만큼만 보관하고(첫 실행 정확히 상한 3묶음 = 6건, 남은 4건) 나머지는 두 번째 실행이 이어 처리한다(남은 0건) — 상한이 없으면 run() 한 번에
   * 10건 전부가 보관된다(회귀), 상한이 덜 걸리면(예: 1묶음) 6건 등호가 깨진다. 테넌트 목록을 [1] 로 고정해 N=1 전제를 스스로 만족시킨다.
   */
  @Test
  @DisplayName("회차 상한만큼만 보관하고 나머지는 다음 실행이 이어진다")
  void 회차_상한만큼만_보관하고_나머지는_다음_실행이_이어_한다() {
    user = seedUser();
    NotificationArchiveJob job = newJob(List.of(1L));
    List<Long> ids = seedToArchive(1L, 10);

    job.run();

    // 첫 실행: 상한(묶음 3)만큼 — 정확히 6건 보관, 4건 남는다(목록을 [1] 로 고정해 테넌트 1 이 몫 3 을 그대로 받는다).
    assertThat(countArchived(1L, ids))
        .as("첫 실행은 상한(묶음 %d × 묶음 크기 %d)인 %d건 만 보관한다", CAP, BATCH_SIZE, CAP * BATCH_SIZE)
        .isEqualTo(CAP * BATCH_SIZE);
    assertThat(ids.size() - countArchived(1L, ids)).as("첫 실행 후 남은 알림은 4건이다").isEqualTo(4);

    // 두 번째 실행이 남은 4건을 이어서 보관한다.
    job.run();
    assertThat(countArchived(1L, ids)).as("두 번째 실행 후 남은 알림은 0건이다").isEqualTo(10);
    assertThat(ids.size() - countArchived(1L, ids)).as("두 번째 실행 후 남은 알림 0건").isZero();
  }

  /**
   * 회차 예산은 테넌트마다가 아니라 한 실행 전체의 몫이다 — 테넌트 목록을 mock 으로 고정해([t1, t2]) 어떤 환경에서도 같은 몫이 나온다: left=3 → t1
   * 첫 몫 max(1, 3/2)=1 → 2건 보관, t2 남은 몫 max(1, 2/1)=2 → 4건 보관. 두 테넌트 다 &gt; 0(공정성), 합계 정확히 상한 6건.
   */
  @Test
  @DisplayName("회차 상한이 테넌트마다 몫을 준다(한 테넌트가 전량을 가져가지 않는다)")
  void 회차_상한이_테넌트마다_몫을_준다() {
    user = seedUser();
    tenant2 = ensureFixtureTenant("wp-2217-notify-round-cap");
    NotificationArchiveJob job = newJob(List.of(1L, tenant2));
    List<Long> ids1 = seedToArchive(1L, 5);
    List<Long> ids2 = seedToArchive(tenant2, 5);

    job.run();

    int archivedT1 = countArchived(1L, ids1);
    int archivedT2 = countArchived(tenant2, ids2);
    assertThat(archivedT1)
        .as("테넌트 1 은 첫 몫(묶음 1 = %d건)을 받아 2건만 보관한다 — 전량을 가져가지 않는다", BATCH_SIZE)
        .isEqualTo(BATCH_SIZE);
    assertThat(archivedT2)
        .as("fixture 테넌트는 남은 몫(묶음 2 = %d건)을 받아 4건 보관한다", 2 * BATCH_SIZE)
        .isEqualTo(2 * BATCH_SIZE);
    assertThat(archivedT1 + archivedT2)
        .as("한 회차 전체의 보관 합계는 정확히 상한(묶음 %d = %d건)이다", CAP, CAP * BATCH_SIZE)
        .isEqualTo(CAP * BATCH_SIZE);
  }

  /**
   * 몫 0(예산 소진) 테넌트는 아무것도 보관·삭제하지 않고 조용히 넘어가되, 운영에서 알 수 있게 warn 을 남긴다(계획 Review Focus 4).
   *
   * <p>배분식(테넌트 4 · 상한 3, {@code max(1, left/remaining)}): 3/4→max(1,0)=1, 2/3→max(1,0)=1,
   * 1/2→max(1,0)=1, 0/1(left≤0)→0 — 앞 세 테넌트가 각자 몫 1(묶음 1 × 크기 2 = 2건)을 실제 보관으로 다 써 예산 3 이 소진되면 마지막
   * 테넌트는 몫 0 을 받아 warn 후 건너뛴다. 건너뛴 테넌트의 알림은 하나도 보관·삭제되지 않아야 하고(남은 양은 다음 회차가 이어한다), 정리 단계 건너뜀은 info
   * 로 남는다(첨부 blob GC 와 대칭).
   */
  @Test
  @DisplayName("몫 0 테넌트는 보관·삭제 없이 건너뛰고 warn 로그를 남긴다")
  void 몫_0_테넌트는_건너뛰고_warn_로그를_남긴다(CapturedOutput output) {
    user = seedUser();
    tenant2 = ensureFixtureTenant("wp-2217-notify-zero-2");
    tenant3 = ensureFixtureTenant("wp-2217-notify-zero-3");
    tenant4 = ensureFixtureTenant("wp-2217-notify-zero-4");
    NotificationArchiveJob job = newJob(List.of(1L, tenant2, tenant3, tenant4));
    // 앞 세 테넌트는 각 2건(= 묶음 1)씩, 마지막 테넌트는 건너뛸 것이므로 아무렇게나 시드한다.
    List<Long> ids1 = seedToArchive(1L, 2);
    List<Long> ids2 = seedToArchive(tenant2, 2);
    List<Long> ids3 = seedToArchive(tenant3, 2);
    List<Long> ids4 = seedToArchive(tenant4, 3);

    job.run();

    // 앞 세 테넌트가 자기 몫(각 묶음 1 = 2건)을 실제 보관으로 다 써 예산 3 이 소진됐다.
    assertThat(
            countArchived(1L, ids1) + countArchived(tenant2, ids2) + countArchived(tenant3, ids3))
        .as("앞 세 테넌트가 각 몫(묶음 1 = %d건)씩 보관해 상한 %d건을 채운다", BATCH_SIZE, CAP * BATCH_SIZE)
        .isEqualTo(CAP * BATCH_SIZE);
    // (가) 마지막 테넌트(몫 0)의 알림은 하나도 보관·삭제되지 않고 그대로 남아 있다.
    assertThat(countArchived(tenant4, ids4)).as("몫 0 테넌트는 하나도 보관되지 않는다").isZero();
    assertThat(countRemaining(tenant4, ids4))
        .as("몫 0 테넌트의 알림 %d건이 그대로 남아 있다(삭제 없음)", ids4.size())
        .isEqualTo(ids4.size());
    // (나) 운영에서 알 수 있게 warn — 실제 구현의 warn 문구(테넌트 id 포함)와 레벨을 함께 고정한다.
    assertThat(output).containsPattern("WARN .*알림 정리 — 회차 예산 소진, 테넌트 " + tenant4 + " 건너뜀");
    // 정리 단계도 몫 소진으로 건너뛰었으면 info 로 남는다(첨부 blob GC 미리보기 건너뜀과 대칭).
    assertThat(output).contains("테넌트 1 알림 정리 — 회차 몫 소진, 정리 건너뜀(다음 회차로)");
  }

  /** 시드한 알림 중 아직 행이 남아 있는(삭제되지 않은) 수 — 보관·삭제 여부를 나눠 확인할 때 쓴다. */
  private int countRemaining(long tenantId, List<Long> ids) {
    return callInTenant(
        tenantId,
        () -> baseDsl.fetchCount(baseDsl.selectFrom(NOTIFICATION).where(NOTIFICATION.ID.in(ids))));
  }
}
