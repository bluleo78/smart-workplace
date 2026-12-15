package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * AccountIdentifierRules.EMAIL_FORMAT(WP-2832) — 도메인 형식 경계 입력을 지킨다.
 *
 * <p>@Pattern 은 전체 일치로 판정하므로 matches() 로 같은 방식으로 확인한다.
 */
class AccountIdentifierRulesTest {
  private static final Pattern EMAIL = Pattern.compile(AccountIdentifierRules.EMAIL_FORMAT);

  /** 정확히 255자인 정상 주소는 통과하고, 256자는 맨 앞 길이 선행 검사가 거절한다. */
  @Test
  void enforcesTotalLengthLimit() {
    String exact =
        "a".repeat(64) + "@" + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(62);
    assertThat(exact).hasSize(255);
    assertThat(EMAIL.matcher(exact).matches()).isTrue();
    assertThat(EMAIL.matcher(exact + "e").matches()).isFalse();
  }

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
        "a@@x.com",
        "a@127.0.0.1",
        "x@1.2"
      })
  void rejectsInvalidDomain(String value) {
    assertThat(EMAIL.matcher(value).matches()).isFalse();
  }

  /** 로컬 파트·도메인 라벨 규칙 위반은 거부한다(WP-2837) — 연속·앞뒤 점, 원자에 없는 글자, 따옴표, 길이 상한 초과. */
  @ParameterizedTest
  @ValueSource(
      strings = {"a..b@x.com", ".a@x.com", "a.@x.com", "a,b@x.com", "a<b@x.com", "\"a\"@x.com"})
  void rejectsInvalidLocalPart(String value) {
    assertThat(EMAIL.matcher(value).matches()).isFalse();
  }

  /** 로컬 파트 65자·도메인 라벨 64자는 거부하고, 각각 64자·63자는 받는다(경계). */
  @Test
  void enforcesLengthBoundaries() {
    assertThat(EMAIL.matcher("a".repeat(65) + "@x.com").matches()).isFalse();
    assertThat(EMAIL.matcher("a@" + "b".repeat(64) + ".com").matches()).isFalse();
    assertThat(EMAIL.matcher("a".repeat(64) + "@x.com").matches()).isTrue();
    assertThat(EMAIL.matcher("a@" + "b".repeat(63) + ".com").matches()).isTrue();
  }

  /**
   * 전체 255자 안에서 점으로 나뉜 로컬 파트가 64자를 넘으면 거절한다 — 길이 선행 검사는 통과하고 로컬 파트 64자 선행 검사가 막는 경우다. 이 64자 검사가 빠지면
   * 이 테스트가 실패한다.
   */
  @Test
  void rejectsDottedLocalPartOver64WithinTotalLimit() {
    String value = "a.".repeat(40) + "a@x.com";
    assertThat(EMAIL.matcher(value).matches()).isFalse();
  }

  /** 점이 아주 많은 긴 입력도 StackOverflowError 없이 거절한다 — 길이 선행 검사가 도메인 그룹 전에 막는다. */
  @Test
  void rejectsVeryLongInputWithoutStackOverflow() {
    String value = "a@" + "a.".repeat(20000) + "a";
    assertThat(EMAIL.matcher(value).matches()).isFalse();
  }

  /**
   * 공백·제어 문자·ASCII 밖 글자가 섞인 값은 형식 식도 거절한다 — 외부 연락처는 검증기가 ASCII 규칙을 먼저 보아 ASCII 문구를 낸다(WP-2869 리뷰
   * 후속).
   */
  @ParameterizedTest
  @ValueSource(
      strings = {"a@х.com", "a@dup\u200B.com", "한글@x.com", "a b@x.com", "a\tb@x.com", "a@x.com\n"})
  void rejectsNonPrintable(String value) {
    assertThat(EMAIL.matcher(value).matches()).isFalse();
  }

  /** 정상 주소는 허용한다(빈 값은 쓰는 쪽이 먼저 통과시킨다). */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "p@x.com",
        "first.last+tag@sub.example.co.kr",
        "a@my-host.co.kr",
        "a@123.com",
        "o'brien@x.com",
        "a_b-c@x.com"
      })
  void acceptsValidAddress(String value) {
    assertThat(EMAIL.matcher(value).matches()).isTrue();
  }
}
