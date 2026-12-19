package com.workplace.calendar.holiday;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import org.junit.jupiter.api.Test;

/** HolidayProperties 의 toString 이 서비스 키를 드러내지 않는지. */
class HolidayPropertiesTest {
  @Test
  void toString_masksServiceKey() {
    HolidayProperties p =
        new HolidayProperties("SECRET-KEY-123", null, Duration.ofSeconds(1), Duration.ofSeconds(1));

    assertThat(p.toString()).doesNotContain("SECRET-KEY-123").contains("****");
  }

  @Test
  void toString_emptyKey() {
    HolidayProperties p = new HolidayProperties("", null, null, null);

    assertThat(p.toString()).contains("(없음)");
  }
}
