package com.workplace.issue.workflow.domain;

import com.workplace.global.ai.AgentAccountLimit;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.workflow.domain.WorkflowModel.Unresponsive;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.stream.Stream;

/**
 * 담당 AI 반응 없음 순수 판정(WP-2249, 설계 「감시」) — 워크플로우 agent_task 방문에서 담당 AI 한 명이 「시작 안 함」·「소식 없음」인지와 멈춘 까닭
 * 문구를 DB 없이 정한다. 감시 서비스({@code WorkflowUnresponsiveService})가 접속·실행 설정·진행 행을 읽어 {@link AgentFacts}
 * 로 넘기고, 담당 AI 가 모두 반응 없음일 때만 실행을 멈춘다.
 *
 * <p>왜 순수 함수인가: 규칙(기준 시각·바쁨·꺼짐)이 여러 갈래라 시각만 바꿔 가며 빠짐없이 시험하고, 서비스는 읽기·쓰기만 맡게 한다.
 */
public final class UnresponsiveRules {

  /** 깨운 뒤 기준 시간 동안 시작하지 않음(쉬는 AI). */
  public static final String PICKUP = "PICKUP";

  /** 다른 일로 바쁜 AI 가 긴 기준 시간 동안 시작하지 않음. */
  public static final String PICKUP_BUSY = "PICKUP_BUSY";

  /** 작업 중(WORKING)인데 기준 시간 넘게 소식이 없고 꺼졌거나 이 이슈를 들고 있지 않음. */
  public static final String SILENCE = "SILENCE";

  /**
   * 반응 없음이지만 담당 AI 의 Claude 계정이 사용 한도에 닿아 못 하는 것(WP-2401) — 멈춤이 아니라 한도 대기로 본다. 한도가 아닌 계정·묶이지 않은 AI
   * 는 이 판정이 나오지 않는다.
   */
  public static final String LIMIT_WAIT = "LIMIT_WAIT";

  /** 까닭 문구의 시각은 서울 시각으로 적는다(사용자 화면 기준). */
  private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

  private static final DateTimeFormatter HH_MM = DateTimeFormatter.ofPattern("HH:mm");

  private UnresponsiveRules() {}

  /**
   * 판정에 쓰는 담당 AI 한 명의 사실.
   *
   * @param external 외부 실행 AI 인지 — 접속(꺼짐) 판정은 외부 AI 만 한다(WP-2244 와 같음). 내부 AI 는 접속 중으로 본다
   * @param online 외부 AI 의 마지막 접속이 15분 안인지
   * @param lastSeenAt 마지막 접속 시각(기록 없으면 null) — 문구에만 쓴다
   * @param rowState 이 이슈의 진행 중 agent_work 상태(행 없으면 null)
   * @param rowUpdatedAt 그 행의 마지막 갱신 시각(행 없으면 null)
   * @param otherBusyKeys 다른 이슈에 WORKING·WAITING·SCHEDULED 진행 행이 있는 그 이슈 키들 — 비어 있지 않으면 다른 일
   *     중(WP-2404, null 은 빈 목록)
   * @param managed Works 가 띄우는 AI(실행 설정 행이 있음)인지
   * @param issueKeys managed AI 가 보고한 지금 들고 있는 이슈 키(agent_issue_keys, 없으면 빈 목록)
   * @param issueKey 감시하는 이 이슈의 키
   * @param rowHeartbeatAt 그 행의 마지막 하트비트 시각(WP-2352, AI 가 살아 있다고 알린 시각 — 행 없거나 없으면 null)
   * @param limit 담당 AI 가 묶인 Claude 계정의 사용 한도 사실(WP-2401, 계정에 묶이지 않았으면 null)
   */
  public record AgentFacts(
      long id,
      String name,
      boolean external,
      boolean online,
      Instant lastSeenAt,
      String rowState,
      Instant rowUpdatedAt,
      List<String> otherBusyKeys,
      boolean managed,
      List<String> issueKeys,
      String issueKey,
      Instant rowHeartbeatAt,
      AgentAccountLimit limit) {
    /** 키 목록을 불변으로(null 은 빈 목록). */
    public AgentFacts {
      otherBusyKeys = otherBusyKeys == null ? List.of() : List.copyOf(otherBusyKeys);
      issueKeys = issueKeys == null ? List.of() : List.copyOf(issueKeys);
    }
  }

  /**
   * 한 AI 의 판정 결과.
   *
   * @param rule PICKUP·PICKUP_BUSY·SILENCE·LIMIT_WAIT(반응 있음이면 null)
   * @param threshold 적용한 기준 시간(반응 있음이면 null)
   * @param busyKeys 바쁨일 때 다른 일로 센 이슈 키 — 다른 이슈 진행 행(WORKING·WAITING·SCHEDULED)의 키와 그 AI 가 들고 있는 다른
   *     이슈 키(문구·이벤트용)
   */
  public record Verdict(
      boolean unresponsive, String rule, Duration threshold, List<String> busyKeys) {
    /** 키 목록을 불변으로(null 은 빈 목록). */
    public Verdict {
      busyKeys = busyKeys == null ? List.of() : List.copyOf(busyKeys);
    }

    /** 반응 있음 판정을 만든다(인스턴스 {@link #alive()} 와 이름이 겹쳐 팩토리는 {@code ofAlive}). */
    static Verdict ofAlive() {
      return new Verdict(false, null, null, List.of());
    }

    /** 한도 대기 — 반응 없음이지만 계정 한도 탓이라 멈추지 않는다(WP-2401). 기준·바쁨 키는 원래 판정 값을 그대로 둔다. */
    public boolean limitWait() {
      return LIMIT_WAIT.equals(rule);
    }

    /** 반응 있음 — 반응 없음도 한도 대기도 아니다. */
    public boolean alive() {
      return !unresponsive && !limitWait();
    }
  }

  /**
   * 담당 AI 한 명을 판정한다.
   *
   * <ul>
   *   <li>행 없음·SUBMITTED → 시작 안 함 후보: 바쁘면(다른 이슈 진행 행이 WORKING·WAITING·SCHEDULED 이거나 managed 가 다른 이슈
   *       키를 들고 있음 — {@link #isBusy}) 들어간 시각 + pickupBusy, 아니면 + pickup 이 지났으면 반응 없음
   *   <li>WORKING → 소식 없음 후보: 마지막 소식 + silence 가 지났고 (외부 AI 가 꺼짐 || managed 인데 이 이슈 키를 들고 있지 않음)
   *   <li>그 밖(SCHEDULED·WAITING·INPUT_REQUIRED·BLOCKED·AUTH_REQUIRED 등) → 반응 있음
   * </ul>
   *
   * 마지막 소식은 행 갱신 시각·하트비트 시각(WP-2352)·방문에 들어간 시각 중 가장 늦은 것이다 — 앞 방문에서 남은 작업 중 행(내부 AI 는 진입이 행을 다시 쓰지
   * 않는다)이 새 방문을 들어오자마자 멈추지 않게 한다. 「지났다」는 기준 시각 이상이다(기다림 타이머와 같은 경계).
   */
  public static Verdict judge(AgentFacts f, Unresponsive u, Instant enteredAt, Instant now) {
    Verdict v = judgeBase(f, u, enteredAt, now);
    // 반응 없음인데 계정이 사용 한도에 닿았으면 멈춤이 아니라 한도 대기다(WP-2401) — 한도가 아닌 상태·묶이지 않은 AI 는 그대로.
    if (v.unresponsive() && f.limit() != null && f.limit().limitReached()) {
      return new Verdict(false, LIMIT_WAIT, v.threshold(), v.busyKeys());
    }
    return v;
  }

  /** 계정 한도를 보기 전의 기본 판정(WP-2249 규칙 그대로). */
  private static Verdict judgeBase(AgentFacts f, Unresponsive u, Instant enteredAt, Instant now) {
    String state = f.rowState();
    if (state == null || AgentWorkState.SUBMITTED.equals(state)) {
      boolean busy = isBusy(f);
      Duration threshold = busy ? u.pickupBusy() : u.pickup();
      if (enteredAt.plus(threshold).isAfter(now)) {
        return Verdict.ofAlive();
      }
      return new Verdict(
          true, busy ? PICKUP_BUSY : PICKUP, threshold, busy ? busyKeys(f) : List.of());
    }
    if (AgentWorkState.WORKING.equals(state)) {
      if (lastNews(f, enteredAt).plus(u.silence()).isAfter(now)) {
        return Verdict.ofAlive();
      }
      boolean offline = f.external() && !f.online();
      // 이슈 키를 못 구했으면(null) 들고 있는지 알 수 없으므로 「안 들고 있음」으로 몰지 않고 반응 있음으로 본다.
      boolean notHolding =
          f.managed() && f.issueKey() != null && !f.issueKeys().contains(f.issueKey());
      return offline || notHolding
          ? new Verdict(true, SILENCE, u.silence(), List.of())
          : Verdict.ofAlive();
    }
    return Verdict.ofAlive();
  }

  /**
   * 바쁨 = 접속 중(내부 AI 는 늘) && (다른 이슈에 WORKING·WAITING·SCHEDULED 진행 행이 있음 || managed 이고 이 이슈 말고 다른 이슈
   * 키를 들고 있음). 이 이슈 키만 들고 있으면 바쁘지 않다(최종 리뷰 반영 — 이 이슈를 들고도 시작 안 한 것이지 다른 일 중이 아니다). 리뷰·CI 를 기다리는
   * (WAITING)·예약된(SCHEDULED) 행도 그 AI 가 다른 일을 맡고 있다는 뜻이라 바쁨으로 본다(WP-2404).
   */
  private static boolean isBusy(AgentFacts f) {
    boolean online = !f.external() || f.online();
    return online && (!f.otherBusyKeys().isEmpty() || (f.managed() && !managedKeys(f).isEmpty()));
  }

  /** managed AI 가 들고 있는 키 중 이 이슈가 아닌 것. */
  private static List<String> managedKeys(AgentFacts f) {
    return f.issueKeys().stream().filter(k -> !k.equals(f.issueKey())).toList();
  }

  /**
   * 바쁨 문구에 적을 키 — 다른 이슈의 바쁜 진행 행 키(otherBusyKeys) 뒤에 들고 있는 키 중 이 이슈가 아닌 것을 이어, 중복 없이 처음 나온 순서로
   * 돌려준다.
   */
  private static List<String> busyKeys(AgentFacts f) {
    return Stream.concat(f.otherBusyKeys().stream(), managedKeys(f).stream()).distinct().toList();
  }

  /**
   * 마지막 소식 — 행 갱신 시각·하트비트 시각·들어간 시각 중 가장 늦은 것(null 은 제외). 하트비트는 보고 없이도 살아 있음을 알리므로 소식으로
   * 센다(WP-2352).
   */
  private static Instant lastNews(AgentFacts f, Instant enteredAt) {
    Instant latest = enteredAt;
    for (Instant t : new Instant[] {f.rowUpdatedAt(), f.rowHeartbeatAt()}) {
      if (t != null && t.isAfter(latest)) latest = t;
    }
    return latest;
  }

  /**
   * 반응 없음 AI 한 명의 까닭 문구(기획안 표). 경과 시간은 판정 기준 시각(시작 안 함은 들어간 시각, 소식 없음은 마지막 소식)부터 지금까지다.
   *
   * <ul>
   *   <li>PICKUP 「담당 AI {이름} 깨운 뒤 {n}분 동안 시작 안 함 · 마지막 접속 {HH:mm}」
   *   <li>PICKUP_BUSY 「담당 AI {이름} 다른 일({키들}) 중이라 {경과} 시작 안 함」(경과는 「{m}분째」·「{h}시간째」·「{h}시간
   *       {m}분째」)(키가 없으면 괄호 없이 「다른 일 중이라」)
   *   <li>SILENCE 「담당 AI {이름} {경과} 소식 없음 · 마지막 접속 {HH:mm}」
   * </ul>
   *
   * 접속 기록이 없으면 「마지막 접속 없음」, 시각은 서울 시각이다.
   */
  public static String message(AgentFacts f, Verdict v, Instant enteredAt, Instant now) {
    String who = "담당 AI " + f.name() + " ";
    return switch (v.rule()) {
      case PICKUP ->
          who
              + "깨운 뒤 "
              + Duration.between(enteredAt, now).toMinutes()
              + "분 동안 시작 안 함 · "
              + lastSeen(f);
      case PICKUP_BUSY ->
          who
              + (v.busyKeys().isEmpty() ? "다른 일" : "다른 일(" + String.join(", ", v.busyKeys()) + ")")
              + " 중이라 "
              + elapsedText(Duration.between(enteredAt, now))
              + " 시작 안 함";
      case SILENCE -> {
        Duration quiet = Duration.between(lastNews(f, enteredAt), now);
        yield who + elapsedText(quiet) + " 소식 없음 · " + lastSeen(f);
      }
      default -> throw new IllegalArgumentException("반응 없음 판정이 아닙니다: " + v.rule());
    };
  }

  /**
   * 담당 여럿의 까닭 문구 — 첫 AI 문구 + 「 외 {k}명」(k = 나머지 AI 수). 담당이 한 명이면 그 AI 문구 그대로.
   *
   * @param facts 담당 AI(방문 담당 순서) — 모두 반응 없음이어야 한다
   * @param verdicts facts 와 같은 순서의 판정
   */
  public static String message(
      List<AgentFacts> facts, List<Verdict> verdicts, Instant enteredAt, Instant now) {
    String first = message(facts.getFirst(), verdicts.getFirst(), enteredAt, now);
    return facts.size() > 1 ? first + " 외 " + (facts.size() - 1) + "명" : first;
  }

  /** 경과 시간 문구 — 1시간 미만은 「{m}분째」, 정각 시간은 「{h}시간째」, 그 밖은 「{h}시간 {m}분째」. 0 시간 부분을 적지 않는다. */
  private static String elapsedText(Duration d) {
    long hours = d.toHours();
    int minutes = d.toMinutesPart();
    if (hours == 0) return minutes + "분째";
    if (minutes == 0) return hours + "시간째";
    return hours + "시간 " + minutes + "분째";
  }

  /** 「마지막 접속 HH:mm」(서울) 또는 「마지막 접속 없음」. */
  private static String lastSeen(AgentFacts f) {
    return f.lastSeenAt() == null
        ? "마지막 접속 없음"
        : "마지막 접속 " + HH_MM.format(f.lastSeenAt().atZone(SEOUL));
  }
}
