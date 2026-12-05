package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.repository.EmailMessageRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.function.Supplier;
import net.javacrumbs.shedlock.core.DefaultLockingTaskExecutor;
import net.javacrumbs.shedlock.core.LockConfiguration;
import net.javacrumbs.shedlock.core.LockProvider;
import net.javacrumbs.shedlock.core.SimpleLock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

/**
 * WP-2393 메일 할 일 백필 스케줄러 단위 — 활성 테넌트마다 후보 사용자를 모아 그 테넌트 범위에서 사용자별 백필을 부르고, 실행 중이면 다음 tick 을 건너뛰며,
 * 파드 간 잠금을 잡았을 때만 회차를 돈다.
 */
class MailTodoBackfillSchedulerTest {

  private final TenantScopedRunner tenantRunner = mock(TenantScopedRunner.class);
  private final EmailMessageRepository messageRepo = mock(EmailMessageRepository.class);
  private final MailTodoBackfillService service = mock(MailTodoBackfillService.class);
  private final List<Runnable> submitted = new ArrayList<>();

  /** (테넌트, 사용자) — 어느 테넌트 범위에서 어느 사용자를 백필했는지. */
  private record Call(long tenantId, long userId) {}

  private final List<Call> calls = new ArrayList<>();
  private final long[] currentTenant = {0L};

  @BeforeEach
  @SuppressWarnings("unchecked")
  void twoTenants() {
    // 테넌트 1·2 를 차례로 도는 것처럼 콜백을 즉시 실행
    doAnswer(
            inv -> {
              Consumer<Long> action = inv.getArgument(0);
              currentTenant[0] = 1L;
              action.accept(1L);
              currentTenant[0] = 2L;
              action.accept(2L);
              return null;
            })
        .when(tenantRunner)
        .forEachActiveTenant(any());
    when(messageRepo.listTodoBackfillUserIds(any(), any(), anyInt()))
        .thenAnswer(inv -> currentTenant[0] == 1L ? List.of(10L) : List.of(20L, 21L));
    // 범위 도우미는 목이라 받은 작업을 그대로 실행하고 어느 테넌트였는지 남긴다
    doAnswer(
            inv -> {
              currentTenant[0] = inv.getArgument(0);
              return ((Supplier<?>) inv.getArgument(1)).get();
            })
        .when(tenantRunner)
        .callInSchedulerScope(anyLong(), any());
    when(service.backfillUserNow(anyLong(), any(), anyInt()))
        .thenAnswer(
            inv -> {
              calls.add(new Call(currentTenant[0], inv.getArgument(0)));
              return 1;
            });
  }

  private MailTodoBackfillScheduler scheduler() {
    return scheduler(null);
  }

  /** 잠금 공급자(없으면 잠금 없이)를 넣은 스케줄러. */
  private MailTodoBackfillScheduler scheduler(LockProvider lockProvider) {
    return new MailTodoBackfillScheduler(
        tenantRunner,
        messageRepo,
        service,
        submitted::add,
        lockProvider == null ? null : new DefaultLockingTaskExecutor(lockProvider));
  }

  @Test
  void scheduler_runsAcrossTenants() {
    scheduler().runPendingNow();

    assertThat(calls).containsExactly(new Call(1L, 10L), new Call(2L, 20L), new Call(2L, 21L));
    // 후보 범위는 최근 14일
    ArgumentCaptor<OffsetDateTime> since = ArgumentCaptor.forClass(OffsetDateTime.class);
    verify(messageRepo, times(2)).listTodoBackfillUserIds(since.capture(), any(), anyInt());
    assertThat(since.getValue())
        .isBetween(
            OffsetDateTime.now().minusDays(MailAnalysisService.TODO_RECENT_DAYS).minusMinutes(1),
            OffsetDateTime.now().minusDays(MailAnalysisService.TODO_RECENT_DAYS).plusMinutes(1));
  }

  @Test
  void userFailure_continuesWithNextUser() {
    // doAnswer — when(...) 로 다시 감싸면 앞선 스텁이 한 번 불려 기록이 섞인다
    doAnswer(
            inv -> {
              long userId = inv.getArgument(0);
              calls.add(new Call(currentTenant[0], userId));
              if (userId == 10L) {
                throw new IllegalStateException("실패");
              }
              return 1;
            })
        .when(service)
        .backfillUserNow(anyLong(), any(), anyInt());

    scheduler().runPendingNow();

    assertThat(calls).extracting(Call::userId).containsExactly(10L, 20L, 21L);
  }

  @Test
  void tick_skipsWhileRunning() {
    MailTodoBackfillScheduler s = scheduler();

    s.tick();
    s.tick(); // 첫 실행이 아직 실행기 안에 있음 → 건너뜀
    assertThat(submitted).hasSize(1);

    submitted.get(0).run(); // 실행 완료 → 겹침 표시 해제
    s.tick();
    assertThat(submitted).hasSize(2);
  }

  /** WP-2393 잠금을 잡으면 회차 전체를 잠금 안에서 돌고 끝난 뒤 푼다. */
  @Test
  void lockAcquired_runsRoundInsideLock_andReleases() {
    LockProvider lockProvider = mock(LockProvider.class);
    SimpleLock lock = mock(SimpleLock.class);
    when(lockProvider.lock(any())).thenReturn(Optional.of(lock));
    MailTodoBackfillScheduler s = scheduler(lockProvider);

    s.tick();
    submitted.get(0).run();

    ArgumentCaptor<LockConfiguration> cfg = ArgumentCaptor.forClass(LockConfiguration.class);
    verify(lockProvider).lock(cfg.capture());
    assertThat(cfg.getValue().getName()).isEqualTo(MailTodoBackfillScheduler.LOCK_NAME);
    assertThat(cfg.getValue().getLockAtMostFor()).hasMinutes(30);
    InOrder order = inOrder(service, lock);
    order.verify(service, times(3)).backfillUserNow(anyLong(), any(), anyInt());
    order.verify(lock).unlock();
  }

  /** 테스트가 시각을 옮길 수 있는 시계 — 회차 마감 검증용(WP-2393). */
  private static final class MovableClock extends Clock {
    private Instant now = Instant.parse("2026-12-05T01:00:00Z");

    void advance(Duration d) {
      now = now.plus(d);
    }

    @Override
    public ZoneId getZone() {
      return ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(ZoneId zone) {
      return this;
    }

    @Override
    public Instant instant() {
      return now;
    }
  }

  /**
   * WP-2393 회차 마감(잠금 − 2분)이 지나면 남은 사용자는 넘기지 않는다 — 첫 사용자를 도는 동안 시간이 마감을 넘기면 나머지 두 사용자는 다음 회차로. 넘긴
   * 사용자에게는 마감 안에 끝나는 호출 수(양수)를 준다.
   */
  @Test
  void deadlinePassed_remainingUsersSkipped() {
    MovableClock clock = new MovableClock();
    doAnswer(
            inv -> {
              calls.add(new Call(currentTenant[0], inv.getArgument(0)));
              clock.advance(Duration.ofMinutes(29)); // 첫 사용자가 잠금(30분) − 2분 마감을 넘긴다
              return 1;
            })
        .when(service)
        .backfillUserNow(anyLong(), any(), anyInt());
    MailTodoBackfillScheduler s =
        new MailTodoBackfillScheduler(
            tenantRunner,
            messageRepo,
            service,
            submitted::add,
            null,
            AiCallTimeouts.defaults(),
            clock);

    s.runPendingNow();

    assertThat(calls).containsExactly(new Call(1L, 10L));
    ArgumentCaptor<Integer> maxCalls = ArgumentCaptor.forClass(Integer.class);
    verify(service).backfillUserNow(anyLong(), any(), maxCalls.capture());
    assertThat(maxCalls.getValue()).isPositive();
  }

  /** WP-2393 다른 파드가 잠금을 잡고 있으면 그 회차는 수집부터 건너뛰고, 겹침 표시는 풀린다. */
  @Test
  void lockHeldByOtherPod_skipsRound() {
    LockProvider lockProvider = mock(LockProvider.class);
    when(lockProvider.lock(any())).thenReturn(Optional.empty());
    MailTodoBackfillScheduler s = scheduler(lockProvider);

    s.tick();
    submitted.get(0).run();

    verify(tenantRunner, never()).forEachActiveTenant(any());
    verify(service, never()).backfillUserNow(anyLong(), any(), anyInt());
    s.tick();
    assertThat(submitted).hasSize(2);
  }
}
