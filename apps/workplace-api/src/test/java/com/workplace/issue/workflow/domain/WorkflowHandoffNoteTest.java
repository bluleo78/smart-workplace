package com.workplace.issue.workflow.domain;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** WP-2711 넘어온 경로 문구 — 앞 노드·결과 이름에 따라 「앞(결과) → 지금」 꼴을 만들고 note 칸 길이(120자)를 넘지 않는다. */
class WorkflowHandoffNoteTest {

  @Test
  @DisplayName("앞 노드와 결과가 모두 있으면 「앞(결과) → 지금」")
  void fromAndOutcome() {
    assertThat(WorkflowHandoffNote.of("PR 리뷰·머지", "머지", "검토 대기 보고"))
        .isEqualTo("PR 리뷰·머지(머지) → 검토 대기 보고");
  }

  @Test
  @DisplayName("결과가 없으면 「앞 → 지금」")
  void fromOnly() {
    assertThat(WorkflowHandoffNote.of("개발", null, "PR 리뷰·머지")).isEqualTo("개발 → PR 리뷰·머지");
  }

  @Test
  @DisplayName("앞 노드를 모르면 「→ 지금」")
  void noFrom() {
    assertThat(WorkflowHandoffNote.of(null, null, "개발")).isEqualTo("→ 개발");
  }

  @Test
  @DisplayName("공백뿐인 앞 노드는 빈 값으로 본다")
  void blankFrom() {
    assertThat(WorkflowHandoffNote.of("   ", "결과", "개발")).isEqualTo("→ 개발");
  }

  @Test
  @DisplayName("지금 노드 이름이 없거나 공백이면 매달린 「→ 」 대신 null(note 없음)")
  void blankTo_returnsNull() {
    assertThat(WorkflowHandoffNote.of(null, null, "")).isNull();
    assertThat(WorkflowHandoffNote.of("개발", "머지", "  ")).isNull();
    assertThat(WorkflowHandoffNote.of("개발", "머지", null)).isNull();
  }

  @Test
  @DisplayName("120자를 넘으면 앞 119자와 말줄임표로 자른다")
  void truncates() {
    String longName = "가".repeat(200);
    String note = WorkflowHandoffNote.of(longName, "결과", "개발");
    assertThat(note).hasSize(120).endsWith("…");
    assertThat(note).startsWith("가".repeat(119));
  }

  @Test
  @DisplayName("자르는 자리에 서로게이트 쌍(이모지)이 걸려도 짝 잃은 서로게이트를 남기지 않는다")
  void truncatesByCodePoint() {
    // "→ " 2자 + 116자 뒤의 이모지가 119번째 code point 에 오게 맞춘다 — 서로게이트 쌍이 잘리는 경계다.
    String name = "가".repeat(116) + "😀" + "나".repeat(50);
    String note = WorkflowHandoffNote.of(null, null, name);
    assertThat(note.codePointCount(0, note.length())).isLessThanOrEqualTo(120);
    assertThat(note).endsWith("…");
    for (int i = 0; i < note.length(); i++) {
      char c = note.charAt(i);
      if (Character.isHighSurrogate(c)) {
        assertThat(i + 1).isLessThan(note.length());
        assertThat(Character.isLowSurrogate(note.charAt(i + 1))).isTrue();
        i++;
      } else {
        assertThat(Character.isLowSurrogate(c)).isFalse();
      }
    }
    // 이모지가 119 code point 안에 온전히 들어 있으면 그대로 남는다.
    assertThat(note).contains("😀");
  }
}
