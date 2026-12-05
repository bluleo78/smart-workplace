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
    AgentFacts f = external("SUBMITTED", false, List.of(), List.of());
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
    AgentFacts f = external(null, false, List.of(), List.of());
    assertThat(judge(f, Duration.ofMinutes(31)).rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("바쁜 AI 는 31분엔 아님, 3시간 1분 → PICKUP_BUSY·문구에 다른 이슈 키")
  void busy_pickupBusy() {
    AgentFacts f = external("SUBMITTED", true, List.of("WP-2377"), List.of());
    assertThat(judge(f, Duration.ofMinutes(31)).unresponsive()).isFalse();
    Verdict v = judge(f, Duration.ofMinutes(181));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP_BUSY);
    assertThat(v.threshold()).isEqualTo(Duration.ofHours(3));
    // 바쁨으로 센 다른 이슈 키(WP-2404)가 문구에 실린다.
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(181))))
        .isEqualTo("담당 AI 봇 다른 일(WP-2377) 중이라 3시간 1분째 시작 안 함");
  }

  @Test
  @DisplayName("다른 이슈의 바쁜 행이 없으면 31분에 PICKUP")
  void noOtherBusyKeys_usesPickup() {
    Verdict v = judge(external(null, true, List.of(), List.of()), Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("꺼진 외부 AI 는 다른 이슈 행이 있어도 바쁨이 아님 — 31분에 PICKUP")
  void offlineAgent_otherBusy_notBusy() {
    Verdict v = judge(external(null, false, List.of("WP-2377"), List.of()), Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  @Test
  @DisplayName("바쁜 키는 진행 행 키와 들고 있는 키의 합집합(이 이슈 제외·중복 없음)")
  void busyKeys_unionWithoutDuplicates() {
    AgentFacts f =
        new AgentFacts(
            7L,
            "봇",
            true,
            true,
            SEEN,
            "SUBMITTED",
            ENTERED,
            List.of("WP-1", "WP-2"),
            true,
            List.of("WP-2", "WP-3", "WP-9"),
            "WP-9",
            null,
            null);
    Verdict v = judge(f, Duration.ofMinutes(181));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP_BUSY);
    assertThat(v.busyKeys()).containsExactly("WP-1", "WP-2", "WP-3");
  }

  @Test
  @DisplayName("managed AI 가 다른 이슈 키를 들고 있으면 바쁨 — 문구에 그 키들")
  void managedBusy_messageKeys() {
    AgentFacts f = managed("SUBMITTED", true, List.of("EIS-1", "WP-7"), "WP-9");
    Verdict v = judge(f, Duration.ofMinutes(181));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP_BUSY);
    assertThat(v.busyKeys()).containsExactly("EIS-1", "WP-7");
    assertThat(UnresponsiveRules.message(f, v, ENTERED, ENTERED.plus(Duration.ofMinutes(181))))
        .isEqualTo("담당 AI 봇 다른 일(EIS-1, WP-7) 중이라 3시간 1분째 시작 안 함");
  }

  @Test
  @DisplayName("managed AI 가 이 이슈 키만 들고 있으면 바쁨이 아님 — 31분 SUBMITTED → PICKUP")
  void managedHoldingOnlyThisIssue_notBusy() {
    AgentFacts f = managed("SUBMITTED", true, List.of("WP-9"), "WP-9");
    Verdict v = judge(f, Duration.ofMinutes(31));
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(v.busyKeys()).isEmpty();
  }

  @Test
  @DisplayName("WORKING 61분·꺼짐 → SILENCE")
  void workingOffline_silence() {
    AgentFacts f = external("WORKING", false, List.of(), List.of());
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
            7L, "봇", true, false, null, "WORKING", ENTERED, List.of(), false, List.of(), "WP-9",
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
                    managed("WORKING", true, List.of("EIS-1", "WP-9"), "WP-9"),
                    Duration.ofMinutes(61))
                .unresponsive())
        .isFalse();
    Verdict v = judge(managed("WORKING", true, List.of("EIS-1"), "WP-9"), Duration.ofMinutes(61));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.SILENCE);
  }

  @Test
  @DisplayName("WORKING 61분·접속 중·비managed → 아님(살아서 긴 일을 하는 AI)")
  void unmanagedOnlineWorking_alive() {
    assertThat(
            judge(external("WORKING", true, List.of(), List.of()), Duration.ofMinutes(61))
                .unresponsive())
        .isFalse();
  }

  @Test
  @DisplayName("SCHEDULED·WAITING·INPUT_REQUIRED·BLOCKED 는 10시간이 지나도 아님")
  void otherStates_alive() {
    for (String s : List.of("SCHEDULED", "WAITING", "INPUT_REQUIRED", "BLOCKED", "AUTH_REQUIRED")) {
      assertThat(
              judge(external(s, false, List.of(), List.of()), Duration.ofHours(10)).unresponsive())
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
            List.of(),
            false,
            List.of(),
            "WP-9",
            null,
            null);
    assertThat(judge(submitted, Duration.ofMinutes(10)).unresponsive()).isFalse();
    // 꺼짐으로 보지 않으므로 비managed 내부 AI 의 긴 작업 중은 소식 없음이 아니다.
    AgentFacts working =
        new AgentFacts(
            7L, "봇", false, false, null, "WORKING", ENTERED, List.of(), false, List.of(), "WP-9",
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
            List.of(),
            false,
            List.of(),
            "WP-9",
            null,
            null);
    assertThat(judge(f, Duration.ofMinutes(59)).unresponsive()).isFalse();
    assertThat(judge(f, Duration.ofMinutes(61)).unresponsive()).isTrue();
  }

  @Test
  @DisplayName("이슈 키를 못 구하면(null) managed WORKING AI 를 안 들고 있다고 보지 않는다")
  void managedWorking_nullIssueKey_alive() {
    assertThat(
            judge(managed("WORKING", true, List.of("EIS-1"), null), Duration.ofMinutes(61))
                .unresponsive())
        .isFalse();
  }

  @Test
  @DisplayName("경과 문구 — 1시간 미만은 분만, 정각은 시간만, 그 밖은 시간 분")
  void elapsedText_forms() {
    AgentFacts silent = managed("WORKING", false, List.of(), "WP-9");
    assertThat(silenceText(silent, Duration.ofMinutes(61))).contains("1시간 1분째 소식 없음");
    assertThat(silenceText(silent, Duration.ofHours(3))).contains("3시간째 소식 없음");
    AgentFacts busy = external("SUBMITTED", true, List.of("WP-2377"), List.of());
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
    AgentFacts f = external("WORKING", false, List.of(), List.of());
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
    AgentFacts a = external("SUBMITTED", false, List.of(), List.of());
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
        7L, "봇", true, false, SEEN, "WORKING", rowAt, List.of(), false, List.of(), "WP-9", beat,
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
        f.otherBusyKeys(),
        f.managed(),
        f.issueKeys(),
        f.issueKey(),
        f.rowHeartbeatAt(),
        limit);
  }

  @Test
  @DisplayName("한도 도달 계정의 시작 안 함(PICKUP)은 멈춤이 아니라 한도 대기")
  void limitReachedTurnsPickupIntoLimitWait() {
    AgentFacts f =
        withLimit(external("SUBMITTED", false, List.of(), List.of()), limit("LIMIT_REACHED"));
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
    AgentFacts f =
        withLimit(external("WORKING", false, List.of(), List.of()), limit("LIMIT_REACHED"));
    Verdict v = judge(f, Duration.ofMinutes(61));
    assertThat(v.limitWait()).isTrue();
    assertThat(v.unresponsive()).isFalse();
    assertThat(v.alive()).isFalse();
  }

  @Test
  @DisplayName("한도여도 보고 중(WORKING 온라인)이면 살아 있다")
  void limitReachedButAliveStaysAlive() {
    AgentFacts f =
        withLimit(external("WORKING", true, List.of(), List.of()), limit("LIMIT_REACHED"));
    Verdict v = judge(f, Duration.ofMinutes(61));
    assertThat(v.alive()).isTrue();
    assertThat(v.limitWait()).isFalse();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"OK", "NEAR_LIMIT", "UNKNOWN", "CHECK_FAILED", "UNLIMITED", "RELOGIN_REQUIRED"})
  @DisplayName("한도 도달이 아닌 상태는 지금 판정 그대로")
  void nonLimitStatusesKeepCurrentVerdict(String status) {
    AgentFacts f = withLimit(external("SUBMITTED", false, List.of(), List.of()), limit(status));
    Verdict v = judge(f, Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
    assertThat(v.limitWait()).isFalse();
  }

  @Test
  @DisplayName("계정에 묶이지 않으면(limit null) 지금 판정 그대로")
  void nullLimitKeepsCurrentVerdict() {
    Verdict v = judge(external("SUBMITTED", false, List.of(), List.of()), Duration.ofMinutes(31));
    assertThat(v.unresponsive()).isTrue();
    assertThat(v.rule()).isEqualTo(UnresponsiveRules.PICKUP);
  }

  private static Verdict judge(AgentFacts f, Duration elapsed) {
    return UnresponsiveRules.judge(f, U, ENTERED, ENTERED.plus(elapsed));
  }

  /** 비managed 외부 AI — 행은 들어간 시각에 바뀌었다. */
  private static AgentFacts external(
      String state, boolean online, List<String> otherBusyKeys, List<String> keys) {
    return new AgentFacts(
        7L,
        "봇",
        true,
        online,
        SEEN,
        state,
        ENTERED,
        otherBusyKeys,
        false,
        keys,
        "WP-9",
        null,
        null);
  }

  /** managed 외부 AI(Works 가 띄움). */
  private static AgentFacts managed(
      String state, boolean online, List<String> keys, String issueKey) {
    return new AgentFacts(
        7L, "봇", true, online, SEEN, state, ENTERED, List.of(), true, keys, issueKey, null, null);
  }
}
