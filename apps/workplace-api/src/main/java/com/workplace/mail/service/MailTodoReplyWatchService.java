package com.workplace.mail.service;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.RoundDeadline;
import com.workplace.global.share.IssueIntegrationStatusPort;
import com.workplace.global.share.IssueIntegrationStatusPort.Closed;
import com.workplace.mail.outbound.MailAiConfig;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckResult;
import com.workplace.mail.outbound.MailTodoDelayedEvent;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository.BodyState;
import com.workplace.mail.repository.MailTodoSuggestionRepository.ReplyMessage;
import com.workplace.mail.repository.MailTodoSuggestionRepository.WatchCandidate;
import com.workplace.mail.service.MailTodoWatchGate.Outcome;
import com.workplace.mail.util.BusinessDays;
import java.time.Clock;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.Optional;
import java.util.Set;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2394 회신 대기 감시 — 이슈로 담은 「회신 대기」 할 일마다 같은 스레드에 새로 온 상대 답장을 AI 로 판정해 처리하고, 답이 없으면 3영업일 뒤 지연 알림을
 * 낸다. {@link MailTodoReplyWatchScheduler} 가 테넌트마다 한 번씩 부른다.
 *
 * <ul>
 *   <li>답장 판정: ANSWERED 면 이슈를 자동 완료(포트 {@link IssueIntegrationStatusPort#closeIfOpen}, 행위자 「메일 자동
 *       완료」)하고 근거를 남긴다 — 그 사이 사람이 먼저 닫았으면 덮어쓰지 않고 판정 커서만 옮긴다. INTERIM 이면 다음 행동(제안 제목)과 지연 기준을 고치고,
 *       UNRELATED 면 커서만 옮긴다. 커서 덕분에 같은 답장은 다시 판정하지 않는다.
 *   <li>답장은 아직 판정하지 않은 것 중 가장 오래된 것부터 후보마다 회차당 한 통씩 판정한다 — 커서가 앞선 실제 답을 건너뛰지 않게.
 *   <li>호출 실패(예외)·판정 준비 안 됨은 커서를 옮기지 않아 다음 회차가 다시 시도하고 다음 후보로 간다. 같은 답장이 {@link
 *       MailTodoWatchGate#MAX_CHECK_FAILURES}번 실패하면 그 답장을 포기하고 커서를 넘긴다 — 답장 하나가 뒤 답장·지연 판정을 영영 막지
 *       않게(WP-2394 리뷰 후속). 판정은 받았는데 기록이 실패하면 같은 답장을 LLM 에 끝없이 다시 보내지 않게 그 답장을 포기하고 별도 트랜잭션으로 커서만
 *       옮긴다. 비서 없음·한도 대기는 사용자 쪽 사정이라 그 사용자의 남은 후보는 이번 회차에서 판정만 건너뛰고 지연 판정은 계속한다.
 *   <li>본문이 아직 적재되지 않은 답장도 고른다(WP-2441) — 안 그러면 본문을 늦게 받은 앞선 답장이 있는 채로 뒤 답장 판정이 커서를 넘겨 그 답장을 영영
 *       건너뛴다. 백그라운드 본문 보충이 곧 받을 답장({@link MailTodoSuggestionRepository.BodyState#PENDING})은 실패로 세지
 *       않고 기다려 본문이 들어오면 뒤 답장보다 먼저 판정하고, 받을 가망이 없는 답장(MISSING)은 AI 를 부르지 않고 실패로 세어 상한 뒤 포기한다.
 *   <li>모델이 멈췄을 때 후보마다 시간 초과를 기다리지 않게 백필과 같은 회로 차단기({@link MailAnalysisBreaker})를 거친다. 회로가 열리거나 회차
 *       마감({@link RoundDeadline})에 닿으면 이번 회차의 판정만 멈추고, AI 가 필요 없는 지연 판정은 계속한다.
 *   <li>지연: 답을 받았지만 이슈를 닫지 못한 일(answered_at)은 보지 않는다. 판정을 기다리는 답장이 없고(이미 판정한 무관한 답장은 막지 않는다) 기준(마지막
 *       중간 답 시각, 없으면 원본 메일 시각)에서 KST 3영업일이 지났으면 지연 표시를 한 번만 찍고 같은 트랜잭션에서 {@link
 *       MailTodoDelayedEvent} 를 발행한다(알림 도메인이 동기로 받아 인박스 알림을 만든다).
 * </ul>
 *
 * <p>LLM 호출은 트랜잭션 밖에서 하고 후보 조회·답장 조회·결과 기록만 짧은 트랜잭션으로 감싼다(RLS GUC 주입).
 *
 * <p>회차 루프·판정 게이트·실패 세기는 내가 할 일 감시와 함께 쓰는 {@link MailTodoWatchGate} 가 맡는다(WP-2395).
 */
@Service
public class MailTodoReplyWatchService {

  /** 후보를 한 번에 읽는 페이지 크기 — 회차 안에서 키셋으로 페이지를 넘겨 끝까지(또는 회차 마감까지) 본다. */
  static final int CANDIDATE_PAGE = 200;

  /** 지연으로 보는 영업일 수(설계 「지연 기준」). */
  static final int DELAY_BUSINESS_DAYS = 3;

  /** 영업일을 세는 시간대 — 사용자가 사는 KST. */
  static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

  /** 판정 결과 값(ai-agent 응답 verdict). */
  static final String ANSWERED = "ANSWERED";

  static final String INTERIM = "INTERIM";

  /** 자동 완료 때 이슈 이력·알림에 보이는 행위자 라벨(WP-2394) — 메일 모듈 소관이라 글로벌 포트가 아니라 여기에 둔다. */
  static final String AUTO_COMPLETE_LABEL = "메일 자동 완료";

  private final MailTodoSuggestionRepository todoRepo;
  private final MailAnalysisService analysis;
  private final IssueIntegrationStatusPort issuePort;
  private final ApplicationEventPublisher publisher;
  private final TransactionTemplate txTemplate;
  private final AiCallTimeouts timeouts;

  /** 회차 루프·판정 게이트·실패 세기 — 내가 할 일 감시와 같은 규칙을 쓴다. */
  private final MailTodoWatchGate gate;

  /** 지연 판정·자동 완료 시각의 기준 시계 — 테스트가 영업일 경과를 정한다. */
  private final Clock clock;

  /** 후보 페이지 크기 — 테스트가 작게 바꿔 페이지 넘김을 본다. */
  int candidatePageSize = CANDIDATE_PAGE;

  @Autowired
  public MailTodoReplyWatchService(
      MailTodoSuggestionRepository todoRepo,
      MailAnalysisService analysis,
      IssueIntegrationStatusPort issuePort,
      ApplicationEventPublisher publisher,
      PlatformTransactionManager txManager,
      MailAnalysisBreaker breaker,
      AiCallTimeouts timeouts) {
    this(todoRepo, analysis, issuePort, publisher, txManager, breaker, timeouts, Clock.systemUTC());
  }

  /** 테스트용 — 차단기와 시계를 직접 넣는다. */
  MailTodoReplyWatchService(
      MailTodoSuggestionRepository todoRepo,
      MailAnalysisService analysis,
      IssueIntegrationStatusPort issuePort,
      ApplicationEventPublisher publisher,
      PlatformTransactionManager txManager,
      MailAnalysisBreaker breaker,
      AiCallTimeouts timeouts,
      Clock clock) {
    this.todoRepo = todoRepo;
    this.analysis = analysis;
    this.issuePort = issuePort;
    this.publisher = publisher;
    this.txTemplate = new TransactionTemplate(txManager);
    this.timeouts = timeouts;
    this.gate = new MailTodoWatchGate(todoRepo, txTemplate, breaker, "회신 대기");
    this.clock = clock;
  }

  /**
   * 현재 테넌트의 감시 한 회차. 호출자가 테넌트·스케줄러 범위를 세운 뒤 트랜잭션 밖에서 부른다. 후보를 id 순 키셋 페이지로 끝까지 읽는다 — 앞쪽 후보만 보느라 새
   * 후보가 굶지 않게. 회차 마감이 지나면 남은 페이지는 다음 회차로 넘긴다. 비서 없음·한도 대기가 난 사용자는 이번 회차에서 판정만 건너뛰고 지연 판정은 계속한다. 후보
   * 하나의 실패는 로그만 남기고 다음 후보로 간다.
   *
   * @param deadline 회차 마감 — 판정 호출 하나가 최악으로 끝날 시간이 남지 않으면 판정을 멈추고, 마감이 지나면 페이지 넘김도 멈춘다
   */
  public void runForCurrentTenant(RoundDeadline deadline) {
    Duration perCall = MailAiConfig.readTimeout(timeouts);
    gate.runRound(
        analysis.newProfileCache(), // 이 회차 동안 "나" 주소 1회 조회
        deadline,
        candidatePageSize,
        afterId -> todoRepo.listWatchCandidates(afterId, candidatePageSize),
        WatchCandidate::suggestionId,
        WatchCandidate::userId,
        (c, mine, judging) -> watchOne(c, mine, judging, deadline, perCall));
  }

  /**
   * 후보 하나 — 판정할 새 답장(커서 바로 뒤의 것)이 있으면 판정하고, 판정하지 않았으면(답장 없음·멈춤·차단기 건너뜀·계정 AI 꺼짐·호출 실패) 지연을 본다. 판정을
   * 기다리는 답장이 있으면 지연 판정의 {@link MailTodoSuggestionRepository#hasReplyAfter} 가 막아 답이 온 일을 지연이라 알리지
   * 않는다. 판정을 마친 답장(무관한 자동 응답 등)은 지연을 막지 않는다 — 다음 회차의 지연 판정이 본다.
   */
  private Outcome watchOne(
      WatchCandidate c,
      Set<String> mine,
      boolean judging,
      RoundDeadline deadline,
      Duration perCall) {
    // 이 후보를 보는 시각 — 답장 조회와 지연 판정이 같은 미적재 대기 경계를 보게 한 번만 구한다
    OffsetDateTime now = OffsetDateTime.now(clock);
    ReplyMessage reply =
        txTemplate.execute(status -> todoRepo.findNextUnjudgedReply(c, mine, now).orElse(null));
    Outcome outcome =
        reply == null ? Outcome.NOT_JUDGED : judge(c, reply, judging, deadline, perCall);
    if (outcome != Outcome.JUDGED) {
      // 판정만 못 했다 — 답장이 온 일은 hasReplyAfter 가 막고, 답이 없는 일은 지연을 알린다.
      // 판정할 답장이 없어도(reply == null) 계정 AI 를 끈 메일함의 답장은 판정 대상에서 빠졌을 뿐 답이 온 것이라 hasReplyAfter 로 다시 본다.
      checkDelay(c, mine, now);
    }
    return outcome;
  }

  /** 새 답장 한 통을 판정해 기록한다 — 게이트·실패 세기·포기는 {@link MailTodoWatchGate#judge}. */
  private Outcome judge(
      WatchCandidate c,
      ReplyMessage reply,
      boolean judging,
      RoundDeadline deadline,
      Duration perCall) {
    if (reply.bodyState() == BodyState.PENDING) {
      // 본문을 아직 못 받았지만 백그라운드 본문 보충이 곧 받는다 — 회차 마감·차단기와 상관없이 실패로 세지 않고 기다린다.
      // 커서를 옮기지 않아, 본문이 들어오면 뒤 답장보다 먼저 판정된다(WP-2441). 지연 알림은 hasReplyAfter 가 기다리는 동안 미룬다.
      return Outcome.NOT_JUDGED;
    }
    if (reply.bodyState() == BodyState.MISSING) {
      // 본문이 오지 않을 답장(보충 대상 밖·대기 기간 경과) — AI 를 부르지 않고 실패로 세어, 상한 회차 뒤 포기하고 커서를 넘긴다(WP-2441).
      gate.countFailure(c.suggestionId(), reply.messageId());
      return Outcome.NOT_JUDGED;
    }
    return gate.judge(
        c.suggestionId(),
        reply.messageId(),
        judging,
        deadline,
        perCall,
        () -> analysis.checkReply(c.userId(), reply.messageId(), c.title(), c.evidence()),
        ReplyCheckResult::verdict,
        r -> apply(c, reply, r));
  }

  /** 판정 결과를 기록한다 — 자동 완료는 이슈 닫기와 제안 기록을 한 트랜잭션에 묶는다(닫았는데 기록이 없는 상태를 막는다). */
  private void apply(WatchCandidate c, ReplyMessage reply, ReplyCheckResult r) {
    long messageId = reply.messageId();
    if (ANSWERED.equals(r.verdict())) {
      OffsetDateTime now = OffsetDateTime.now(clock);
      txTemplate.executeWithoutResult(
          status -> {
            Optional<Closed> closed =
                issuePort.closeIfOpen(
                    c.projectId(), c.issueId(), AUTO_COMPLETE_LABEL, now.toInstant());
            if (closed.isPresent()) {
              todoRepo.markAutoCompleted(
                  c.suggestionId(),
                  messageId,
                  MailTodoWatchGate.excerpt(r.evidence()),
                  now,
                  closed.get().prevStatusId(),
                  closed.get().doneStatusId());
            } else {
              // 사람이 먼저 닫았거나 그 사이 상태가 바뀌었다 — 덮어쓰지 않고 이 답장을 다시 보지 않게 커서를 옮긴다.
              // 이슈가 아직 열려 있어도(완료 상태 없음·경합) 답은 받았으니 「답 받음」 표시를 남기고 지연 표시를 지워,
              // 답을 받은 일에 「회신 대기 지연」 알림이 나가지 않게 한다(다음 행동 제목은 그대로).
              todoRepo.markAnsweredNotClosed(c.suggestionId(), messageId, reply.receivedAt());
            }
          });
      return;
    }
    if (INTERIM.equals(r.verdict())) {
      // 중간 답 — 다음 행동만 고치고 지연 기준을 답장 시각으로 옮긴다(이슈는 그대로)
      txTemplate.executeWithoutResult(
          status ->
              todoRepo.markInterim(
                  c.suggestionId(), messageId, r.nextAction(), reply.receivedAt()));
      return;
    }
    // UNRELATED(또는 모르는 값) — 이 답장은 다시 보지 않는다
    txTemplate.executeWithoutResult(
        status -> todoRepo.markReplyChecked(c.suggestionId(), messageId));
  }

  /**
   * 지연 판정 — 아직 지연 표시가 없고, 답을 받았지만 닫지 못한 일(answered_at)이 아니며, 기준에서 KST 3영업일이 지났고, 기준 뒤에 아직 판정하지 않은
   * 상대 답장이 없으면 지연 표시를 한 번 찍고 알림 이벤트를 낸다. 표시와 알림(동기 리스너)이 한 트랜잭션이라 알림이 실패하면 표시도 롤백돼 다음 회차가 다시 시도한다.
   */
  private void checkDelay(WatchCandidate c, Set<String> mine, OffsetDateTime now) {
    if (c.delayedAt() != null || c.answeredAt() != null) {
      return;
    }
    OffsetDateTime base = c.waitSince() != null ? c.waitSince() : c.sourceAt();
    if (base == null) {
      return;
    }
    if (!BusinessDays.isPast(base, DELAY_BUSINESS_DAYS, now, SEOUL)) {
      return;
    }
    txTemplate.executeWithoutResult(
        status -> {
          // 기준 뒤에 아직 판정하지 않은 답장이 있으면 답을 받아 판정을 기다리는 중이다 — 지연이 아니다
          if (todoRepo.hasReplyAfter(c, mine, base, now)) {
            return;
          }
          if (todoRepo.markDelayed(c.suggestionId(), now)) {
            publisher.publishEvent(
                new MailTodoDelayedEvent(c.userId(), c.suggestionId(), c.title()));
          }
        });
  }
}
