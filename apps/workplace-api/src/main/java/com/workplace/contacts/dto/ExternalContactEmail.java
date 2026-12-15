package com.workplace.contacts.dto;

import jakarta.validation.Constraint;
import jakarta.validation.Payload;
import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * 외부 연락처 이메일 규칙(WP-2869 리뷰 후속) — 길이·ASCII·형식을 이 순서로 보고 처음 어긋난 하나만 위반으로 낸다.
 *
 * <p>예전에는 {@code @Size}·ASCII {@code @Pattern}·형식 {@code @Pattern} 세 제약이 따로 붙어, 한 값이 둘 이상에 걸리면 오류
 * 처리기가 필드마다 하나만 남겨 어느 문구가 나올지 정해지지 않았다. 그걸 피하려고 공용 정규식에 「긴 값·ASCII 밖 값은 통과」 우회 가지를 넣었더니, 정규식은 코드
 * 포인트로·{@code @Size} 는 UTF-16 단위로 세어 이모지가 섞인 긴 값에서 문구가 다시 갈렸고, 공용 상수를 혼자 쓰면 긴 값을 받아 주는 함정도 남았다. 판정
 * 순서를 한 검증기에 두어 둘 다 없앤다. null·빈 문자열(값 비우기)은 통과한다.
 */
@Documented
@Constraint(validatedBy = ExternalContactEmailValidator.class)
@Target({ElementType.FIELD, ElementType.PARAMETER, ElementType.RECORD_COMPONENT})
@Retention(RetentionPolicy.RUNTIME)
public @interface ExternalContactEmail {
  /** 기본 문구 — 실제로는 검증기가 어긋난 규칙의 문구로 바꿔 낸다. */
  String message() default "올바른 이메일 주소가 아닙니다";

  Class<?>[] groups() default {};

  Class<? extends Payload>[] payload() default {};
}
