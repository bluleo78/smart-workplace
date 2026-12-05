package com.workplace.mail.service;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.RoundDeadline;
import com.workplace.mail.outbound.MailAiConfig;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckResult;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository.BodyState;
import com.workplace.mail.repository.MailTodoSuggestionRepository.TaskCandidate;
import com.workplace.mail.repository.MailTodoSuggestionRepository.ThreadMessage;
import com.workplace.mail.service.MailTodoWatchGate.Outcome;
import java.time.Clock;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2395 내가 할 일 스레드 감시 — 이슈로 담은 「내가 할 일」마다 원본 스레드에 새로 온 메일 한 통을 보고, 그 일이 끝났거나 취소된 듯하면 「완료된 듯」을
 * 표시한다(이슈는 닫지 않는다 — 사람이 확정한다). {@link MailTodoReplyWatchScheduler} 가 회신 대기 감시 뒤에 테넌트마다 한 번씩 부른다.
 *
 * <ul>
 *   <li>내가 보낸 회신이면 AI 없이 {@link #LIKELY_DONE} 으로 표시하고 회신 본문 앞부분(본문 미적재면 snippet)을 근거로 남긴다 — 내가 답했으면
 *       대개 그 일을 한 것이다. 본문 적재를 기다리지 않는다(판정에 본문이 필요 없다).
 *   <li>남의 메일이면 AI 로 판정해 {@link #CANCELED}·{@link #DONE_BY_OTHER} 면 그 종류로 표시하고, 그 밖(NONE·모르는 값)이면
 *       커서만 옮긴다. 커서 덕분에 같은 메일은 다시 보지 않는다 — 사람이 표시를 지워도(아직 안 끝남) 같은 메일로 다시 표시하지 않는다.
 *   <li>커서는 내 회신·남의 메일 둘이다 — 이유와 고르는 순서는 {@link MailTodoSuggestionRepository#findNextThreadMessage}
 *       참고.
 *   <li>남의 메일 본문이 아직 적재되지 않았으면 회신 대기 감시(WP-2441)와 같은 규칙을 따른다 — 곧 받을 것(PENDING)이면 실패로 세지 않고 기다리고, 받을
 *       가망이 없으면(MISSING) AI 를 부르지 않고 실패로 세어 상한 뒤 포기한다.
 *   <li>메일은 각 커서 바로 뒤(내 회신 먼저, 그다음 메일 id 가장 작은 것)부터 후보마다 회차당 한 통씩 본다 — 다음 통은 다음 회차가 본다.
 *   <li>회차 루프·판정 게이트·실패 세기·포기는 회신 대기 감시와 함께 쓰는 {@link MailTodoWatchGate} 가 맡는다: 호출 실패(모델 실패만 센다)·판정
 *       준비 안 됨은 커서를 두고 다음 회차가 다시 시도하며, {@link MailTodoWatchGate#MAX_CHECK_FAILURES}번째면 그 메일을 포기하고
 *       커서를 넘긴다. 판정은 받았는데 기록이 실패하면 같은 메일을 LLM 에 다시 보내지 않게 커서만 옮긴다. 비서 없음·한도 대기면 그 사용자의 AI 판정만 이번
 *       회차에서 건너뛴다(내 회신 표시는 AI 가 필요 없어 계속한다). 회로 차단기({@link MailAnalysisBreaker})가 열리거나 회차 마감({@link
 *       RoundDeadline})에 닿으면 이번 회차의 AI 판정만 멈춘다.
 * </ul>
 *
 * <p>LLM 호출은 트랜잭션 밖에서 하고 후보 조회·메일 조회·결과 기록만 짧은 트랜잭션으로 감싼다(RLS GUC 주입).
 */
@Slf4j
@Service
public class MailTodoTaskWatchService {

  /** 「완료된 듯」 종류(likely_done_kind) — 내가 회신했다. */
  static final String LIKELY_DONE = "DONE";

  /** 「완료된 듯」 종류이자 판정 값 — 요청이 취소됐다. */
  static final String CANCELED = "CANCELED";

  /** 「완료된 듯」 종류이자 판정 값 — 다른 사람이 처리했다. */
  static final String DONE_BY_OTHER = "DONE_BY_OTHER";

  private final MailTodoSuggestionRepository todoRepo;
  private final MailAnalysisService analysis;
  private final TransactionTemplate txTemplate;
  private final AiCallTimeouts timeouts;

  /** 회차 루프·판정 게이트·실패 세기 — 회신 대기 감시와 같은 규칙을 쓴다. */
  private final MailTodoWatchGate gate;

  /** 표시 시각의 기준 시계 — 테스트가 고정한다. */
  private final Clock clock;

  /** 후보 페이지 크기 — 테스트가 작게 바꿔 페이지 넘김을 본다. */
  int candidatePageSize = MailTodoReplyWatchService.CANDIDATE_PAGE;

  @Autowired
  public MailTodoTaskWatchService(
      MailTodoSuggestionRepository todoRepo,
      MailAnalysisService analysis,
      PlatformTransactionManager txManager,
      MailAnalysisBreaker breaker,
      AiCallTimeouts timeouts) {
    this(todoRepo, analysis, txManager, breaker, timeouts, Clock.systemUTC());
  }

  /** 테스트용 — 차단기와 시계를 직접 넣는다. */
  MailTodoTaskWatchService(
      MailTodoSuggestionRepository todoRepo,
      MailAnalysisService analysis,
      PlatformTransactionManager txManager,
      MailAnalysisBreaker breaker,
      AiCallTimeouts timeouts,
      Clock clock) {
    this.todoRepo = todoRepo;
    this.analysis = analysis;
    this.txTemplate = new TransactionTemplate(txManager);
    this.timeouts = timeouts;
    this.gate = new MailTodoWatchGate(todoRepo, txTemplate, breaker, "내가 할 일");
    this.clock = clock;
  }

  /**
   * 현재 테넌트의 감시 한 회차. 호출자가 테넌트·스케줄러 범위를 세운 뒤 트랜잭션 밖에서 부른다. 후보를 id 순 키셋 페이지로 끝까지 읽고, 회차 마감이 지나면 남은
   * 페이지는 다음 회차로 넘긴다. 후보 하나의 실패는 로그만 남기고 다음 후보로 간다.
   *
   * @param deadline 회차 마감 — 판정 호출 하나가 최악으로 끝날 시간이 남지 않으면 AI 판정을 멈추고, 마감이 지나면 페이지 넘김도 멈춘다
   */
  public void runForCurrentTenant(RoundDeadline deadline) {
    // 다른 곳에서 이슈가 닫히거나 표시 뒤 상태가 바뀐 제안의 「완료된 듯」 표시를 먼저 비운다 — 다시 열렸을 때 옛 카드가 되살아나지 않고 감시 후보로 돌아오게. 실패는
    // 로그만
    try {
      txTemplate.executeWithoutResult(status -> todoRepo.clearStaleLikelyDone());
    } catch (RuntimeException e) {
      log.warn("낡은 「완료된 듯」 표시 정리 실패 — 이번 회차는 그대로 진행: {}", e.toString());
    }
    Duration perCall = MailAiConfig.readTimeout(timeouts);
    gate.runRound(
        analysis.newProfileCache(), // 이 회차 동안 "나" 주소 1회 조회
        deadline,
        candidatePageSize,
        afterId -> todoRepo.listTaskCandidates(afterId, candidatePageSize),
        TaskCandidate::suggestionId,
        TaskCandidate::userId,
        (c, mine, judging) -> watchOne(c, mine, judging, deadline, perCall));
  }

  /**
   * 후보 하나 — 커서 바로 뒤 스레드 메일 한 통을 본다. 내 회신이면 AI 없이 표시하고(내 회신 커서만 옮긴다), 남의 메일이면 본문 상태에 따라 기다리거나
   * (PENDING) 실패로 세거나(MISSING) AI 로 판정한다(READY).
   */
  private Outcome watchOne(
      TaskCandidate c,
      Set<String> mine,
      boolean judging,
      RoundDeadline deadline,
      Duration perCall) {
    OffsetDateTime now = OffsetDateTime.now(clock);
    ThreadMessage m =
        txTemplate.execute(status -> todoRepo.findNextThreadMessage(c, mine, now).orElse(null));
    if (m == null) {
      return Outcome.NOT_JUDGED;
    }
    if (m.mine()) {
      // 내가 회신했다 — AI 없이 「완료된 듯」(회신 본문 앞부분을 근거로). 내 회신 커서만 옮겨 앞선 남의 메일 판정은 남긴다
      String excerpt = MailTodoWatchGate.excerpt(m.excerptSource());
      txTemplate.executeWithoutResult(
          status ->
              todoRepo.markLikelyDone(c.suggestionId(), LIKELY_DONE, m.messageId(), excerpt, true));
      return Outcome.JUDGED;
    }
    if (m.bodyState() == BodyState.PENDING) {
      // 백그라운드 본문 보충이 곧 받을 메일 — 실패로 세지 않고 커서를 둔 채 기다린다(뒤 메일이 먼저 판정돼 이 메일을 건너뛰지 않게)
      return Outcome.NOT_JUDGED;
    }
    if (m.bodyState() == BodyState.MISSING) {
      // 본문을 받을 가망이 없다 — AI 를 부르지 않고 실패로 세어 상한째에 포기·커서를 넘긴다(맨 앞에서 뒤 메일을 영영 막지 않게)
      gate.countFailure(c.suggestionId(), m.messageId());
      return Outcome.NOT_JUDGED;
    }
    return judge(c, m, judging, deadline, perCall);
  }

  /** 남의 메일 한 통을 AI 로 판정해 기록한다 — 게이트·실패 세기·포기는 {@link MailTodoWatchGate#judge}. */
  private Outcome judge(
      TaskCandidate c, ThreadMessage m, boolean judging, RoundDeadline deadline, Duration perCall) {
    return gate.judge(
        c.suggestionId(),
        m.messageId(),
        judging,
        deadline,
        perCall,
        () -> analysis.checkTask(c.userId(), m.messageId(), c.title(), c.evidence()),
        TaskCheckResult::verdict,
        r -> apply(c, m, r));
  }

  /** 판정 결과 기록 — CANCELED·DONE_BY_OTHER 면 그 종류로 「완료된 듯」, 그 밖(NONE·모르는 값)이면 커서만 옮긴다. */
  private void apply(TaskCandidate c, ThreadMessage m, TaskCheckResult r) {
    String verdict = r.verdict();
    if (CANCELED.equals(verdict) || DONE_BY_OTHER.equals(verdict)) {
      String excerpt = MailTodoWatchGate.excerpt(r.evidence());
      txTemplate.executeWithoutResult(
          status ->
              todoRepo.markLikelyDone(c.suggestionId(), verdict, m.messageId(), excerpt, false));
      return;
    }
    txTemplate.executeWithoutResult(
        status -> todoRepo.markReplyChecked(c.suggestionId(), m.messageId()));
  }
}
