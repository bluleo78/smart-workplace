package com.workplace.devlink.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Set;
import org.junit.jupiter.api.Test;

/** 이슈 키 인식 순수 함수 테스트 — 브랜치명·커밋 메시지에서 이슈 번호를 정확히 뽑는지 확인한다. */
class IssueKeyMatcherTest {

  @Test
  void 대소문자를_무시하고_번호를_오름차순으로_모은다() {
    assertThat(IssueKeyMatcher.numbersIn("WP", "feat/wp-12", "WP-12_fix 와 WP-7"))
        .containsExactly(7, 12);
  }

  @Test
  void 앞뒤가_영숫자이면_키로_보지_않는다() {
    assertThat(IssueKeyMatcher.numbersIn("WP", "XWP-12", "WP-123abc", "(WP-5)"))
        .isEqualTo(Set.of(5));
  }

  @Test
  void null_과_빈_텍스트는_무시한다() {
    assertThat(IssueKeyMatcher.numbersIn("WP", null, "")).isEmpty();
  }

  @Test
  void 프로젝트_키의_정규식_특수문자는_리터럴로_취급한다() {
    assertThat(IssueKeyMatcher.numbersIn("A.B", "AxB-1")).isEmpty();
    assertThat(IssueKeyMatcher.numbersIn("A.B", "A.B-1")).containsExactly(1);
  }
}
