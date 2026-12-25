package com.workplace.fileai.security;

import com.workplace.global.util.CapabilityTokens;
import com.workplace.global.util.Texts;
import java.io.IOException;
import java.io.StringReader;
import java.time.Duration;
import java.util.Arrays;
import java.util.BitSet;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.jsoup.nodes.Attribute;
import org.jsoup.nodes.CDataNode;
import org.jsoup.nodes.DataNode;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Node;
import org.jsoup.nodes.TextNode;
import org.jsoup.parser.Parser;
import org.jsoup.parser.Tag;
import org.jsoup.select.NodeVisitor;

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

  /** 줄마다 싣는 태그 이름의 길이 — 속성마다 되풀이되는 값이라 자른다. */
  private static final int TAG_NAME_KEEP = 32;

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

  private static final Pattern FRAMESET_TAG = maskedTag("frameset");

  /** 두 번째부터는 요소로 남지 않고 속성만 앞의 요소에 합쳐지는 태그({@link Collector#dropsAttributes}). */
  private static final Pattern MERGED_TAG = maskedTag("html|body");

  /**
   * {@code <select>} 대신 쓸 이름 — 최신 브라우저가 select 를 닫는 규칙과 jsoup 이 이 태그들을 닫는 규칙이 같다(안에 열린 태그를 모두 닫고,
   * 안의 닫는 태그가 바깥을 닫지 못한다).
   */
  private static final List<String> SELECT_ALIASES = List.of("applet", "marquee");

  /**
   * 안쪽을 따로 떼어 읽는 태그와 그 안에서만 살아남는 태그 — 수없이 겹치면 jsoup 이 제곱으로 느려지고(1MB 에 5초 이상) template 은 읽다가 오류가 나기도
   * 한다. 그런 문서는 이 이름들을 특별 규칙이 없는 이름으로 바꿔 읽는다({@link Collector#parse}).
   */
  private static final Pattern SCOPED_TAG =
      maskedTag(
          "html|body|applet|marquee|object|template|table|caption|colgroup|col|thead|tbody|tfoot|tr|td|th");

  /** 요지 하나(안의 srcdoc 까지)를 만드는 데 쓰는 시간 — 정상 문서는 20MB 라도 몇 초면 읽는다. 다 쓰면 가볍게 훑는다. */
  private static final Duration BUDGET = Duration.ofSeconds(20);

  /** 요청을 받는 길에서 쓰는 시간({@link #buildForRequest}) — 노트 상한인 5MB 정상 문서가 넉넉히 끝난다. */
  private static final Duration REQUEST_BUDGET = Duration.ofSeconds(5);

  /** 바깥 주소의 앞부분 — 브라우저는 {@code \} 를 {@code /} 로 읽고, {@code http:/주소} 처럼 빗금이 모자라도 연다. */
  private static final Pattern OUTSIDE_URL =
      Pattern.compile("https?:|[/\\\\]{2}", Pattern.CASE_INSENSITIVE);

  /** 스크립트 태그의 시작 자리({@link Collector#scanLightly}). */
  private static final Pattern SCRIPT_EDGE = maskedTag("script");

  /**
   * 여는 태그의 이름(1) 또는 속성 이름(2)과 값(3)({@link Collector#scanLightly}) — 이름은 그 첫 글자에서만 맞춰 보고 되돌아가지 않아,
   * 어떤 글자가 와도 걸리는 시간이 길이에 비례한다. 따옴표 없는 값은 {@code <} 앞에서 멈춘다 — 태그 밖의 {@code x=<svg onload=…>} 를 값으로
   * 삼키지 않게.
   */
  private static final Pattern TAG_OR_ATTRIBUTE =
      Pattern.compile(
          "<([a-z][^\\s/>]{0,"
              + (TAG_NAME_KEEP - 1)
              + "}+)"
              + "|(?<![^\\s\"'<>/=])([^\\s\"'<>/=]++)\\s*+=\\s*+(\"[^\"]*+\"?|'[^']*+'?|[^\\s<>]*+)",
          Pattern.CASE_INSENSITIVE);

  /**
   * 자동 이동으로 읽히는 {@code <meta content>} — 「숫자, 구분 글자, 주소」. {@code url=} 은 없어도 된다(Chromium 148 확인).
   */
  private static final Pattern REFRESH_CONTENT =
      Pattern.compile("[\\x00-\\x20]*+[\\d.]++[\\x00-\\x20;,]++[^\\x00-\\x20;,]");

  /** 자동 이동의 기다릴 시간과 주소를 가르는 공백. */
  private static final Pattern REFRESH_GAP =
      Pattern.compile("\\A([\\x00-\\x20]*+[\\d.]++)[\\x00-\\x20]++");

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
    return build(htmls, BUDGET);
  }

  /**
   * {@link #build(List)} — 응답을 기다리는 요청(DB 연결을 쥔 트랜잭션) 안에서 부를 때 쓴다. 일부러 느리게 만든 문서가 연결을 오래 붙잡지 못하게
   * 시간을 짧게 준다(WP-3510 리뷰).
   */
  public static Result buildForRequest(List<String> htmls) {
    return build(htmls, REQUEST_BUDGET);
  }

  /** {@link #build(List)} — 쓰는 시간을 정해서. */
  static Result build(List<String> htmls, Duration budget) {
    String all = String.join("\n", htmls);
    // 원문에 없는 이름이어야 한다(Collector.maskSuffix) — 원문 전체의 지문이라 문서가 미리 적어 둘 수 없다.
    Collector c =
        new Collector(
            "-" + CapabilityTokens.sha256Hex(all).substring(0, 16),
            budget,
            2L * all.length() + 1_000_000);
    for (String html : htmls) c.scan(html, 0);
    return c.toResult();
  }

  /** 실행될 수 있는 코드의 일부가 빠진 요지인지 — 이런 요지로 낸 LOW 는 믿지 않는다. */
  public static boolean isExecutableCut(String digest) {
    return digest != null && digest.startsWith(CUT_MARKER);
  }

  /** 요지를 만드는 시간을 다 썼다 — {@link Collector#scan} 이 받아 가볍게 훑는다. */
  private static final class TimeUpException extends RuntimeException {
    TimeUpException() {
      super("시간을 넘김", null, false, false);
    }
  }

  /** 시각이 지나면 더 읽지 않고 오류를 내는 Reader — jsoup 은 읽기를 멈추는 방법을 따로 주지 않는다. */
  private static final class DeadlineReader extends StringReader {
    private final long deadline;

    DeadlineReader(String s, long deadline) {
      super(s);
      this.deadline = deadline;
    }

    @Override
    public int read(char[] buf, int off, int len) throws IOException {
      if (System.nanoTime() - deadline > 0) throw new IOException("읽는 시간을 넘김");
      return super.read(buf, off, len);
    }
  }

  /** 요지 섹션별로 모으는 자리 — 여러 벌의 HTML 과 srcdoc 안의 HTML 이 같은 자리에 쌓인다. */
  private static final class Collector {

    // 모두 중복은 빼고 처음 나온 순서를 지킨다 — 같은 문서를 두 규칙으로 읽기도 한다(scan).
    private final Set<String> scripts = new Section();
    private final Set<String> events = new Section();
    private final Set<String> jsUrls = new Section();
    private final Set<String> dataDocs = new Section();
    private final Set<String> forms = new Section();
    private final Set<String> formInputs = new Section();
    private final Set<String> frames = new Section();
    private final Set<String> metaRefresh = new Section();
    private final Set<String> bases = new Section();
    // 바깥 주소는 하는 일로 나눠 모은다(WP-1283) — 「바깥 주소가 있다」만으로는 위험을 가를 수 없어서다.
    private final Set<String> extExec = new Section(); // 코드를 불러와 실행(스크립트·프레임)
    private final Set<String> extSend = new Section(); // 입력을 보내는 곳(form action)
    private final Set<String> extResource = new Section(); // 표시 자원(실행 안 됨)
    private final Set<String> embedded = new Section(); // 문서에 넣어 둔 data: 자원
    private final Set<String> links = new Section(); // 사용자가 눌러야 이동하는 링크

    /**
     * 섹션 하나 — 모은 글자가 한도({@link #sectionChars})를 넘으면 더 담지 않고 알린다. 한도를 섹션마다 따로 두어, 한 섹션을 채워 다른 섹션의
     * 코드를 밀어내지 못하게 한다.
     */
    private final class Section extends LinkedHashSet<String> {
      private long used;

      @Override
      public boolean add(String line) {
        if (contains(line)) return false;
        if (used + line.length() > sectionChars) {
          markCut();
          return false;
        }
        used += line.length();
        return super.add(line);
      }
    }

    /** 이미 읽은 srcdoc(깊이별) — 두 규칙으로 읽을 때 같은 srcdoc 을 겹마다 두 배로 다시 읽지 않게. */
    private final Set<Srcdoc> scannedSrcdocs = new HashSet<>();

    /** noscript 안({@link #inert})에서 읽은 것은 표시를 남기지 않으므로, 밖에 같은 것이 있으면 다시 읽는다. */
    private record Srcdoc(int depth, String html, boolean inert) {}

    /** 실행될 수 있는 코드의 일부를 싣지 못했는지 — 잘린 문서(data:·srcdoc·자동 이동)나 다르게 읽힐 수 있는 태그. */
    private boolean executableCut;

    /** 마지막으로 읽은 문서({@link #parse})에서 jsoup 이 속성을 버렸는지. */
    private boolean attributesDropped;

    /** {@code <noscript>} 안을 읽는 중인지 — 돌지 않는 내용이라 빠진 코드가 있어도 알리지 않는다. */
    private boolean inert;

    /** 끝낼 시각 — 여러 벌이든 srcdoc 여럿이든 늘지 않게 요지 전체가 함께 쓴다. */
    private final long deadline;

    /** 섹션 하나에 모을 글자 수의 한도 — 속성마다 태그 이름이 되풀이 실려 원문보다 커질 수 있다. 정상 문서는 닿지 않게 원문의 몇 배로 둔다. */
    private final long sectionChars;

    /** 실행되는 문서가 하나라도 있는지 — 전체 상한에서 잘리면 그 일부가 빠졌을 수 있다. */
    private boolean hasEmbeddedDocument;

    /** {@code <noscript>} 이름 뒤에 붙여 jsoup 의 특별 규칙을 끄는 꼬리({@link #scan}). 요지에서는 지운다. */
    private final String maskSuffix;

    Collector(String maskSuffix, Duration budget, long sectionChars) {
      this.maskSuffix = maskSuffix;
      this.deadline = System.nanoTime() + budget.toNanos();
      this.sectionChars = sectionChars;
    }

    private void markCut() {
      if (!inert) executableCut = true;
    }

    private void markEmbeddedDocument() {
      if (!inert) hasEmbeddedDocument = true;
    }

    private void checkTime() {
      if (System.nanoTime() - deadline > 0) throw new TimeUpException();
    }

    /**
     * HTML 한 벌을 스크립트가 켜진 브라우저처럼 읽어 담는다. jsoup 은 {@code <noscript>} 안을 태그로 읽어 {@code
     * <noscript><!--</noscript><script>} 의 스크립트를 주석으로 삼킨다 — 규칙을 끌 설정이 없어 이름을 바꿔 글자로 읽힌다.
     *
     * <p>{@code <select>} 가 있으면 두 번 읽어 합친다. 옛 브라우저는 그 안의 다른 태그를 버리고(jsoup 도 같다) 최신 Chromium 은 살리는데,
     * 어느 한쪽으로만 읽으면 다른 쪽에서 도는 코드가 {@code <title>}·{@code <style>} 같은 태그의 글자로 묻혀 빠진다.
     *
     * <p>최신 규칙은 닫는 규칙이 같은 다른 이름({@link #SELECT_ALIASES})으로 바꿔 읽는다. 그 이름이 문서에 이미 있으면 서로를 닫아 버리므로 쓰지
     * 않고, 둘 다 있으면 빠뜨린 코드가 있을 수 있다고 알린다.
     *
     * <p>{@code <frameset>} 이 있으면 그 이름을 가리고도 읽는다 — jsoup 은 브라우저처럼 앞의 body 를 통째로 버리는데, 거기 있던 스크립트는
     * 이미 돈 뒤다.
     *
     * <p>시간을 다 썼거나 jsoup 이 오류를 내면 원문을 가볍게 훑는다({@link #scanLightly}).
     *
     * @param depth srcdoc 깊이 — 0 은 원본, 1 이상은 그 안의 srcdoc
     */
    void scan(String html, int depth) {
      try {
        checkTime(); // 이미 다 썼으면 읽어 보지 않고 바로 훑는다
        String masked = mask(NOSCRIPT_TAG, html);
        read(masked, depth);
        if (FRAMESET_TAG.matcher(html).find()) read(mask(FRAMESET_TAG, masked), depth);
      } catch (RuntimeException e) {
        markCut();
        scanLightly(html, depth);
      }
    }

    /** {@code <noscript>} 를 가린 HTML 을 select 의 옛 규칙과 최신 규칙으로 읽어 담는다. */
    private void read(String masked, int depth) {
      collectParsed(parse(masked), masked, depth);
      if (!SELECT_TAG.matcher(masked).find()) return;

      String alias = freeSelectAlias(masked);
      Document modern;
      if (alias != null) {
        modern = parse(renameTag(SELECT_TAG, alias, masked));
        restoreSelect(modern, alias);
      } else {
        // 닫는 자리는 틀릴 수 있어도 안의 코드는 싣는다.
        modern = parse(mask(SELECT_TAG, masked));
        markCut();
      }
      collectParsed(modern, masked, depth);
    }

    /**
     * 태그를 짝짓지 않고 원문을 앞에서부터 한 번 훑어 코드만 싣는다 — 걸리는 시간이 길이에 비례해, 느린 문서가 뒤의 코드를 요지에서 밀어내지 못한다. 주석이나 글자
     * 안의 것도 실릴 수 있지만 이미 「일부를 싣지 못함」으로 알린 문서다.
     */
    private void scanLightly(String html, int depth) {
      addScriptPieces(html, place(depth));
      scanAttributes(html, depth);
    }

    /** {@link #scanLightly} 가운데 속성만 — 스크립트 본문은 싣지 않는다. */
    private void scanAttributes(String html, int depth) {
      String at = place(depth);
      Matcher m = TAG_OR_ATTRIBUTE.matcher(html);
      String tag = "";
      int from = 0;
      int listedTo = 0; // 여기까지는 바깥 값에 이미 통째로 실었다
      while (m.find(from)) {
        from = m.end();
        if (m.group(1) != null) {
          tag = m.group(1);
          continue;
        }
        String key = m.group(2).toLowerCase(Locale.ROOT);
        String raw = m.group(3);
        boolean quoted = raw.startsWith("\"") || raw.startsWith("'");
        if (quoted) {
          boolean closed = raw.length() > 1 && raw.charAt(raw.length() - 1) == raw.charAt(0);
          raw = raw.substring(1, raw.length() - (closed ? 1 : 0));
        } else if (m.start() >= listedTo
            && (isEvent(key) || key.equals("srcdoc") || isCodeAddress(raw))) {
          // 코드는 < 를 넘어 값이 끝나는 데까지 싣는다 — 다음 자리는 옮기지 않아 값 안의 태그도 본다
          listedTo = from;
          while (listedTo < html.length()
              && html.charAt(listedTo) != '>'
              && !HtmlEventAttrScanner.isSpace(html.charAt(listedTo))) listedTo++;
          raw = html.substring(m.start(3), listedTo);
        }
        String value = Parser.unescapeEntities(raw, true);
        String label = at + "<" + tag + "> " + key + "=";
        if (isEvent(key)) events.add(label + oneLineCode(value));
        else if (key.equals("srcdoc")) scanSrcdoc(value, depth + 1);
        else addLightly(tag.toLowerCase(Locale.ROOT), key, label, value);
        // 실은 값이라도 안을 다시 본다 — 태그 밖의 따옴표가 뒤의 코드를 값으로 삼켰을 수 있다.
        if (quoted) from = m.start(3) + 1;
      }
    }

    /**
     * 속성 하나를 하는 일에 맞는 섹션에 싣는다. 값 안까지 훑느라 태그 이름을 잘못 알 수 있어 되도록 속성 이름만 보고 싣는다 — 프레임에 넣은 그림 문서가 빠지지
     * 않게.
     */
    private void addLightly(String tag, String key, String label, String value) {
      String url = asBrowserUrl(value);
      addActiveAddress(key.equals("src") || key.equals("data"), key, label, url);
      switch (key) {
        case "action", "formaction" -> addIfOutside(url, label, extSend);
        case "src", "data" -> addIfOutside(url, label, extExec, embedded);
        case "type" -> {
          if (url.equalsIgnoreCase("password")) formInputs.add(label + url);
        }
        case "content" -> {
          if (REFRESH_CONTENT.matcher(value).lookingAt()) {
            metaRefresh.add(label + keepExecutable(refreshContent(value)));
          }
        }
        case "href" -> {
          // base 가 아닌 것도 바깥이면 싣는다 — 기준 주소와 미리 읽는 모듈이 다른 태그의 주소로 보일 수 있다.
          // 흔한 a 링크만 제 섹션으로 보내 이동 섹션을 채우지 않게 한다.
          if (tag.equals("base") || isOutside(url)) {
            (tag.equals("a") || tag.equals("area") ? links : bases).add(label + trimDataUri(url));
          }
        }
        default -> {}
      }
    }

    /**
     * {@code <script} 부터 다음 스크립트 태그까지를 원문 그대로 싣는다. 스크립트 안에 {@code <!--} 가 있으면 닫는 태그 뒤도 아직 코드일 수 있어,
     * 그 뒤로는 모두 싣는다.
     */
    private void addScriptPieces(String html, String at) {
      Matcher edge = SCRIPT_EDGE.matcher(html);
      boolean more = edge.find();
      boolean all = false;
      while (more) {
        int start = edge.start();
        boolean opens = edge.group(1).equals("<");
        more = edge.find();
        String piece = html.substring(start, more ? edge.start() : html.length());
        if (opens || all) scripts.add(at + piece.strip());
        all = all || (opens && piece.contains("<!--"));
      }
    }

    /** 태그 이름 뒤에 꼬리를 붙여 jsoup 이 모르는 태그로 만든다 — {@link #parse} 가 읽은 뒤 되돌린다. */
    private String mask(Pattern tag, String html) {
      return tag.matcher(html).replaceAll("$0" + maskSuffix);
    }

    /**
     * 문서에 없는 대신 이름 — 되돌릴 때 헷갈리지 않게 문자 참조로 적은 것(srcdoc 안)까지 풀고, 뒤 글자가 무엇이든({@code <applet"}) 있는 것으로
     * 본다. 남은 이름이 없으면 null.
     */
    private static String freeSelectAlias(String html) {
      String unescaped = html.indexOf('&') < 0 ? html : Parser.unescapeEntities(html, true);
      for (String alias : SELECT_ALIASES) {
        if (!Pattern.compile("</?" + alias, Pattern.CASE_INSENSITIVE).matcher(unescaped).find())
          return alias;
      }
      return null;
    }

    /** 이름을 바꾼 HTML 을 읽고 원문으로 되돌린다. 읽은 직후에 되돌려야 값의 길이를 바르게 재고, 두 규칙으로 읽은 같은 신호가 한 번만 실린다. */
    private Document parse(String masked) {
      long now = System.nanoTime();
      long left = deadline - now;
      Document doc;
      try {
        // 브라우저처럼 깊이를 제한하지 않는다 — jsoup 은 512 겹에서 안쪽 요소를 마음대로 닫아 그 뒤의 코드를 주석으로 읽기도 한다
        doc = parse(masked, Integer.MAX_VALUE, now + left / 2);
      } catch (RuntimeException e) {
        // 시간을 다 썼거나 jsoup 이 읽다가 오류를 냈다 — 닫는 자리는 틀릴 수 있어도 안의 코드는 싣는다. 읽은 것을 훑을 시간은 남겨 둔다
        markCut();
        doc =
            parse(mask(SCOPED_TAG, masked), Parser.htmlParser().getMaxDepth(), now + left / 4 * 3);
      }
      rewrite(doc, this::unmask);
      if (mayMisread(doc)) markCut();
      return doc;
    }

    /**
     * jsoup 이 속성이 너무 많은 태그의 뒷부분을 버렸는지({@link HtmlAttrCounter}) — 진짜 태그로 읽힌 자리에서만 센다. 글자 안의 가짜 태그까지
     * 세면 정상 문서에도 알리게 된다. {@code <html>}·{@code <body>} 는 두 번째부터 요소로 남지 않고 속성만 합쳐져 원문에서 찾는다.
     */
    private boolean dropsAttributes(Document doc, String html) {
      BitSet starts = new BitSet();
      for (Element el : doc.getAllElements()) {
        checkTime();
        int start = el.sourceRange().startPos();
        if (start >= 0 && el.attributesSize() > 0) starts.set(start);
      }
      Matcher merged = MERGED_TAG.matcher(html);
      while (merged.find()) starts.set(merged.start());
      return HtmlAttrCounter.reachesLimit(html, starts::get);
    }

    /**
     * 방금 읽은 문서를 담는다. 버려진 속성이 있으면 알리고 원문({@code masked})의 속성도 가볍게 훑어 싣는다 — 스크립트 본문은 읽은 문서에 그대로 있어 두
     * 번 싣지 않는다.
     */
    private void collectParsed(Document doc, String masked, int depth) {
      if (attributesDropped) {
        markCut();
        scanAttributes(unmask(masked), depth);
      }
      collect(doc, depth);
    }

    /** 신호 앞에 붙이는 자리 표시 — srcdoc 안이면 표시한다. */
    private static String place(int depth) {
      return depth == 0 ? "" : SRCDOC_MARK;
    }

    /** 한 번에 열어 둘 요소 수와 끝낼 시각을 정해 읽는다. */
    private Document parse(String html, int maxDepth, long deadline) {
      Parser parser = Parser.htmlParser().setMaxDepth(maxDepth);
      boolean manyAttributes = HtmlAttrCounter.mayReachLimit(html);
      // 위치는 닫는 태그가 있었는지(math 만, mayMisread)와 속성을 버린 태그를 볼 때만 쓴다 — 큰 문서의 모든 요소에 남기지 않는다
      parser.setTrackPosition(manyAttributes || MATH_TAG.matcher(html).find());
      parser
          .tagSet()
          .valueOf("noscript" + maskSuffix, Parser.NamespaceHtml)
          .set(Tag.Data); // 안쪽을 글자로 읽는다
      Document doc = parser.parseInput(new DeadlineReader(html, deadline), "");
      attributesDropped = manyAttributes && dropsAttributes(doc, html);
      return doc;
    }

    /**
     * jsoup(1.23.2)이 브라우저와 다르게 읽는 것으로 알려진 꼴이 있는지 — svg·math 의 글자 요소 바로 안의 CDATA, svg 밖의 {@code
     * <foreignObject>}, {@code <name>} 을 품은 applet·marquee·object(안에 {@code <name>} 이 열려 있으면 이들의 닫는
     * 태그를 무시한다), svg 안에서 {@code </math>} 없이 닫힌 math(그 안의 {@code </foreignObject>} 를 Chromium 은
     * 무시한다). 뒤의 코드가 글자로 묻힐 수 있는데 정상 문서에는 없는 꼴이라, 바로 읽으려 하지 않고 빠졌을 수 있다고 알린다(Chromium 148 과 무작위 대조로
     * 찾음).
     */
    private static boolean mayMisread(Document doc) {
      return doc.nodeStream(CDataNode.class).anyMatch(Collector::hidesTag)
          || doc.getElementsByTag("foreignObject").stream()
              .anyMatch(el -> Parser.NamespaceHtml.equals(el.tag().namespace()))
          || anyInside(
              doc,
              el -> el.nameIs("math") && el.endSourceRange().isImplicit(),
              el -> el.nameIs("svg"))
          || anyInside(
              doc,
              el -> el.nameIs("name"),
              el -> el.nameIs("applet") || el.nameIs("marquee") || el.nameIs("object"));
    }

    /** {@code outer} 안에 {@code inner} 가 있는지 — 요소마다 조상을 거슬러 오르면 깊은 문서에서 느려 한 번만 훑는다. */
    private static boolean anyInside(
        Document doc, Predicate<Element> inner, Predicate<Element> outer) {
      var search =
          new NodeVisitor() {
            int open; // 지금 들어와 있는 outer 수
            boolean found;

            @Override
            public void head(Node node, int depth) {
              if (!(node instanceof Element el)) return;
              found |= open > 0 && inner.test(el);
              if (outer.test(el)) open++;
            }

            @Override
            public void tail(Node node, int depth) {
              if (node instanceof Element el && outer.test(el)) open--;
            }
          };
      doc.traverse(search);
      return search.found;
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
      for (Element el : doc.getElementsByTag(alias)) rename(doc, el, "select");
      if (straddlesForeign(doc)) markCut();
    }

    /**
     * 닫는 자리가 달라질 수 있는데({@link #mayStayOpen}) svg·math 안팎에 걸친 select 가 있는지 — 그림이 열린 채 남아야 뒤의 태그를 다르게
     * 읽는다. 가장 바깥 select 만 본다 — 안쪽이 걸리면 바깥도 걸리고, 겹친 만큼 되풀이해 훑지 않는다.
     */
    private static boolean straddlesForeign(Document doc) {
      var search =
          new NodeVisitor() {
            int selects; // 지금 들어와 있는 select 수
            int foreigns; // 지금 들어와 있는 svg·math 수
            boolean found;

            @Override
            public void head(Node node, int depth) {
              if (node.nameIs("svg") || node.nameIs("math")) foreigns++;
              if (!node.nameIs("select")) return;
              if (selects++ == 0 && !found && node instanceof Element el)
                found = mayStayOpen(el) && (foreigns > 0 || el.selectFirst("svg, math") != null);
            }

            @Override
            public void tail(Node node, int depth) {
              if (node.nameIs("svg") || node.nameIs("math")) foreigns--;
              if (node.nameIs("select")) selects--;
            }
          };
      doc.traverse(search);
      return search.found;
    }

    /** 브라우저는 select 안에서 {@code <select>}·{@code <input>} 을 만나면 바깥 select 를 닫지만 대신 이름은 열린 채 남는다. */
    private static boolean mayStayOpen(Element select) {
      return select.selectFirst("* select, input") != null;
    }

    /** 요소 이름을 바꾼다 — {@link Element#tagName(String)} 은 바꿀 때마다 문서까지 거슬러 올라가 깊은 문서에서 느리다. */
    private static void rename(Document doc, Element el, String name) {
      Parser parser = doc.parser();
      el.tag(parser.tagSet().valueOf(name, el.tag().namespace(), parser.settings()));
    }

    /** 태그 이름·속성 값·글자를 고쳐 쓴다. */
    private void rewrite(Document doc, UnaryOperator<String> edit) {
      doc.forEachNode(
          node -> {
            checkTime();
            switch (node) {
              case Element el -> {
                String name = edit.apply(el.tagName());
                if (!name.equals(el.tagName())) rename(doc, el, name);
                for (Attribute a : el.attributes()) {
                  checkTime();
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

    /** 읽은 문서를 한 번 훑으며 태그·속성별로 섹션 후보를 나눠 담는다(문서 순서). */
    private void collect(Document doc, int depth) {
      String at = place(depth);
      for (Element el : doc.getAllElements()) {
        checkTime();
        String tag = el.normalName();
        if (tag.equals("noscript") && !inert) collectNoscript(ownText(el), depth);

        // [스크립트] — 외부 스크립트는 주소만, 인라인은 본문 그대로
        if (tag.equals("script")) {
          for (String raw : scriptAddresses(el)) {
            // data: 스크립트는 주소가 곧 코드라 인라인 본문처럼 통째로 싣는다(전체 상한만 받는다).
            scripts.add(at + "외부: " + asBrowserUrl(raw));
          }
          // 주소가 있어도 본문을 싣는다 — HTML 은 href 를, SVG 는 src 를 무시하고 본문을 돌린다.
          String body = ownText(el);
          if (!body.isBlank()) scripts.add(at + body.strip());
        }

        // [이벤트 속성]·[javascript: 주소]·[data: 문서] — 모든 요소의 속성
        for (Attribute a : el.attributes()) {
          checkTime();
          String key = a.getKey().toLowerCase(Locale.ROOT);
          String label = at + "<" + Texts.headUtf16(el.tagName(), TAG_NAME_KEEP) + "> " + key + "=";
          if (isEvent(key)) {
            events.add(label + oneLineCode(a.getValue()));
          } else {
            addActiveAddress(
                key.equals(FRAME_ATTRS.get(tag)), key, label, asBrowserUrl(a.getValue()));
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
              String content = refreshContent(el.attr("content"));
              if (content.toLowerCase(Locale.ROOT).contains("data:")) markEmbeddedDocument();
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

    /** {@code <noscript>} 의 글자도 HTML 로 읽어 담는다 — 돌지 않는 내용이지만 판단에 보탠다. 그 안의 noscript 는 다시 열지 않는다. */
    private void collectNoscript(String html, int depth) {
      if (html.isBlank()) return;
      inert = true;
      try {
        collectParsed(parse(html), html, depth);
      } catch (RuntimeException e) {
        scanLightly(html, depth);
      } finally {
        inert = false;
      }
    }

    /**
     * 요소 바로 안의 글자만({@code <math>} 안의 script 는 data 가 아니라 글자로 읽힌다) — jsoup 의 data()·wholeText() 는 안쪽
     * 요소까지 모아, 수없이 겹친 script 마다 되풀이하면 시간과 크기가 제곱으로 는다. 안쪽 script 는 제 차례에 싣는다.
     */
    private static String ownText(Element el) {
      StringBuilder sb = new StringBuilder();
      for (Node child : el.childNodes()) {
        if (child instanceof DataNode data) sb.append(data.getWholeData());
        else if (child instanceof TextNode text) sb.append(text.getWholeText());
      }
      return sb.toString();
    }

    /** srcdoc 안의 HTML 도 같은 신호로 싣는다. 너무 깊으면 읽지 않고 빠졌다고 알린다. */
    private void scanSrcdoc(String html, int depth) {
      markEmbeddedDocument();
      if (depth > MAX_SRCDOC_DEPTH) markCut();
      else if (scannedSrcdocs.add(new Srcdoc(depth, html, inert))) scan(html, depth);
    }

    /**
     * 스크립트 주소와 data: 문서를 각 섹션에 싣는다. {@code values} 는 ; 로 나눈 목록(animate)이라 항목마다 판정하고, 하나라도 걸리면 값 전체를
     * 싣는다. {@code data:image/svg+xml} 은 그림에 흔해 프레임 요소에 넣은 것만 문서로 본다 — 거기서는 안의 스크립트가 돈다.
     *
     * @param framed 다른 문서를 끼우는 속성({@link #FRAME_ATTRS})의 값인지
     */
    private void addActiveAddress(boolean framed, String key, String label, String url) {
      List<String> items =
          key.equals("values")
              ? Arrays.stream(url.split(";")).map(ScriptDigest::asBrowserUrl).toList()
              : List.of(url);
      if (items.stream().anyMatch(HtmlScriptRules::isScriptUrl)) jsUrls.add(label + url);
      boolean framedSvg = framed && FRAMED_SVG.matcher(url).lookingAt();
      if (framedSvg || items.stream().anyMatch(HtmlScriptRules::isDataDocument)) {
        markEmbeddedDocument();
        dataDocs.add(label + keepExecutable(url));
      }
    }

    /** 실행되는 값은 {@value #EXECUTABLE_KEEP}자까지 두고, 넘치면 앞뒤를 반씩 남기고 빠졌다고 적는다 — 앞을 채워 뒤의 코드를 숨기지 못하게. */
    private String keepExecutable(String value) {
      if (value.length() <= EXECUTABLE_KEEP) return value;
      markCut();
      return headAndTail(value, EXECUTABLE_KEEP / 2, EXECUTABLE_KEEP / 2, "…(중략)…");
    }

    /** 섹션을 이어 붙이고 전체 상한을 지킨다. */
    Result toResult() {
      StringBuilder sb = new StringBuilder();
      appendSection(sb, "[스크립트]", scripts);
      appendSection(sb, "[이벤트 속성]", events);
      appendSection(sb, "[javascript: 주소]", jsUrls);
      appendSection(sb, "[data: 문서 — 열면 스크립트가 돌 수 있음]", dataDocs);
      appendSection(sb, "[폼·입력]", forms, formInputs);
      appendSection(sb, "[프레임·이동]", frames, metaRefresh, bases);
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

  /** 원문에 적힌 값이 코드가 도는 주소(javascript:·data: 문서)인지 — 문자 참조로 적은 것도 본다. */
  private static boolean isCodeAddress(String raw) {
    String url = asBrowserUrl(Parser.unescapeEntities(raw, true));
    return HtmlScriptRules.isScriptUrl(url) || HtmlScriptRules.isDataDocument(url);
  }

  /** 이벤트 속성의 이름인지(소문자). */
  private static boolean isEvent(String key) {
    return key.startsWith("on") && key.length() > 2;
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

  /** 자동 이동 값을 정리한다 — 시간과 주소를 줄바꿈으로만 갈라도 {@code 0https://…} 로 붙지 않게 한다. */
  private static String refreshContent(String raw) {
    return asBrowserUrl(REFRESH_GAP.matcher(raw).replaceFirst("$1 "));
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
  @SafeVarargs
  private static void appendSection(StringBuilder sb, String title, Collection<String>... groups) {
    List<String> lines = Arrays.stream(groups).flatMap(Collection::stream).toList();
    if (lines.isEmpty()) return;
    if (!sb.isEmpty()) sb.append("\n\n");
    sb.append(title);
    for (String line : lines) {
      sb.append("\n- ").append(LINE_BREAK.matcher(line).replaceAll("\n  "));
    }
  }

  /** 문서 밖 주소인지 — http(s)·프로토콜 상대(//)만 본다. 상대 경로는 같은 문서 묶음, data: 는 문서 안 자원이라 뺀다. */
  private static boolean isOutside(String url) {
    return OUTSIDE_URL.matcher(url).lookingAt();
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
