package com.workplace.mail.service;

import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.repository.EmailMessageRepository.TodoBackfillCandidate;
import com.workplace.mail.repository.MailTodoBackfillUsageRepository;
import com.workplace.mail.service.BreakerGuardedExtraction.Result;
import com.workplace.mail.service.BreakerGuardedExtraction.Status;
import com.workplace.mail.service.MailAnalysisService.TodoExtractOutcome;
import java.time.Clock;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2393 최근 {@link MailAnalysisService#TODO_RECENT_DAYS}일 메일 할 일 백필 — 이미 읽은 받은 메일·보낸 메일처럼 ④ 를 거치지
 * 않아 할 일 제안이 뽑히지 않은 메일을 사용자별로 최신순으로 골라 {@link MailAnalysisService#extractTodosOnly} 로 넘긴다.
 *
 * <ul>
 *   <li>하루 상한: 사용자당 KST 날짜 기준 {@link #DAILY_CAP}회 — ai-agent 를 실제로 부른 호출만 센다(성공한 CALLED 와, 모델
 *       실패({@link MailAnalysisBreaker#countsAsModelFailure})로 끝난 호출 모두). 부르지 않고 표시만 찍은 메일은 세지 않는다.
 *       사용량은 읽고 나서 올리므로 두 파드가 같은 사용자를 동시에 돌면 상한을 조금 넘을 수 있는 근사치다 — 스케줄러의 파드 간 잠금이 이를 막는다.
 *   <li>회차 상한: 한 회차에 사용자당 최대 {@link #PER_USER_PER_ROUND}회 — 한 사용자가 실행기를 오래 잡지 않게 한다.
 *   <li>후보는 처리할 호출 수의 2배씩 쪽(page)으로 가져온다 — 지금 못 하는 메일(본문 미적재·차단기 건너뜀 등)이 최신 쪽을 차지해도 다음 쪽으로 넘어가 더
 *       오래된 메일을 처리하고, 한 회차에 훑는 후보는 {@link #MAX_SCAN_PER_ROUND}개로 묶는다(리뷰 후속).
 *   <li>한도 대기·비서 없음은 사용자 쪽 사정이라 남은 메일도 같은 이유로 못 한다 — 그 사용자 회차를 바로 끝낸다.
 *   <li>메일 단위 예외는 {@link MailAnalysisBreaker} 에 알리고 다음 메일로 간다. 차단기가 열리면 회차를 끝낸다.
 *   <li>같은 메일에서 모델 실패가 {@link #MAX_EXTRACT_FAILURES}회 쌓이면 추출을 마친 것으로 표시해 후보에서 뺀다 — 늘 실패하는 메일이 14일
 *       동안 매 회차 호출과 하루 상한을 깎지 않게(WP-2393).
 *   <li>스케줄러는 회차 마감 안에 끝나는 호출 수(maxCalls)를 넘긴다 — 사용자 중간에서도 그 수를 넘겨 부르지 않는다(WP-2393).
 * </ul>
 *
 * <p>LLM 호출은 트랜잭션 밖(추출 서비스 안)에서 하고 사용량 조회·후보 조회·사용량 올리기만 짧은 트랜잭션으로 감싼다(RLS GUC 주입).
 */
@Slf4j
@Service
public class MailTodoBackfillService {

  /** 사용자당 하루(KST) 백필 LLM 호출 상한. */
  public static final int DAILY_CAP = 100;

  /** 한 회차에 사용자당 부르는 최대 횟수. */
  public static final int PER_USER_PER_ROUND = 20;

  /** 같은 메일에서 모델 실패가 이 횟수만큼 쌓이면 추출을 마친 것으로 표시해 다시 부르지 않는다(WP-2393 — 실패 반복 메일). */
  public static final int MAX_EXTRACT_FAILURES = 3;

  /**
   * WP-2393 한 회차에 사용자당 훑는 후보 수 상한 — 부르지 않고 넘어가는 후보가 많아도 다음 쪽으로 넘어가며 처리하되, 한 사용자가 회차를 오래 잡지 않게
   * 묶는다(리뷰 후속).
   */
  static final int MAX_SCAN_PER_ROUND = 200;

  /** WP-2393 모델과 무관한 예외가 이 횟수만큼 잇달아 나면 장애로 보고 그 사용자 회차를 끝낸다(리뷰 후속). */
  static final int MAX_ERRORS_IN_ROW = 3;

  /** WP-2393 후보 한 쪽의 최소 크기 — 작은 회차 상한에서도 쪽 조회 횟수를 묶는다. */
  private static final int MIN_PAGE_SIZE = 20;

  private final EmailMessageRepository messageRepo;
  private final MailTodoBackfillUsageRepository usageRepo;
  private final MailAnalysisService analysis;
  private final TransactionTemplate txTemplate;

  /**
   * 메일 백필 회로 차단기(WP-1812) — 적재 후 분석(MailBackfillService)·요약 백필·분류 백필·이 할 일 백필이 함께 쓰는 하나의 빈이다(테넌트별
   * 상태). 모델 실패가 이어지면 회차를 쉬고 실패한 메일은 한동안 건너뛴다. 다른 백필의 실패로 열려도 이 백필이 같이 쉬는 것이 의도다 — 같은 모델이 멈춘 것이라서.
   */
  private final MailAnalysisBreaker breaker;

  /** 차단기 안에서 추출을 한 번 부르는 공용 도우미(WP-2393) — 입장·성공 기록·예외 알림을 한 곳에서 한다. */
  private final BreakerGuardedExtraction guarded;

  public MailTodoBackfillService(
      EmailMessageRepository messageRepo,
      MailTodoBackfillUsageRepository usageRepo,
      MailAnalysisService analysis,
      PlatformTransactionManager txManager,
      MailAnalysisBreaker breaker) {
    this.messageRepo = messageRepo;
    this.usageRepo = usageRepo;
    this.analysis = analysis;
    this.txTemplate = new TransactionTemplate(txManager);
    this.breaker = breaker;
    this.guarded = new BreakerGuardedExtraction(breaker);
  }

  /**
   * 사용자 한 명의 백필 한 회차 — 오늘(KST) 남은 상한과 회차 상한·마감 상한 중 가장 작은 수만큼 부른다. 호출부가 테넌트 범위를 세운 뒤 트랜잭션 밖에서 부른다.
   * 스케줄러가 「마감까지 남은 시간 ÷ 호출 최악」을 maxCalls 로 넘겨 사용자 중간에서도 잠금 안에 끝나게 한다(WP-2393).
   *
   * @param clock 오늘 날짜·후보 범위의 기준 시계(테스트가 날짜를 옮긴다)
   * @param maxCalls 이번 회차에 이 사용자에게 허용하는 최대 호출 수(회차 마감에서 계산)
   * @return 이번 회차에 ai-agent 를 부른 횟수(CALLED 수 + 모델 실패 수)
   */
  public int backfillUserNow(long userId, Clock clock, int maxCalls) {
    LocalDate today = LocalDate.ofInstant(clock.instant(), MailAnalysisService.SEOUL);
    Integer used = txTemplate.execute(status -> usageRepo.callsOn(userId, today));
    int limit =
        Math.min(Math.min(DAILY_CAP - (used == null ? 0 : used), PER_USER_PER_ROUND), maxCalls);
    if (limit <= 0) {
      return 0; // 오늘 상한을 다 썼다 — 다음 KST 날에 이어서
    }
    OffsetDateTime since =
        OffsetDateTime.now(clock).minusDays(MailAnalysisService.TODO_RECENT_DAYS);
    UserMailProfileCache profiles = analysis.newProfileCache(); // 이 회차 동안 "나" 프로필 1회 조회(WP-150)
    // 호출 수의 2배씩 쪽(page)으로 가져온다. 부르지 않고 넘어간 후보(본문 대기·차단기 건너뜀·실패)가 최신 쪽을 계속 차지해도 그 뒤 쪽으로
    // 넘어가 더 오래된 메일을 처리하되(리뷰 후속), 회차가 훑는 후보 수는 MAX_SCAN_PER_ROUND 로 묶는다.
    // 한 쪽이 너무 작으면(limit 1 → 2) 건너뛴 후보가 많을 때 쪽 조회만 수십 번 돈다 — 최소 20개씩 가져온다
    int pageSize = Math.min(Math.max(limit * 2, MIN_PAGE_SIZE), MAX_SCAN_PER_ROUND);
    int called = 0;
    int scanned = 0;
    int errorsInRow = 0;
    TodoBackfillCandidate after = null;
    while (called < limit && scanned < MAX_SCAN_PER_ROUND) {
      TodoBackfillCandidate cursor = after;
      List<TodoBackfillCandidate> page =
          txTemplate.execute(
              status -> messageRepo.listTodoBackfillCandidates(userId, since, cursor, pageSize));
      if (page == null || page.isEmpty()) {
        break;
      }
      for (TodoBackfillCandidate c : page) {
        if (called >= limit || scanned >= MAX_SCAN_PER_ROUND) {
          return called;
        }
        scanned++;
        Step step = backfillOne(userId, c.id(), today, profiles);
        called += step.calls();
        // 모델과 무관한 예외(본문 적재·DB 장애)는 차단기가 세지 않는다 — 잇달아 나면 장애로 보고 이 사용자 회차를 끝내, 쪽을 넘기며 매 후보마다
        // 시간 초과를 기다리느라 회차를 오래 잡지 않게 한다(리뷰 후속)
        errorsInRow = step.error() ? errorsInRow + 1 : 0;
        if (step.stopRound() || errorsInRow >= MAX_ERRORS_IN_ROW) {
          return called;
        }
      }
      if (page.size() < pageSize) {
        break; // 마지막 쪽 — 더 오래된 후보가 없다
      }
      after = page.get(page.size() - 1);
    }
    return called;
  }

  /** WP-2393 후보 하나를 처리한 결과 — 이번에 센 호출 수, 이 사용자 회차를 끝낼지, 모델과 무관한 예외였는지. */
  private record Step(int calls, boolean stopRound, boolean error) {
    Step(int calls, boolean stopRound) {
      this(calls, stopRound, false);
    }
  }

  /** WP-2393 후보 메일 하나를 차단기 안에서 추출하고, 결과에 따라 호출 수를 세거나 실패를 쌓는다. */
  private Step backfillOne(long userId, long id, LocalDate today, UserMailProfileCache profiles) {
    Result r = guarded.run(id, "메일 할 일 백필", () -> analysis.extractTodosOnly(userId, id, profiles));
    if (r.status() == Status.OPEN) {
      return new Step(0, true); // 회로가 열렸다 — 남은 메일은 닫힌 뒤 다음 회차가 다시 집는다
    }
    if (r.status() == Status.SKIPPED) {
      return new Step(0, false); // 최근 모델 실패한 메일 — 한동안 다시 부르지 않는다
    }
    if (r.status() == Status.FAILED) {
      if (!MailAnalysisBreaker.countsAsModelFailure(r.error())) {
        // 본문 적재·DB 같은 모델과 무관한 예외는 일시 장애일 수 있어 실패 수에 넣지 않는다 — 쌓아 표시하면 장애가 지나간 뒤에도 그 메일을
        // 영영 뽑지 못한다. 이번 회차에서는 다음 쪽으로 넘어가므로 더 오래된 메일을 막지 않는다(리뷰 후속).
        return new Step(0, false, true);
      }
      // WP-2393 ai-agent 를 실제로 불렀다가 실패한 호출도 비용이 든다 — 하루 상한·회차 상한이 실제 호출 수를 묶도록 함께 센다
      int calls = countCall(userId, today);
      // 같은 메일의 실패 수를 올리고 상한에 닿으면 추출 마침으로 표시한다 — 늘 실패하는 메일이 후보 창(14일)에서 빠지게
      recordFailure(userId, id);
      return new Step(calls, false);
    }
    if (r.outcome() == TodoExtractOutcome.CALLED) {
      return new Step(countCall(userId, today), false);
    }
    if (r.outcome() == TodoExtractOutcome.SKIPPED_NO_ASSISTANT) {
      return new Step(0, true); // 비서 없음·한도 대기 — 남은 메일도 같은 이유로 못 한다
    }
    return new Step(0, false); // MARKED_WITHOUT_CALL·SKIPPED_NOT_READY 는 상한에 세지 않고 다음 메일로
  }

  /** WP-2393 메일의 추출 실패 수를 올리고, 상한에 닿아 추출 마침으로 표시됐으면 경고 로그를 남긴다. */
  private void recordFailure(long userId, long id) {
    Boolean marked =
        txTemplate.execute(
            status -> messageRepo.recordTodoExtractFailure(id, MAX_EXTRACT_FAILURES));
    if (Boolean.TRUE.equals(marked)) {
      log.warn(
          "메일 할 일 추출 {}회 실패 — 다시 부르지 않음 userId={} messageId={}", MAX_EXTRACT_FAILURES, userId, id);
    }
  }

  /** WP-2393 ai-agent 를 실제로 부른 호출 한 건을 오늘 사용량에 올리고, 회차 호출 수에 더할 1 을 돌려준다(성공·모델 실패 공통). */
  private int countCall(long userId, LocalDate today) {
    txTemplate.executeWithoutResult(status -> usageRepo.increment(userId, today));
    return 1;
  }
}
