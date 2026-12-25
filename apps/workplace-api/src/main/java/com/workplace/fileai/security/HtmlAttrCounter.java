package com.workplace.fileai.security;

import java.util.Arrays;
import java.util.function.IntPredicate;

/**
 * 태그 하나에 적힌 속성 수를 원문에서 센다(WP-3510). jsoup 은 태그마다 {@value #JSOUP_MAX}개까지만 읽고 나머지를 말없이 버리는데, 같은 이름은 센
 * 뒤에 합쳐서 읽은 결과로는 버렸는지 알 수 없다. {@link HtmlEventAttrScanner} 처럼 모든 {@code <}+영문자를 태그 시작으로 보고 가능한 상태를
 * 함께 따라가며, 상태마다 가장 많이 센 수만 들고 가 걸리는 시간이 길이에 비례한다.
 */
final class HtmlAttrCounter {

  private HtmlAttrCounter() {}

  /** jsoup(1.23.2)이 태그 하나에서 읽는 속성 수({@code Token.Tag.MaxAttributes}). */
  static final int JSOUP_MAX = 512;

  private static final int OPEN = 0; // `<` 바로 뒤
  private static final int NAME = 1; // 태그 이름
  private static final int BEFORE = 2; // 속성 이름 앞
  private static final int ATTR = 3; // 속성 이름
  private static final int AFTER = 4; // 속성 이름 뒤 공백
  private static final int VALUE = 5; // 값 앞
  private static final int DQ = 6; // 큰따옴표 값
  private static final int SQ = 7; // 작은따옴표 값
  private static final int UNQ = 8; // 따옴표 없는 값
  private static final int STATES = 9;

  /** 태그 끝 — 이 갈래는 사라진다. */
  private static final int END = -1;

  /** 속성이 {@value #JSOUP_MAX}개 이상인 태그로 읽힐 수 있는 곳이 있는지 — 글자·스크립트 안의 가짜 태그도 센다. */
  static boolean mayReachLimit(String html) {
    return reachesLimit(html, i -> true);
  }

  /**
   * {@code tagStart} 가 태그의 시작이라고 한 {@code <} 들만 센다. 자리마다 따로 훑지 않고 한 번에 따라가, 긴 값 안에 시작 자리가 많아도 느려지지
   * 않는다.
   */
  static boolean reachesLimit(String html, IntPredicate tagStart) {
    int[] counts = new int[STATES]; // 상태마다 센 수 + 1, 0 이면 없는 갈래
    int[] next = new int[STATES];
    boolean any = false;
    for (int i = 0; i < html.length(); i++) {
      if (!any) {
        i = html.indexOf('<', i);
        if (i < 0) return false;
      }
      char c = html.charAt(i);
      Arrays.fill(next, 0);
      any = false;
      for (int state = 0; state < STATES; state++) {
        if (counts[state] == 0) continue;
        int to = step(state, c);
        if (to == END) continue;
        boolean starts = to == ATTR && state != ATTR;
        int count = counts[state] + (starts ? 1 : 0);
        if (count > JSOUP_MAX) return true; // 1 을 더해 두어 속성이 JSOUP_MAX 개면 참
        next[to] = Math.max(next[to], count);
        any = true;
      }
      if (c == '<' && tagStart.test(i)) {
        next[OPEN] = 1;
        any = true;
      }
      int[] swap = counts;
      counts = next;
      next = swap;
    }
    return false;
  }

  /** 상태 하나를 글자 하나만큼 옮긴다 — {@code HtmlEventAttrScanner.step} 과 같은 규칙이라 고칠 때 함께 고친다. */
  private static int step(int state, char c) {
    if (state == OPEN) return HtmlEventAttrScanner.isLetter(c) ? NAME : END;
    // 따옴표 값은 닫는 따옴표만 본다.
    if (state == DQ) return c == '"' ? BEFORE : DQ;
    if (state == SQ) return c == '\'' ? BEFORE : SQ;
    if (c == '>') return END;
    boolean space = HtmlEventAttrScanner.isSpace(c);
    if (state == UNQ) return space ? BEFORE : UNQ;
    if (state == VALUE) {
      if (space) return VALUE;
      if (c == '"') return DQ;
      return c == '\'' ? SQ : UNQ;
    }
    if (c == '/') return BEFORE;
    if (state == NAME) return space ? BEFORE : NAME;
    if (state == BEFORE) return space ? BEFORE : ATTR;
    if (space) return AFTER;
    return c == '=' ? VALUE : ATTR;
  }
}
