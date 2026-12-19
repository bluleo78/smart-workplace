package com.workplace.wiki.service;

import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Node;
import org.jsoup.nodes.TextNode;
import org.jsoup.select.NodeTraversor;
import org.jsoup.select.NodeVisitor;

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
 */
public final class WikiHtmlText {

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

  /**
   * 글자로 읽을 수 없는 삽입물 — canvas·object·embed·video, 그리고 글자(text)가 든 인라인 svg(라벨 달린 차트; 글자 없는 아이콘 svg 는
   * 제외).
   */
  private static final String UNREADABLE_SELECTOR = "canvas, object, embed, video, svg:has(text)";

  /** 외부 삽입 내용(iframe) — 스크립트 차트와 구분해 별도 표시를 단다. */
  private static final String EMBED_SELECTOR = "iframe";

  /**
   * 스크립트가 채우는 빈 컨테이너(차트 라이브러리가 그리는 자리) — id 또는 class 를 가진 빈 div·section·main·svg·figure. 실행 script
   * 가 함께 있을 때만 읽지 못함으로 본다(스크립트만 있는 문서는 놓쳐도 받아들인다).
   */
  private static final String SCRIPT_TARGET_SELECTOR =
      "div[id]:empty, div[class]:empty, section[id]:empty, section[class]:empty, main[id]:empty,"
          + " main[class]:empty, svg[id]:empty, svg[class]:empty, figure[id]:empty,"
          + " figure[class]:empty";

  /** 실행되지 않는 데이터·템플릿 script 의 type 후보(소문자) — 이것이 아니면 실행 script 로 본다. */
  private static final Set<String> DATA_SCRIPT_TYPES =
      Set.of("importmap", "text/template", "text/plain", "text/html", "text/x-template");

  /** 읽지 못하는 내용이 있음을 알리는 표시 줄. */
  private static final String UNREADABLE_MARK = "[스크립트로 그리는 내용 — 읽지 못함]";

  /** iframe 등 외부 삽입 내용을 읽지 못함을 알리는 표시 줄. */
  private static final String EMBED_MARK = "[외부 삽입 내용 — 읽지 못함]";

  /** 공백 접기에서 살아남도록 목록 들여쓰기에 임시로 쓰는 문자(접은 뒤 공백으로 바꾼다). */
  private static final char INDENT = '\u0001';

  private WikiHtmlText() {}

  /** 뽑은 글자 → 한 줄 검색 평문(공백 하나로 접음). 이미 평문이라 마크다운 정리는 하지 않는다. */
  public static String oneLine(String text) {
    return text == null ? "" : SPACES.matcher(text).replaceAll(" ").strip();
  }

  /** 원본 HTML → 줄 구조를 남긴 본문 글자. null·빈 원본은 빈 문자열. */
  public static String extract(String html) {
    return collect(html, false);
  }

  /**
   * 원본 HTML → 제목(#)·목록(-)·이미지 표시 줄을 남긴 본문 글자(WP-2632). 노트 html-embed 블록처럼 AI 요약·검색이 구조를 봐야 하는 곳에
   * 쓴다. 캔버스·스크립트 등으로 그려 글자로 읽을 수 없는 내용이 있으면 끝에 표시 한 줄을 붙인다. {@link #extract} 와 달리 목록 들여쓰기를 지우지 않는다.
   */
  public static String extractStructured(String html) {
    return collect(html, true);
  }

  /** 두 추출의 공통 흐름 — 파싱·제목 줄·본문 순회·정규화. {@code structured} 면 표시를 달고 읽지 못함 표시를 붙인다. */
  private static String collect(String html, boolean structured) {
    if (html == null || html.isBlank()) {
      return "";
    }
    Document doc = Jsoup.parse(html);
    StringBuilder out = new StringBuilder();
    String title = doc.title();
    if (!title.isBlank()) {
      out.append(title).append('\n');
    }
    NodeTraversor.traverse(new Collector(out, structured), doc.body());
    // 글자로 못 읽는 요소(그림·스크립트·외부 삽입물)가 하나라도 있으면 한 번만 표시한다.
    // body 만 보면 head 의 스크립트가 빈 div 에 그리는 문서를 놓치므로 문서 전체(head 포함)에서 찾는다.
    if (structured) {
      if (hasUnreadable(doc)) {
        appendMark(out, UNREADABLE_MARK);
      }
      if (doc.select(EMBED_SELECTOR).first() != null) {
        appendMark(out, EMBED_MARK);
      }
    }
    return normalize(out.toString());
  }

  /**
   * 그림을 그리는데 글자로 못 읽는 자리가 있는지 — canvas 등·라벨 달린 svg 가 있거나, 실행 script 가 채울 빈 컨테이너(id 또는 class)가 있을 때.
   * 데이터 script·글자 없는 svg 아이콘에는 표시하지 않는다(AI 가 없는 차트를 지어내지 않게 하되 멀쩡한 글에 거짓 경고를 달지 않으려는 것).
   */
  private static boolean hasUnreadable(Document doc) {
    return doc.select(UNREADABLE_SELECTOR).first() != null
        || (hasExecutableScript(doc) && doc.select(SCRIPT_TARGET_SELECTOR).first() != null);
  }

  /** 표시 줄을 본문 끝에 붙인다. */
  private static void appendMark(StringBuilder out, String mark) {
    out.append('\n').append(mark);
  }

  /** 데이터·템플릿 script type 인지 — json 이 든 type 이거나 {@link #DATA_SCRIPT_TYPES} 에 든 것. */
  private static boolean isDataScriptType(String type) {
    return type.contains("json") || DATA_SCRIPT_TYPES.contains(type);
  }

  /**
   * 실행 script 가 있는지 — type 이 json·importmap·템플릿 같은 데이터 형식이 아니면 실행으로 본다(빈 type·text/babel·module 등
   * 포함).
   */
  private static boolean hasExecutableScript(Document doc) {
    for (Element script : doc.select("script")) {
      String type = script.attr("type").strip().toLowerCase(Locale.ROOT);
      if (!isDataScriptType(type)) {
        return true;
      }
    }
    return false;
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
          // 줄바꿈·연속 공백은 한 칸으로 접는다(이미지 표시가 두 줄로 깨지지 않게).
          String alt = SPACES.matcher(el.attr("alt")).replaceAll(" ").strip();
          String label = alt.isEmpty() ? "[이미지]" : "[이미지: " + alt + "]";
          if (pendingPrefix != null && pendingItem) {
            // 항목 안 이미지 — 항목 표지를 먼저 붙여 이미지가 항목 줄에 남게 하고, 뒤 글자와는 공백으로 잇는다("- [이미지: 로고] 회사").
            out.append(pendingPrefix).append(label).append(' ');
            pendingPrefix = null;
            pendingItem = false;
          } else if (liDepth > 0 && !currentLineBlank()) {
            // 이미 항목 표지를 쓴 항목 줄 안 — 같은 줄에 잇는다(뒤 글자가 표지 없는 최상위 줄이 되지 않게).
            out.append(' ').append(label).append(' ');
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

    /** 지금 쓰는 줄(마지막 줄바꿈 뒤)이 비었는지. */
    private boolean currentLineBlank() {
      int nl = out.lastIndexOf("\n");
      for (int i = nl + 1; i < out.length(); i++) {
        char c = out.charAt(i);
        if (!Character.isWhitespace(c) && c != INDENT) {
          return false;
        }
      }
      return true;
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
