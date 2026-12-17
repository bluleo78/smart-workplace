package com.workplace.issue.exception;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class IssueAiAssistantUnavailableExceptionTest {

  /** 이슈 요약용 AI 비서 미설정 안내가 합니다체 문구로 고정된다(WP-2958). */
  @Test
  void 문구는_합니다체() {
    assertThat(new IssueAiAssistantUnavailableException().getMessage())
        .isEqualTo("AI 비서가 설정되지 않아 요약을 생성할 수 없습니다. 관리자에게 문의해주세요.");
  }
}
