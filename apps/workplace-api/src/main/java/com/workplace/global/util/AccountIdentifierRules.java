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
   * 그대로 통과시켰다. 빈 문자열(값 비우기)은 허용한다.
   *
   * <p>맨 앞의 길이 선행 검사({@code (?=.{3,255}$)})는 필드의 {@code @Size(max = 255)} 와 같은 상한이다. 자바 정규식은 도메인 그룹
   * {@code (...\.)+} 의 반복마다 재귀해서, 점이 아주 많은 긴 입력이면 StackOverflowError 가 나 400 대신 500 이 된다. Bean
   * Validation 은 {@code @Size} 가 실패해도 이 검사를 멈추지 않으므로, 긴 입력은 도메인 그룹까지 가지 않게 한다.
   *
   * <p>256자 이상은 맨 앞 가지({@code ^[\s\S]{256,}$})가 곧바로 통과시키고 {@code @Size(max = 255)} 혼자 판정한다(WP-2869)
   * — 길이·형식이 함께 실패해 문구가 갈리지 않게. 그래서 이 식은 {@code @Size(max = 255)} 와 함께 써야 한다(혼자 쓰면 긴 값을 받아 준다). 알려진
   * 한계: 정규식은 코드 포인트로, {@code @Size} 는 UTF-16 단위로 세므로 이모지 같은 보조 평면 글자가 섞인 아주 긴 값(코드 포인트 255
   * 이하·UTF-16 256 이상)은 길이·ASCII 두 문구 중 하나가 나온다 — 어느 쪽이든 맞는 안내라 두었다.
   *
   * <p>인쇄되지 않는 글자(ASCII 밖·공백·제어 문자, U+0000~U+0020·U+007F 및 U+0080 이상)가 섞인 값은 이 규칙이 통과시키고 {@link
   * #ASCII_ONLY} 혼자 판정한다(WP-2865) — 두 규칙이 함께 실패하면 오류 처리기가 필드마다 하나만 남겨 어느 문구가 나올지 정해지지 않아서다(보이지 않는
   * 글자를 알려 주는 WP-779 문구가 지워지지 않게). 마지막 라벨(최상위 도메인)은 영문으로 시작해야 해서 {@code a@127.0.0.1} 같은 맨 IP 주소도
   * 거절한다.
   *
   * <p>로컬 파트(WP-2837)는 1~64자이고, 점으로 이은 원자(영숫자와 {@code !#$%&'*+/=?^_`{|}~-})로만 이뤄진다. 맨 앞·맨 끝·연속 점과
   * 따옴표 로컬 파트는 받지 않는다. 도메인 라벨은 1~63자다. 외부 연락처 DTO 에서 jakarta {@code @Email} 을 뺀 까닭: 서버에 두
   * 규칙({@code @Email} 과 이 식)이 남으면 웹 폼이 둘을 흉내 낼 수 없어 서버가 거절하는 주소를 폼이 통과시키고 저장 때 400 토스트가 떴다. 이 식 하나를
   * 웹({@code apps/workplace-web/src/lib/validations/contact.ts} 의 {@code EMAIL_FORMAT})이 그대로 옮긴다(웹은
   * 빈 값·긴 값·인쇄되지 않는 글자 우회를 {@code isValidContactEmail} 에서 따로 한다) — 바꾸면 거기도 함께 고친다.
   */
  public static final String EMAIL_FORMAT =
      "^$|^[\\s\\S]{256,}$|^(?=[\\s\\S]*[^\\x21-\\x7E])[\\s\\S]*$|^(?=.{3,255}$)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$";

  /**
   * 외부 연락처 이메일 전용 ASCII 규칙(WP-2869) — {@link #ASCII_ONLY} 와 같되 256자 이상은 통과시켜 {@code @Size(max =
   * 255)} 혼자 판정하게 한다. 공용 {@link #ASCII_ONLY} 는 아이디·가입 등 다른 곳도 쓰므로 바꾸지 않고 따로 둔다. {@link
   * #EMAIL_FORMAT} 도 256자 이상을 통과시켜, 길이를 넘는 값은 세 규칙 중 길이 규칙만 실패한다(오류 처리기가 필드마다 한 문구만 남겨 문구가 갈리던 것을
   * 막는다).
   */
  public static final String EMAIL_ASCII_ONLY = "^[\\x21-\\x7E]{0,255}$|^[\\s\\S]{256,}$";

  /** {@link #EMAIL_FORMAT} 위반 메시지 — 기존 {@code @Email} 문구와 같다(사용자가 보는 문구가 바뀌지 않게). */
  public static final String EMAIL_FORMAT_MESSAGE = "올바른 이메일 주소가 아닙니다";

  private AccountIdentifierRules() {}
}
