package com.workplace.approval;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.approval.domain.ApprovalFieldValues;
import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.FormField;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** WP-3190 칸 값 정리·검증 단위 테스트 — 종류별 모양, 정의에 없는 키 버림, 필수 검사(strict). */
class ApprovalFieldValuesTest {

  private static FormField f(FieldType type, boolean required, String... options) {
    return new FormField("k", "칸", type, required, List.of(options), "");
  }

  private static Map<String, Object> run(FormField field, Object value, boolean strict) {
    return ApprovalFieldValues.normalize(List.of(field), Map.of("k", value), strict);
  }

  private static void rejects(FormField field, Object value) {
    assertThatThrownBy(() -> run(field, value, false))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("칸 값이 올바르지 않습니다: 칸");
  }

  @Test
  void 종류마다_맞는_값은_통과한다() {
    assertThat(run(f(FieldType.TEXT, false), "가나다", false)).containsEntry("k", "가나다");
    assertThat(run(f(FieldType.TEXTAREA, false), "x".repeat(5000), false)).containsKey("k");
    assertThat(run(f(FieldType.NUMBER, false), "12.5", false)).containsKey("k");
    assertThat(run(f(FieldType.NUMBER, false), 7, false)).containsEntry("k", 7);
    assertThat(run(f(FieldType.MONEY, false), 1000, false)).containsEntry("k", 1000L);
    assertThat(run(f(FieldType.DATE, false), "2026-02-28", false)).containsEntry("k", "2026-02-28");
    assertThat(
            run(
                f(FieldType.DATE_RANGE, false),
                Map.of("start", "2026-01-01", "end", "2026-01-01"),
                false))
        .containsKey("k");
    assertThat(run(f(FieldType.SELECT, false, "가", "나"), "나", false)).containsEntry("k", "나");
    assertThat(run(f(FieldType.USER, false), 42, false)).containsEntry("k", 42L);
  }

  @Test
  void 틀린_값은_400() {
    rejects(f(FieldType.NUMBER, false), "abc");
    rejects(f(FieldType.NUMBER, false), "1e1000000000");
    rejects(f(FieldType.NUMBER, false), "1e-1000000000");
    rejects(f(FieldType.NUMBER, false), new java.math.BigInteger("1" + "0".repeat(40)));
    rejects(f(FieldType.MONEY, false), -1);
    rejects(f(FieldType.MONEY, false), 1.5);
    rejects(f(FieldType.DATE, false), "2026-13-01");
    rejects(f(FieldType.DATE_RANGE, false), Map.of("start", "2026-02-02", "end", "2026-02-01"));
    rejects(f(FieldType.DATE_RANGE, false), Map.of("start", "2026-02-02"));
    rejects(f(FieldType.SELECT, false, "가", "나"), "다");
    rejects(f(FieldType.TEXT, false), "x".repeat(201));
    rejects(f(FieldType.USER, false), "abc");
  }

  @Test
  void 정의에_없는_키는_버린다() {
    Map<String, Object> out =
        ApprovalFieldValues.normalize(
            List.of(f(FieldType.TEXT, false)), Map.of("k", "a", "other", "b"), false);
    assertThat(out).containsOnlyKeys("k");
  }

  @Test
  void 필수_빈_값은_strict_일_때만_400() {
    FormField required = f(FieldType.TEXT, true);
    assertThat(ApprovalFieldValues.normalize(List.of(required), Map.of(), false)).isEmpty();
    assertThat(run(required, "  ", false)).isEmpty();
    assertThatThrownBy(() -> ApprovalFieldValues.normalize(List.of(required), Map.of(), true))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("필수 칸을 입력해 주세요: 칸");
  }
}
