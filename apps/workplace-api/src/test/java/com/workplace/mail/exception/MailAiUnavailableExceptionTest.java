package com.workplace.mail.exception;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class MailAiUnavailableExceptionTest {

  /** 계정 AI 꺼짐 안내가 합니다체 문구와 AI_DISABLED 코드로 고정된다(WP-2958). */
  @Test
  void aiDisabled_는_합니다체_문구와_AI_DISABLED_코드() {
    MailAiUnavailableException e = MailAiUnavailableException.aiDisabled();

    assertThat(e.getMessage()).isEqualTo("이 계정은 AI 비서가 꺼져 있습니다. 계정 설정에서 켜주세요.");
    assertThat(e.code()).isEqualTo(MailAiUnavailableException.AI_DISABLED);
  }
}
