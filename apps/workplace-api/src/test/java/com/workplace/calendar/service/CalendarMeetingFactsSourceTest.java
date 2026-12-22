package com.workplace.calendar.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.repository.EventAttendeeRepository.AttendeeRow;
import java.util.List;
import org.junit.jupiter.api.Test;

/** CalendarMeetingFactsSource 의 참석자 이름 모으기 단위 테스트(WP-3233) — Spring 컨텍스트 없이 행 목록만 본다. */
class CalendarMeetingFactsSourceTest {

  private static AttendeeRow row(long eventId, Long userId, String name, String email) {
    return new AttendeeRow(
        eventId, userId, null, name, "ATTENDEE", null, "ATTENDEE", "PENDING", null, null, email);
  }

  @Test
  void 사용자_id_와_이메일이_없는_참석자도_모두_남는다() {
    var names =
        CalendarMeetingFactsSource.attendeeNames(
            List.of(
                row(1, 10L, "김하나", null),
                row(1, null, "박셋", null),
                row(1, null, "최넷", null),
                row(1, null, "외부", "x@ex.com"),
                row(1, 10L, "김하나", null),
                row(1, null, "외부 다시", "x@ex.com"),
                row(1, null, "박셋", null),
                row(1, null, " ", null)));
    assertThat(names.get(1L)).containsExactly("김하나", "박셋", "최넷", "외부");
  }
}
