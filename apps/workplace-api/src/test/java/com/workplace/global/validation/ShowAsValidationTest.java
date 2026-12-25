package com.workplace.global.validation;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.support.IntegrationTestBase;
import jakarta.validation.Validator;
import java.time.OffsetDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-2928: 일정 「표시 형식」 showAs 검증 — 다섯 값(free·workingElsewhere·tentative·busy·oof)과 null 만 통과하고, 그 밖은
 * 400 이 되도록 위반으로 잡는다. 외부(Graph)에서 온 값을 앱 값으로 걸러 내는 {@link ShowAs#normalize} 와 빈 값 기본 처리 {@link
 * ShowAs#orDefault} 도 함께 확인한다.
 */
class ShowAsValidationTest extends IntegrationTestBase {

  /** 앱이 쓰는 검증기 — IntegrationTestBase 의 공유 컨텍스트에서 받는다(따로 팩토리를 만들지 않는다). */
  @Autowired private Validator validator;

  private static CalendarEventRequest withShowAs(String showAs) {
    OffsetDateTime start = OffsetDateTime.parse("2026-11-01T01:00:00Z");
    return new CalendarEventRequest(
        "회의",
        null,
        start,
        start.plusHours(1),
        false,
        null,
        null,
        null,
        null,
        List.of(),
        null,
        null,
        showAs,
        null);
  }

  @Test
  void unknownValue_rejected() {
    assertThat(validator.validate(withShowAs("away"))).hasSize(1);
    assertThat(validator.validate(withShowAs("Busy"))).hasSize(1);
  }

  @Test
  void allowedValuesAndNull_pass() {
    for (String v : new String[] {null, "free", "workingElsewhere", "tentative", "busy", "oof"}) {
      assertThat(validator.validate(withShowAs(v))).as(String.valueOf(v)).isEmpty();
    }
  }

  /** VALUES·PATTERN·MESSAGE 가 같은 다섯 값을 가리키는지 — 한쪽만 고쳐 어긋나는 것을 막는다. */
  @Test
  void valuesAndPattern_agree() {
    assertThat(ShowAs.VALUES).hasSize(5);
    for (String v : ShowAs.VALUES) {
      assertThat(v.matches(ShowAs.PATTERN)).as("VALUES→PATTERN: " + v).isTrue();
      assertThat(ShowAs.MESSAGE).contains(v);
    }
    for (String v : ShowAs.PATTERN.split("\\|")) {
      assertThat(ShowAs.VALUES).as("PATTERN→VALUES: " + v).contains(v);
    }
    assertThat(ShowAs.VALUES).contains(ShowAs.DEFAULT);
  }

  @Test
  void normalize_keepsOnlyKnownValues() {
    assertThat(ShowAs.normalize("unknown")).isNull();
    assertThat(ShowAs.normalize("oof")).isEqualTo("oof");
    assertThat(ShowAs.normalize("Busy")).isNull();
    assertThat(ShowAs.normalize(null)).isNull();
    assertThat(ShowAs.normalize("workingElsewhere")).isEqualTo("workingElsewhere");
  }

  @Test
  void orDefault_nullReadsBusy() {
    assertThat(ShowAs.orDefault(null)).isEqualTo("busy");
    assertThat(ShowAs.orDefault("free")).isEqualTo("free");
  }
}
