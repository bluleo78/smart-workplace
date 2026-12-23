package com.workplace.issue.workflow.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.ai.AgentAccountLimit;
import com.workplace.issue.workflow.domain.UnresponsiveRules.AgentFacts;
import com.workplace.issue.workflow.domain.UnresponsiveRules.Verdict;
import com.workplace.issue.workflow.domain.WorkflowModel.Unresponsive;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * 담당 AI 반응 없음 순수 판정(WP-2249) — 시작 안 함(PICKUP·PICKUP_BUSY)·소식 없음(SILENCE)과 까닭 문구를 DB 없이 본다. 기준은 서버
 * 기본(30분 · 3시간 · 60분)이다.
 */
class UnresponsiveRulesTest {

  private static final Unresponsive U = Unresponsive.SERVER_DEFAULT;

  /** 들어간 시각 — 2026-12-02 00:00Z(서울 09:00). */
  private static final Instant ENTERED = Instant.parse("2026-12-02T00:00:00Z");

  /** 마지막 접속 — 서울 08:55. */
  private static final Instant SEEN = Instant.parse("2026-12-01T23:55:00Z");

  @Test
  @DisplayName("쉬는 외부 AI 가 SUBMITTED 로 31분 → PICKUP, 29분 → 아님")
  void idleSubmitted_pickup() {
    AgentFacts f = external("SUBMITTED", false, false, List.of());
    Verdict v = judge(f, Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(v.threshold()).isEqualTo(Duration.ofMinutes(30));
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(31))))
        .isEqualTo("담당 AI 봇 깨운 뒤 31분 동안 시작 안 함 · 마지막 접속 08:55");

    assertThat(judge(f, Duration.ofMinutes(29)).unresponsive()).isFalse();
  }

  @Test
  @DisplayName("진행 행이 없어도 시작 안 함으로 본다")
  void noRow_pickup() {
    AgentFacts f = external(null, false, false, List.of());
    assertThat(judge(f, Duration.ofMinutes(31)).rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("살아 있는 AI 의 시작 안 함은 10시간이 지나도 반응 있음(WP-2596)")
  void notStarted_alive_neverUnresponsive() {
    assertThat(judge(external(null, true, true, List.of()), Duration.ofHours(10)).alive()).isTrue();
    assertThat(judge(external("SUBMITTED", true, true, List.of()), Duration.ofHours(10)).alive())
        .isTrue();
    assertThat(
            judge(managed("SUBMITTED", true, true, List.of("EIS-1"), "WP-9"), Duration.ofHours(10))
                .alive())
        .isTrue();
    assertThat(judge(internal("SUBMITTED"), Duration.ofHours(10)).alive()).isTrue();
  }

  @Test
  @DisplayName("살아 있지 않은 AI 는 SUBMITTED 29분 반응 있음, 31분 PICKUP")
  void notStarted_notAlive_pickupAt31m() {
    AgentFacts f = external("SUBMITTED", false, false, List.of());
    assertThat(judge(f, Duration.ofMinutes(29)).alive()).isTrue();
    Verdict v = judge(f, Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(v.threshold()).isEqualTo(Duration.ofMinutes(30));
    assertThat(v.busyKeys()).isEmpty();
  }

  @Test
  @DisplayName("managed 가 접속 중이어도 running 이 아니면 31분에 PICKUP")
  void managed_onlineButNotRunning_pickup() {
    Verdict v = judge(managed("SUBMITTED", true, false, List.of(), "WP-9"), Duration.ofMinutes(31));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("managed 가 접속 기록은 꺼졌어도 running 이면 10시간이 지나도 반응 있음")
  void managed_offlineButRunning_alive() {
    assertThat(
            judge(managed("SUBMITTED", false, true, List.of(), "WP-9"), Duration.ofHours(10))
                .alive())
        .isTrue();
  }

  @Test
  @DisplayName("PICKUP_BUSY 문구는 남아 있다(이미 기록된 이벤트용)")
  void pickupBusy_messageKept() {
    AgentFacts f = external("SUBMITTED", true, true, List.of());
    Verdict v =
        new Verdict(true, UnresponsiveRules.PICKUP_BUSY, Duration.ofHours(3), List.of("WP-2377"));
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(181))))
        .isEqualTo("담당 AI 봇 다른 일(WP-2377) 중이라 3시간 1분째 시작 안 함");
  }

  @Test
  @DisplayName("WORKING 61분·꺼짐 → SILENCE")
  void workingOffline_silence() {
    AgentFacts f = external("WORKING", false, false, List.of());
    Verdict v = judge(f, Duration.ofMinutes(61));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.SILENCE);
    assertThat(v.threshold()).isEqualTo(Duration.ofMinutes(60));
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(61))))
        .isEqualTo("담당 AI 봇 1시간 1분째 소식 없음 · 마지막 접속 08:55");
  }

  @Test
  @DisplayName("접속 기록이 없으면 「마지막 접속 없음」")
  void noLastSeen_message() {
    AgentFacts f =
        new AgentFacts(
            7L, "봇", true, false, null, "WORKING", ENTERED, false, false, List.of(), "WP-9", null,
            null, null);
    Verdict v = judge(f, Duration.ofMinutes(61));
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(61))))
        .endsWith("· 마지막 접속 없음");
  }

  @Test
  @DisplayName("WORKING 61분·접속 중·managed 이고 이 이슈 키를 들고 있으면 아님, 없으면 SILENCE")
  void managedWorking_issueKeys() {
    assertThat(
            judge(
                    managed("WORKING", true, true, List.of("EIS-1", "WP-9"), "WP-9"),
                    Duration.ofMinutes(61))
                .unresponsive())
        .isFalse();
    Verdict v =
        judge(managed("WORKING", true, true, List.of("EIS-1"), "WP-9"), Duration.ofMinutes(61));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.SILENCE);
  }

  @Test
  @DisplayName("WORKING 61분·접속 중·비managed → 아님(살아서 긴 일을 하는 AI)")
  void unmanagedOnlineWorking_alive() {
    assertThat(
            judge(external("WORKING", true, true, List.of()), Duration.ofMinutes(61))
                .unresponsive())
        .isFalse();
  }

  @Test
  @DisplayName("SCHEDULED·WAITING·INPUT_REQUIRED·BLOCKED 는 10시간이 지나도 아님")
  void otherStates_alive() {
    for (String s : List.of("SCHEDULED", "WAITING", "INPUT_REQUIRED", "BLOCKED", "AUTH_REQUIRED")) {
      assertThat(judge(external(s, false, false, List.of()), Duration.ofHours(10)).unresponsive())
          .as(s)
          .isFalse();
    }
  }

  @Test
  @DisplayName("내부 AI 는 접속 기록이 없어도 꺼짐으로 보지 않는다")
  void internalAgent_notOffline() {
    AgentFacts submitted =
        new AgentFacts(
            7L,
            "봇",
            false,
            false,
            null,
            "SUBMITTED",
            ENTERED,
            true,
            false,
            List.of(),
            "WP-9",
            null,
            null,
            null);
    assertThat(judge(submitted, Duration.ofMinutes(10)).unresponsive()).isFalse();
    // 꺼짐으로 보지 않으므로 비managed 내부 AI 의 긴 작업 중은 소식 없음이 아니다.
    AgentFacts working =
        new AgentFacts(
            7L, "봇", false, false, null, "WORKING", ENTERED, true, false, List.of(), "WP-9", null,
            null, null);
    assertThat(judge(working, Duration.ofHours(10)).unresponsive()).isFalse();
  }

  @Test
  @DisplayName("행이 들어간 시각보다 앞서 바뀌었어도 소식 없음은 들어간 시각부터 센다")
  void silence_countsFromEnteredAt() {
    AgentFacts f =
        new AgentFacts(
            7L,
            "봇",
            true,
            false,
            SEEN,
            "WORKING",
            ENTERED.minus(Duration.ofHours(5)),
            false,
            false,
            List.of(),
            "WP-9",
            null,
            null,
            null);
    assertThat(judge(f, Duration.ofMinutes(59)).unresponsive()).isFalse();
    assertThat(judge(f, Duration.ofMinutes(61)).unresponsive()).isTrue();
  }

  @Test
  @DisplayName("이슈 키를 못 구하면(null) managed WORKING AI 를 안 들고 있다고 보지 않는다")
  void managedWorking_nullIssueKey_alive() {
    assertThat(
            judge(managed("WORKING", true, true, List.of("EIS-1"), null), Duration.ofMinutes(61))
                .unresponsive())
        .isFalse();
  }

  @Test
  @DisplayName("경과 문구 — 1시간 미만은 분만, 정각은 시간만, 그 밖은 시간 분")
  void elapsedText_forms() {
    AgentFacts silent = managed("WORKING", false, false, List.of(), "WP-9");
    assertThat(silenceText(silent, Duration.ofMinutes(61))).contains("1시간 1분째 소식 없음");
    assertThat(silenceText(silent, Duration.ofHours(3))).contains("3시간째 소식 없음");
    AgentFacts busy = external("SUBMITTED", true, true, List.of());
    Instant now = ENTERED.plus(Duration.ofMinutes(15));
    Verdict v = new Verdict(true, UnresponsiveRules.PICKUP_BUSY, Duration.ofMinutes(15), List.of());
    assertThat(UnresponsiveRules.message(busy, v, ENTERED, now))
        .isEqualTo("담당 AI 봇 다른 일 중이라 15분째 시작 안 함");
    assertThat(UnresponsiveRules.message(busy, v, ENTERED, ENTERED.plus(Duration.ofMinutes(40))))
        .isEqualTo("담당 AI 봇 다른 일 중이라 40분째 시작 안 함");
    assertThat(UnresponsiveRules.message(busy, v, ENTERED, ENTERED.plus(Duration.ofHours(3))))
        .isEqualTo("담당 AI 봇 다른 일 중이라 3시간째 시작 안 함");
  }

  @Test
  @DisplayName("소식 없음 15분·40분 문구는 0시간을 적지 않는다")
  void silenceText_underOneHour() {
    AgentFacts f = external("WORKING", false, false, List.of());
    Verdict v = new Verdict(true, UnresponsiveRules.SILENCE, Duration.ofMinutes(10), List.of());
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(15))))
        .startsWith("담당 AI 봇 15분째 소식 없음");
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(40))))
        .startsWith("담당 AI 봇 40분째 소식 없음");
  }

  /** WORKING 행(들어간 시각 갱신)의 소식 없음 문구. */
  private static String silenceText(AgentFacts f, Duration elapsed) {
    Verdict v = new Verdict(true, UnresponsiveRules.SILENCE, Duration.ofMinutes(60), List.of());
    return UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(elapsed));
  }

  @Test
  @DisplayName("담당이 여럿이면 첫 AI 문구 + 「 외 n명」")
  void message_multipleAgents() {
    AgentFacts a = external("SUBMITTED", false, false, List.of());
    Verdict v = judge(a, Duration.ofMinutes(31));
    Instant now = ENTERED.plus(Duration.ofMinutes(31));
    assertThat(UnresponsiveRules.message(List.of(a, a, a), List.of(v, v, v), ENTERED, now))
        .isEqualTo("담당 AI 봇 깨운 뒤 31분 동안 시작 안 함 · 마지막 접속 08:55 외 2명");
    assertThat(UnresponsiveRules.message(List.of(a), List.of(v), ENTERED, now))
        .isEqualTo("담당 AI 봇 깨운 뒤 31분 동안 시작 안 함 · 마지막 접속 08:55");
  }

  @Test
  @DisplayName("하트비트(WP-2352) — 행 갱신이 오래돼도 하트비트가 silence 안이면 반응 있음, 넘겼으면 SILENCE, null 이면 기존대로")
  void heartbeat_countsAsNews() {
    Instant oldRow = ENTERED.minus(Duration.ofMinutes(10));
    Instant now = ENTERED.plus(Duration.ofMinutes(70));
    Instant freshBeat = now.minus(Duration.ofMinutes(30));
    Instant staleBeat = now.minus(Duration.ofMinutes(61));
    assertThat(UnresponsiveRules.judge(wh(oldRow, freshBeat), U, ENTERED, now).unresponsive())
        .isFalse();
    assertThat(UnresponsiveRules.judge(wh(oldRow, staleBeat), U, ENTERED, now).unresponsive())
        .isTrue();
    assertThat(UnresponsiveRules.judge(wh(oldRow, null), U, ENTERED, now).unresponsive()).isTrue();
    // 문구의 경과도 가장 늦은 소식(하트비트) 기준이다.
    AgentFacts f = wh(oldRow, now.minus(Duration.ofMinutes(61)));
    Verdict v = UnresponsiveRules.judge(f, U, ENTERED, now);
    assertThat(UnresponsiveRules.message(f, v, ENTERED, now)).contains("1시간 1분째 소식 없음");
  }

  /** 오프라인 외부 AI 의 WORKING 행 — 행 갱신·하트비트 시각만 바꾼다. */
  private static AgentFacts wh(Instant rowAt, Instant beat) {
    return new AgentFacts(
        7L, "봇", true, false, SEEN, "WORKING", rowAt, false, false, List.of(), "WP-9", beat, null,
        null);
  }

  /** 계정 한도 사실 — 상태만 바꿔 쓴다. */
  private static AgentAccountLimit limit(String status) {
    return new AgentAccountLimit(1L, "계정A", status, null, ENTERED);
  }

  /** 주어진 사실에 계정 한도를 붙인 사본. */
  private static AgentFacts withLimit(AgentFacts f, AgentAccountLimit limit) {
    return new AgentFacts(
        f.id(),
        f.name(),
        f.external(),
        f.online(),
        f.lastSeenAt(),
        f.rowState(),
        f.rowUpdatedAt(),
        f.alive(),
        f.managed(),
        f.issueKeys(),
        f.issueKey(),
        f.rowHeartbeatAt(),
        limit,
        f.notRunningSince());
  }

  @Test
  @DisplayName("한도 도달 계정의 시작 안 함(PICKUP)은 멈춤이 아니라 한도 대기")
  void limitReachedTurnsPickupIntoLimitWait() {
    AgentFacts f =
        withLimit(external("SUBMITTED", false, false, List.of()), limit("LIMIT_REACHED"));
    Verdict v = judge(f, Duration.ofMinutes(31));
    assertThat(v.limitWait()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.LIMIT_WAIT);
    assertThat(v.unresponsive()).isFalse();
    assertThat(v.alive()).isFalse();
    assertThat(v.threshold()).isEqualTo(Duration.ofMinutes(30));
  }

  @Test
  @DisplayName("한도 도달 계정의 소식 없음(SILENCE)도 한도 대기")
  void limitReachedTurnsSilenceIntoLimitWait() {
    AgentFacts f = withLimit(external("WORKING", false, false, List.of()), limit("LIMIT_REACHED"));
    Verdict v = judge(f, Duration.ofMinutes(61));
    assertThat(v.limitWait()).isTrue();
    assertThat(v.unresponsive()).isFalse();
    assertThat(v.alive()).isFalse();
  }

  @Test
  @DisplayName("살아 있지만 시작 전인 AI 가 한도에 닿으면 pickup 이 지난 뒤 한도 대기, 그 전에는 반응 있음(WP-2596)")
  void aliveNotStartedLimitReachedWaitsAfterPickup() {
    AgentFacts f = withLimit(external("SUBMITTED", true, true, List.of()), limit("LIMIT_REACHED"));
    Verdict after = judge(f, Duration.ofMinutes(31));
    assertThat(after.limitWait()).isTrue();
    assertThat(after.unresponsive()).isFalse();
    assertThat(after.threshold()).isEqualTo(Duration.ofMinutes(30));
    assertThat(judge(f, Duration.ofMinutes(29)).alive()).isTrue();
    AgentFacts noRow = withLimit(external(null, true, true, List.of()), limit("LIMIT_REACHED"));
    assertThat(judge(noRow, Duration.ofMinutes(31)).limitWait()).isTrue();
  }

  @Test
  @DisplayName("한도여도 보고 중(WORKING 온라인)이면 살아 있다")
  void limitReachedButAliveStaysAlive() {
    AgentFacts f = withLimit(external("WORKING", true, true, List.of()), limit("LIMIT_REACHED"));
    Verdict v = judge(f, Duration.ofMinutes(61));
    assertThat(v.alive()).isTrue();
    assertThat(v.limitWait()).isFalse();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"OK", "NEAR_LIMIT", "UNKNOWN", "CHECK_FAILED", "UNLIMITED", "RELOGIN_REQUIRED"})
  @DisplayName("한도 도달이 아닌 상태는 지금 판정 그대로")
  void nonLimitStatusesKeepCurrentVerdict(String status) {
    AgentFacts f = withLimit(external("SUBMITTED", false, false, List.of()), limit(status));
    Verdict v = judge(f, Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(v.limitWait()).isFalse();
  }

  @Test
  @DisplayName("계정에 묶이지 않으면(limit null) 지금 판정 그대로")
  void nullLimitKeepsCurrentVerdict() {
    Verdict v = judge(external("SUBMITTED", false, false, List.of()), Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("꺼진 시각이 들어간 시각보다 늦으면 꺼진 시각부터 센다 — 꺼진 지 10분이면 반응 있음(WP-2753)")
  void notRunningSince_laterThanEntered_countsFromIt() {
    AgentFacts f =
        external("SUBMITTED", false, false, List.of())
            .withNotRunningSince(ENTERED.plus(Duration.ofMinutes(40)));
    assertThat(judge(f, Duration.ofMinutes(50)).alive()).isTrue();
    // 꺼진 시각 + 30분 = 70분 — 경계(이상)에서 PICKUP
    assertThat(judge(f, Duration.ofMinutes(69)).alive()).isTrue();
    assertThat(judge(f, Duration.ofMinutes(70)).rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("꺼진 시각부터 30분이 지나면 PICKUP 이고 문구도 꺼진 시각부터 센다(WP-2753)")
  void notRunningSince_pickupAndMessageCountFromIt() {
    AgentFacts f =
        external("SUBMITTED", false, false, List.of())
            .withNotRunningSince(ENTERED.plus(Duration.ofMinutes(40)));
    Instant now = ENTERED.plus(Duration.ofMinutes(71));
    Verdict v = UnresponsiveRules.judge(f, U, ENTERED, now);
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(v.threshold()).isEqualTo(Duration.ofMinutes(30));
    assertThat(UnresponsiveRules.message(f, v, ENTERED, now))
        .isEqualTo("담당 AI 봇 깨운 뒤 31분 동안 시작 안 함 · 마지막 접속 08:55");
  }

  @Test
  @DisplayName("꺼진 시각 기록이 없으면(null) 들어간 시각부터 센다 — 지금과 같음(WP-2753)")
  void notRunningSince_null_countsFromEntered() {
    AgentFacts f = external("SUBMITTED", false, false, List.of()).withNotRunningSince(null);
    assertThat(judge(f, Duration.ofMinutes(31)).rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(judge(f, Duration.ofMinutes(29)).alive()).isTrue();
  }

  @Test
  @DisplayName("꺼진 시각이 들어간 시각보다 이르면 들어간 시각부터 센다(WP-2753)")
  void notRunningSince_earlierThanEntered_countsFromEntered() {
    AgentFacts f =
        external("SUBMITTED", false, false, List.of())
            .withNotRunningSince(ENTERED.minus(Duration.ofMinutes(10)));
    assertThat(judge(f, Duration.ofMinutes(29)).alive()).isTrue();
    Instant now = ENTERED.plus(Duration.ofMinutes(31));
    Verdict v = UnresponsiveRules.judge(f, U, ENTERED, now);
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(UnresponsiveRules.message(f, v, ENTERED, now))
        .isEqualTo("담당 AI 봇 깨운 뒤 31분 동안 시작 안 함 · 마지막 접속 08:55");
  }

  @Test
  @DisplayName("살아 있는 AI 는 꺼진 시각을 보지 않는다 — 한도 대기 기준은 들어간 시각부터(WP-2753)")
  void notRunningSince_ignoredWhenAlive() {
    AgentFacts f =
        withLimit(
            external("SUBMITTED", true, true, List.of())
                .withNotRunningSince(ENTERED.plus(Duration.ofMinutes(40))),
            limit("LIMIT_REACHED"));
    assertThat(judge(f, Duration.ofMinutes(31)).limitWait()).isTrue();
  }

  // ---- WP-3035: 오프라인(OFFLINE) 판정 — 외부 AI 가 15분 안에 접속하지 않은 채 offlineAfter(2시간) 넘게 지남 ----

  /** 오프라인 기준 시간(기본 PT2H). */
  private static final Duration OFFLINE_AFTER = Duration.ofHours(2);

  /** 오프라인 판정의 현재 시각 — 방문 기준 시각은 이보다 3시간 앞선 {@link #ENTERED} 로 둔다. */
  private static final Instant NOW = ENTERED.plus(Duration.ofHours(3));

  /** 접속 안 하는 외부 AI(비managed, alive=false) — 상태와 마지막 접속만 바꾼다. */
  private static AgentFacts offline(String state, Instant lastSeenAt) {
    return new AgentFacts(
        7L,
        "봇",
        true,
        false,
        lastSeenAt,
        state,
        ENTERED,
        false,
        false,
        List.of(),
        "WP-9",
        null,
        null,
        null);
  }

  /** 오프라인 규칙을 켠 판정(옮길 수 있는 방문) — 들어간 시각은 ENTERED, 방문 기준 시각·현재는 인자. */
  private static Verdict judgeOffline(AgentFacts f, Instant visitBase) {
    return UnresponsiveRules.judge(f, U, ENTERED, visitBase, OFFLINE_AFTER, true, NOW);
  }

  /** 오프라인 규칙을 켠 판정(옮길 수 없는 방문 — 돌아온 방문·여럿이 맡은 노드). */
  private static Verdict judgeOfflineNotMovable(AgentFacts f, Instant visitBase) {
    return UnresponsiveRules.judge(f, U, ENTERED, visitBase, OFFLINE_AFTER, false, NOW);
  }

  @Test
  @DisplayName("옮길 수 없는 방문의 시작 전 오프라인은 3시간이어도 OFFLINE 이 아니라 기존 PICKUP 이다(WP-3035)")
  void notStartedOfflineNotMovableKeepsPickup() {
    AgentFacts f = offline("SUBMITTED", NOW.minus(Duration.ofHours(3)));
    Verdict v = judgeOfflineNotMovable(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("옮길 수 있는 방문의 시작 전 오프라인은 2시간 미만이면 반응 있음 — PICKUP 기준(30분)을 넘어도 기다린다(WP-3035)")
  void notStartedOfflineMovableUnderTwoHoursIsAlive() {
    AgentFacts f = offline("SUBMITTED", NOW.minus(Duration.ofMinutes(90)));
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofMinutes(90)));
    assertThat(v.alive()).isTrue();
  }

  @Test
  @DisplayName("시작한 뒤 오프라인 2시간을 넘긴 AI 는 계정이 한도여도 한도 대기가 아니라 OFFLINE 이다(WP-3035 리뷰 후속)")
  void startedOfflineLimitReachedIsOfflineNotLimitWait() {
    // 행은 3시간 전(ENTERED)에 바뀌어 SILENCE 가 반응 없음이고, 접속도 3시간 전이라 오프라인 2시간을 넘겼다.
    AgentFacts f =
        withLimit(offline("WORKING", NOW.minus(Duration.ofHours(3))), limit("LIMIT_REACHED"));
    Verdict v = judgeOffline(f, ENTERED);
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.OFFLINE);
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.limitWait()).isFalse();
  }

  @Test
  @DisplayName("시작한 AI 가 한도이고 오프라인 2시간 전이면 그대로 한도 대기다(WP-3035 리뷰 후속)")
  void startedLimitReachedUnderOfflineIsLimitWait() {
    AgentFacts f =
        withLimit(offline("WORKING", NOW.minus(Duration.ofMinutes(90))), limit("LIMIT_REACHED"));
    Verdict v = judgeOffline(f, ENTERED);
    assertThat(v.limitWait()).isTrue();
  }

  @Test
  @DisplayName("옮길 수 없는 방문이어도 시작한 행의 오프라인 2시간은 OFFLINE 이다(WP-3035)")
  void startedOfflineNotMovableIsStillOffline() {
    AgentFacts f = offline("INPUT_REQUIRED", NOW.minus(Duration.ofHours(2)));
    Verdict v = judgeOfflineNotMovable(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.OFFLINE);
  }

  @Test
  @DisplayName("시작 전 오프라인이 2시간 미만이면 PICKUP 도 OFFLINE 도 아니다")
  void notStartedOfflineUnderTwoHoursIsAlive() {
    AgentFacts f = offline("SUBMITTED", NOW.minus(Duration.ofMinutes(119)));
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.unresponsive()).isFalse();
    assertThat(v.alive()).isTrue();
  }

  @Test
  @DisplayName("시작 전 오프라인이 2시간이면 OFFLINE(기준 PT2H)")
  void notStartedOfflineTwoHoursIsOffline() {
    AgentFacts f = offline("SUBMITTED", NOW.minus(Duration.ofHours(2)));
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.OFFLINE);
    assertThat(v.threshold()).isEqualTo(OFFLINE_AFTER);
  }

  @Test
  @DisplayName("오프라인 시계는 방문 기준 시각부터 센다 — 5시간 전 접속이어도 방문이 1시간 전이면 반응 있음")
  void offlineClockStartsAtVisitBase() {
    AgentFacts f = offline("SUBMITTED", NOW.minus(Duration.ofHours(5)));
    assertThat(judgeOffline(f, NOW.minus(Duration.ofHours(1))).unresponsive()).isFalse();
  }

  @Test
  @DisplayName("접속한 적 없는 AI 는 방문 기준 시각부터 센다")
  void neverConnectedUsesVisitBase() {
    AgentFacts f = offline("SUBMITTED", null);
    assertThat(judgeOffline(f, NOW.minus(Duration.ofHours(2))).rule())
        .isEqualTo(UnresponsiveRules.OFFLINE);
    assertThat(judgeOffline(f, NOW.minus(Duration.ofMinutes(119))).unresponsive()).isFalse();
  }

  @Test
  @DisplayName("시작한 행이 INPUT_REQUIRED 여도 오프라인 2시간이면 OFFLINE")
  void startedInputRequiredOfflineIsOffline() {
    AgentFacts f = offline("INPUT_REQUIRED", NOW.minus(Duration.ofHours(2)));
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.OFFLINE);
  }

  @Test
  @DisplayName("WORKING 소식 없음(SILENCE)이 오프라인보다 먼저다")
  void workingSilenceWinsOverOffline() {
    AgentFacts f = offline("WORKING", NOW.minus(Duration.ofHours(3)));
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.SILENCE);
  }

  @Test
  @DisplayName("한도에 닿은 계정이어도 OFFLINE 은 한도 대기로 바뀌지 않는다")
  void offlineIsNotLimitWait() {
    AgentFacts started =
        withLimit(
            offline("INPUT_REQUIRED", NOW.minus(Duration.ofHours(2))), limit("LIMIT_REACHED"));
    Verdict v = judgeOffline(started, NOW.minus(Duration.ofHours(3)));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.OFFLINE);
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.limitWait()).isFalse();
    AgentFacts notStarted =
        withLimit(offline("SUBMITTED", NOW.minus(Duration.ofHours(2))), limit("LIMIT_REACHED"));
    assertThat(judgeOffline(notStarted, NOW.minus(Duration.ofHours(3))).rule())
        .isEqualTo(UnresponsiveRules.OFFLINE);
  }

  @Test
  @DisplayName("내부 AI 는 오프라인이 아니다")
  void internalAgentNeverOffline() {
    AgentFacts f =
        new AgentFacts(
            7L,
            "봇",
            false,
            false,
            null,
            "SUBMITTED",
            ENTERED,
            true,
            false,
            List.of(),
            "WP-9",
            null,
            null,
            null);
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(10)));
    assertThat(v.rule()).isNotEqualTo(UnresponsiveRules.OFFLINE);
    assertThat(v.unresponsive()).isFalse();
    assertThat(UnresponsiveRules.offlineFor(f, ENTERED, OFFLINE_AFTER, NOW)).isFalse();
  }

  @Test
  @DisplayName("offlineAfter 가 null 이면 오프라인 규칙이 없다 — 기존 PICKUP 그대로")
  void nullOfflineAfterKeepsPickup() {
    AgentFacts f = offline("SUBMITTED", SEEN);
    Verdict v = UnresponsiveRules.judge(f, U, ENTERED, ENTERED, null, true, NOW);
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(UnresponsiveRules.offlineFor(f, ENTERED, null, NOW)).isFalse();
  }

  @Test
  @DisplayName("managed AI 가 살아 있으면(하트비트 등) 접속이 3시간 끊겼어도 OFFLINE 이 아니다 — 시작 전·시작함 모두(WP-3035)")
  void managedAliveButNotOnlineIsNotOffline() {
    Instant visit = NOW.minus(Duration.ofHours(3));
    AgentFacts notStarted = managedStale("SUBMITTED", true);
    assertThat(judgeOffline(notStarted, visit).unresponsive()).isFalse();
    assertThat(UnresponsiveRules.offlineFor(notStarted, visit, OFFLINE_AFTER, NOW)).isFalse();
    AgentFacts started = managedStale("INPUT_REQUIRED", true);
    assertThat(judgeOffline(started, visit).unresponsive()).isFalse();
    assertThat(UnresponsiveRules.offlineFor(started, visit, OFFLINE_AFTER, NOW)).isFalse();
  }

  @Test
  @DisplayName("managed AI 가 살아 있지 않고 접속도 3시간 끊겼으면 OFFLINE")
  void managedNotAliveAndNotOnlineIsOffline() {
    AgentFacts f = managedStale("SUBMITTED", false);
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.OFFLINE);
  }

  /** 접속이 3시간 전에 끊긴 managed 외부 AI — alive 만 인자(하트비트 등으로 살아 있는지). */
  private static AgentFacts managedStale(String state, boolean alive) {
    return new AgentFacts(
        7L,
        "봇",
        true,
        false,
        NOW.minus(Duration.ofHours(3)),
        state,
        ENTERED,
        alive,
        true,
        List.of(),
        "WP-9",
        null,
        null,
        null);
  }

  @Test
  @DisplayName("접속 중인 외부 AI 는 오프라인이 아니다")
  void onlineExternalIsNotOffline() {
    AgentFacts f = external("INPUT_REQUIRED", true, true, List.of());
    assertThat(judgeOffline(f, ENTERED).unresponsive()).isFalse();
  }

  @Test
  @DisplayName("오프라인 기준 시각은 마지막 접속과 방문 기준 시각 중 늦은 것, 접속 기록이 없으면 방문 기준 시각")
  void offlineBase_isLater() {
    Instant visit = NOW.minus(Duration.ofHours(3));
    assertThat(UnresponsiveRules.offlineBase(offline("SUBMITTED", null), visit)).isEqualTo(visit);
    Instant older = visit.minus(Duration.ofHours(1));
    assertThat(UnresponsiveRules.offlineBase(offline("SUBMITTED", older), visit)).isEqualTo(visit);
    Instant newer = visit.plus(Duration.ofHours(1));
    assertThat(UnresponsiveRules.offlineBase(offline("SUBMITTED", newer), visit)).isEqualTo(newer);
  }

  /** 접속은 3시간 전에 끊긴 비managed 외부 AI(시작한 행) — 행 갱신·하트비트 시각만 인자. */
  private static AgentFacts startedOffline(String state, Instant rowAt, Instant beat) {
    return new AgentFacts(
        7L,
        "봇",
        true,
        false,
        NOW.minus(Duration.ofHours(3)),
        state,
        rowAt,
        false,
        false,
        List.of(),
        "WP-9",
        beat,
        null,
        null);
  }

  @Test
  @DisplayName("시작한 WORKING 은 접속이 3시간 끊겼어도 하트비트가 5분 전이면 OFFLINE 이 아니다(WP-3035)")
  void startedWorkingRecentHeartbeatIsNotOffline() {
    AgentFacts f =
        startedOffline("WORKING", NOW.minus(Duration.ofHours(3)), NOW.minus(Duration.ofMinutes(5)));
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.unresponsive()).isFalse();
    assertThat(UnresponsiveRules.offlineFor(f, NOW.minus(Duration.ofHours(3)), OFFLINE_AFTER, NOW))
        .isFalse();
  }

  @Test
  @DisplayName("시작한 WAITING 은 접속이 3시간 끊겼어도 행 갱신이 10분 전이면 OFFLINE 이 아니다(WP-3035)")
  void startedWaitingRecentReportIsNotOffline() {
    AgentFacts f = startedOffline("WAITING", NOW.minus(Duration.ofMinutes(10)), null);
    assertThat(judgeOffline(f, NOW.minus(Duration.ofHours(3))).unresponsive()).isFalse();
  }

  @Test
  @DisplayName("시작한 WAITING 이 접속·보고·하트비트 모두 2시간 넘게 없으면 OFFLINE(기존 동작)")
  void startedWaitingEverythingStaleIsOffline() {
    AgentFacts f =
        startedOffline("WAITING", NOW.minus(Duration.ofHours(2)), NOW.minus(Duration.ofHours(2)));
    Verdict v = judgeOffline(f, NOW.minus(Duration.ofHours(3)));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.OFFLINE);
  }

  @Test
  @DisplayName("시작 전(SUBMITTED) 행의 갱신·하트비트는 오프라인 기준에 세지 않는다 — 시스템이 쓴 행이라 AI 활동이 아니다(WP-3035)")
  void submittedRowTimestampsDoNotCountAsActivity() {
    Instant visit = NOW.minus(Duration.ofHours(3));
    AgentFacts f =
        startedOffline(
            "SUBMITTED", NOW.minus(Duration.ofMinutes(5)), NOW.minus(Duration.ofMinutes(5)));
    assertThat(UnresponsiveRules.offlineBase(f, visit)).isEqualTo(f.lastSeenAt());
    assertThat(UnresponsiveRules.offlineFor(f, visit, OFFLINE_AFTER, NOW)).isTrue();
  }

  @Test
  @DisplayName("OFFLINE 문구는 「담당 AI {이름} {경과} 오프라인 · 마지막 접속 HH:mm」")
  void offlineMessage() {
    AgentFacts f = offline("SUBMITTED", NOW.minus(Duration.ofHours(2)));
    Instant visit = NOW.minus(Duration.ofHours(3));
    Verdict v = judgeOffline(f, visit);
    assertThat(UnresponsiveRules.message(f, v, ENTERED, visit, NOW))
        .startsWith("담당 AI 봇 2시간째 오프라인 · 마지막 접속 ")
        .isEqualTo("담당 AI 봇 2시간째 오프라인 · 마지막 접속 10:00");
    // 접속 기록이 없으면 방문 기준 시각부터 센다.
    AgentFacts never = offline("SUBMITTED", null);
    assertThat(UnresponsiveRules.message(never, v, ENTERED, visit, NOW))
        .isEqualTo("담당 AI 봇 3시간째 오프라인 · 마지막 접속 없음");
  }

  private static Verdict judge(AgentFacts f, Duration elapsed) {
    return UnresponsiveRules.judge(f, U, ENTERED, ENTERED.plus(elapsed));
  }

  /** 비managed 외부 AI — 행은 들어간 시각에 바뀌었다. */
  private static AgentFacts external(
      String state, boolean online, boolean alive, List<String> keys) {
    return new AgentFacts(
        7L, "봇", true, online, SEEN, state, ENTERED, alive, false, keys, "WP-9", null, null, null);
  }

  /** 내부 AI — 접속 개념이 없고 늘 살아 있다. */
  private static AgentFacts internal(String state) {
    return new AgentFacts(
        7L, "봇", false, false, null, state, ENTERED, true, false, List.of(), "WP-9", null, null,
        null);
  }

  /** managed 외부 AI(Works 가 띄움). */
  private static AgentFacts managed(
      String state, boolean online, boolean alive, List<String> keys, String issueKey) {
    return new AgentFacts(
        7L, "봇", true, online, SEEN, state, ENTERED, alive, true, keys, issueKey, null, null, null);
  }

  @Test
  @DisplayName("담당 없음 문구 — 빠진 AI 가 없으면(null·빈 목록) 감시 문구, 있으면 이름·조사·행위자·서울 시각")
  void unassignedMessage_forms() {
    Instant at = Instant.parse("2026-12-22T00:05:00Z"); // 서울 12/22 09:05
    assertThat(UnresponsiveRules.unassignedMessage(null, "홍길동", at)).isEqualTo("이 단계를 맡은 담당이 없습니다");
    assertThat(UnresponsiveRules.unassignedMessage(List.of(), "홍길동", at))
        .isEqualTo("이 단계를 맡은 담당이 없습니다");
    assertThat(UnresponsiveRules.unassignedMessage(List.of("봇A", "나무"), "홍길동", at))
        .isEqualTo("봇A, 나무가 이슈 담당에서 빠져 이 단계를 맡은 담당이 없습니다(홍길동, 12/22 09:05)");
  }
}
