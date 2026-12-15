package com.workplace.global.util;

/**
 * 계정 아이디·이메일 입력 규칙(WP-780).
 *
 * <p>아이디·이메일은 영문·숫자·기호(ASCII 출력 문자 U+0021~U+007E)만 받는다. 제로폭 공백(U+200B)·점자 빈칸(U+2800) 같은 보이지 않는 글자나
 * 키릴 「к」처럼 라틴 글자와 똑같이 보이는 다른 문자 체계 글자가 끼면, 기존 구성원과 눈으로 구분되지 않는 계정이 만들어지거나 자기 이메일을 남의 것과 똑같아 보이게 바꿀
 * 수 있어서다. 국제화 이메일(한글 도메인 등)도 함께 막히지만 회사 계정 주소에는 드물어 받아들인다. 빈 값·null 은 이 규칙이 아닌 각 필드의 필수
 * 여부(@NotBlank)가 판정한다.
 */
public final class AccountIdentifierRules {

  /** ASCII 출력 문자만(빈 문자열 허용 — 필수 여부는 따로 검사). {@code @Pattern(regexp = ...)} 에 쓴다. */
  public static final String ASCII_ONLY = "^[\\x21-\\x7E]*$";

  /** {@link #ASCII_ONLY} 위반 메시지. */
  public static final String ASCII_ONLY_MESSAGE =
      "아이디·이메일은 영문·숫자·기호로만 쓸 수 있습니다(보이지 않는 글자나 다른 문자 체계의 글자는 쓸 수 없습니다)";

  /** 이메일만 받는 칸의 {@link #ASCII_ONLY} 위반 메시지 — 외부 연락처 이메일(WP-779)처럼 아이디가 없는 곳에서 쓴다. */
  public static final String EMAIL_ASCII_ONLY_MESSAGE =
      "이메일은 영문·숫자·기호로만 쓸 수 있습니다(보이지 않는 글자나 다른 문자 체계의 글자는 쓸 수 없습니다)";

  /**
   * 이메일 형식 — 로컬 파트와 도메인을 함께 판정한다(WP-2832, WP-2837). jakarta {@code @Email} 은 점 없는 도메인(`%%%@%%` 처럼)을
   * 그대로 통과시켰다. 빈 문자열은 받지 않으므로 선택 칸에 {@code @Pattern} 으로 바로 붙이지 않는다 — 빈 값·길이·ASCII 판정은 쓰는 쪽이 이 식보다
   * 먼저 한다(WP-2869 리뷰 후속).
   *
   * <p>맨 앞의 길이 선행 검사({@code (?=.{3,255}$)})는 255자 상한이다. 자바 정규식은 도메인 그룹 {@code (...\.)+} 의 반복마다
   * 재귀해서, 점이 아주 많은 긴 입력이면 StackOverflowError 가 나므로 긴 입력은 도메인 그룹까지 가지 않게 한다.
   *
   * <p>로컬 파트(WP-2837)는 1~64자이고, 점으로 이은 원자(영숫자와 {@code !#$%&'*+/=?^_`{|}~-})로만 이뤄진다. 맨 앞·맨 끝·연속 점과
   * 따옴표 로컬 파트는 받지 않는다. 도메인 라벨은 1~63자이고 마지막 라벨(최상위 도메인)은 영문으로 시작해야 해서 {@code a@127.0.0.1} 같은 맨 IP
   * 주소도 거절한다. 웹({@code apps/workplace-web/src/lib/validations/contact.ts} 의 {@code EMAIL_FORMAT})이
   * 이 식을 그대로 옮긴다 — 바꾸면 거기도 함께 고친다.
   */
  public static final String EMAIL_FORMAT =
      "^(?=.{3,255}$)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$";

  /** {@link #EMAIL_FORMAT} 위반 메시지 — 기존 {@code @Email} 문구와 같다(사용자가 보는 문구가 바뀌지 않게). */
  public static final String EMAIL_FORMAT_MESSAGE = "올바른 이메일 주소가 아닙니다";

  private AccountIdentifierRules() {}
}
