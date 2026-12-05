package com.workplace.mail.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.OffsetDateTime;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;

/** 영업일 계산(WP-2394) — 주말을 건너뛰고 같은 현지 시각을 기준으로 지연을 판정한다(KST). */
class BusinessDaysTest {

  private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

  /** KST 현지 시각 문자열 → OffsetDateTime. */
  private static OffsetDateTime kst(String local) {
    return OffsetDateTime.parse(local + "+09:00");
  }

  @Test
  void monday_plus_three_is_thursday_same_time() {
    // 2026-11-30 은 월요일
    OffsetDateTime since = kst("2026-11-30T10:00:00");
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-03T10:00:00"), SEOUL)).isTrue();
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-03T09:59:59"), SEOUL)).isFalse();
  }

  @Test
  void friday_afternoon_plus_three_is_next_wednesday_same_time() {
    // 2026-12-04 는 금요일 → 월·화·수 → 12-09 수요일 15:00
    OffsetDateTime since = kst("2026-12-04T15:00:00");
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-09T15:00:00"), SEOUL)).isTrue();
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-09T14:59:59"), SEOUL)).isFalse();
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-07T15:00:00"), SEOUL)).isFalse();
  }

  @Test
  void saturday_counts_from_monday_midnight() {
    // 2026-12-05 는 토요일 → 월요일 00:00 기준 → 12-10 목요일 00:00
    OffsetDateTime since = kst("2026-12-05T11:00:00");
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-10T00:00:00"), SEOUL)).isTrue();
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-09T23:59:59"), SEOUL)).isFalse();
  }

  @Test
  void since_in_utc_is_read_as_kst_date() {
    // UTC 일요일 16:00 = KST 월요일 01:00 → 목요일 01:00
    OffsetDateTime since = OffsetDateTime.parse("2026-11-29T16:00:00Z");
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-03T01:00:00"), SEOUL)).isTrue();
    assertThat(BusinessDays.isPast(since, 3, kst("2026-12-03T00:59:00"), SEOUL)).isFalse();
  }
}
