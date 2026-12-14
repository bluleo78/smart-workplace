package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * AccountIdentifierRules.EMAIL_FORMAT(WP-2832) — 도메인 형식 경계 입력을 지킨다.
 *
 * <p>@Pattern 은 전체 일치로 판정하므로 matches() 로 같은 방식으로 확인한다.
 */
class AccountIdentifierRulesTest {
  private static final Pattern EMAIL = Pattern.compile(AccountIdentifierRules.EMAIL_FORMAT);

  /** 도메인 형식이 아닌 값은 거부한다 — 점 없는 호스트, 하이픈·점 위치 오류, 밑줄, IP 리터럴, 공백, 이중 @ 등. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "%%%@%%",
        "a@%%",
        "a@localhost",
        "user@example",
        "a@-x.com",
        "a@x-.com",
        "a@x.com.",
        "a@x..com",
        "a@my_host.com",
        "a@[127.0.0.1]",
        "a b@x.com",
        "a@@x.com",
        "a@127.0.0.1",
        "x@1.2"
      })
  void rejectsInvalidDomain(String value) {
    assertThat(EMAIL.matcher(value).matches()).isFalse();
  }

  /** 점이 아주 많은 긴 입력도 StackOverflowError 없이 거절한다(길이 선행 검사). */
  @Test
  void rejectsVeryLongInputWithoutStackOverflow() {
    String value = "a@" + "a.".repeat(20000) + "a";
    assertThat(EMAIL.matcher(value).matches()).isFalse();
  }

  /** ASCII 밖 글자가 섞인 값은 통과시켜 ASCII_ONLY 혼자 판정하게 한다 — 두 규칙이 함께 실패해 문구가 갈리지 않게. */
  @ParameterizedTest
  @ValueSource(strings = {"a@х.com", "a@dup\u200B.com", "한글@x.com"})
  void leavesNonAsciiToAsciiOnlyRule(String value) {
    assertThat(EMAIL.matcher(value).matches()).isTrue();
    assertThat(value.matches(AccountIdentifierRules.ASCII_ONLY)).isFalse();
  }

  /** 정상 주소와 빈 문자열(선택 입력이라 통과해야 함)은 허용한다. */
  @ParameterizedTest
  @EmptySource
  @ValueSource(
      strings = {"p@x.com", "first.last+tag@sub.example.co.kr", "a@my-host.co.kr", "a@123.com"})
  void acceptsValidAddress(String value) {
    assertThat(EMAIL.matcher(value).matches()).isTrue();
  }
}
