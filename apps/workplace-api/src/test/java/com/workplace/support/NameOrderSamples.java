package com.workplace.support;

import java.util.List;
import java.util.stream.Stream;

/**
 * 이름순 목록의 대표 표본(WP-3449) — 「기호 → 숫자 → 한글 가나다 → 영문」을 목록마다 같은 값으로 확인한다. 한 곳에서만 바꾸면 모든 대표 테스트가 따라온다.
 */
public final class NameOrderSamples {

  /** 넣는 차례 — 일부러 뒤섞었다. */
  public static final List<String> INPUT =
      List.of("하준", "강민서", "강민", "가온누리", "1팀", "(주)가나", "bob", "Bob", "Zed");

  /** 나와야 하는 차례. */
  public static final List<String> SORTED =
      List.of("(주)가나", "1팀", "가온누리", "강민", "강민서", "하준", "bob", "Bob", "Zed");

  /** {@link #INPUT} 에서 대소문자만 다른 「Bob」을 뺀 것 — 이름 유일이 대소문자를 무시하는 목록(라벨·태그·채널 등)용. */
  public static final List<String> INPUT_CASE_UNIQUE = without(INPUT);

  /** {@link #INPUT_CASE_UNIQUE} 가 나와야 하는 차례. */
  public static final List<String> SORTED_CASE_UNIQUE = without(SORTED);

  /** {@link #INPUT} 뒤에 똑같은 이름 둘을 더한 것 — 이름이 같은 행이 쪽 경계에 걸리는 경우용. */
  public static final List<String> INPUT_WITH_TWINS =
      Stream.concat(INPUT.stream(), Stream.of("강민", "Bob")).toList();

  /** {@link #INPUT_WITH_TWINS} 가 나와야 하는 차례. */
  public static final List<String> SORTED_WITH_TWINS =
      List.of("(주)가나", "1팀", "가온누리", "강민", "강민", "강민서", "하준", "bob", "Bob", "Bob", "Zed");

  private NameOrderSamples() {}

  private static List<String> without(List<String> names) {
    return names.stream().filter(n -> !n.equals("Bob")).toList();
  }
}
