package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.airun.RoundDeadline;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.service.MailAnalysisService.ReplyCheckStatus;
import com.workplace.mail.service.MailTodoWatchGate.Check;
import com.workplace.mail.service.MailTodoWatchGate.Outcome;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 메일 할 일 감시 게이트(WP-2395 리뷰 후속) — 회신 대기·내가 할 일 두 감시가 하나의 차단기를 함께 써도, 같은 메일에 대한 한 감시의 판정 실패가 다른 감시의 그
 * 메일 판정을 막지 않는지 본다. 저장소·트랜잭션은 목이다(실패 세기만 거친다).
 */
class MailTodoWatchGateTest {

  private static final long MESSAGE_ID = 99L;

  private final MailTodoSuggestionRepository repo = mock(MailTodoSuggestionRepository.class);
  private final TransactionTemplate tx =
      new TransactionTemplate(mock(PlatformTransactionManager.class));

  /** 부를 때마다 횟수를 세고 실패(모델 오류)하는 판정 호출. */
  private static Supplier<Check<String>> failing(AtomicInteger calls) {
    return () -> {
      calls.incrementAndGet();
      throw new MailAiException("모델 실패", null);
    };
  }

  /** 부를 때마다 횟수를 세고 판정을 돌려주는 호출. */
  private static Supplier<Check<String>> checked(AtomicInteger calls) {
    return () -> {
      calls.incrementAndGet();
      return new Check<>(ReplyCheckStatus.CHECKED, "NONE");
    };
  }

  private static Outcome judge(
      MailTodoWatchGate gate, long suggestionId, Supplier<Check<String>> call, List<String> out) {
    return gate.judge(
        suggestionId,
        MESSAGE_ID,
        true,
        RoundDeadline.unlimited(),
        Duration.ofSeconds(1),
        call,
        r -> r,
        out::add);
  }

  @Test
  void failureInOneWatch_doesNotSkipSameMailInOtherWatch() {
    when(repo.incrementReplyCheckFailures(anyLong())).thenReturn(1);
    MailAnalysisBreaker breaker = new MailAnalysisBreaker();
    MailTodoWatchGate reply = new MailTodoWatchGate(repo, tx, breaker, "회신 대기");
    MailTodoWatchGate task = new MailTodoWatchGate(repo, tx, breaker, "내가 할 일");
    AtomicInteger replyCalls = new AtomicInteger();
    AtomicInteger taskCalls = new AtomicInteger();
    List<String> applied = new ArrayList<>();

    // 회신 대기가 그 메일 판정에 실패 → 회신 대기는 그 메일을 한동안 건너뛴다
    assertThat(judge(reply, 1L, failing(replyCalls), applied)).isEqualTo(Outcome.NOT_JUDGED);
    assertThat(judge(reply, 1L, failing(replyCalls), applied)).isEqualTo(Outcome.NOT_JUDGED);
    assertThat(replyCalls).hasValue(1);

    // 내가 할 일은 같은 메일이라도 막히지 않고 판정한다
    assertThat(judge(task, 2L, checked(taskCalls), applied)).isEqualTo(Outcome.JUDGED);
    assertThat(taskCalls).hasValue(1);
    assertThat(applied).containsExactly("NONE");

    // 내가 할 일의 성공이 회신 대기의 그 메일 건너뜀을 풀지 않는다
    assertThat(judge(reply, 1L, failing(replyCalls), applied)).isEqualTo(Outcome.NOT_JUDGED);
    assertThat(replyCalls).hasValue(1);
  }
}
