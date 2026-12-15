package com.workplace.contacts.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.util.AccountIdentifierRules;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * 외부 연락처 이메일 규칙(WP-2869 리뷰 후속) — 생성·수정 DTO 를 Validator 로 직접 검증해 email 위반이 정확히 하나이고 그 문구가 판정 순서(길이 →
 * ASCII → 형식)대로인지 본다. 같은 값을 여러 번 보내는 대신 위반 수를 세므로, 규칙 둘이 다시 함께 실패하면 바로 잡힌다.
 */
class ExternalContactEmailTest {

  private static final Validator VALIDATOR =
      Validation.buildDefaultValidatorFactory().getValidator();

  /**
   * 다른 칸의 @Size(max = 255) 가 내는 실제 문구 — 검증기의 길이 문구가 ValidationMessages.properties 와 어긋나면 아래 단언이
   * 깨진다.
   */
  private record Sized(@Size(max = 255) String value) {}

  private static final String SIZE =
      VALIDATOR.validate(new Sized("a".repeat(256))).iterator().next().getMessage();

  /** 생성·수정 요청 둘 다에서 email 위반 문구 목록을 모은다. */
  private static List<List<String>> emailMessages(String email) {
    ExternalContactRequest create =
        new ExternalContactRequest("박외부", email, null, null, null, null, "PERSONAL");
    UpdateExternalContactRequest update =
        new UpdateExternalContactRequest(null, email, null, null, null, null, null);
    return List.of(messages(VALIDATOR.validate(create)), messages(VALIDATOR.validate(update)));
  }

  private static <T> List<String> messages(Set<ConstraintViolation<T>> violations) {
    return violations.stream()
        .filter(v -> v.getPropertyPath().toString().equals("email"))
        .map(ConstraintViolation::getMessage)
        .toList();
  }

  private static void assertOnly(String email, String message) {
    assertThat(emailMessages(email)).as(email).containsOnly(List.of(message));
  }

  /** 255자(UTF-16)를 넘으면 공백·키릴 글자·이모지가 섞여도 길이 문구 하나다 — 이모지는 코드 포인트로 255 이하여도 UTF-16 으로 넘는다. */
  @Test
  void overlongGetsOnlySizeMessage() {
    assertThat(SIZE).isEqualTo(ExternalContactEmailValidator.SIZE_MESSAGE);
    String emoji = "\uD83D\uDE00";
    for (String email :
        List.of(
            "a".repeat(250) + "@x.com",
            "a b" + "a".repeat(247) + "@x.com",
            "\u0445" + "a".repeat(249) + "@x.com",
            emoji.repeat(125) + "@x.com",
            "a@" + "a.".repeat(20000) + "a")) {
      assertThat(email.length()).isGreaterThan(255);
      assertOnly(email, SIZE);
    }
    assertThat((emoji.repeat(125) + "@x.com").codePointCount(0, 256)).isLessThanOrEqualTo(255);
  }

  /** 255자 이하의 공백·제어 문자·ASCII 밖 글자는 ASCII 문구 하나다(형식 문구가 섞이지 않는다). */
  @ParameterizedTest
  @ValueSource(
      strings = {"a b@x.com", "a\tb@x.com", "a\u007Fb@x.com", "a@\u0445.com", "\uD83D\uDE00@x.com"})
  void nonPrintableGetsOnlyAsciiMessage(String email) {
    assertOnly(email, AccountIdentifierRules.EMAIL_ASCII_ONLY_MESSAGE);
  }

  /** 보이는 ASCII 만으로 된 틀린 주소는 형식 문구 하나다. */
  @ParameterizedTest
  @ValueSource(strings = {"a..b@x.com", "%%%@%%", "a@localhost"})
  void malformedGetsOnlyFormatMessage(String email) {
    assertOnly(email, AccountIdentifierRules.EMAIL_FORMAT_MESSAGE);
  }

  /** 정상 주소·빈 값(값 비우기)·null(수정에서 생략)은 위반이 없다. 정확히 255자인 정상 주소도 받는다. */
  @Test
  void validEmptyAndNullPass() {
    String exact =
        "a".repeat(64) + "@" + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(62);
    for (String email :
        new String[] {"p@x.com", "first.last+tag@sub.example.co.kr", "", null, exact}) {
      assertThat(emailMessages(email)).as(String.valueOf(email)).containsOnly(List.of());
    }
  }
}
