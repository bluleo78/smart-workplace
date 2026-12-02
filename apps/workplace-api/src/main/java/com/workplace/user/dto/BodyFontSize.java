package com.workplace.user.dto;

/**
 * 본문 글자 크기 단계(WP-2269). 메일·대화·노트·이슈 본문에만 적용되는 화면 설정이며, 값 이름이 DB(user.body_font_size)·API 의 문자열이다.
 * px 환산은 웹이 한다(SMALL 13 · MEDIUM 14 · LARGE 16 · XLARGE 18).
 */
public enum BodyFontSize {
  SMALL,
  MEDIUM,
  LARGE,
  XLARGE;

  /** 설정한 적 없을 때(NULL)의 기본 단계. */
  public static final BodyFontSize DEFAULT = MEDIUM;
}
