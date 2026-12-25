package com.workplace.fileai.security;

import java.util.Arrays;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.function.IntPredicate;

/**
 * 태그 안의 「이름=값」 속성을 원문에서 찾아 낸다(WP-3584). 요지({@link ScriptDigest})가 jsoup 대신 원문을 볼 때 쓴다 — 시간이 다 된 문서를
 * 통째로 훑을 때와 jsoup 이 요소로 남기지 않은 겹친 html·body 태그를 훑을 때는 {@link #scan}, 자리를 아는 태그 하나의 버려진 속성을 되돌릴 때는
 * {@link #scanTag}.
 *
 * <p>{@link #scan} 은 {@link HtmlAttrCounter} 와 같은 규칙으로 모든 {@code <}+영문자를 태그 시작으로 보고 가능한 상태를 함께 따라가,
 * 값 속의 가짜 태그가 진짜 태그의 속성을 가리지 못한다. 갈래마다 어느 태그의 속성일 수 있는지를 들고 간다. 글자마다 상태 수만큼만 일하고 값의 끝도 다시 찾지 않아 길이에
 * 비례한다.
 */
final class HtmlAttrScanner {

  private HtmlAttrScanner() {}

  // 태그 후보 — 위험할수록 큰 비트라, 가장 높은 비트가 가장 위험한 후보다.
  /** a·area — 눌러야 이동하는 링크. */
  static final int LINK = 1;

  /** 아래 셋에 들지 않는 태그. */
  static final int OTHER = 1 << 1;

  static final int BASE = 1 << 2;
  static final int SCRIPT = 1 << 3;

  /**
   * 값이 있는 속성 하나 — 자리는 모두 원문의 것이다.
   *
   * @param tags 이 속성을 가질 수 있는 태그 후보의 합
   * @param tagStart 가장 위험한 후보의 {@code <} 자리(이름표에 쓴다). 이름에 {@code <} 가 든 태그({@code <x<a}) 와 겹치면 나중
   *     것이다
   * @param valueStart 따옴표를 뺀 값의 처음
   * @param valueEnd 따옴표를 뺀 값의 끝(닫히지 않았으면 원문의 끝)
   */
  record Attr(
      int tags,
      int tagStart,
      int nameStart,
      int nameEnd,
      int valueStart,
      int valueEnd,
      boolean quoted) {}

  /**
   * {@code tagStart} 가 참인 {@code <} 를 태그의 시작으로 보고 따라가며, 속성을 값이 시작하는 순서대로 낸다. 값 안도 다른 갈래가 계속 보므로 낸
   * 값끼리 겹칠 수 있다 — 같은 따옴표 값끼리는 겹치지 않고, 따옴표 없는 값은 수없이 겹칠 수 있다.
   */
  static void scan(String html, IntPredicate tagStart, Consumer<Attr> sink) {
    Branches now = new Branches();
    Branches next = new Branches();
    ValueEnds ends = new ValueEnds(html);
    for (int i = 0; i < html.length(); i++) {
      if (!now.any) {
        i = html.indexOf('<', i);
        if (i < 0) return;
      }
      char c = html.charAt(i);
      next.clear();
      for (int state = 0; state < HtmlAttrCounter.STATES; state++) {
        if (!now.has(state)) continue;
        int to = HtmlAttrCounter.step(state, c);
        if (to == HtmlAttrCounter.END) continue;
        int tags = now.tags[state];
        int nameStart = now.nameStart[state];
        int nameEnd = now.nameEnd[state];
        if (state == HtmlAttrCounter.NAME && to != state) {
          tags |= kindOf(html, now.tagStart[state] + 1, i);
        }
        if (to == HtmlAttrCounter.ATTR && state != to) nameStart = i;
        if (state == HtmlAttrCounter.ATTR && to != state) nameEnd = i;
        if (state == HtmlAttrCounter.VALUE && to != state) {
          boolean quoted = to != HtmlAttrCounter.UNQ;
          sink.accept(
              new Attr(
                  tags,
                  now.tagStart[state],
                  nameStart,
                  nameEnd,
                  quoted ? i + 1 : i,
                  quoted ? ends.quoted(c, i) : ends.unquoted(i),
                  quoted));
        }
        next.merge(to, tags, now.tagStart[state], nameStart, nameEnd);
      }
      if (c == '<' && tagStart.test(i)) next.merge(HtmlAttrCounter.OPEN, 0, i, 0, 0);
      Branches swap = now;
      now = next;
      next = swap;
    }
  }

  /**
   * {@code start} 의 {@code <} 가 진짜 태그의 시작이고 {@code end} 바로 앞에서 끝난다고 알 때 그 태그의 속성만 차례로 낸다(값이 없으면 빈
   * 글자). 갈래가 하나뿐이라 그 태그의 길이만큼만 일한다 — {@link #scan} 은 태그가 끝난 뒤에도 문서 끝까지 다음 시작을 찾아, 태그마다 부르면 제곱이 된다.
   *
   * @param sink 이름과 따옴표를 뺀 값(문자 참조는 풀지 않는다)
   * @return 태그가 정말 {@code end} 에서 끝났는지 — 아니면 자리를 믿을 수 없다
   */
  static boolean scanTag(String html, int start, int end, BiConsumer<String, String> sink) {
    int state = HtmlAttrCounter.OPEN;
    int nameStart = 0;
    int nameEnd = 0;
    int valueStart = 0;
    for (int i = start + 1; i < end; i++) {
      char c = html.charAt(i);
      int to = HtmlAttrCounter.step(state, c);
      if (to == state) continue;
      if (state == HtmlAttrCounter.ATTR) nameEnd = i;
      switch (state) {
        case HtmlAttrCounter.ATTR, HtmlAttrCounter.AFTER -> {
          // 이름 뒤에 값이 오지 않았다
          if (to != HtmlAttrCounter.AFTER && to != HtmlAttrCounter.VALUE)
            sink.accept(html.substring(nameStart, nameEnd), "");
        }
        case HtmlAttrCounter.VALUE -> {
          valueStart = to == HtmlAttrCounter.UNQ ? i : i + 1;
          if (to == HtmlAttrCounter.END) sink.accept(html.substring(nameStart, nameEnd), "");
        }
        case HtmlAttrCounter.DQ, HtmlAttrCounter.SQ, HtmlAttrCounter.UNQ ->
            sink.accept(html.substring(nameStart, nameEnd), html.substring(valueStart, i));
        default -> {}
      }
      if (to == HtmlAttrCounter.ATTR) nameStart = i;
      if (to == HtmlAttrCounter.END) return i == end - 1;
      state = to;
    }
    // jsoup 은 「이름=」 에서 끊긴 문서의 마지막 태그도 요소로 만든다(다른 자리에서 끊기면 버린다)
    if (state != HtmlAttrCounter.VALUE || end != html.length()) return false;
    sink.accept(html.substring(nameStart, nameEnd), "");
    return true;
  }

  /** 태그 이름의 후보 비트 — 브라우저처럼 대소문자를 가리지 않는다. */
  private static int kindOf(String html, int start, int end) {
    if (isName(html, start, end, "script")) return SCRIPT;
    if (isName(html, start, end, "base")) return BASE;
    return isName(html, start, end, "a") || isName(html, start, end, "area") ? LINK : OTHER;
  }

  private static boolean isName(String html, int start, int end, String name) {
    return end - start == name.length() && html.regionMatches(true, start, name, 0, name.length());
  }

  /** 상태마다 하나로 모은 갈래들. */
  private static final class Branches {
    final int[] tags = new int[HtmlAttrCounter.STATES];
    final int[] tagStart = new int[HtmlAttrCounter.STATES]; // 음수면 없는 갈래
    final int[] nameStart = new int[HtmlAttrCounter.STATES];
    final int[] nameEnd = new int[HtmlAttrCounter.STATES];
    boolean any;

    Branches() {
      clear();
    }

    void clear() {
      Arrays.fill(tagStart, -1);
      any = false;
    }

    boolean has(int state) {
      return tagStart[state] >= 0;
    }

    /**
     * 갈래를 더한다 — 이미 같은 상태의 갈래가 있으면 후보는 합치고 자리는 더 위험한 후보의 것(같으면 나중 것)을 남긴다. 태그 이름을 읽는 중이면 나중 {@code
     * <} 만 남는데, 아는 이름에는 {@code <} 가 없어 놓치지 않는다. 속성 이름도 나중 자리를 쓴다 — 앞에서 시작한 이름에는 따옴표가 끼어 있어 아는 속성이
     * 아니다. 버린 앞 이름({@code <x<a})이 진짜 태그일 수 있어 후보에 OTHER 를 남긴다.
     */
    void merge(int state, int newTags, int newTagStart, int newNameStart, int newNameEnd) {
      if (!has(state)) {
        tags[state] = newTags;
        tagStart[state] = newTagStart;
        nameStart[state] = newNameStart;
        nameEnd[state] = newNameEnd;
        any = true;
        return;
      }
      if (state == HtmlAttrCounter.NAME) {
        tags[state] |= newTags | OTHER;
        tagStart[state] = Math.max(tagStart[state], newTagStart);
        return;
      }
      int risk = Integer.highestOneBit(tags[state]);
      int newRisk = Integer.highestOneBit(newTags);
      if (newRisk > risk) tagStart[state] = newTagStart;
      else if (newRisk == risk) tagStart[state] = Math.max(tagStart[state], newTagStart);
      tags[state] |= newTags;
      nameStart[state] = Math.max(nameStart[state], newNameStart);
      nameEnd[state] = Math.max(nameEnd[state], newNameEnd);
    }
  }

  /** 값의 끝을 찾는다 — 묻는 자리가 앞으로만 가므로 찾아 둔 끝이 아직 뒤에 있으면 그대로 쓴다. */
  private static final class ValueEnds {
    private final String html;
    private int doubleQuote;
    private int singleQuote;
    private int unquoted;

    ValueEnds(String html) {
      this.html = html;
    }

    /** {@code open} 에서 연 따옴표 값의 끝. */
    int quoted(char quote, int open) {
      if (quote == '"') {
        if (doubleQuote <= open) doubleQuote = find(quote, open + 1);
        return doubleQuote;
      }
      if (singleQuote <= open) singleQuote = find(quote, open + 1);
      return singleQuote;
    }

    private int find(char quote, int from) {
      int at = html.indexOf(quote, from);
      return at < 0 ? html.length() : at;
    }

    /** {@code start} 에서 시작하는 따옴표 없는 값의 끝 — 다음 공백이나 {@code >}. */
    int unquoted(int start) {
      if (unquoted <= start) {
        unquoted = start;
        while (unquoted < html.length()
            && html.charAt(unquoted) != '>'
            && !HtmlEventAttrScanner.isSpace(html.charAt(unquoted))) unquoted++;
      }
      return unquoted;
    }
  }
}
