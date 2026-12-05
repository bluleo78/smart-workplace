package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;

import com.workplace.airun.RoundDeadline;
import com.workplace.global.tenant.TenantScopedRunner;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * 회신 대기 감시 스케줄러 단위(WP-2395) — 테넌트마다 같은 범위에서 회신 대기 감시 뒤 내가 할 일 감시를 부르고, 한쪽 실패가 다른 쪽·다음 테넌트를 막지 않는다.
 */
class MailTodoReplyWatchSchedulerTest {

  private final TenantScopedRunner tenantRunner = mock(TenantScopedRunner.class);
  private final MailTodoReplyWatchService replyService = mock(MailTodoReplyWatchService.class);
  private final MailTodoTaskWatchService taskService = mock(MailTodoTaskWatchService.class);

  /** "테넌트:감시" — 어느 테넌트 범위에서 어느 감시를 불렀는지. */
  private final List<String> calls = new ArrayList<>();

  private final long[] currentTenant = {0L};

  @BeforeEach
  void twoTenants() {
    doAnswer(
            inv -> {
              Consumer<Long> action = inv.getArgument(0);
              action.accept(1L);
              action.accept(2L);
              return null;
            })
        .when(tenantRunner)
        .forEachActiveTenant(any());
    // 범위 도우미는 목이라 받은 작업을 그대로 실행하고 어느 테넌트였는지 남긴다
    doAnswer(
            inv -> {
              currentTenant[0] = inv.getArgument(0);
              ((Runnable) inv.getArgument(1)).run();
              return null;
            })
        .when(tenantRunner)
        .runInSchedulerScope(anyLong(), any());
    doAnswer(inv -> calls.add(currentTenant[0] + ":reply"))
        .when(replyService)
        .runForCurrentTenant(any(RoundDeadline.class));
    doAnswer(inv -> calls.add(currentTenant[0] + ":task"))
        .when(taskService)
        .runForCurrentTenant(any(RoundDeadline.class));
  }

  private MailTodoReplyWatchScheduler scheduler() {
    return new MailTodoReplyWatchScheduler(
        tenantRunner, replyService, taskService, Runnable::run, null, Clock.systemUTC());
  }

  @Test
  void runNow_callsReplyThenTaskWatchPerTenant() {
    scheduler().runNow();

    assertThat(calls).containsExactly("1:reply", "1:task", "2:reply", "2:task");
  }

  @Test
  void runNow_alternatesOrderEachRound() {
    MailTodoReplyWatchScheduler s = scheduler();

    s.runNow();
    s.runNow();

    assertThat(calls)
        .containsExactly(
            "1:reply", "1:task", "2:reply", "2:task", "1:task", "1:reply", "2:task", "2:reply");
  }

  @Test
  void replyWatchFailure_stillRunsTaskWatch() {
    doThrow(new IllegalStateException("실패"))
        .when(replyService)
        .runForCurrentTenant(any(RoundDeadline.class));

    scheduler().runNow();

    assertThat(calls).containsExactly("1:task", "2:task");
  }

  @Test
  void taskWatchFailure_doesNotStopNextTenant() {
    doAnswer(
            inv -> {
              calls.add(currentTenant[0] + ":task");
              throw new IllegalStateException("실패");
            })
        .when(taskService)
        .runForCurrentTenant(any(RoundDeadline.class));

    scheduler().runNow();

    assertThat(calls).containsExactly("1:reply", "1:task", "2:reply", "2:task");
  }
}
