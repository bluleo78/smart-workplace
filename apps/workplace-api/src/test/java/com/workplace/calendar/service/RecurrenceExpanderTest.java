package com.workplace.calendar.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** RRULE 회차 전개 순수 단위 테스트(DB 무관). fastForward 회귀 가드 포함. */
class RecurrenceExpanderTest {
  private final RecurrenceExpander expander = new RecurrenceExpander();

  /** 과거에 시작한 일간 마스터도 조회 범위 내 회차만 반환해야 한다(fastForward 회귀 가드). */
  @Test
  void expand_pastDailyMaster_returnsOnlyInRangeOccurrences() {
    var start = OffsetDateTime.parse("2024-01-01T09:00:00Z");
    List<OffsetDateTime> occ =
        expander.expand(
            "FREQ=DAILY",
            start,
            OffsetDateTime.parse("2026-06-08T00:00:00Z"),
            OffsetDateTime.parse("2026-06-15T00:00:00Z"));
    assertThat(occ).hasSize(7);
    assertThat(occ.get(0)).isEqualTo(OffsetDateTime.parse("2026-06-08T09:00:00Z"));
  }

  /**
   * RRULE 에 맞지 않는 DTSTART(월요일 시작, 화·목 반복)를 전개가 회차로 내는가(WP-1701) — 새 반복 일정에 노트를 이을 때 웹이 startsAt 을 첫
   * 회차로 써도 되는지 가른다. 월요일 2026-11-16 은 화·목 규칙의 회차가 아니므로 첫 회차는 11-17(화) 이어야 한다.
   */
  @Test
  void expand_nonMatchingDtstart_firstOccurrence() {
    List<OffsetDateTime> occ =
        expander.expand(
            "FREQ=WEEKLY;BYDAY=TU,TH",
            OffsetDateTime.parse("2026-11-16T09:00:00Z"),
            OffsetDateTime.parse("2026-11-16T00:00:00Z"),
            OffsetDateTime.parse("2026-11-23T00:00:00Z"));
    assertThat(occ)
        .containsExactly(
            OffsetDateTime.parse("2026-11-17T09:00:00Z"),
            OffsetDateTime.parse("2026-11-19T09:00:00Z"));
  }

  /** COUNT 제한 — 4회만. */
  @Test
  void expand_weekly_count() {
    List<OffsetDateTime> occ =
        expander.expand(
            "FREQ=WEEKLY;COUNT=4",
            OffsetDateTime.parse("2026-06-01T09:00:00Z"),
            OffsetDateTime.parse("2026-06-01T00:00:00Z"),
            OffsetDateTime.parse("2026-12-31T00:00:00Z"));
    assertThat(occ).hasSize(4);
  }

  /** UNTIL 경계 포함 — 6/1,6/2,6/3 → 3회. */
  @Test
  void expand_until_boundary() {
    List<OffsetDateTime> occ =
        expander.expand(
            "FREQ=DAILY;UNTIL=20260603T090000Z",
            OffsetDateTime.parse("2026-06-01T09:00:00Z"),
            OffsetDateTime.parse("2026-06-01T00:00:00Z"),
            OffsetDateTime.parse("2026-12-31T00:00:00Z"));
    assertThat(occ).hasSize(3);
  }

  /**
   * WP-534: 회차는 한국 시간 벽시계 기준으로 펼친다. KST 11/1 종일(UTC 로는 10/31 15:00) 매월 반복은 UTC 로 펼치면 31일이 없는 11월을
   * 건너뛰어 12/1 이 빠졌다 — 11/1, 12/1, 1/1, 2/1 네 번이어야 한다.
   */
  @Test
  void expand_monthlyAllDayKst_keepsEveryMonth() {
    List<OffsetDateTime> occ =
        expander.expand(
            "FREQ=MONTHLY;COUNT=4",
            OffsetDateTime.parse("2026-11-01T00:00:00+09:00"),
            OffsetDateTime.parse("2026-10-01T00:00:00+09:00"),
            OffsetDateTime.parse("2027-04-01T00:00:00+09:00"));
    assertThat(occ)
        .extracting(OffsetDateTime::toInstant)
        .containsExactly(
            OffsetDateTime.parse("2026-11-01T00:00:00+09:00").toInstant(),
            OffsetDateTime.parse("2026-12-01T00:00:00+09:00").toInstant(),
            OffsetDateTime.parse("2027-01-01T00:00:00+09:00").toInstant(),
            OffsetDateTime.parse("2027-02-01T00:00:00+09:00").toInstant());
  }

  /** WP-534: 요일 지정(BYDAY)도 한국 날짜의 요일로 맞춘다 — 월 08:00 KST 는 UTC 로 일요일이라 UTC 로 펼치면 하루씩 밀렸다. */
  @Test
  void expand_weeklyByDayEarlyMorningKst_usesKstWeekday() {
    List<OffsetDateTime> occ =
        expander.expand(
            "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
            OffsetDateTime.parse("2026-11-02T08:00:00+09:00"),
            OffsetDateTime.parse("2026-11-01T00:00:00+09:00"),
            OffsetDateTime.parse("2026-12-01T00:00:00+09:00"));
    assertThat(occ)
        .extracting(OffsetDateTime::toInstant)
        .containsExactly(
            OffsetDateTime.parse("2026-11-02T08:00:00+09:00").toInstant(),
            OffsetDateTime.parse("2026-11-04T08:00:00+09:00").toInstant(),
            OffsetDateTime.parse("2026-11-09T08:00:00+09:00").toInstant(),
            OffsetDateTime.parse("2026-11-11T08:00:00+09:00").toInstant());
  }

  /** 잘못된 RRULE 은 IllegalArgumentException(전역 핸들러에서 400) 으로 전환되어야 한다. */
  @Test
  void validate_subDailyFrequency_throws() {
    // WP-622: 초·분·시 단위 반복은 하루에 수천 회차를 만들어 초대받은 사람의 캘린더를 덮는다 — 화면이 고를 수 있는 매일·매주·매월(+매년)만 받는다.
    for (String rule : new String[] {"FREQ=SECONDLY", "FREQ=MINUTELY;INTERVAL=1", "FREQ=HOURLY"}) {
      assertThatThrownBy(() -> expander.validate(rule))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("반복은 매일·매주·매월·매년만 지원합니다");
    }
  }

  @Test
  void validate_nonPositiveIntervalOrCount_throws() {
    assertThatThrownBy(() -> expander.validate("FREQ=DAILY;INTERVAL=0"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("반복 간격은 1 이상이어야 합니다");
    assertThatThrownBy(() -> expander.validate("FREQ=DAILY;COUNT=0"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("반복 횟수는 1 이상이어야 합니다");
  }

  @Test
  void validate_countAbove999_throws() {
    // WP-905: int 를 넘는 COUNT(2147483648)는 읽히지 않아 「1 이상이어야 합니다」로 잘못 거절됐다 — 상한 문구로 거절한다.
    for (String rule : new String[] {"FREQ=DAILY;COUNT=1000", "FREQ=DAILY;COUNT=2147483648"}) {
      assertThatThrownBy(() -> expander.validate(rule))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("반복 횟수는 999 이하여야 합니다");
    }
    assertThatThrownBy(() -> expander.validate("FREQ=DAILY;INTERVAL=2147483648"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("반복 간격은 999 이하여야 합니다");
    expander.validate("FREQ=DAILY;COUNT=999");
  }

  @Test
  void validate_intervalAbove999_throws() {
    // WP-760: int 최댓값 근처 INTERVAL 은 전개기가 일수 계산 끝에서 넘쳐 1년 조회 한 번에 약 60초를 쓴다 — 999 까지만 받는다(Outlook 과
    // 같은 상한).
    for (String rule :
        new String[] {
          "FREQ=DAILY;INTERVAL=1000",
          "FREQ=WEEKLY;INTERVAL=2147483647",
          "FREQ=DAILY;INTERVAL=2147483646"
        }) {
      assertThatThrownBy(() -> expander.validate(rule))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("반복 간격은 999 이하여야 합니다");
    }
    expander.validate("FREQ=DAILY;INTERVAL=999");
  }

  @Test
  void expand_storedHugeInterval_returnsFirstOccurrenceQuickly() {
    // WP-760: 상한 전에 저장된 규칙도 조회를 붙잡지 않는다 — 간격이 상한을 넘으면 다음 회차는 2.7년 뒤 이후라 첫 회차만 둔다.
    var start = OffsetDateTime.parse("2026-11-01T02:00:00Z");
    List<OffsetDateTime> occ =
        assertTimeoutPreemptively(
            Duration.ofSeconds(2),
            () ->
                expander.expand(
                    "FREQ=DAILY;INTERVAL=2147483647",
                    start,
                    OffsetDateTime.parse("2026-11-01T00:00:00Z"),
                    OffsetDateTime.parse("2027-11-01T00:00:00Z")));
    assertThat(occ).containsExactly(start);
    // 첫 회차가 구간 밖이면 비고, 다음 회차 탐색(리마인더)도 곧바로 끝난다.
    assertThat(
            expander.expand(
                "FREQ=DAILY;INTERVAL=2147483647",
                start,
                OffsetDateTime.parse("2026-12-01T00:00:00Z"),
                OffsetDateTime.parse("2027-12-01T00:00:00Z")))
        .isEmpty();
    assertThat(
            assertTimeoutPreemptively(
                Duration.ofSeconds(2),
                () ->
                    expander.nextOccurrenceAfter(
                        "FREQ=DAILY;INTERVAL=2147483647", start, start, Set.of())))
        .isEmpty();
  }

  @Test
  void validate_supportedRules_pass() {
    for (String rule :
        new String[] {
          "FREQ=DAILY", "FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=MONTHLY;INTERVAL=2;COUNT=5", "FREQ=YEARLY"
        }) {
      expander.validate(rule);
    }
  }

  @Test
  void validate_invalidRule_throws() {
    assertThatThrownBy(() -> expander.validate("GARBAGE"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** withUntil — COUNT 토큰을 제거하고 UNTIL 로 교체(상호 배타)하며 UTC 절대 시각으로 포맷한다. */
  @Test
  void withUntil_replacesCount() {
    String r =
        RecurrenceExpander.withUntil(
            "FREQ=WEEKLY;COUNT=10", OffsetDateTime.parse("2026-06-17T08:59:59Z"));
    assertThat(r).isEqualTo("FREQ=WEEKLY;UNTIL=20260617T085959Z");
  }

  /** withUntil — 기존 UNTIL 토큰도 새 값으로 교체한다. */
  @Test
  void withUntil_replacesExistingUntil() {
    String r =
        RecurrenceExpander.withUntil(
            "FREQ=DAILY;UNTIL=20260101T000000Z", OffsetDateTime.parse("2026-06-17T08:59:59Z"));
    assertThat(r).isEqualTo("FREQ=DAILY;UNTIL=20260617T085959Z");
  }

  /** withUntil — UNTIL/COUNT 이 없는 규칙엔 UNTIL 을 덧붙인다. 비-UTC 오프셋도 UTC 절대 시각으로 변환. */
  @Test
  void withUntil_appendsAndConvertsToUtc() {
    String r =
        RecurrenceExpander.withUntil(
            "FREQ=WEEKLY", OffsetDateTime.parse("2026-06-17T17:59:59+09:00"));
    assertThat(r).isEqualTo("FREQ=WEEKLY;UNTIL=20260617T085959Z");
  }

  /** WP-1915 반려 1: UNTIL 을 이동량만큼 옮긴다 — 옮기지 않으면 앞으로 끌어도 마지막 회차가 새 범위 밖으로 잘린다. */
  @Test
  void shiftUntil_movesUntilBySameDelta() {
    assertThat(
            RecurrenceExpander.shiftUntil(
                "FREQ=WEEKLY;UNTIL=20261206T235959Z", Duration.ofDays(19)))
        .isEqualTo("FREQ=WEEKLY;UNTIL=20261225T235959Z");
    assertThat(
            RecurrenceExpander.shiftUntil("FREQ=DAILY;UNTIL=20261206T235959Z", Duration.ofDays(-2)))
        .isEqualTo("FREQ=DAILY;UNTIL=20261204T235959Z");
  }

  /**
   * WP-1915 반려 1 (코드 리뷰): validate 가 받는 소문자·공백 값도 같은 양만큼 옮겨야 한다 — 토큰 키는 (?i) 라 찾고도 값이 미끄러지면 이동이 조용히
   * 빠져 원래 증상(마지막 회차 잘림)이 남는다.
   */
  @Test
  void shiftUntil_lowercaseAndPaddedValue_alsoMoves() {
    assertThat(
            RecurrenceExpander.shiftUntil("FREQ=DAILY;UNTIL=20261231t145959z", Duration.ofDays(2)))
        .isEqualTo("FREQ=DAILY;UNTIL=20270102T145959Z");
    assertThat(
            RecurrenceExpander.shiftUntil("FREQ=DAILY;UNTIL= 20261231T145959Z", Duration.ofDays(2)))
        .isEqualTo("FREQ=DAILY;UNTIL=20270102T145959Z");
  }

  /**
   * WP-1590 회귀 가드: shape 은 맞지만 실 날짜·시각이 아닌 UNTIL 은 밀지 않고 원문 그대로 둔다 — 밀어 버리면 validate 가 못 잡고 전역
   * 핸들러에서 500 이 난다. 두지 않으면 validateRecurrence 가 400으로 거절한다.
   */
  @Test
  void shiftUntil_malformedValue_returnsUnchangedWithoutThrowing() {
    assertThat(
            RecurrenceExpander.shiftUntil("FREQ=WEEKLY;UNTIL=20261301T000000Z", Duration.ofDays(3)))
        .isEqualTo("FREQ=WEEKLY;UNTIL=20261301T000000Z");
    assertThat(
            RecurrenceExpander.shiftUntil("FREQ=WEEKLY;UNTIL=20261201T250000Z", Duration.ofDays(3)))
        .isEqualTo("FREQ=WEEKLY;UNTIL=20261201T250000Z");
    assertThat(RecurrenceExpander.shiftUntil("FREQ=WEEKLY;UNTIL=nope", Duration.ofDays(3)))
        .isEqualTo("FREQ=WEEKLY;UNTIL=nope");
  }

  /** UNTIL 없는 규칙(COUNT·무한)·제로 이동·null 은 원문 그대로다. */
  @Test
  void shiftUntil_withoutUntilOrZeroDelta_returnsUnchanged() {
    assertThat(RecurrenceExpander.shiftUntil("FREQ=DAILY;COUNT=5", Duration.ofDays(3)))
        .isEqualTo("FREQ=DAILY;COUNT=5");
    assertThat(RecurrenceExpander.shiftUntil("FREQ=DAILY", Duration.ofDays(3)))
        .isEqualTo("FREQ=DAILY");
    assertThat(RecurrenceExpander.shiftUntil("FREQ=WEEKLY;UNTIL=20261206T235959Z", Duration.ZERO))
        .isEqualTo("FREQ=WEEKLY;UNTIL=20261206T235959Z");
    assertThat(RecurrenceExpander.shiftUntil(null, Duration.ofDays(3))).isNull();
  }

  // ── shiftRule·shiftsBy(WP-1927 — 「전체 일정」 이동의 규칙 후보 만들기와 전개 견적 검증) ──────────

  /**
   * WP-1927: 주간 BYDAY 요일은 이동량만큼 순환 이동해야 한다 — 마스터 시작만 밀면 회차는 원래 요일에 남고 첫 회차가 하나 더 생긴다. 월·수 시리즈를 +1일
   * 끌면 화·목 이어야 하고, 전개 견적으로도 `새 = 옛 + 1일` 이 맞아야 한다.
   */
  @Test
  void shiftRule_weeklyByday_movesWeekdays() {
    String oldRule = "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6";
    var oldStart = OffsetDateTime.parse("2026-11-02T09:00:00Z"); // 월요일
    Duration delta = Duration.ofDays(1);
    var newStart = oldStart.plus(delta);

    String moved = RecurrenceExpander.shiftRule(oldRule, delta, newStart);

    assertThat(moved).contains("BYDAY=TU,TH");
    assertThat(expander.shiftsBy(oldRule, oldStart, moved, newStart, delta)).isTrue();
  }

  /** WP-1927: 요일·날짜 파트가 없는 규칙은 원문 그대로가 후보 1 이다 — 전개가 DTSTART 에 묶여 UNTIL 만 옮겨도 이동량을 그대로 따른다. */
  @Test
  void shiftRule_plainRule_isUnchanged() {
    String oldRule = "FREQ=WEEKLY;COUNT=4";
    var oldStart = OffsetDateTime.parse("2026-11-02T09:00:00Z");
    Duration delta = Duration.ofDays(1);
    var newStart = oldStart.plus(delta);

    String moved = RecurrenceExpander.shiftRule(oldRule, delta, newStart);

    assertThat(moved).isEqualTo(oldRule);
    assertThat(expander.shiftsBy(oldRule, oldStart, moved, newStart, delta)).isTrue();
  }

  /** WP-1927: 월간 BYMONTHDAY 날짜는 이동량만큼 더한다 — 15일 시리즈를 +2일 끌면 17일이 되고 전개도 그만큼 밀려야 한다. */
  @Test
  void shiftRule_monthlyBymonthday_movesDay() {
    String oldRule = "FREQ=MONTHLY;BYMONTHDAY=15;COUNT=4";
    var oldStart = OffsetDateTime.parse("2026-11-15T09:00:00Z");
    Duration delta = Duration.ofDays(2);
    var newStart = oldStart.plus(delta);

    String moved = RecurrenceExpander.shiftRule(oldRule, delta, newStart);

    assertThat(moved).contains("BYMONTHDAY=17");
    assertThat(expander.shiftsBy(oldRule, oldStart, moved, newStart, delta)).isTrue();
  }

  /**
   * WP-1927: nth 요일(BYDAY=1MO — 이달의 첫 월요일)은 이동량으로 옮길 수 없다 — 1월 첫 월요일 +1일 은 첫 화요일이 아니라 열흘이 늦은 화요일이라
   * 조용히 잘못된 시리즈가 된다. 거절 대상이다.
   */
  @Test
  void shiftRule_monthlyNthWeekday_isRejected() {
    assertThatThrownBy(
            () ->
                RecurrenceExpander.shiftRule(
                    "FREQ=MONTHLY;BYDAY=1MO;COUNT=4",
                    Duration.ofDays(1),
                    OffsetDateTime.parse("2026-11-03T09:00:00Z")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(RecurrenceExpander.SHIFT_RULE_MESSAGE);
  }

  /** 같은 한국 날짜 안에서 시각만 옮기면(월 18:00 → 21:00) 요일은 그대로다. */
  @Test
  void shiftRule_sameDayDelta_keepsWeekday() {
    String moved =
        RecurrenceExpander.shiftRule(
            "FREQ=WEEKLY;BYDAY=MO;COUNT=4",
            Duration.ofHours(3),
            OffsetDateTime.parse("2026-11-02T21:00:00+09:00"));

    assertThat(moved).isEqualTo("FREQ=WEEKLY;BYDAY=MO;COUNT=4");
  }

  /**
   * WP-3351: 요일·날짜는 이동량의 24시간 배수가 아니라 한국 날짜 차이만큼 옮긴다 — 날짜와 시각을 함께 바꾼 이동(월 09:00 → 화 14:00)과 자정을 넘는
   * 이동(월 23:00 → 화 02:00, 화 01:00 → 월 22:00)도 전개가 이동량을 그대로 따른다.
   */
  @ParameterizedTest
  @CsvSource({
    "FREQ=WEEKLY;BYDAY=MO;COUNT=4, 2026-11-02T09:00:00+09:00, 2026-11-03T14:00:00+09:00, BYDAY=TU",
    "FREQ=WEEKLY;BYDAY=MO;COUNT=4, 2026-11-02T23:00:00+09:00, 2026-11-03T02:00:00+09:00, BYDAY=TU",
    "FREQ=WEEKLY;BYDAY=TU;COUNT=4, 2026-11-03T01:00:00+09:00, 2026-11-02T22:00:00+09:00, BYDAY=MO",
    "FREQ=MONTHLY;BYMONTHDAY=15;COUNT=4, 2026-11-15T09:00:00+09:00, 2026-11-17T08:00:00+09:00, BYMONTHDAY=17"
  })
  void shiftRule_movesPartsByKoreanDateDifference(
      String oldRule, OffsetDateTime oldStart, OffsetDateTime newStart, String expectedPart) {
    Duration delta = Duration.between(oldStart, newStart);

    String moved = RecurrenceExpander.shiftRule(oldRule, delta, newStart);

    assertThat(moved).contains(expectedPart);
    assertThat(expander.shiftsBy(oldRule, oldStart, moved, newStart, delta)).isTrue();
  }

  /** expand 도 잘못된 규칙이면 동일하게 IllegalArgumentException(list per-master 격리 대상). */
  @Test
  void expand_invalidRule_throws() {
    assertThatThrownBy(
            () ->
                expander.expand(
                    "GARBAGE",
                    OffsetDateTime.parse("2026-06-01T09:00:00Z"),
                    OffsetDateTime.parse("2026-06-01T00:00:00Z"),
                    OffsetDateTime.parse("2026-12-31T00:00:00Z")))
        .isInstanceOf(IllegalArgumentException.class);
  }

  // ── nextOccurrenceAfter(#705 — 캘린더 리마인더 회차별 재무장) ──────────────────────────────

  /** after 직후 다음 주간 회차를 찾는다(제외 없음). */
  @Test
  void nextOccurrenceAfter_weekly_returnsNextOccurrence() {
    var master = OffsetDateTime.parse("2026-06-01T09:00:00Z"); // 월요일
    var after = OffsetDateTime.parse("2026-06-01T09:00:00Z"); // 1회차 시작 시각 그 자체

    var next = expander.nextOccurrenceAfter("FREQ=WEEKLY", master, after, Set.of());

    assertThat(next).contains(OffsetDateTime.parse("2026-06-08T09:00:00Z"));
  }

  /** 예외(취소/오버라이드) 회차는 건너뛰고 그 다음 회차를 반환한다. */
  @Test
  void nextOccurrenceAfter_skipsExcludedOccurrence() {
    var master = OffsetDateTime.parse("2026-06-01T09:00:00Z");
    var after = OffsetDateTime.parse("2026-06-01T09:00:00Z");
    var cancelled = OffsetDateTime.parse("2026-06-08T09:00:00Z").toInstant();

    var next = expander.nextOccurrenceAfter("FREQ=WEEKLY", master, after, Set.of(cancelled));

    assertThat(next).contains(OffsetDateTime.parse("2026-06-15T09:00:00Z"));
  }

  /** COUNT 로 시리즈가 이미 끝났으면(더 이상 미제외 회차 없음) empty. */
  @Test
  void nextOccurrenceAfter_seriesEnded_returnsEmpty() {
    var master = OffsetDateTime.parse("2026-06-01T09:00:00Z");
    var after = OffsetDateTime.parse("2026-06-08T09:00:00Z"); // 이미 2회차(COUNT=2) 이후

    var next = expander.nextOccurrenceAfter("FREQ=WEEKLY;COUNT=2", master, after, Set.of());

    assertThat(next).isEmpty();
  }

  /** BYMONTH·BYDAY·BYMONTHDAY·BYSETPOS 의 범위 밖 값은 무시된 채 시작일 기준으로 반복되던 것을 400 으로 거절한다(WP-746). */
  @Test
  void validate_outOfRangeByParts_throws() {
    for (String rule :
        new String[] {
          "FREQ=YEARLY;BYMONTH=13",
          "FREQ=YEARLY;BYMONTH=0",
          "FREQ=WEEKLY;BYDAY=XX",
          "FREQ=WEEKLY;BYDAY=MO,XX",
          "FREQ=MONTHLY;BYDAY=6MO",
          "FREQ=MONTHLY;BYMONTHDAY=32",
          "FREQ=MONTHLY;BYMONTHDAY=0",
          "FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0",
        }) {
      assertThatThrownBy(() -> expander.validate(rule))
          .as(rule)
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  @Test
  void validate_ordinalAndNegativeByParts_pass() {
    for (String rule :
        new String[] {
          "FREQ=MONTHLY;BYDAY=2TU",
          "FREQ=MONTHLY;BYDAY=-1FR",
          "FREQ=YEARLY;BYDAY=+20MO",
          "FREQ=MONTHLY;BYMONTHDAY=-1",
          "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
          "FREQ=YEARLY;BYMONTH=1,12;BYMONTHDAY=31",
        }) {
      expander.validate(rule);
    }
  }

  /** 시작보다 이른 UNTIL 은 회차가 하나도 없는 일정이 된다 — 400 으로 거절한다(WP-746). 같은 날 끝까지인 UNTIL 은 받는다. */
  @Test
  void validate_untilBeforeStart_throws() {
    OffsetDateTime start = OffsetDateTime.parse("2026-11-01T01:00:00Z");
    for (String rule :
        new String[] {
          "FREQ=DAILY;UNTIL=00000101T000000Z",
          "FREQ=DAILY;UNTIL=20261101T005959Z",
          // WP-1590: 날짜만 쓴 UNTIL 은 이제 형식 검사가 먼저 거절하므로, 시작 비교를 보려고 UTC 시각으로 쓴다.
          "FREQ=WEEKLY;UNTIL=20261031T000000Z",
        }) {
      assertThatThrownBy(() -> expander.validate(rule, start))
          .as(rule)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("반복 종료일이 일정 시작보다 이릅니다");
    }
    expander.validate("FREQ=DAILY;UNTIL=20261101T145959Z", start);
    expander.validate("FREQ=DAILY;UNTIL=20261101T010000Z", start);
    expander.validate("FREQ=DAILY;COUNT=3", start);
  }

  /** 회차가 하나도 나오지 않는 규칙은 쓰기 시점에 400 — 목록·달력 어디에도 안 보이는 일정을 막는다(WP-2960). */
  @Test
  void validate_zeroOccurrenceRule_throws() {
    OffsetDateTime start = OffsetDateTime.parse("2026-12-20T10:00:00+09:00");
    assertThatThrownBy(() -> expander.validate("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", start))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(RecurrenceExpander.NO_OCCURRENCE_MESSAGE)
        .hasMessage("이 반복 규칙으로는 표시되는 일정이 하나도 없습니다 — 날짜 조합을 확인해 주세요(예: 2월 30일)");
    assertThatThrownBy(() -> expander.validate("FREQ=YEARLY;BYMONTH=4;BYMONTHDAY=31", start))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(RecurrenceExpander.NO_OCCURRENCE_MESSAGE);
  }

  /**
   * UNTIL 이 시작보다 이후인 0건 규칙(예: 2월 30일 + 유효한 종료일) — 종료일 탓이 아니라 날짜 조합 탓이라 종료일 문구를 주면 사용자가 고쳐도 같은 오류를
   * 만난다(WP-2960). 날짜 조합 문구로 거절해야 한다.
   */
  @Test
  void validate_zeroOccurrenceRuleWithValidUntil_throwsNoOccurrenceMessage() {
    OffsetDateTime start = OffsetDateTime.parse("2026-12-20T10:00:00+09:00");
    assertThatThrownBy(
            () ->
                expander.validate(
                    "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30;UNTIL=20301231T145959Z", start))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(RecurrenceExpander.NO_OCCURRENCE_MESSAGE);
  }

  /** 드물지만 실제로 나오는 규칙은 거절하지 않는다 — 윤년·53주차·31일 없는 달을 건너뛰는 규칙(WP-2960). */
  @Test
  void validate_rareButPossibleRules_pass() {
    OffsetDateTime start = OffsetDateTime.parse("2026-12-20T10:00:00+09:00");
    expander.validate("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29", start);
    expander.validate("FREQ=YEARLY;BYWEEKNO=53;INTERVAL=999", start);
    expander.validate("FREQ=MONTHLY;BYMONTHDAY=31", start);
    expander.validate("FREQ=DAILY;COUNT=3", start);
  }

  /** 시작이 null 인 검증 호출은 회차 확인을 건너뛴다 — NPE 로 500 이 되지 않는다(WP-2960). */
  @Test
  void validate_nullStart_skipsOccurrenceCheck() {
    expander.validate("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", null);
  }

  /**
   * UNTIL 은 UTC 절대 시각(yyyyMMdd'T'HHmmss'Z') 하나만, 실제 날짜·시각으로 읽혀야 받는다(WP-1590). 예전엔 범위 밖 값이 500, 없는
   * 날짜가 빈 메시지 400, 읽히지 않는 값은 조용히 버려져 끝없는 반복, 날짜만·floating 은 영어 원문 400 이었다.
   */
  @Test
  void validate_malformedUntil_throwsKoreanMessage() {
    for (String until :
        new String[] {
          "99999999T000000Z",
          "20261301T000000Z",
          "20261232T000000Z",
          "20260230T000000Z",
          "nope",
          "",
          "20261231",
          "20261231T150000",
          "20261231T250000Z",
          // 부호·5자리 이상 연도 — uuuu 는 읽어 버리지만 파서는 못 읽는다(리뷰 지적)
          "+120261231T000000Z",
          "-00010101T000000Z",
          // 토큰이 둘이면 파서는 마지막 값을 쓴다 — 뒤의 잘못된 값도 걸러야 한다
          "20261231T145959Z;UNTIL=20261301T000000Z",
        }) {
      assertThatThrownBy(() -> expander.validate("FREQ=DAILY;UNTIL=" + until))
          .as(until)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage(RecurrenceExpander.UNTIL_MESSAGE);
    }
  }

  /** 올바른 UTC UNTIL·소문자 토큰 이름·공백 섞인 값·UNTIL 없는 규칙은 통과한다(WP-1590 — tokenValue 와 같은 읽기). */
  @Test
  void validate_wellFormedUntil_passes() {
    expander.validate("FREQ=DAILY;UNTIL=20261231T145959Z");
    expander.validate("FREQ=DAILY;until=20261231T145959Z");
    expander.validate("FREQ=DAILY;UNTIL= 20261231T145959Z");
    // 값의 t·z 소문자는 관용 파서가 읽던 것이라 그대로 받는다
    expander.validate("FREQ=DAILY;UNTIL=20261231t145959z");
    expander.validate("FREQ=DAILY");
  }
}
