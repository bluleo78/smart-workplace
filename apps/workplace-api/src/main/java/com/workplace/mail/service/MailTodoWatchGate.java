package com.workplace.mail.service;

import com.workplace.airun.RoundDeadline;
import com.workplace.global.util.Texts;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.service.MailAnalysisBreaker.Admission;
import com.workplace.mail.service.MailAnalysisService.ReplyCheckStatus;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.LongFunction;
import java.util.function.Supplier;
import java.util.function.ToLongFunction;
import lombok.extern.slf4j.Slf4j;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.StringUtils;

/**
 * 메일 할 일 감시 공용 도우미(WP-2394 회신 대기·WP-2395 내가 할 일) — 두 감시가 똑같이 따라야 하는 회차 루프와 AI 판정 게이트·실패 세기를 한 곳에
 * 둔다. 한쪽의 차단기·회차 마감·실패 상한 수정이 다른 쪽에 빠지지 않게 하려는 것이다. 무엇을 판정하고 어떻게 기록하는지는 각 서비스가 함수로 넘긴다.
 *
 * <ul>
 *   <li>회차 루프({@link #runRound}): 후보를 id 순 키셋 페이지로 끝까지(또는 회차 마감까지) 읽고, 사용자의 「나」 주소를 회차당 한 번 조회하며,
 *       비서 없음·한도 대기가 난 사용자는 판정만 건너뛰고, 회로가 열리거나 마감에 닿으면 이번 회차의 판정을 멈춘다. 후보 하나의 실패는 로그만 남기고 다음 후보로
 *       간다.
 *   <li>판정 게이트({@link #judge}): 멈춤·회차 마감·차단기 OPEN/SKIP 을 거쳐 판정을 부르고, 호출 실패(모델 실패만 센다)·판정 준비 안 됨은
 *       커서를 두고 실패를 세며 {@link #MAX_CHECK_FAILURES}번째면 그 메일을 포기한다. 판정은 받았는데 기록이 실패하면 같은 메일을 LLM 에 다시
 *       보내지 않게 커서만 옮긴다.
 * </ul>
 *
 * <p>LLM 호출은 트랜잭션 밖에서 하고 실패 세기·포기 기록만 짧은 트랜잭션으로 감싼다.
 */
@Slf4j
final class MailTodoWatchGate {

  /**
   * 메일 하나의 판정 실패 상한 — 이만큼 실패하면 그 메일을 포기하고 커서를 넘긴다. 세는 것은 모델 실패(차단기가 그 메일을 30분씩 건너뛰므로 약 2시간 넘게 실패해야
   * 닿는다)와 판정 준비 안 됨(content 미연결 — 5분 회차마다라 약 25분)이다. DB·연결 같은 일시 오류는 세지 않는다. 끝내 판정할 수 없는 메일이 감시를 영영
   * 막지는 않는다.
   */
  static final int MAX_CHECK_FAILURES = 5;

  /** 근거 인용 상한(자) — 카드 한 줄에 보일 만큼만 남긴다. */
  static final int EXCERPT_MAX = 300;

  /** 근거 인용 — 앞뒤 공백을 걷고 {@link #EXCERPT_MAX}자로 자른다. 비었으면 null. */
  static String excerpt(String evidence) {
    if (!StringUtils.hasText(evidence)) {
      return null;
    }
    return Texts.headUtf16(evidence.trim(), EXCERPT_MAX);
  }

  /** 후보 하나의 판정 결과 — 판정 게이트와 회차 루프가 함께 쓴다. */
  enum Outcome {
    /** 판정해 기록했다(또는 기록 실패로 포기했다). */
    JUDGED,
    /** 이번에는 판정하지 않았다(대상 없음·멈춤 중·차단기 건너뜀·메일 준비 안 됨·호출 실패) — 커서는 그대로, 다음 후보로. */
    NOT_JUDGED,
    /** 비서 없음·한도 대기 — 이 사용자의 남은 후보는 이번 회차에서 판정만 건너뛴다. */
    SKIP_USER,
    /** 회로가 열렸거나 회차 마감 — 이번 회차의 판정을 멈춘다. */
    STOP_JUDGING
  }

  /** 판정 호출 결과를 두 감시가 같은 꼴로 넘기는 상자 — CHECKED 면 result 가 있다. */
  record Check<R>(ReplyCheckStatus status, R result) {}

  /** 후보 하나를 처리한다 — mine 은 사용자의 「나」 주소, judging 은 이번에 AI 판정을 해도 되는지. */
  @FunctionalInterface
  interface CandidateHandler<C> {
    Outcome handle(C candidate, Set<String> mine, boolean judging);
  }

  private final MailTodoSuggestionRepository todoRepo;
  private final TransactionTemplate txTemplate;
  private final MailAnalysisBreaker breaker;

  /**
   * 로그 머리말이자 차단기 쓰임새 키 — 어느 감시인지(예: 「회신 대기」·「내가 할 일」). 두 감시는 하나의 {@link MailAnalysisBreaker} 를 함께
   * 쓰되 메일별 건너뜀은 이 키로 갈라, 같은 메일에 대한 한 감시의 실패가 다른 감시를 30분 막지 않는다. 회로 열림(모델 멈춤)은 백필과 함께 테넌트 공통이다.
   */
  private final String label;

  MailTodoWatchGate(
      MailTodoSuggestionRepository todoRepo,
      TransactionTemplate txTemplate,
      MailAnalysisBreaker breaker,
      String label) {
    this.todoRepo = todoRepo;
    this.txTemplate = txTemplate;
    this.breaker = breaker;
    this.label = label;
  }

  /**
   * 감시 한 회차 — 후보를 id 순 키셋 페이지로 끝까지 읽어 후보마다 handler 를 부른다. 앞쪽 후보만 보느라 새 후보가 굶지 않게 페이지를 넘기고, 회차 마감이
   * 지나면 남은 페이지는 다음 회차로 넘긴다.
   *
   * @param fetchPage afterId 다음 페이지를 읽는다(호출자 트랜잭션 안에서 부른다)
   * @param idOf 후보 id(키셋 커서·로그용)
   * @param userIdOf 후보 사용자 id
   */
  <C> void runRound(
      UserMailProfileCache profiles,
      RoundDeadline deadline,
      int pageSize,
      LongFunction<List<C>> fetchPage,
      ToLongFunction<C> idOf,
      ToLongFunction<C> userIdOf,
      CandidateHandler<C> handler) {
    Set<Long> skipJudging = new HashSet<>(); // 비서 없음·한도 대기 — 판정만 건너뛸 사용자
    Set<Long> noProfile = new HashSet<>(); // 내 주소 조회가 실패한 사용자 — 이번 회차는 건너뛴다
    boolean judging = true;
    long afterId = 0L;
    while (true) {
      long from = afterId;
      List<C> page = txTemplate.execute(status -> fetchPage.apply(from));
      if (page == null || page.isEmpty()) {
        return;
      }
      for (C c : page) {
        long userId = userIdOf.applyAsLong(c);
        Set<String> mine = myAddresses(profiles, userId, noProfile);
        if (mine == null) {
          continue;
        }
        boolean judgeThis = judging && !skipJudging.contains(userId);
        Outcome next;
        try {
          next = handler.handle(c, mine, judgeThis);
        } catch (RuntimeException ex) {
          // 조회·기록 실패 — 커서는 그대로라 다음 회차가 다시 본다
          log.warn("{} 감시 실패 suggestionId={}: {}", label, idOf.applyAsLong(c), ex.toString());
          continue;
        }
        if (next == Outcome.SKIP_USER) {
          skipJudging.add(userId);
        } else if (next == Outcome.STOP_JUDGING) {
          judging = false;
        }
      }
      if (page.size() < pageSize) {
        return; // 마지막 페이지
      }
      afterId = idOf.applyAsLong(page.get(page.size() - 1));
      if (!deadline.allows(Duration.ZERO)) {
        log.info("{} 감시 회차 마감 — 남은 후보는 다음 주기 afterId={}", label, afterId);
        return;
      }
    }
  }

  /** 사용자의 「나」 주소 — 조회가 실패하면 경고 한 번을 남기고 이번 회차 동안 null(그 사용자의 후보를 건너뛴다). */
  private Set<String> myAddresses(UserMailProfileCache profiles, long userId, Set<Long> noProfile) {
    if (noProfile.contains(userId)) {
      return null;
    }
    try {
      return profiles.get(userId).addressSet();
    } catch (RuntimeException ex) {
      log.warn("{} 감시 — 내 주소 조회 실패 userId={}: {}", label, userId, ex.toString());
      noProfile.add(userId);
      return null;
    }
  }

  /**
   * 메일 한 통을 판정해 기록한다. 판정하지 못한 경우는 커서를 옮기지 않는다(실패 상한이면 포기).
   *
   * @param suggestionId 제안 id — 실패 세기·포기 커서 기록 대상
   * @param messageId 판정할 메일 — 차단기 열쇠·포기 커서 값
   * @param judging 이번에 판정해도 되는지(멈춤·사용자 건너뜀이면 false)
   * @param perCall 판정 호출 하나의 최악 시간 — 회차 마감 안에 들어가는지 본다
   * @param call 판정 호출(트랜잭션 밖) — 실패는 예외로 던진다
   * @param verdictOf 결과의 판정 값 — 기록 실패 로그용
   * @param apply 판정 결과 기록(호출자가 트랜잭션을 연다) — 실패하면 그 메일을 포기하고 커서만 옮긴다
   */
  <R> Outcome judge(
      long suggestionId,
      long messageId,
      boolean judging,
      RoundDeadline deadline,
      Duration perCall,
      Supplier<Check<R>> call,
      Function<R, String> verdictOf,
      Consumer<R> apply) {
    if (!judging) {
      return Outcome.NOT_JUDGED;
    }
    if (deadline.fittingCalls(perCall) <= 0) {
      log.info("{} 감시 회차 마감 — 남은 판정은 다음 주기", label);
      return Outcome.STOP_JUDGING;
    }
    // 차단기 메일별 건너뜀은 감시 종류(label)로 가른다 — 같은 메일을 두 감시가 판정할 때 한쪽 실패가 다른 쪽을 막지 않게(리뷰 후속)
    Admission admission = breaker.admit(label, messageId);
    if (admission == Admission.OPEN) {
      return Outcome.STOP_JUDGING; // 모델이 멈췄다 — 회로가 닫힌 뒤 다음 회차가 다시 판정한다
    }
    if (admission == Admission.SKIP) {
      return Outcome.NOT_JUDGED; // 최근 판정이 실패한 메일 — 한동안 다시 부르지 않는다
    }
    Check<R> check;
    try {
      check = call.get();
    } catch (RuntimeException e) {
      breaker.onError(label, messageId, e); // 모델 실패만 센다(건너뜀은 이 감시 안에서만)
      log.warn(
          "{} 판정 실패 — 다음 회차에 재시도 suggestionId={} messageId={}: {}",
          label,
          suggestionId,
          messageId,
          e.toString());
      if (MailAnalysisBreaker.countsAsModelFailure(e)) {
        // 모델 실패만 센다 — 차단기가 그 메일을 30분씩 건너뛰어 실패 사이가 벌어진다. DB·연결 같은 일시 오류는 5분 회차마다 나므로
        // 세면 짧은 장애에도 메일을 포기한다.
        countFailure(suggestionId, messageId);
      }
      return Outcome.NOT_JUDGED;
    }
    if (check.status() == ReplyCheckStatus.NO_ASSISTANT) {
      return Outcome.SKIP_USER; // 비서 없음·한도 대기 — 이 사용자의 남은 판정도 같은 이유로 못 한다
    }
    if (check.status() == ReplyCheckStatus.NOT_READY) {
      // content 미연결(또는 고른 뒤 계정 AI 꺼짐) — AI 를 부르지 않았다. 준비되면 다음 회차가 판정하되,
      // 상한 회차(5분 주기로 약 25분) 동안 준비되지 않으면 실패처럼 세어 포기한다 — 맨 앞에서 뒤 메일을 막지 않게.
      countFailure(suggestionId, messageId);
      return Outcome.NOT_JUDGED;
    }
    breaker.recordSuccess();
    try {
      apply.accept(check.result());
    } catch (RuntimeException e) {
      // 판정은 받았는데 기록이 실패했다 — 커서를 그대로 두면 다음 회차마다 같은 메일을 LLM 에 다시 보낸다.
      // 이 메일은 포기하고 별도 트랜잭션(기록 트랜잭션은 이미 롤백됐다)으로 커서만 옮긴다.
      log.warn(
          "{} 판정 결과 기록 실패 — 이 메일은 포기하고 커서만 옮긴다 suggestionId={} messageId={} verdict={}: {}",
          label,
          suggestionId,
          messageId,
          verdictOf.apply(check.result()),
          e.toString());
      giveUp(suggestionId, messageId, "판정 결과 기록 실패");
    }
    return Outcome.JUDGED;
  }

  /**
   * 판정하지 못한 메일의 실패를 센다 — {@link #MAX_CHECK_FAILURES}번째면 그 메일을 포기하고 커서를 넘긴다. 세기가 실패하면 로그만 남긴다(다음 실패
   * 때 다시 센다).
   */
  void countFailure(long suggestionId, long messageId) {
    int failures;
    try {
      failures = txTemplate.execute(status -> todoRepo.incrementReplyCheckFailures(suggestionId));
    } catch (RuntimeException e) {
      log.warn("{} — 판정 실패 횟수 기록 실패 suggestionId={}: {}", label, suggestionId, e.toString());
      return;
    }
    if (failures >= MAX_CHECK_FAILURES) {
      log.warn(
          "{} 판정이 {}번 실패 — 이 메일은 포기하고 커서를 넘긴다 suggestionId={} messageId={}",
          label,
          failures,
          suggestionId,
          messageId);
      giveUp(suggestionId, messageId, "판정 실패 " + failures + "회");
    }
  }

  /**
   * 더 판정하지 않을 메일을 포기한다(판정 결과 기록 실패·판정 실패 상한) — 커서만 옮긴다. 이것마저 실패하면 로그만 남긴다(다음 회차가 다시 판정한다).
   *
   * @param reason 포기한 까닭 — 로그용
   */
  private void giveUp(long suggestionId, long messageId, String reason) {
    try {
      txTemplate.executeWithoutResult(status -> todoRepo.markReplyChecked(suggestionId, messageId));
    } catch (RuntimeException e) {
      log.warn(
          "{} — 포기한 메일({})의 커서 이동도 실패 suggestionId={} messageId={}: {}",
          label,
          reason,
          suggestionId,
          messageId,
          e.toString());
    }
  }
}
