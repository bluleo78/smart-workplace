package com.workplace.home.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * PriorityInputFingerprint 단위 테스트(WP-2234) — 분류 입력이 같으면 같은 지문, AI 판단에 영향을 주는 칸(후보 내용·모델·비서)이 하나라도
 * 바뀌면 다른 지문이 나오는지 본다. 지문이 같으면 스케줄러가 AI 를 다시 부르지 않으므로, 달라야 할 때 같아지는 것이 가장 위험한 결함이다.
 */
@DisplayName("PriorityInputFingerprint")
class PriorityInputFingerprintTest {

  private static final String MODEL = "claude-sonnet";
  private static final long AGENT = 7L;

  private static PriorityCandidate issue(String id, String title, String context) {
    return issue(id, title, context, "/issues/P-" + id);
  }

  private static PriorityCandidate issue(String id, String title, String context, String link) {
    return new PriorityCandidate(1L, "ISSUE_DUE", id, title, context, link);
  }

  @Test
  @DisplayName("순서만 다른 같은 후보는 같은 지문이다 — 수집 순서가 흔들려도 다시 분류하지 않게")
  void 순서만_다른_같은_후보는_같은_지문() {
    PriorityCandidate a = issue("1", "가", "마감 지남");
    PriorityCandidate b =
        new PriorityCandidate(1L, "MENTION", "1", "나", "멘션", "/issues/P-1?chat=1");
    PriorityCandidate c = issue("2", "다", "오늘 마감");

    assertThat(PriorityInputFingerprint.of(List.of(a, b, c), MODEL, AGENT))
        .isEqualTo(PriorityInputFingerprint.of(List.of(c, a, b), MODEL, AGENT));
  }

  @Test
  @DisplayName("후보 제목이 바뀌면 다른 지문이다")
  void 제목이_바뀌면_다른_지문() {
    assertThat(PriorityInputFingerprint.of(List.of(issue("1", "가", "마감 지남")), MODEL, AGENT))
        .isNotEqualTo(
            PriorityInputFingerprint.of(List.of(issue("1", "가나", "마감 지남")), MODEL, AGENT));
  }

  @Test
  @DisplayName("context(오늘 마감 → 마감 지남)가 바뀌면 다른 지문이다")
  void context_가_바뀌면_다른_지문() {
    assertThat(PriorityInputFingerprint.of(List.of(issue("1", "가", "오늘 마감")), MODEL, AGENT))
        .isNotEqualTo(PriorityInputFingerprint.of(List.of(issue("1", "가", "마감 지남")), MODEL, AGENT));
  }

  @Test
  @DisplayName("모델이 바뀌면 다른 지문이다 — 모델을 바꾸면 다시 분류한다")
  void 모델이_바뀌면_다른_지문() {
    List<PriorityCandidate> items = List.of(issue("1", "가", "마감 지남"));
    assertThat(PriorityInputFingerprint.of(items, MODEL, AGENT))
        .isNotEqualTo(PriorityInputFingerprint.of(items, "claude-opus", AGENT));
  }

  @Test
  @DisplayName("비서가 바뀌면 다른 지문이다")
  void 비서가_바뀌면_다른_지문() {
    List<PriorityCandidate> items = List.of(issue("1", "가", "마감 지남"));
    assertThat(PriorityInputFingerprint.of(items, MODEL, AGENT))
        .isNotEqualTo(PriorityInputFingerprint.of(items, MODEL, AGENT + 1));
  }

  @Test
  @DisplayName("칸 경계가 달라도 이어붙인 문자열이 같으면 다른 지문이다 — title 「ab」+context 「c」 ≠ title 「a」+context 「bc」")
  void 칸_경계가_달라도_이어붙인_문자열이_같으면_다른_지문() {
    assertThat(PriorityInputFingerprint.of(List.of(issue("1", "ab", "c")), MODEL, AGENT))
        .isNotEqualTo(PriorityInputFingerprint.of(List.of(issue("1", "a", "bc")), MODEL, AGENT));
  }

  @Test
  @DisplayName("딥링크가 바뀌면 다른 지문이다 — 이슈가 다른 프로젝트로 옮겨지면 저장된 링크를 새로 맞추게(WP-2234 리뷰)")
  void 딥링크가_바뀌면_다른_지문() {
    assertThat(
            PriorityInputFingerprint.of(
                List.of(issue("1", "가", "마감 지남", "/issues/A-1")), MODEL, AGENT))
        .isNotEqualTo(
            PriorityInputFingerprint.of(
                List.of(issue("1", "가", "마감 지남", "/issues/B-1")), MODEL, AGENT));
  }

  @Test
  @DisplayName("지문은 64자 소문자 hex(SHA-256)다")
  void 지문은_64자_hex() {
    assertThat(PriorityInputFingerprint.of(List.of(issue("1", "가", "마감 지남")), MODEL, AGENT))
        .matches("[0-9a-f]{64}");
  }
}
