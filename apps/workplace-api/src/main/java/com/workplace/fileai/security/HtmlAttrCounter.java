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

  // 상태와 옮기는 규칙(step)은 HtmlAttrScanner 도 함께 쓴다.
  static final int OPEN = 0; // `<` 바로 뒤
  static final int NAME = 1; // 태그 이름
  static final int BEFORE = 2; // 속성 이름 앞
  static final int ATTR = 3; // 속성 이름
  static final int AFTER = 4; // 속성 이름 뒤 공백
  static final int VALUE = 5; // 값 앞
  static final int DQ = 6; // 큰따옴표 값
  static final int SQ = 7; // 작은따옴표 값
  static final int UNQ = 8; // 따옴표 없는 값
  static final int STATES = 9;

  /** 태그 끝 — 이 갈래는 사라진다. */
  static final int END = -1;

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

  /** {@code start} 의 {@code <} 가 진짜 태그의 시작이고 {@code end} 에서 끝난다고 알 때 그 태그만 센다 — 그 태그의 길이만큼만 일한다. */
  static boolean reachesLimit(String html, int start, int end) {
    int count = 0;
    int state = OPEN;
    for (int i = start + 1; i < end && state != END; i++) {
      int to = step(state, html.charAt(i));
      if (to == ATTR && state != ATTR && ++count >= JSOUP_MAX) return true;
      state = to;
    }
    return false;
  }

  /** {@code <name …/>} 처럼 스스로 닫는 태그로 읽힐 수 있는 곳이 있는지 — 글자·값 안의 가짜 태그도 본다. */
  static boolean maySelfClose(String html, String name) {
    return anyStep(
        html,
        i -> html.regionMatches(true, i + 1, name, 0, name.length()),
        // 따옴표 없는 값 끝의 / 는 값의 일부라 상태가 BEFORE 가 아니다
        (i, state, to) -> state == BEFORE && to == END && html.charAt(i - 1) == '/');
  }

  /**
   * jsoup 이 브라우저와 다른 이름으로 읽는 속성 이름이 있을 수 있는지 — {@code \u0001src} 를 src 로 읽고 뒤의 진짜 src 를 버린다. 글자·값
   * 안의 가짜 태그도 본다.
   *
   * @param tagStart 태그의 시작으로 볼 {@code <} 자리
   */
  static boolean mayAlterName(String html, IntPredicate tagStart) {
    // 정상 문서에는 그런 글자가 없다 — 태그를 따라가지 않고 끝낸다
    return html.chars().anyMatch(c -> c == KELVIN || isTrimmed((char) c))
        && anyStep(html, tagStart, (i, state, to) -> altersName(html, i, state, to));
  }

  /** {@code start} 의 {@code <} 가 진짜 태그의 시작이고 {@code end} 에서 끝난다고 알 때 그 태그의 이름만 본다. */
  static boolean altersName(String html, int start, int end) {
    int state = OPEN;
    for (int i = start + 1; i < end && state != END; i++) {
      int to = step(state, html.charAt(i));
      if (altersName(html, i, state, to)) return true;
      state = to;
    }
    return false;
  }

  /** {@code i} 의 글자에서 떼일 글자로 이름이 시작하거나, 떼일 글자로 끝난 이름이 끝났는지. 켈빈 기호는 이름의 어디에 있든 k 로 바뀐다. */
  private static boolean altersName(String html, int i, int state, int to) {
    if (to == ATTR && html.charAt(i) == KELVIN) return true;
    if (state == ATTR) return to != ATTR && isTrimmed(html.charAt(i - 1));
    return to == ATTR && isTrimmed(html.charAt(i));
  }

  /** 켈빈 기호(U+212A) — jsoup 은 유니코드 규칙으로 소문자 k 로 바꾸고, 브라우저는 영문자만 바꿔 다른 이름으로 둔다. */
  private static final char KELVIN = '\u212A';

  /** jsoup(1.23.2)이 이름 앞뒤에서 떼는 글자({@code String.trim}) — 공백은 이름에 들지 못하고, 널 문자는 먼저 U+FFFD 로 바뀐다. */
  private static boolean isTrimmed(char c) {
    return c < ' ' && c != 0 && !HtmlEventAttrScanner.isSpace(c);
  }

  /** 갈래 하나가 {@code i} 의 글자를 지나 {@code state} 에서 {@code to} 로 옮길 때 찾던 것인지. */
  private interface StepTest {
    boolean test(int i, int state, int to);
  }

  /** 찾던 걸음이 하나라도 있는지. */
  private static boolean anyStep(String html, IntPredicate tagStart, StepTest found) {
    return follow(html, 0, html.length(), tagStart, found) == FOUND;
  }

  /** {@code from} 부터 {@code to} 앞까지에서 시작한 태그 가운데 {@code to} 에서도 끝나지 않은 것이 있는지. */
  static boolean staysOpen(String html, int from, int to, IntPredicate tagStart) {
    return follow(html, from, to, tagStart, (i, state, moved) -> false) != 0;
  }

  /** 찾던 걸음을 만났다는 {@link #follow} 의 답 — 상태 비트와 겹치지 않는 값. */
  private static final int FOUND = -1;

  /**
   * 상태를 비트로 모아 한 번에 따라가 길이에 비례한다.
   *
   * @return 찾던 걸음을 만나면 {@link #FOUND}, 아니면 {@code to} 에 남은 상태들(상태마다 비트 하나)
   */
  private static int follow(String html, int from, int to, IntPredicate tagStart, StepTest found) {
    int states = 0;
    for (int i = from; i < to; i++) {
      if (states == 0) {
        i = html.indexOf('<', i);
        if (i < 0 || i >= to) return 0;
      }
      char c = html.charAt(i);
      int next = 0;
      for (int state = 0; state < STATES; state++) {
        if ((states & 1 << state) == 0) continue;
        int moved = step(state, c);
        if (found.test(i, state, moved)) return FOUND;
        if (moved != END) next |= 1 << moved;
      }
      if (c == '<' && tagStart.test(i)) next |= 1 << OPEN;
      states = next;
    }
    return states;
  }

  /** 상태 하나를 글자 하나만큼 옮긴다 — {@code HtmlEventAttrScanner.step} 과 같은 규칙이라 고칠 때 함께 고친다. */
  static int step(int state, char c) {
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
