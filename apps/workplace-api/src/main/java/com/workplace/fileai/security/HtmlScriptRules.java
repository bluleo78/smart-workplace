package com.workplace.fileai.security;

import com.workplace.file.service.MimeNormalizer;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * HTML 파일·스크립트 판정 규칙(WP-1262). 웹 {@code htmlHasScripts}·{@code canonicalMime}/{@code isGenericMime}
 * 과 같은 규칙을 Java 로 옮긴 것이다 — 두 쪽이 같은 예시 JSON({@code htmlHasScripts.cases.json})으로 시험돼 어긋나지 않는다.
 *
 * <p>판정은 {@code <script>}·하위 프레임 요소, 태그 안 인라인 이벤트 속성({@link HtmlEventAttrScanner}), 스크립트 주소, meta
 * refresh 중 하나라도 있으면 참이다. 거짓이면 노트 HTML 의 보안 점검이 아예 돌지 않으므로 놓친 꼴은 점검 없는 실행이 된다(WP-3510).
 *
 * <p>엄밀한 파서가 아니다. 드문 거짓 양성은 점검 1회가 늘 뿐이다. 모든 판정은 수 MB 의 신뢰 불가 입력에서 선형 시간이어야 한다 — 백트래킹이 제곱이 되는 정규식을
 * 쓰지 않는다. 요소 정규식의 {@code \s} 는 Java 가 ASCII 공백만 보고 JS 는 유니코드 공백도 보지만, 브라우저가 태그 이름 뒤에서 나누는 공백은 ASCII
 * 라 실제 차이는 없다.
 */
public final class HtmlScriptRules {

  private HtmlScriptRules() {}

  /** {@code <script>} 요소 — 뒤에 공백·{@code >}·{@code /} 가 와야 한다({@code <scripts>} 제외). */
  private static final Pattern SCRIPT_TAG =
      Pattern.compile("<script[\\s>/]", Pattern.CASE_INSENSITIVE);

  /**
   * 스크립트가 도는 {@code data:} 문서(HTML·XML·XSL·{@code +xml}). {@code data:image/svg+xml} 은 그림·파비콘에 흔해
   * 일부러 잡지 않는다.
   */
  private static final String DATA_DOCUMENT =
      "data:[\\x00-\\x20]*(?:text/(?:html|xml|xsl)|application/(?:[a-z0-9.-]+\\+)?xml)";

  private static final String SCRIPT_SCHEME = "(?:java|vb)script:";

  /** 스크립트 주소 꼴 — {@link #SCRIPT_SCHEME} 와 {@link #DATA_DOCUMENT}. */
  private static final String ACTIVE_ADDRESS = "(?:" + SCRIPT_SCHEME + "|" + DATA_DOCUMENT + ")";

  private static final Pattern SCRIPT_URL =
      Pattern.compile(SCRIPT_SCHEME, Pattern.CASE_INSENSITIVE);

  private static final Pattern DATA_DOCUMENT_URL =
      Pattern.compile(DATA_DOCUMENT, Pattern.CASE_INSENSITIVE);

  /**
   * 속성 값 첫머리의 스크립트 주소. {@link #decodeUrlChars} 로 푼 글자에 쓴다. 주소 앞의 공백·제어 문자는 브라우저가 버린다. 두 번째 공백 묶음은
   * 따옴표 뒤에만 둔다 — 두 묶음이 붙어 있으면 공백이 긴 입력에서 제곱 시간이 된다.
   */
  private static final Pattern ACTIVE_URL =
      Pattern.compile(
          "=[\\x00-\\x20]*(?:[\"'][\\x00-\\x20]*)?" + ACTIVE_ADDRESS, Pattern.CASE_INSENSITIVE);

  /**
   * {@code <animate values="#a;data:…">} 는 목록의 뒤 항목도 주소가 된다(WP-3510). {@code ;} 는 본문({@code
   * &nbsp;JavaScript: 입문})에도 흔해 {@link #ANIMATE_TAG} 가 있는 문서에서만 본다.
   */
  private static final Pattern LISTED_ACTIVE_URL =
      Pattern.compile(";[\\x00-\\x20]*" + ACTIVE_ADDRESS, Pattern.CASE_INSENSITIVE);

  private static final Pattern ANIMATE_TAG = Pattern.compile("<animate", Pattern.CASE_INSENSITIVE);

  /** meta refresh — 클릭 없이 다른 문서(data: 등)로 넘어간다. {@link #decodeUrlChars} 로 푼 글자에 쓴다. */
  private static final Pattern META_REFRESH =
      Pattern.compile(
          "http-equiv[\\x00-\\x20]*=[\\x00-\\x20]*(?:[\"'][\\x00-\\x20]*)?refresh",
          Pattern.CASE_INSENSITIVE);

  /** 하위 프레임(WP-1290) — srcdoc·data: 문서 안에서 스크립트가 돌 수 있다. */
  private static final Pattern FRAME_TAG =
      Pattern.compile("<(?:iframe|frame|object|embed)[\\s>/]", Pattern.CASE_INSENSITIVE);

  /** 숫자 문자 참조({@code &#106;}·{@code &#x6a;}, 끝 {@code ;} 는 없어도 된다). */
  private static final Pattern NUMERIC_REF =
      Pattern.compile("&#(x[0-9a-f]+|[0-9]+);?", Pattern.CASE_INSENSITIVE);

  /** 주소를 가릴 때 쓰는 이름 참조. */
  private static final Pattern NAMED_REF =
      Pattern.compile("&(tab|newline|colon|sol|plus|semi);", Pattern.CASE_INSENSITIVE);

  /** 브라우저가 주소에서 지우는 글자 — 어디에 있든 탭·LF·CR. 요지({@link ScriptDigest})도 쓴다. */
  static final Pattern URL_WHITESPACE = Pattern.compile("[\\t\\n\\r]");

  /**
   * 스크립트가 든 HTML 인지 — 웹 {@code htmlHasScripts} 와 같다. 요소·인라인 이벤트 속성({@link HtmlEventAttrScanner})·
   * 스크립트 주소·meta refresh 중 하나라도 있으면 참.
   */
  public static boolean hasScripts(String html) {
    if (html == null || html.isEmpty()) return false;
    if (SCRIPT_TAG.matcher(html).find()
        || FRAME_TAG.matcher(html).find()
        || HtmlEventAttrScanner.hasEventAttr(html)) return true;
    String decoded = decodeUrlChars(html);
    return ACTIVE_URL.matcher(decoded).find()
        || (ANIMATE_TAG.matcher(html).find() && LISTED_ACTIVE_URL.matcher(decoded).find())
        || META_REFRESH.matcher(decoded).find();
  }

  /** 브라우저가 읽는 꼴로 정리한 주소가 누르면 스크립트가 도는 {@code javascript:}·{@code vbscript:} 인지. */
  static boolean isScriptUrl(String url) {
    return SCRIPT_URL.matcher(url).lookingAt();
  }

  /** 브라우저가 읽는 꼴로 정리한 주소가 스크립트가 도는 {@code data:} 문서인지 — 요지({@link ScriptDigest})와 같은 형식 규칙을 쓴다. */
  static boolean isDataDocument(String url) {
    return DATA_DOCUMENT_URL.matcher(url).lookingAt();
  }

  /**
   * 주소 판정 전에 브라우저가 푸는 것을 푼다(WP-1290) — 숫자 문자 참조, {@code &Tab;}·{@code &NewLine;}·{@code &colon;}·
   * {@code &sol;}·{@code &plus;}·{@code &semi;}, 그리고 주소 안 탭·줄바꿈(지운다). 웹 {@code decodeUrlChars} 와
   * 같다.
   */
  private static String decodeUrlChars(String html) {
    // 문자 참조는 & 가 있을 때만 푼다. 탭·줄바꿈 지우기는 늘 한다 — script 글자 사이에 낄 수 있다.
    String referred = html.indexOf('&') < 0 ? html : decodeCharRefs(html);
    return URL_WHITESPACE.matcher(referred).replaceAll("");
  }

  /** 숫자 문자 참조를 먼저, 이어서 주소를 가릴 때 쓰는 이름 참조를 푼다. */
  private static String decodeCharRefs(String html) {
    String decoded =
        NUMERIC_REF
            .matcher(html)
            .replaceAll(
                m -> {
                  String code = m.group(1);
                  long n;
                  try {
                    n =
                        code.charAt(0) == 'x' || code.charAt(0) == 'X'
                            ? Long.parseLong(code.substring(1), 16)
                            : Long.parseLong(code);
                  } catch (NumberFormatException e) {
                    return Matcher.quoteReplacement(m.group());
                  }
                  return n > 0 && n <= 0x10FFFF
                      ? Matcher.quoteReplacement(Character.toString((int) n))
                      : Matcher.quoteReplacement(m.group());
                });
    return NAMED_REF
        .matcher(decoded)
        .replaceAll(
            m ->
                switch (m.group(1).toLowerCase(Locale.ROOT)) {
                  case "tab" -> "\t";
                  case "newline" -> "\n";
                  case "sol" -> "/";
                  case "plus" -> "+";
                  case "semi" -> ";";
                  default -> ":";
                });
  }

  /** HTML 파일인지 — 규칙은 {@link MimeNormalizer#isHtml} 한 곳에 둔다(드라이브 HTML 상한과 같은 판정). */
  public static boolean isHtml(String mime, String filename) {
    return MimeNormalizer.isHtml(mime, filename);
  }
}
