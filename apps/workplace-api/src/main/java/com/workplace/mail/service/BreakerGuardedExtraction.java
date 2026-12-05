package com.workplace.mail.service;

import com.workplace.mail.service.MailAnalysisBreaker.Admission;
import com.workplace.mail.service.MailAnalysisService.TodoExtractOutcome;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;

/**
 * WP-2393 메일 할 일 추출 호출을 회로 차단기({@link MailAnalysisBreaker}) 안에서 한 번 부르는 공용 도우미.
 *
 * <p>적재 후 보낸 메일 추출·보낸 직후 훅·할 일 백필이 같은 순서를 쓴다 — 입장 확인(회로가 열렸으면 멈춤, 최근 실패한 메일이면 건너뜀) → 호출 → 응답을
 * 받았으면(CALLED) 성공 기록 → 예외면 차단기에 알리고 경고 로그. 호출자는 결과만 보고 자기 세기(상한·실패 수)와 루프 제어를 한다.
 */
@Slf4j
final class BreakerGuardedExtraction {

  /** 한 번의 시도 결과 종류. */
  enum Status {
    /** 회로가 열려 있다 — 호출하지 않았다. 남은 메일도 같은 이유로 못 하니 호출자는 루프를 멈춘다. */
    OPEN,
    /** 그 메일이 최근 모델 실패해 건너뛴다 — 호출하지 않았다. */
    SKIPPED,
    /** 호출이 예외 없이 끝났다(outcome 이 호출 결과, 대상이 아니면 null 일 수 있다). */
    DONE,
    /** 호출이 예외로 끝났다(error). 차단기에는 이미 알렸다. */
    FAILED
  }

  /** 시도 결과 — outcome 은 DONE 일 때, error 는 FAILED 일 때만 있다. */
  record Result(Status status, TodoExtractOutcome outcome, RuntimeException error) {}

  private final MailAnalysisBreaker breaker;

  BreakerGuardedExtraction(MailAnalysisBreaker breaker) {
    this.breaker = breaker;
  }

  /**
   * 차단기를 거쳐 추출을 한 번 부른다.
   *
   * @param label 실패 경고 로그에 붙일 작업 이름
   * @param call 추출 호출(예외는 여기서 삼켜 FAILED 로 돌려준다)
   */
  Result run(long messageId, String label, Supplier<TodoExtractOutcome> call) {
    Admission admission = breaker.admit(messageId);
    if (admission == Admission.OPEN) {
      return new Result(Status.OPEN, null, null);
    }
    if (admission == Admission.SKIP) {
      return new Result(Status.SKIPPED, null, null);
    }
    try {
      TodoExtractOutcome outcome = call.get();
      if (outcome == TodoExtractOutcome.CALLED) {
        breaker.recordSuccess();
      }
      return new Result(Status.DONE, outcome, null);
    } catch (RuntimeException e) {
      breaker.onError(messageId, e); // 모델 실패만 센다
      log.warn("{} 실패 (messageId={}): {}", label, messageId, e.toString());
      return new Result(Status.FAILED, null, e);
    }
  }
}
