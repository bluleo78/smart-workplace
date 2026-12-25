package com.workplace.fileai.security;

import com.workplace.global.util.CapabilityTokens;
import com.workplace.global.util.Texts;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Attribute;
import org.jsoup.nodes.CDataNode;
import org.jsoup.nodes.DataNode;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.TextNode;
import org.jsoup.parser.Parser;
import org.jsoup.parser.Tag;

/**
 * HTML 에서 보안 판단에 필요한 신호만 모은 「스크립트 요지」(WP-1262). AI 에 문서 전체를 넘기지 않고 스크립트·이벤트 속성·javascript:·
 * vbscript: 주소·스크립트가 도는 data: 문서·폼·프레임·바깥 주소만 섹션별 텍스트로 만든다 — 본문 글자·이미지 데이터는 판단에 쓸모가 없고 토큰만 먹는다. 바깥
 * 주소는 실행·전송·표시 자원·링크로 나눠 싣는다(WP-1283) — 글꼴 CSS 나 뉴스 링크를 코드 실행과 같은 무게로 보지 않게.
 *
 * <p>노트처럼 HTML 이 여러 벌이면 {@link #build(List)} 로 벌마다 따로 읽어 합친다 — 이어 붙여 읽으면 앞 벌의 닫히지 않은 태그가 뒤 벌의 스크립트를
 * 글자로 만든다. {@code <iframe srcdoc>} 의 HTML 도 같은 규칙으로 읽어 「{@value #SRCDOC_MARK}」 를 붙여 싣는다(WP-3510).
 *
 * <p>상한: 전체가 {@value #MAX_CHARS}자를 넘으면 앞 {@value #HEAD_CHARS}자 + {@link #ELISION} + 뒤 {@value
 * #TAIL_CHARS}자로 줄이고 {@code truncated=true}. 자원의 {@code data:} URI 는 앞 {@value #DATA_URI_KEEP}자 + …
 * 만 남긴다. 실행되는 문서(data: 문서·meta refresh)는 {@value #EXECUTABLE_KEEP}자까지 두고 넘치면 앞뒤를 반씩 남긴다. 실행되는 코드의
 * 일부가 빠졌거나 빠졌을 수 있으면 요지 첫 줄에 {@link #CUT_MARKER} 를 두고, 점검은 그 결과를 LOW 로 저장하지 않는다({@link
 * #isExecutableCut}).
 */
public final class ScriptDigest {

  private ScriptDigest() {}

  /** 요지 결과 — 본문과 잘렸는지. */
  public record Result(String text, boolean truncated) {}

  static final int MAX_CHARS = 60_000;
  static final int HEAD_CHARS = 40_000;
  static final int TAIL_CHARS = 20_000;
  static final String ELISION = "\n…(중략)…\n";
  static final int DATA_URI_KEEP = 64;
  static final int EXECUTABLE_KEEP = 4_000;

  /** srcdoc 안의 srcdoc 을 따라가는 깊이 — 더 깊은 곳은 읽지 않고 {@link #CUT_MARKER} 로 알린다. */
  static final int MAX_SRCDOC_DEPTH = 3;

  /** {@code <iframe srcdoc>} 안에서 나온 줄 앞에 붙이는 표시. */
  static final String SRCDOC_MARK = "(srcdoc) ";

  /**
   * 실행될 수 있는 코드의 일부를 싣지 못했다는 표시(끼운 문서가 길거나 깊음, 브라우저와 다르게 읽힐 수 있는 태그) — 요지의 첫 줄에만 둔다. 요지는 그 밖에는 늘 섹션
   * 머리로 시작하므로 문서 내용이 이 줄을 지우거나 흉내 낼 수 없고, 노트 점검처럼 요지만 저장해 둔 곳에서도 알아볼 수 있다. 문구를 바꾸면 ai-agent 의 점검
   * 프롬프트도 함께 고친다.
   */
  static final String CUT_MARKER = "[주의 — 실행될 수 있는 코드의 일부를 싣지 못함]";

  /** 속성 값 안의 공백·줄바꿈 묶음({@link #oneLine}) — 요소마다 정규식을 새로 만들지 않게. */
  private static final Pattern WHITESPACE = Pattern.compile("\\s+");

  /** 줄바꿈(CR·LF·U+2028 등) — 이벤트 속성 코드에서 ⏎ 로 바꾼다({@link #oneLineCode}). */
  private static final Pattern LINE_BREAK = Pattern.compile("\\R");

  /** 다른 문서를 끼우는 요소 — 주소 속성 이름. */
  private static final Map<String, String> FRAME_ATTRS =
      Map.of("iframe", "src", "frame", "src", "embed", "src", "object", "data");

  /** 프레임에 넣으면 스크립트가 도는 그림 형식({@link Collector#addActiveAddress}). */
  private static final Pattern FRAMED_SVG =
      Pattern.compile("data:[\\x00-\\x20]*image/svg\\+xml", Pattern.CASE_INSENSITIVE);

  /** 브라우저가 태그 이름을 끝내는 글자. */
  private static final String TAG_NAME_END = "[\\t\\n\\f\\r />]";

  /** 이름을 바꿔 읽을 태그({@link Collector#scan}). */
  private static final Pattern NOSCRIPT_TAG = maskedTag("noscript");

  private static final Pattern SELECT_TAG = maskedTag("select");

  private static final Pattern MATH_TAG = maskedTag("math");

  /**
   * {@code <select>} 대신 쓸 이름 — 최신 브라우저가 select 를 닫는 규칙과 jsoup 이 이 태그들을 닫는 규칙이 같다(안에 열린 태그를 모두 닫고,
   * 안의 닫는 태그가 바깥을 닫지 못한다).
   */
  private static final List<String> SELECT_ALIASES = List.of("applet", "marquee");

  /** 대신 이름으로 바꿔 읽을 select 태그 수의 상한 — jsoup 은 이 태그들이 겹칠수록 제곱으로 느려진다(3MB 에 수십 초). */
  static final int MAX_SELECT_TAGS = 10_000;

  /** 여는 태그와 닫는 태그의 이름까지만 잡는다. {@code <selectedcontent>} 처럼 이름이 더 긴 태그는 건드리지 않는다. */
  private static Pattern maskedTag(String name) {
    return Pattern.compile(
        "(</?)(" + name + ")(?=" + TAG_NAME_END + "|$)", Pattern.CASE_INSENSITIVE);
  }

  /** 태그 이름만 바꾼다(대소문자는 글자 자리대로) — 글자를 더 끼우지 않아 태그 안·속성 값 안에 있어도 읽는 법이 달라지지 않는다. */
  private static String renameTag(Pattern tag, String to, String html) {
    return tag.matcher(html).replaceAll(m -> m.group(1) + withCaseOf(m.group(2), to));
  }

  /** {@code name} 을 {@code model} 의 대소문자에 맞춘다 — 바꿨다 되돌리면 {@code <Select>} 도 원문 그대로다. */
  private static String withCaseOf(String model, String name) {
    StringBuilder sb = new StringBuilder(name);
    for (int i = 0; i < Math.min(model.length(), name.length()); i++) {
      if (Character.isUpperCase(model.charAt(i)))
        sb.setCharAt(i, Character.toUpperCase(name.charAt(i)));
    }
    return sb.toString();
  }

  /** svg·math 안에서 HTML 을 품는 요소 — 그 바로 안의 {@code <![CDATA[} 를 jsoup 은 글자로, Chromium 은 주석으로 읽는다. */
  private static final Set<String> FOREIGN_TEXT_TAGS =
      Set.of("foreignobject", "desc", "title", "mi", "mo", "mn", "ms", "mtext", "annotation-xml");

  /**
   * 코드를 실행하지 않는 {@code <link rel>} 값 — 스타일·글꼴·아이콘 같은 표시 자원(WP-1283). 그 밖의 rel(modulepreload 등)은 코드로
   * 본다.
   */
  private static final Set<String> RESOURCE_LINK_RELS =
      Set.of(
          "stylesheet",
          "preload",
          "prefetch",
          "preconnect",
          "dns-prefetch",
          "icon",
          "shortcut",
          "apple-touch-icon",
          "manifest",
          "alternate",
          "canonical");

  /**
   * HTML 한 벌의 스크립트 요지를 만든다. 비어 있는 섹션은 싣지 않는다.
   *
   * @param html 원본 HTML(깨진 문서도 jsoup 이 관대하게 읽는다)
   */
  public static Result build(String html) {
    return build(List.of(html == null ? "" : html));
  }

  /**
   * 따로 뜨는 HTML 여러 벌의 요지를 하나로 만든다(WP-3510) — 벌마다 따로 파싱해 같은 섹션에 모은다. 이어 붙인 글자를 파싱하면 앞 벌의 닫히지 않은
   * {@code <plaintext>}·{@code <textarea>} 가 뒤 벌의 스크립트를 요지에서 숨긴다.
   *
   * @param htmls 원본 HTML 들(순서대로 싣는다)
   */
  public static Result build(List<String> htmls) {
    // 원문에 없는 이름이어야 한다(Collector.maskSuffix) — 원문 전체의 지문이라 문서가 미리 적어 둘 수 없다.
    Collector c =
        new Collector("-" + CapabilityTokens.sha256Hex(String.join("\n", htmls)).substring(0, 16));
    for (String html : htmls) c.scan(html, 0);
    return c.toResult();
  }

  /** 실행될 수 있는 코드의 일부가 빠진 요지인지 — 이런 요지로 낸 LOW 는 믿지 않는다. */
  public static boolean isExecutableCut(String digest) {
    return digest != null && digest.startsWith(CUT_MARKER);
  }

  /** 요지 섹션별로 모으는 자리 — 여러 벌의 HTML 과 srcdoc 안의 HTML 이 같은 자리에 쌓인다. */
  private static final class Collector {

    // 모두 중복은 빼고 처음 나온 순서를 지킨다 — 같은 문서를 두 규칙으로 읽기도 한다(scan).
    private final Set<String> scripts = new LinkedHashSet<>();
    private final Set<String> events = new LinkedHashSet<>();
    private final Set<String> jsUrls = new LinkedHashSet<>();
    private final Set<String> dataDocs = new LinkedHashSet<>();
    private final Set<String> forms = new LinkedHashSet<>();
    private final Set<String> formInputs = new LinkedHashSet<>();
    private final Set<String> frames = new LinkedHashSet<>();
    private final Set<String> metaRefresh = new LinkedHashSet<>();
    private final Set<String> bases = new LinkedHashSet<>();
    // 바깥 주소는 하는 일로 나눠 모은다(WP-1283) — 「바깥 주소가 있다」만으로는 위험을 가를 수 없어서다.
    private final Set<String> extExec = new LinkedHashSet<>(); // 코드를 불러와 실행(스크립트·프레임)
    private final Set<String> extSend = new LinkedHashSet<>(); // 입력을 보내는 곳(form action)
    private final Set<String> extResource = new LinkedHashSet<>(); // 표시 자원(실행 안 됨)
    private final Set<String> embedded = new LinkedHashSet<>(); // 문서에 넣어 둔 data: 자원
    private final Set<String> links = new LinkedHashSet<>(); // 사용자가 눌러야 이동하는 링크

    /** 이미 읽은 srcdoc(깊이별) — 두 규칙으로 읽을 때 같은 srcdoc 을 겹마다 두 배로 다시 읽지 않게. */
    private final Set<Srcdoc> scannedSrcdocs = new HashSet<>();

    private record Srcdoc(int depth, String html) {}

    /** 실행될 수 있는 코드의 일부를 싣지 못했는지 — 잘린 문서(data:·srcdoc·자동 이동)나 다르게 읽힐 수 있는 태그. */
    private boolean executableCut;

    /** 실행되는 문서가 하나라도 있는지 — 전체 상한에서 잘리면 그 일부가 빠졌을 수 있다. */
    private boolean hasEmbeddedDocument;

    /** {@code <noscript>} 이름 뒤에 붙여 jsoup 의 특별 규칙을 끄는 꼬리({@link #scan}). 요지에서는 지운다. */
    private final String maskSuffix;

    Collector(String maskSuffix) {
      this.maskSuffix = maskSuffix;
    }

    /**
     * HTML 한 벌을 스크립트가 켜진 브라우저처럼 읽어 담는다. jsoup 은 {@code <noscript>} 안을 태그로 읽어 {@code
     * <noscript><!--</noscript><script>} 의 스크립트를 주석으로 삼킨다 — 규칙을 끌 설정이 없어 이름을 바꿔 글자로 읽힌다.
     *
     * <p>{@code <select>} 가 있으면 두 번 읽어 합친다. 옛 브라우저는 그 안의 다른 태그를 버리고(jsoup 도 같다) 최신 Chromium 은 살리는데,
     * 어느 한쪽으로만 읽으면 다른 쪽에서 도는 코드가 {@code <title>}·{@code <style>} 같은 태그의 글자로 묻혀 빠진다.
     *
     * <p>최신 규칙은 닫는 규칙이 같은 다른 이름({@link #SELECT_ALIASES})으로 바꿔 읽는다. 그 이름이 문서에 이미 있으면 서로를 닫아 버리므로 쓰지
     * 않고, 둘 다 있거나 select 가 너무 많으면 빠뜨린 코드가 있을 수 있다고 알린다.
     *
     * @param depth srcdoc 깊이 — 0 은 원본, 1 이상은 그 안의 srcdoc
     */
    void scan(String html, int depth) {
      String masked = mask(NOSCRIPT_TAG, html);
      collect(parse(masked), depth, true);
      if (!SELECT_TAG.matcher(html).find()) return;

      String alias = freeSelectAlias(html);
      Document modern;
      if (alias != null) {
        modern = parse(renameTag(SELECT_TAG, alias, masked));
        restoreSelect(modern, alias);
      } else {
        // 닫는 자리는 틀릴 수 있어도 안의 코드는 싣는다.
        modern = parse(mask(SELECT_TAG, masked));
        executableCut = true;
      }
      collect(modern, depth, true);
    }

    /** 태그 이름 뒤에 꼬리를 붙여 jsoup 이 모르는 태그로 만든다 — {@link #parse} 가 읽은 뒤 되돌린다. */
    private String mask(Pattern tag, String html) {
      return tag.matcher(html).replaceAll("$0" + maskSuffix);
    }

    /**
     * 문서에 없는 대신 이름 — 되돌릴 때 헷갈리지 않게 문자 참조로 적은 것(srcdoc 안)까지 풀어서 본다. 남은 이름이 없거나 {@code <select>} 가 너무
     * 많으면 null.
     */
    private static String freeSelectAlias(String html) {
      if (SELECT_TAG.matcher(html).results().skip(MAX_SELECT_TAGS).findAny().isPresent())
        return null;
      String unescaped = html.indexOf('&') < 0 ? html : Parser.unescapeEntities(html, true);
      for (String alias : SELECT_ALIASES) {
        if (!maskedTag(alias).matcher(unescaped).find()) return alias;
      }
      return null;
    }

    /** 이름을 바꾼 HTML 을 읽고 원문으로 되돌린다. 읽은 직후에 되돌려야 값의 길이를 바르게 재고, 두 규칙으로 읽은 같은 신호가 한 번만 실린다. */
    private Document parse(String masked) {
      Parser parser = Parser.htmlParser();
      // 닫는 태그가 있었는지는 math 만 본다(mayMisread) — 큰 문서의 모든 요소에 위치를 남기지 않는다
      parser.setTrackPosition(MATH_TAG.matcher(masked).find());
      parser
          .tagSet()
          .valueOf("noscript" + maskSuffix, Parser.NamespaceHtml)
          .set(Tag.Data); // 안쪽을 글자로 읽는다
      Document doc = parser.parseInput(masked, "");
      rewrite(doc, this::unmask);
      executableCut |= mayMisread(doc);
      return doc;
    }

    /**
     * jsoup(1.23.2)이 브라우저와 다르게 읽는 것으로 알려진 꼴이 있는지 — svg·math 의 글자 요소 바로 안의 CDATA, svg 밖의 {@code
     * <foreignObject>}, {@code <name>} 과 함께 있는 applet·marquee·object({@code <name>} 이 열려 있으면 이들의 닫는
     * 태그를 무시한다), svg 안에서 {@code </math>} 없이 닫힌 math(그 안의 {@code </foreignObject>} 를 Chromium 은
     * 무시한다). 뒤의 코드가 글자로 묻힐 수 있는데 정상 문서에는 없는 꼴이라, 바로 읽으려 하지 않고 빠졌을 수 있다고 알린다(Chromium 148 과 무작위 대조로
     * 찾음).
     */
    private static boolean mayMisread(Document doc) {
      return doc.nodeStream(CDataNode.class).anyMatch(Collector::hidesTag)
          || doc.getElementsByTag("foreignObject").stream()
              .anyMatch(el -> Parser.NamespaceHtml.equals(el.tag().namespace()))
          || doc.getElementsByTag("math").stream()
              .anyMatch(el -> el.endSourceRange().isImplicit() && el.closest("svg") != null)
          || (doc.selectFirst("name") != null
              && doc.selectFirst("applet, marquee, object") != null);
    }

    /** 브라우저가 주석으로 읽어 첫 {@code >} 에서 끝낼 CDATA 인데 그 뒤에 태그가 더 있는지. */
    private static boolean hidesTag(CDataNode cdata) {
      if (!(cdata.parent() instanceof Element p) || !FOREIGN_TEXT_TAGS.contains(p.normalName()))
        return false;
      String text = cdata.getWholeText();
      int commentEnd = text.indexOf('>');
      return commentEnd >= 0 && text.indexOf('<', commentEnd) >= 0;
    }

    /** 대신 이름을 {@code select} 로 되돌리고, 닫는 자리를 잘못 읽었을 수 있으면 알린다. */
    private void restoreSelect(Document doc, String alias) {
      Pattern tag = maskedTag(alias);
      rewrite(doc, value -> renameTag(tag, "select", value));
      for (Element el : doc.getElementsByTag(alias)) el.tagName("select");
      executableCut |=
          doc.getElementsByTag("select").stream()
              // 가장 바깥 것만 본다 — 안쪽이 걸리면 바깥도 걸리고, 겹친 만큼 되풀이해 훑지 않는다
              .filter(el -> !(el.parent() instanceof Element p && p.closest("select") != null))
              .anyMatch(el -> mayStayOpen(el) && touchesForeign(el));
    }

    /** 브라우저는 select 안에서 {@code <select>}·{@code <input>} 을 만나면 바깥 select 를 닫지만 대신 이름은 열린 채 남는다. */
    private static boolean mayStayOpen(Element select) {
      return select.selectFirst("* select, input") != null;
    }

    /** svg·math 안팎에 걸친 select 인지 — 그림이 열린 채 남아야 뒤의 태그를 다르게 읽는다. */
    private static boolean touchesForeign(Element select) {
      return select.closest("svg, math") != null || select.selectFirst("svg, math") != null;
    }

    /** 태그 이름·속성 값·글자를 고쳐 쓴다. */
    private static void rewrite(Document doc, UnaryOperator<String> edit) {
      doc.forEachNode(
          node -> {
            switch (node) {
              case Element el -> {
                String name = edit.apply(el.tagName());
                if (!name.equals(el.tagName())) el.tagName(name);
                for (Attribute a : el.attributes()) {
                  String value = edit.apply(a.getValue());
                  if (!value.equals(a.getValue())) a.setValue(value);
                }
              }
              case DataNode data -> data.setWholeData(edit.apply(data.getWholeData()));
              case TextNode text -> {
                String value = edit.apply(text.getWholeText());
                if (!value.equals(text.getWholeText())) text.text(value);
              }
              default -> {}
            }
          });
    }

    /** 바꾼 이름의 꼬리를 지운다. */
    private String unmask(String value) {
      return value.replace(maskSuffix, "");
    }

    /**
     * 읽은 문서를 한 번 훑으며 태그·속성별로 섹션 후보를 나눠 담는다(문서 순서).
     *
     * @param openNoscript {@code <noscript>} 의 글자도 HTML 로 읽어 담을지 — 돌지 않는 내용이지만 판단에 보탠다. 그 안에서는 다시
     *     열지 않는다
     */
    private void collect(Document doc, int depth, boolean openNoscript) {
      String at = depth == 0 ? "" : SRCDOC_MARK;
      for (Element el : doc.getAllElements()) {
        String tag = el.normalName();
        if (openNoscript && tag.equals("noscript") && !el.data().isBlank()) {
          collect(Jsoup.parse(el.data()), depth, false);
        }

        // [스크립트] — 외부 스크립트는 주소만, 인라인은 본문 그대로
        if (tag.equals("script")) {
          for (String raw : scriptAddresses(el)) {
            // data: 스크립트는 주소가 곧 코드라 인라인 본문처럼 통째로 싣는다(전체 상한만 받는다).
            scripts.add(at + "외부: " + asBrowserUrl(raw));
          }
          // 주소가 있어도 본문을 싣는다 — HTML 은 href 를, SVG 는 src 를 무시하고 본문을 돌린다.
          // <math> 안의 script 본문은 data 가 아니라 글자로 읽힌다.
          String body = el.data().isBlank() ? el.wholeText() : el.data();
          if (!body.isBlank()) scripts.add(at + body.strip());
        }

        // [이벤트 속성]·[javascript: 주소]·[data: 문서] — 모든 요소의 속성
        for (Attribute a : el.attributes()) {
          String key = a.getKey().toLowerCase(Locale.ROOT);
          String label = at + "<" + el.tagName() + "> " + key + "=";
          if (key.startsWith("on") && key.length() > 2) {
            events.add(label + oneLineCode(a.getValue()));
          } else {
            addActiveAddress(tag, key, label, asBrowserUrl(a.getValue()));
          }
        }

        // [폼·입력] — 자격 증명을 어디로 보내는지(action)와 어떤 칸을 받는지(type·name)
        switch (tag) {
          case "form" ->
              forms.add(
                  at
                      + "<form> action="
                      + trimDataUri(asBrowserUrl(el.attr("action")))
                      + (el.hasAttr("method") ? " method=" + oneLine(el.attr("method")) : ""));
          case "input", "textarea", "select" ->
              formInputs.add(
                  at
                      + "<"
                      + el.tagName()
                      + "> type="
                      + oneLine(el.attr("type"))
                      + " name="
                      + oneLine(el.attr("name")));
          case "iframe", "frame", "embed", "object" -> {
            // [프레임·이동] — 다른 문서를 끼우거나 자동으로 넘기는 것
            String src = el.attr(FRAME_ATTRS.get(tag));
            boolean srcdoc = tag.equals("iframe") && !el.attr("srcdoc").isBlank();
            frames.add(
                at
                    + "<"
                    + el.tagName()
                    + "> "
                    + trimDataUri(asBrowserUrl(src))
                    + (srcdoc ? " srcdoc" : ""));
            if (srcdoc) scanSrcdoc(el.attr("srcdoc"), depth + 1);
          }
          case "meta" -> {
            if (el.hasAttr("http-equiv")
                && "refresh".equalsIgnoreCase(el.attr("http-equiv").trim())) {
              String content = asBrowserUrl(el.attr("content"));
              hasEmbeddedDocument |= content.toLowerCase(Locale.ROOT).contains("data:");
              metaRefresh.add(at + "<meta refresh> " + keepExecutable(content));
            }
          }
          case "base" -> {
            if (el.hasAttr("href")) {
              bases.add(at + "<base> " + trimDataUri(asBrowserUrl(el.attr("href"))));
            }
          }
          default -> {}
        }

        classifyUrls(el, tag, at);
      }
    }

    /** srcdoc 안의 HTML 도 같은 신호로 싣는다. 너무 깊으면 읽지 않고 빠졌다고 알린다. */
    private void scanSrcdoc(String html, int depth) {
      hasEmbeddedDocument = true;
      if (depth > MAX_SRCDOC_DEPTH) executableCut = true;
      else if (scannedSrcdocs.add(new Srcdoc(depth, html))) scan(html, depth);
    }

    /**
     * 스크립트 주소와 data: 문서를 각 섹션에 싣는다. {@code values} 는 ; 로 나눈 목록(animate)이라 항목마다 판정하고, 하나라도 걸리면 값 전체를
     * 싣는다. {@code data:image/svg+xml} 은 그림에 흔해 프레임 요소에 넣은 것만 문서로 본다 — 거기서는 안의 스크립트가 돈다.
     */
    private void addActiveAddress(String tag, String key, String label, String url) {
      List<String> items =
          key.equals("values")
              ? Arrays.stream(url.split(";")).map(ScriptDigest::asBrowserUrl).toList()
              : List.of(url);
      if (items.stream().anyMatch(HtmlScriptRules::isScriptUrl)) jsUrls.add(label + url);
      boolean framedSvg = key.equals(FRAME_ATTRS.get(tag)) && FRAMED_SVG.matcher(url).lookingAt();
      if (framedSvg || items.stream().anyMatch(HtmlScriptRules::isDataDocument)) {
        hasEmbeddedDocument = true;
        dataDocs.add(label + keepExecutable(url));
      }
    }

    /** 실행되는 값은 {@value #EXECUTABLE_KEEP}자까지 두고, 넘치면 앞뒤를 반씩 남기고 빠졌다고 적는다 — 앞을 채워 뒤의 코드를 숨기지 못하게. */
    private String keepExecutable(String value) {
      if (value.length() <= EXECUTABLE_KEEP) return value;
      executableCut = true;
      return headAndTail(value, EXECUTABLE_KEEP / 2, EXECUTABLE_KEEP / 2, "…(중략)…");
    }

    /** 섹션을 이어 붙이고 전체 상한을 지킨다. */
    Result toResult() {
      forms.addAll(formInputs);
      frames.addAll(metaRefresh);
      frames.addAll(bases);

      StringBuilder sb = new StringBuilder();
      appendSection(sb, "[스크립트]", scripts);
      appendSection(sb, "[이벤트 속성]", events);
      appendSection(sb, "[javascript: 주소]", jsUrls);
      appendSection(sb, "[data: 문서 — 열면 스크립트가 돌 수 있음]", dataDocs);
      appendSection(sb, "[폼·입력]", forms);
      appendSection(sb, "[프레임·이동]", frames);
      appendSection(sb, "[바깥 주소 — 코드를 불러와 실행]", extExec);
      appendSection(sb, "[바깥 주소 — 입력을 보냄]", extSend);
      appendSection(sb, "[바깥 주소 — 표시 자원(CSS·글꼴·이미지, 실행 안 됨)]", extResource);
      appendSection(sb, "[문서에 넣어 둔 자원(data:, 바깥 요청 없음)]", embedded);
      appendSection(sb, "[링크 — 사용자가 눌러야 이동]", links);
      // 읽을 때 되돌리지 않은 속성 이름(<b a<select >)에 남은 꼬리까지 지운다.
      String text = unmask(sb.toString().strip());

      boolean over = text.length() > MAX_CHARS;
      if (over) {
        // 뒷부분이 줄 중간에서 시작하면 들여 쓴다 — 길이를 맞춘 문서가 줄 맨 앞에 가짜 섹션 머리를 두지 못하게(appendSection 과 같은 규칙).
        boolean midLine = text.charAt(text.length() - TAIL_CHARS - 1) != '\n';
        text = headAndTail(text, HEAD_CHARS, TAIL_CHARS, midLine ? ELISION + "  " : ELISION);
        // 끼운 문서가 없으면 켜지 않는다 — 라이브러리를 통째로 넣은 흔한 큰 보고서까지 모두 「주의」 가 되지 않게.
        executableCut |= hasEmbeddedDocument;
      }
      // 표시는 줄인 뒤에 붙인다 — 전체 상한에 걸려도 첫 줄은 남는다.
      if (executableCut) text = CUT_MARKER + "\n\n" + text;
      return new Result(text, over || executableCut);
    }

    /**
     * 요소의 주소 속성을 하는 일로 나눠 담는다(WP-1283). 스크립트·프레임은 실행, form action 은 전송, 이미지·스타일·글꼴은 표시 자원, {@code
     * <a>} 는 누르기 전에는 아무 일도 하지 않는 링크다(target 을 함께 적는다). 표시 자원의 {@code data:} 는 바깥 요청이 없으므로 따로 둔다 —
     * 실행 요소의 {@code data:} 는 코드라 실행 쪽에 남긴다. 상대 경로는 같은 문서 묶음이라 싣지 않는다.
     */
    private void classifyUrls(Element el, String tag, String at) {
      String frameAttr = FRAME_ATTRS.get(tag);
      if (frameAttr != null) {
        addIfOutside(el.attr(frameAttr), at + "<" + tag + "> ", extExec);
        return;
      }
      if (tag.equals("script")) {
        for (String raw : scriptAddresses(el)) addIfOutside(raw, at + "<script> ", extExec);
        return;
      }
      switch (tag) {
        case "form" -> addIfOutside(el.attr("action"), at, extSend);
        // 단추의 formaction 은 form action 을 덮어써 입력을 그쪽으로 보낸다 — 전송 대상에 함께 싣는다.
        case "button" -> addIfOutside(el.attr("formaction"), at + "<button formaction> ", extSend);
        case "img", "source", "video", "audio", "track", "input" -> {
          addIfOutside(el.attr("src"), at + "<" + tag + "> ", extResource, embedded);
          if (tag.equals("input"))
            addIfOutside(el.attr("formaction"), at + "<input formaction> ", extSend);
          if (tag.equals("video"))
            addIfOutside(el.attr("poster"), at + "<video poster> ", extResource, embedded);
        }
        case "link" -> {
          // rel 은 문서가 정한 값이라 토큰을 공백 하나로 다시 이어 붙인다 — 줄바꿈으로 가짜 섹션 머리를 끼워 넣지 못하게.
          String rel = oneLine(el.attr("rel")).toLowerCase(Locale.ROOT);
          boolean resource =
              !rel.isEmpty()
                  && Arrays.stream(rel.split(" ")).allMatch(RESOURCE_LINK_RELS::contains);
          String label = at + "<link rel=" + rel + "> ";
          if (resource) addIfOutside(el.attr("href"), label, extResource, embedded);
          else addIfOutside(el.attr("href"), label, extExec);
        }
        case "a", "area" -> {
          // data: 링크도 문서 밖 문서를 여는 것이라 싣는다(앞부분만).
          String href = asBrowserUrl(el.attr("href"));
          if (isOutside(href) || isData(href)) {
            String target = oneLine(el.attr("target"));
            links.add(
                at + trimDataUri(href) + (target.isEmpty() ? "" : " (target=" + target + ")"));
          }
        }
        default -> {}
      }
    }
  }

  /** 바깥 주소든 data: 든 한 곳({@code sink})에 담는다 — 실행·전송 요소는 data: 도 같은 무게라서. */
  private static void addIfOutside(String raw, String label, Set<String> sink) {
    addIfOutside(raw, label, sink, sink);
  }

  /** 바깥 주소(http·https·//)면 {@code outside} 에, data: 면 {@code dataSink} 에 담는다. */
  private static void addIfOutside(
      String raw, String label, Set<String> outside, Set<String> dataSink) {
    String url = asBrowserUrl(raw);
    if (isData(url)) {
      dataSink.add(label + trimDataUri(url));
    } else if (isOutside(url)) {
      outside.add(label + url);
    }
  }

  /** 문서가 정한 속성 값을 한 줄로 — 안쪽 공백·줄바꿈을 공백 하나로 접어 요지의 줄·섹션 구조를 흐트리지 못하게 한다. */
  private static String oneLine(String raw) {
    return raw == null ? "" : WHITESPACE.matcher(raw.strip()).replaceAll(" ");
  }

  /**
   * 속성 값을 브라우저가 주소로 읽는 꼴로 정리한다(WP-3510) — 탭·LF·CR 을 모두 지우고 앞의 공백·제어 문자를 버린 뒤, 남은 안쪽 공백은 {@link
   * #oneLine} 으로 접는다. 결과에 줄바꿈이 없어 요지에 가짜 섹션 머리를 끼워 넣지 못한다.
   */
  private static String asBrowserUrl(String raw) {
    String joined = HtmlScriptRules.URL_WHITESPACE.matcher(raw).replaceAll("");
    int start = 0;
    while (start < joined.length() && joined.charAt(start) <= ' ') start++;
    return oneLine(joined.substring(start));
  }

  /**
   * 이벤트 속성의 코드를 한 줄로 — 줄바꿈을 공백이 아니라 보이는 ⏎ 로 바꾼다. 공백으로 접으면 {@code //} 주석 다음 줄의 도는 코드가 주석처럼 읽힌다.
   * 자바스크립트 코드라 {@code data:} 로 시작해도 자르지 않는다({@code data:} 는 이름표로 읽히고 뒤가 돈다).
   */
  private static String oneLineCode(String code) {
    return LINE_BREAK.matcher(code.strip()).replaceAll(" ⏎ ");
  }

  /** 스크립트 요소에 적힌 코드 주소들 — HTML 은 src, SVG 는 href·xlink:href 를 쓴다. 어느 쪽이 도는지 가리지 않고 모두 싣는다. */
  private static List<String> scriptAddresses(Element el) {
    return Stream.of("src", "href", "xlink:href").map(el::attr).filter(v -> !v.isBlank()).toList();
  }

  private static boolean isData(String url) {
    return url.regionMatches(true, 0, "data:", 0, 5);
  }

  /** 앞 {@code head}자와 뒤 {@code tail}자만 남긴다 — 이모지 같은 서로게이트 쌍은 가르지 않는다. */
  private static String headAndTail(String s, int head, int tail, String gap) {
    int from = s.length() - tail;
    if (Character.isLowSurrogate(s.charAt(from))) from++;
    return Texts.headUtf16(s, head) + gap + s.substring(from);
  }

  /**
   * 섹션 머리와 항목들을 붙인다 — 비었으면 건너뛴다. 항목의 첫 줄은 「- 」 로 시작하고 둘째 줄부터는 들여 쓴다: 줄 맨 앞의 [머리] 는 요지의 섹션뿐이라, 스크립트
   * 본문이 가짜 섹션을 만들지 못한다.
   */
  private static void appendSection(StringBuilder sb, String title, Collection<String> lines) {
    if (lines.isEmpty()) return;
    if (!sb.isEmpty()) sb.append("\n\n");
    sb.append(title);
    for (String line : lines) {
      sb.append("\n- ").append(LINE_BREAK.matcher(line).replaceAll("\n  "));
    }
  }

  /** 문서 밖 주소인지 — http(s)·프로토콜 상대(//)만 본다. 상대 경로는 같은 문서 묶음, data: 는 문서 안 자원이라 뺀다. */
  private static boolean isOutside(String url) {
    String u = url.toLowerCase(Locale.ROOT);
    return u.startsWith("http://") || u.startsWith("https://") || u.startsWith("//");
  }

  /** 자원의 {@code data:} URI 는 앞 {@value #DATA_URI_KEEP}자 + … 만 남긴다 — 내장 이미지·스크립트가 요지를 채우지 않게. */
  static String trimDataUri(String value) {
    if (value == null) return "";
    String v = value.strip();
    if (isData(v) && v.length() > DATA_URI_KEEP) {
      return v.substring(0, DATA_URI_KEEP) + "…";
    }
    return v;
  }
}
