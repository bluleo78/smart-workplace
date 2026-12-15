package com.workplace.contacts.dto;

import com.workplace.global.util.AccountIdentifierRules;
import jakarta.validation.ConstraintValidator;
import jakarta.validation.ConstraintValidatorContext;
import java.util.regex.Pattern;

/**
 * {@link ExternalContactEmail} 검사기 — 길이 → ASCII → 형식 순서로 보고 처음 어긋난 규칙의 문구 하나만 낸다(WP-2869 리뷰 후속).
 *
 * <p>길이는 {@link String#length()}(UTF-16 단위)로 센다 — 웹 폼의 {@code max(255)} 와 같은 단위라 이모지가 섞인 값도 서버·웹이
 * 같은 문구를 낸다. 길이를 먼저 보므로 형식 정규식은 255자 이하만 받아, 점이 아주 많은 긴 입력에서 정규식 재귀가 깊어지지 않는다.
 */
public class ExternalContactEmailValidator
    implements ConstraintValidator<ExternalContactEmail, String> {

  /** 외부 연락처 이메일 상한 — 웹 {@code CONTACT_EMAIL_MAX} 와 같다. */
  static final int MAX_LENGTH = 255;

  /** 길이 초과 문구 — 다른 칸의 {@code @Size} 기본 문구(ValidationMessages.properties)와 같게 둔다. */
  static final String SIZE_MESSAGE = "최대 " + MAX_LENGTH + "까지 입력할 수 있습니다";

  private static final Pattern ASCII = Pattern.compile(AccountIdentifierRules.ASCII_ONLY);
  private static final Pattern FORMAT = Pattern.compile(AccountIdentifierRules.EMAIL_FORMAT);

  @Override
  public boolean isValid(String value, ConstraintValidatorContext context) {
    String message = violationMessage(value);
    if (message == null) {
      return true;
    }
    // 기본 문구 대신 어긋난 규칙의 문구 하나만 남긴다 — 문구에는 템플릿 문법({ } $)이 없어 그대로 쓴다.
    context.disableDefaultConstraintViolation();
    context.buildConstraintViolationWithTemplate(message).addConstraintViolation();
    return false;
  }

  /** 어긋난 규칙의 문구, 맞으면 null. null·빈 문자열은 맞는 것으로 본다(필수 여부는 따로 판정). */
  static String violationMessage(String value) {
    if (value == null || value.isEmpty()) {
      return null;
    }
    if (value.length() > MAX_LENGTH) {
      return SIZE_MESSAGE;
    }
    if (!ASCII.matcher(value).matches()) {
      return AccountIdentifierRules.EMAIL_ASCII_ONLY_MESSAGE;
    }
    if (!FORMAT.matcher(value).matches()) {
      return AccountIdentifierRules.EMAIL_FORMAT_MESSAGE;
    }
    return null;
  }
}
