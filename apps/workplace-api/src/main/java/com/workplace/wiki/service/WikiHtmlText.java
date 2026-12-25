package com.workplace.wiki.service;

import com.workplace.global.util.BoundedHtml;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Node;
import org.jsoup.nodes.TextNode;
import org.jsoup.parser.Parser;
import org.jsoup.select.NodeTraversor;
import org.jsoup.select.NodeVisitor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * HTML 문서 원본 → 사람이 읽는 본문 글자(WP-1307). HTML 문서 페이지의 {@code wiki_page.body} 로 저장해 검색 색인·AI 요약·링크
 * 미리보기·MCP 읽기가 태그·스크립트 대신 글자를 보게 한다.
 *
 * <ul>
 *   <li>{@code <script>}·{@code <style>}·{@code <template>}·{@code <noscript>}·{@code <svg>} 안 글자는
 *       화면 글자가 아니라 뺀다.
 *   <li>블록 요소(문단·제목·목록·표 행 등)와 {@code <br>} 는 줄을 바꾼다 — AI 요약이 문단 경계를 쓰게.
 *   <li>{@code <title>} 은 본문 앞 줄로 둔다(문서 제목으로 찾을 수 있게).
 * </ul>
 *
 * 줄 안 공백은 하나로, 빈 줄은 접는다.
 *
 * <p>jsoup 이 마감 안에 못 읽는 문서는 태그만 걷어 내는 한 번 훑기({@link #extractLightly})로 글자를 뽑는다 — 저장이 몇 분씩 멈추지 않으면서
 * 검색은 된다(WP-3585).
 */
public final class WikiHtmlText {

  private static final Logger log = LoggerFactory.getLogger(WikiHtmlText.class);

  /** 글자를 뽑지 않는 요소 — 스크립트·스타일·템플릿 등 화면 글자가 아닌 것. */
  private static final Set<String> SKIP =
      Set.of("script", "style", "template", "noscript", "svg", "head", "iframe", "object");

  /** 앞뒤로 줄을 바꾸는 블록 요소. */
  private static final Set<String> BLOCKS =
      Set.of(
          "p",
          "div",
          "section",
          "article",
          "header",
          "footer",
          "main",
          "aside",
          "nav",
          "h1",
          "h2",
          "h3",
          "h4",
          "h5",
          "h6",
          "li",
          "ul",
          "ol",
          "dl",
          "dt",
          "dd",
          "tr",
          "table",
          "blockquote",
          "pre",
          "figure",
          "figcaption",
          "hr",
          "details",
          "summary",
          "form",
          "fieldset",
          "address",
          "caption",
          "thead",
          "tbody",
          "tfoot");

  /** 줄 안 공백(줄바꿈 없는 공백·NBSP 포함) — 줄마다 하나로 접는다. 저장마다 수만 줄을 돌므로 한 번만 컴파일한다. */
  private static final Pattern SPACES = Pattern.compile("[\\s\\u00A0]+");

  /** 글자로 읽을 수 없는 내용을 품은 요소. */
  private static final Set<String> UNREADABLE =
      Set.of("canvas", "svg", "script", "iframe", "object", "video", "embed");

  private static final String UNREADABLE_SELECTOR = String.join(", ", UNREADABLE);

  /** 읽지 못하는 내용이 있음을 알리는 표시 줄. */
  private static final String UNREADABLE_MARK = "[스크립트로 그리는 내용 — 읽지 못함]";

  /** 공백 접기에서 살아남도록 목록 들여쓰기에 임시로 쓰는 문자(접은 뒤 공백으로 바꾼다). */
  private static final char INDENT = '\u0001';

  private WikiHtmlText() {}

  /** 뽑은 글자 → 한 줄 검색 평문(공백 하나로 접음). 이미 평문이라 마크다운 정리는 하지 않는다. */
  public static String oneLine(String text) {
    return text == null ? "" : SPACES.matcher(text).replaceAll(" ").strip();
  }

  /** 원본 HTML → 줄 구조를 남긴 본문 글자. null·빈 원본은 빈 문자열. */
  public static String extract(String html) {
    return extract(html, BoundedHtml.deadline());
  }

  /** {@link #extract(String)} — 마감 시각을 정해서. 여러 벌을 읽는 곳이 시간을 함께 쓴다. */
  static String extract(String html, long deadline) {
    return collect(html, false, deadline);
  }

  /**
   * 원본 HTML → 제목(#)·목록(-)·이미지 표시 줄을 남긴 본문 글자(WP-2632). 노트 html-embed 블록처럼 AI 요약·검색이 구조를 봐야 하는 곳에
   * 쓴다. 캔버스·스크립트 등으로 그려 글자로 읽을 수 없는 내용이 있으면 끝에 표시 한 줄을 붙인다. {@link #extract} 와 달리 목록 들여쓰기를 지우지 않는다.
   */
  public static String extractStructured(String html) {
    return extractStructured(html, BoundedHtml.deadline());
  }

  /** {@link #extractStructured(String)} — 마감 시각을 정해서. */
  static String extractStructured(String html, long deadline) {
    return collect(html, true, deadline);
  }

  /** 두 추출의 공통 흐름 — 파싱·제목 줄·본문 순회·정규화. {@code structured} 면 표시를 달고 읽지 못함 표시를 붙인다. */
  private static String collect(String html, boolean structured, long deadline) {
    if (html == null || html.isBlank()) {
      return "";
    }
    // 앞 블록이 시간을 다 쓴 뒤의 블록들 — 읽어 볼 것도 없고, 블록마다 같은 경고를 남기지 않는다.
    if (BoundedHtml.isPast(deadline)) {
      return extractLightly(html, structured);
    }
    Document doc;
    try {
      doc = BoundedHtml.parse(html, deadline);
    } catch (RuntimeException e) {
      // 시간을 넘겼거나 jsoup 이 읽다가 오류를 낸 문서. 문서 내용이 새지 않게 예외 종류와 길이만 남긴다(메시지에 내용이 섞일 수 있다).
      log.warn(
          "[wiki-html] HTML 읽기 실패 — 태그만 걷어 낸다: {}, 길이 {}",
          e.getClass().getSimpleName(),
          html.length());
      return extractLightly(html, structured);
    }
    StringBuilder out = new StringBuilder();
    String title = doc.title();
    if (!title.isBlank()) {
      out.append(title).append('\n');
    }
    NodeTraversor.traverse(new Collector(out, structured), doc.body());
    // 글자로 못 읽는 요소(그림·스크립트·외부 삽입물)가 하나라도 있으면 한 번만 표시한다.
    // body 만 보면 head 의 스크립트가 빈 div 에 그리는 문서를 놓치므로 문서 전체(head 포함)에서 찾는다.
    if (structured && !doc.select(UNREADABLE_SELECTOR).isEmpty()) {
      out.append('\n').append(UNREADABLE_MARK);
    }
    return normalize(out.toString());
  }

  /**
   * 트리를 만들지 않고 원문을 앞으로만 한 번 훑어 태그를 걷어 낸다(WP-3585) — 걸리는 시간이 길이에 비례한다. 주석·선언·속성 값과 {@link #SKIP} 요소
   * 안 글자는 뺀다. 제목·목록 표시는 달지 않는다.
   */
  private static String extractLightly(String html, boolean structured) {
    StringBuilder out = new StringBuilder();
    boolean unreadable = false;
    int textFrom = 0;
    int lt = html.indexOf('<');
    while (lt >= 0) {
      boolean closing = html.startsWith("</", lt);
      int nameFrom = lt + (closing ? 2 : 1);
      int end;
      if (nameFrom < html.length() && isAsciiLetter(html.charAt(nameFrom))) {
        int nameTo = nameFrom;
        while (nameTo < html.length() && !endsTagName(html.charAt(nameTo))) nameTo++;
        String tag = html.substring(nameFrom, nameTo).toLowerCase(Locale.ROOT);
        end = tagEnd(html, nameTo);
        appendText(out, html, textFrom, lt);
        unreadable |= UNREADABLE.contains(tag);
        if (BLOCKS.contains(tag) || "br".equals(tag) || "title".equals(tag)) {
          out.append('\n');
        } else if (closing && ("td".equals(tag) || "th".equals(tag))) {
          out.append(' ');
        } else if (!closing && SKIP.contains(tag) && !"head".equals(tag)) {
          // <svg/> 는 안이 없는 요소라 닫는 태그를 찾지 않는다. head 는 제목을 읽어야 해 건너뛰지 않는다.
          if (!("svg".equals(tag) && html.startsWith("/>", end - 2))) {
            end = skipElement(html, end, tag);
          }
        }
      } else if (html.startsWith("<!--", lt)) {
        appendText(out, html, textFrom, lt);
        end = commentEnd(html, lt);
      } else if (closing || html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
        appendText(out, html, textFrom, lt);
        end = after(html, ">", lt + 2);
      } else {
        // 비교식처럼 태그가 아닌 '<' 는 글자다.
        lt = html.indexOf('<', lt + 1);
        continue;
      }
      textFrom = end;
      lt = html.indexOf('<', end);
    }
    appendText(out, html, textFrom, html.length());
    if (structured && unreadable) {
      out.append('\n').append(UNREADABLE_MARK);
    }
    return normalize(out.toString());
  }

  /** 태그 사이 글자를 문자 참조를 풀어 붙인다. */
  private static void appendText(StringBuilder out, String html, int from, int to) {
    if (from < to) {
      out.append(Parser.unescapeEntities(html.substring(from, to), false));
    }
  }

  /** {@code from} 뒤에서 처음 나오는 {@code mark} 의 다음 자리 — 없으면 문서 끝. */
  private static int after(String html, String mark, int from) {
    int at = html.indexOf(mark, from);
    return at < 0 ? html.length() : at + mark.length();
  }

  /**
   * {@code lt} 에서 시작한 주석의 끝 다음 자리 — 브라우저처럼 느낌표가 낀 닫는 표시도 끝으로 보고(먼저 나온 쪽), 없으면 문서 끝. 두 표시를 따로 찾으면
   * 주석마다 문서 끝까지 훑을 수 있어 이어진 줄표만 따라가며 한 번에 본다.
   */
  private static int commentEnd(String html, int lt) {
    // 여는 "--" 도 "<!-->" 처럼 바로 닫는 표시가 될 수 있어 거기서부터 본다. "--!>" 는 여는 표시 뒤에서만 끝이다.
    for (int at = html.indexOf("--", lt + 2); at >= 0; at = html.indexOf("--", at + 1)) {
      if (html.startsWith(">", at + 2)) {
        return at + 3;
      }
      if (at >= lt + 4 && html.startsWith("!>", at + 2)) {
        return at + 4;
      }
    }
    return html.length();
  }

  /** 태그 이름 뒤부터 태그를 닫는 '>' 의 다음 자리 — 따옴표로 감싼 속성 값 안의 '>' 는 지나친다. 없으면 문서 끝. */
  private static int tagEnd(String html, int from) {
    int i = from;
    while (i < html.length()) {
      char c = html.charAt(i++);
      if (c == '>') {
        return i;
      }
      if (c != '=') {
        continue;
      }
      while (i < html.length() && Character.isWhitespace(html.charAt(i))) i++;
      if (i >= html.length()) {
        break;
      }
      char quote = html.charAt(i);
      if (quote == '"' || quote == '\'') {
        i = after(html, String.valueOf(quote), i + 1);
      } else {
        // 따옴표 없는 값 안의 '=' 뒤 따옴표는 값의 글자다.
        while (i < html.length()
            && html.charAt(i) != '>'
            && !Character.isWhitespace(html.charAt(i))) i++;
      }
    }
    return html.length();
  }

  /** {@code from} 뒤에서 {@code tag} 를 닫는 태그의 다음 자리(대소문자 무시) — 없으면 문서 끝. */
  private static int skipElement(String html, int from, String tag) {
    for (int at = html.indexOf("</", from); at >= 0; at = html.indexOf("</", at + 2)) {
      int nameTo = at + 2 + tag.length();
      if (html.regionMatches(true, at + 2, tag, 0, tag.length())
          && (nameTo >= html.length() || endsTagName(html.charAt(nameTo)))) {
        return tagEnd(html, nameTo);
      }
    }
    return html.length();
  }

  /** 태그 이름은 영문자로만 시작한다 — 「a < 가」처럼 다른 글자가 오면 태그가 아니라 글자다. */
  private static boolean isAsciiLetter(char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
  }

  /** 태그 이름을 끝내는 글자. */
  private static boolean endsTagName(char c) {
    return c == '>' || c == '/' || Character.isWhitespace(c);
  }

  /** 줄 안 공백은 하나로, 줄 앞뒤 공백·빈 줄은 접는다. 목록 들여쓰기 표지(INDENT)는 공백으로 바꿔 남긴다. */
  private static String normalize(String s) {
    StringBuilder out = new StringBuilder(s.length());
    for (String line : s.split("\n")) {
      String folded = SPACES.matcher(line).replaceAll(" ").strip();
      if (!folded.isEmpty()) {
        out.append(folded.replace(INDENT, ' ')).append('\n');
      }
    }
    return out.toString().strip();
  }

  /** 본문을 깊이 우선으로 돌며 글자를 모은다 — 건너뛸 요소의 하위는 모으지 않는다. */
  private static final class Collector implements NodeVisitor {
    private final StringBuilder out;
    // 건너뛸 요소 안에 들어간 깊이 — 0 일 때만 글자를 모은다.
    private int skipping;
    // 구조 보존 모드 여부 — 제목·목록·이미지 표시를 덧붙인다.
    private final boolean structured;
    // 지금 들어가 있는 li 깊이(중첩 목록 들여쓰기용).
    private int liDepth;
    // 아직 줄에 못 붙인 제목·목록 표지 — 블록의 첫 글자가 나올 때 붙인다(들여쓴 HTML 에서 표지만 홀로 남지 않게).
    private String pendingPrefix;
    // pendingPrefix 가 li 표지("- ")인지 — 제목 표지와 구분한다.
    private boolean pendingItem;

    Collector(StringBuilder out, boolean structured) {
      this.out = out;
      this.structured = structured;
    }

    @Override
    public void head(Node node, int depth) {
      if (node instanceof Element el) {
        String tag = el.normalName();
        if (SKIP.contains(tag)) {
          skipping++;
        } else if (skipping == 0 && (BLOCKS.contains(tag) || "br".equals(tag))) {
          out.append('\n');
          if (structured) {
            appendStructuredPrefix(el, tag);
          }
        } else if (structured && skipping == 0 && "img".equals(tag)) {
          String alt = el.attr("alt").strip();
          String label = alt.isEmpty() ? "[이미지]" : "[이미지: " + alt + "]";
          if (pendingPrefix != null && pendingItem) {
            // 항목 안 이미지 — 항목 표지를 먼저 붙여 이미지가 항목 줄에 남게 하고, 뒤 글자와는 공백으로 잇는다("- [이미지: 로고] 회사").
            out.append(pendingPrefix).append(label).append(' ');
            pendingPrefix = null;
            pendingItem = false;
          } else {
            out.append('\n').append(label).append('\n');
          }
        }
      } else if (skipping == 0 && node instanceof TextNode text) {
        String raw = text.getWholeText();
        if (pendingPrefix != null && !raw.isBlank()) {
          // 공백뿐인 글자(들여쓰기 줄바꿈)는 건너뛰고 첫 실제 글자 앞에 표지를 붙인다.
          out.append(pendingPrefix);
          pendingPrefix = null;
          pendingItem = false;
          // 들여쓴 HTML 의 앞 줄바꿈·공백이 표지와 글자를 가르지 않게 앞 공백을 뗀다.
          raw = raw.stripLeading();
        }
        out.append(raw);
      }
    }

    /** 제목 요소(h1~h6)인지. */
    private static boolean isHeading(String tag) {
      return tag.length() == 2 && tag.charAt(0) == 'h' && Character.isDigit(tag.charAt(1));
    }

    /** 표지를 다는 요소(li·h1~h6)인지 — 이 요소가 닫힐 때만 남은 표지를 버린다. */
    private static boolean ownsPrefix(String tag) {
      return "li".equals(tag) || isHeading(tag);
    }

    /** 제목은 "#"×n, li 는 깊이당 2칸 들여쓴 "- " 를 줄 머리에 붙인다. */
    private void appendStructuredPrefix(Element el, String tag) {
      if (isHeading(tag)) {
        String mark = "#".repeat(tag.charAt(1) - '0') + " ";
        pendingPrefix = pendingPrefix == null ? mark : pendingPrefix + mark;
        // 제목 표지가 섞이면 더는 순수한 항목 표지가 아니다(빈 항목 줄·이미지 앞 붙임 대상에서 뺀다).
        pendingItem = false;
      } else if ("li".equals(tag)) {
        // 자기 글자 없이 중첩 목록만 든 바깥 항목은 표지만 홀로 남아 사라지면 안쪽 항목이 앞 항목의 자식으로 읽힌다.
        // 그래서 바깥 표지를 빈 항목 줄("-")로 내보내 깊이를 지킨다(안쪽 항목은 그대로 한 단계 더 들여쓴다).
        if (pendingPrefix != null && pendingItem) {
          out.append(pendingPrefix.stripTrailing()).append('\n');
        }
        liDepth++;
        pendingItem = true;
        pendingPrefix = String.valueOf(INDENT).repeat(2 * (liDepth - 1)) + "- ";
      }
    }

    @Override
    public void tail(Node node, int depth) {
      if (node instanceof Element el) {
        String tag = el.normalName();
        if (SKIP.contains(tag)) {
          skipping--;
        } else if (skipping == 0 && BLOCKS.contains(tag)) {
          if (structured && ownsPrefix(tag)) {
            if ("li".equals(tag)) {
              liDepth--;
            }
            // 표지를 단 요소(li·제목)가 글자 없이 끝나면 그 표지를 버린다. 그 밖의 블록(항목 안 장식용 div·빈 p)이 닫힐 때는 남긴다 —
            // 버리면 뒤 글자가 항목 표지 없이 일반 줄로 나오거나, 중첩 목록만 든 바깥 항목의 빈 항목 줄이 사라진다.
            pendingPrefix = null;
            pendingItem = false;
          }
          out.append('\n');
        } else if (skipping == 0 && ("td".equals(tag) || "th".equals(tag))) {
          // 표 칸 사이 — 붙어 읽히지 않게 공백을 둔다.
          out.append(' ');
        }
      }
    }
  }
}
