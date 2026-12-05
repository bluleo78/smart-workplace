package com.workplace.mail.service;

import com.workplace.mail.repository.EmailMessageRepository;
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
 *   <li>후보는 처리할 호출 수의 2배만 가져와 그 안에서만 돈다 — 지금 못 하는 메일(본문 미적재 등)이 후보로 남아도 회차가 그 위에서 헛돌지 않는다.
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
    // 호출 수의 2배만 가져온다 — 부르지 않고 찍기만 하는 메일·지금 못 하는 메일이 섞여도 회차 처리 건수가 묶인다
    List<Long> ids =
        txTemplate.execute(status -> messageRepo.listTodoBackfillIds(userId, since, limit * 2));
    if (ids == null || ids.isEmpty()) {
      return 0;
    }
    UserMailProfileCache profiles = analysis.newProfileCache(); // 이 회차 동안 "나" 프로필 1회 조회(WP-150)
    int called = 0;
    for (Long id : ids) {
      if (called >= limit) {
        break;
      }
      Result r =
          guarded.run(id, "메일 할 일 백필", () -> analysis.extractTodosOnly(userId, id, profiles));
      if (r.status() == Status.OPEN) {
        break; // 회로가 열렸다 — 남은 메일은 닫힌 뒤 다음 회차가 다시 집는다
      }
      if (r.status() == Status.SKIPPED) {
        continue; // 최근 모델 실패한 메일 — 한동안 다시 부르지 않는다
      }
      if (r.status() == Status.FAILED) {
        if (MailAnalysisBreaker.countsAsModelFailure(r.error())) {
          // WP-2393 ai-agent 를 실제로 불렀다가 실패한 호출도 비용이 든다 — 하루 상한·회차 상한이 실제 호출 수를 묶도록 함께 센다
          called += countCall(userId, today);
          // WP-2393 같은 메일의 실패 수를 올리고 상한에 닿으면 추출 마침으로 표시한다 — 늘 실패하는 메일이 후보 창(14일)에서 빠지게
          Boolean marked =
              txTemplate.execute(
                  status -> messageRepo.recordTodoExtractFailure(id, MAX_EXTRACT_FAILURES));
          if (Boolean.TRUE.equals(marked)) {
            log.warn(
                "메일 할 일 추출 {}회 실패 — 다시 부르지 않음 userId={} messageId={}",
                MAX_EXTRACT_FAILURES,
                userId,
                id);
          }
        }
        continue;
      }
      if (r.outcome() == TodoExtractOutcome.CALLED) {
        called += countCall(userId, today);
      } else if (r.outcome() == TodoExtractOutcome.SKIPPED_NO_ASSISTANT) {
        break; // 비서 없음·한도 대기 — 남은 메일도 같은 이유로 못 한다
      }
      // MARKED_WITHOUT_CALL·SKIPPED_NOT_READY 는 상한에 세지 않고 다음 메일로
    }
    return called;
  }

  /** WP-2393 ai-agent 를 실제로 부른 호출 한 건을 오늘 사용량에 올리고, 회차 호출 수에 더할 1 을 돌려준다(성공·모델 실패 공통). */
  private int countCall(long userId, LocalDate today) {
    txTemplate.executeWithoutResult(status -> usageRepo.increment(userId, today));
    return 1;
  }
}
