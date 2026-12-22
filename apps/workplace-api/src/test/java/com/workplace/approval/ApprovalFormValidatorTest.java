package com.workplace.approval;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.approval.domain.ApprovalFormValidator;
import com.workplace.approval.domain.FieldType;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 결재 양식 칸·기본 결재선 검증 단위 테스트(WP-3189) — 스프링 없이 순수 규칙만 본다. */
class ApprovalFormValidatorTest {

  private static FormField text(String key, String label) {
    return new FormField(key, label, FieldType.TEXT, false, null, null);
  }

  private static void rejects(Runnable r) {
    assertThatThrownBy(r::run).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void 정상_칸은_그대로_순서_유지() {
    List<FormField> out =
        ApprovalFormValidator.normalizeFields(
            List.of(
                text("b", " 둘째 "),
                new FormField("a", "첫째", FieldType.SELECT, true, List.of("x", " y "), "도움")));
    assertThat(out).extracting(FormField::key).containsExactly("b", "a");
    assertThat(out.get(0).label()).isEqualTo("둘째");
    assertThat(out.get(0).help()).isEmpty();
    assertThat(out.get(1).options()).containsExactly("x", "y");
  }

  @Test
  void 본문_기본_글은_20000자까지_허용하고_넘으면_거절() {
    assertThat(ApprovalFormValidator.normalizeBody(null)).isEmpty();
    String ok = "가".repeat(20000);
    assertThat(ApprovalFormValidator.normalizeBody(ok)).isEqualTo(ok);
    assertThatThrownBy(() -> ApprovalFormValidator.normalizeBody("가".repeat(20001)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("본문 기본 글은 20000자 이하로 입력해 주세요");
  }

  @Test
  void key_중복이면_거절() {
    rejects(() -> ApprovalFormValidator.normalizeFields(List.of(text("a", "A"), text("a", "B"))));
  }

  @Test
  void key_형식_위반_거절() {
    for (String key : List.of("Amount", "1a", "a".repeat(41))) {
      rejects(() -> ApprovalFormValidator.normalizeFields(List.of(text(key, "L"))));
    }
  }

  @Test
  void label_공백뿐이면_거절() {
    rejects(() -> ApprovalFormValidator.normalizeFields(List.of(text("a", "   "))));
  }

  @Test
  void SELECT_options_없음_거절() {
    rejects(
        () ->
            ApprovalFormValidator.normalizeFields(
                List.of(new FormField("a", "L", FieldType.SELECT, false, List.of(), null))));
  }

  @Test
  void SELECT_options_중복_거절() {
    rejects(
        () ->
            ApprovalFormValidator.normalizeFields(
                List.of(
                    new FormField("a", "L", FieldType.SELECT, false, List.of("x", " x"), null))));
  }

  /** SELECT 가 아닌 칸의 선택지는 말없이 버리지 않고 거절한다(리뷰 지적). 빈 선택지는 통과. */
  @Test
  void SELECT_아닌_칸에_options가_있으면_거절() {
    assertThatThrownBy(
            () ->
                ApprovalFormValidator.normalizeFields(
                    List.of(new FormField("a", "L", FieldType.TEXT, false, List.of("x"), null))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("선택지는 선택 목록(SELECT) 칸에만 둘 수 있습니다: a");
    List<FormField> out =
        ApprovalFormValidator.normalizeFields(
            List.of(new FormField("a", "L", FieldType.TEXT, false, List.of(), null)));
    assertThat(out.get(0).options()).isEmpty();
  }

  @Test
  void 칸_51개_거절() {
    List<FormField> many = new ArrayList<>();
    for (int i = 0; i < 51; i++) {
      many.add(text("k" + i, "L"));
    }
    rejects(() -> ApprovalFormValidator.normalizeFields(many));
  }

  @Test
  void 이름_101자_거절_100자_통과() {
    rejects(() -> ApprovalFormValidator.normalizeName("가".repeat(101)));
    assertThat(ApprovalFormValidator.normalizeName(" " + "가".repeat(100) + " ")).hasSize(100);
    rejects(() -> ApprovalFormValidator.normalizeName("  "));
  }

  @Test
  void line_null이면_조직도_기본() {
    DefaultLine line = ApprovalFormValidator.normalizeLine(null);
    assertThat(line.orgApprovers()).isTrue();
    assertThat(line.steps()).isEmpty();
  }

  @Test
  void steps_11개_거절() {
    List<DefaultLine.Step> steps = new ArrayList<>();
    for (int i = 0; i < 11; i++) {
      steps.add(new DefaultLine.Step(StepKind.APPROVAL, (long) i + 1));
    }
    rejects(() -> ApprovalFormValidator.normalizeLine(new DefaultLine(false, steps)));
  }

  @Test
  void 같은_userId_두번_거절() {
    rejects(
        () ->
            ApprovalFormValidator.normalizeLine(
                new DefaultLine(
                    false,
                    List.of(
                        new DefaultLine.Step(StepKind.APPROVAL, 1L),
                        new DefaultLine.Step(StepKind.REFERENCE, 1L)))));
  }

  /** 단계의 userId 가 빠지면 0 이 아니라 null 로 와서 명확한 400 문구로 거절한다(리뷰 지적). */
  @Test
  void 단계_userId_없으면_거절() {
    assertThatThrownBy(
            () ->
                ApprovalFormValidator.normalizeLine(
                    new DefaultLine(false, List.of(new DefaultLine.Step(StepKind.APPROVAL, null)))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("결재선 단계의 사용자를 선택해 주세요");
  }

  /** orgApprovers 가 빠지면(null) 기본값 true — 원시 boolean 의 false 기본과 어긋나지 않게(리뷰 지적). */
  @Test
  void orgApprovers_빠지면_true() {
    DefaultLine line = ApprovalFormValidator.normalizeLine(new DefaultLine(null, null));
    assertThat(line.orgApprovers()).isTrue();
    assertThat(line.steps()).isEmpty();
  }

  /** 정렬 순서는 null 을 그대로 두고, 0~10000 밖이면 거절한다. */
  @Test
  void 정렬_순서_범위_밖은_거절() {
    assertThat(ApprovalFormValidator.normalizeSortOrder(null)).isNull();
    assertThat(ApprovalFormValidator.normalizeSortOrder(0)).isEqualTo(0);
    assertThat(ApprovalFormValidator.normalizeSortOrder(10000)).isEqualTo(10000);
    assertThatThrownBy(() -> ApprovalFormValidator.normalizeSortOrder(-1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> ApprovalFormValidator.normalizeSortOrder(10001))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
