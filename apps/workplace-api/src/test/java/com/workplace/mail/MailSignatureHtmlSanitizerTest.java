package com.workplace.mail;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.workplace.mail.exception.MailValidationException;
import com.workplace.mail.service.MailSignatureHtmlSanitizer;
import java.time.Duration;
import org.jsoup.nodes.Element;
import org.junit.jupiter.api.Test;

/**
 * 메일 서명 HTML 정리기(WP-1517) 단위 — 스크립트·이벤트 속성 제거, 글꼴·색 style 보존과 위험한 CSS 제거, font·표 속성 보존, 링크 프로토콜 제한,
 * 빈 서명 판정.
 */
class MailSignatureHtmlSanitizerTest {

  private final MailSignatureHtmlSanitizer sanitizer = new MailSignatureHtmlSanitizer();

  private String clean(String html) {
    return MailSignatureHtmlSanitizer.toHtml(sanitizer.clean(html));
  }

  @Test
  void clean_tooSlow_rejected() {
    // 읽는 시간이 길이의 제곱으로 늘어나는 5MB 입력(WP-3585).
    String slow = "<table><b>".repeat(500_000);

    assertTimeoutPreemptively(
        Duration.ofSeconds(15),
        () ->
            assertThatThrownBy(() -> sanitizer.clean(slow))
                .isInstanceOf(MailValidationException.class)
                .hasMessage("서명의 서식이 너무 복잡해 저장할 수 없습니다. 서식을 줄여 다시 시도해 주세요"));
  }

  @Test
  void script_iframe_style블록_이벤트속성을_지운다() {
    String out =
        clean("<p onclick=\"x\">a<script>1</script></p><style>p{}</style><iframe></iframe>");

    assertThat(out).isEqualTo("<p>a</p>");
  }

  @Test
  void 글꼴_색_style은_남기고_위험한_CSS는_뺀다() {
    String out =
        clean(
            "<span style=\"font-family:Malgun Gothic;color:#1F4E79;position:fixed;"
                + "background:url(javascript:1)\">x</span>");

    assertThat(out).isEqualTo("<span style=\"font-family:Malgun Gothic;color:#1F4E79\">x</span>");
  }

  @Test
  void 허용_속성이라도_url_expression_값은_뺀다() {
    String out =
        clean(
            "<p style=\"background-color:expression(alert(1));border:1px solid red;"
                + "width:u\\72l(x)\">y</p>");

    assertThat(out).isEqualTo("<p style=\"border:1px solid red\">y</p>");
  }

  @Test
  void font태그와_표_속성을_남긴다() {
    String out =
        clean(
            "<table width=\"400\" cellpadding=\"0\"><tr><td valign=\"top\">"
                + "<font color=\"red\" face=\"Arial\">x</font></td></tr></table>");

    assertThat(out).contains("<table width=\"400\" cellpadding=\"0\">");
    assertThat(out).contains("<td valign=\"top\">");
    assertThat(out).contains("<font color=\"red\" face=\"Arial\">x</font>");
  }

  @Test
  void 링크는_http_https_mailto_tel만() {
    assertThat(clean("<a href=\"javascript:alert(1)\">x</a>")).isEqualTo("<a>x</a>");
    assertThat(clean("<a href=\"https://a.com\">x</a>"))
        .isEqualTo("<a href=\"https://a.com\">x</a>");
    assertThat(clean("<a href=\"tel:0212345678\">x</a>"))
        .isEqualTo("<a href=\"tel:0212345678\">x</a>");
    assertThat(clean("<a href=\"mailto:a@b.com\">x</a>"))
        .isEqualTo("<a href=\"mailto:a@b.com\">x</a>");
  }

  @Test
  void img_src는_그대로_받고_판단은_이미지_처리기에_맡긴다() {
    String out = clean("<img src=\"data:image/png;base64,AAAA\" width=\"10\" onerror=\"x\">");

    assertThat(out).isEqualTo("<img src=\"data:image/png;base64,AAAA\" width=\"10\">");
  }

  @Test
  void 글자도_이미지도_없으면_빈칸() {
    Element blank = sanitizer.clean("<p>&nbsp;</p><p></p>");
    assertThat(MailSignatureHtmlSanitizer.isBlank(blank)).isTrue();

    assertThat(MailSignatureHtmlSanitizer.isBlank(sanitizer.clean("<p>홍</p>"))).isFalse();
    assertThat(MailSignatureHtmlSanitizer.isBlank(sanitizer.clean("<p><img src=\"x\"></p>")))
        .isFalse();
    assertThat(MailSignatureHtmlSanitizer.isBlank(sanitizer.clean(""))).isTrue();
  }

  @Test
  void 음수_margin_padding_text_indent는_뺀다() {
    String out =
        clean(
            "<p style=\"margin-top:-40px;margin:0 -2em;padding-left:-.5em;text-indent:-9999px;"
                + "margin-left:4px;padding:2px 4px;border-top:1px solid #ccc\">x</p>");

    assertThat(out)
        .isEqualTo("<p style=\"margin-left:4px;padding:2px 4px;border-top:1px solid #ccc\">x</p>");
  }

  @Test
  void 크기는_px_퍼센트_em이고_상한_안일_때만_남긴다() {
    String out =
        clean(
            "<div style=\"width:5000px;height:100vh;max-width:calc(100% + 900px)\">a</div>"
                + "<div style=\"width:120%;height:60em\">b</div>"
                + "<div style=\"width:800px;height:auto;max-width:100%\">c</div>"
                + "<img src=\"x\" style=\"width:120px;height:4.5em\">");

    assertThat(out)
        .isEqualTo(
            "<div>a</div><div>b</div>"
                + "<div style=\"width:800px;height:auto;max-width:100%\">c</div>"
                + "<img src=\"x\" style=\"width:120px;height:4.5em\">");
  }

  @Test
  void width_height_속성도_상한을_넘으면_뺀다() {
    String out =
        clean(
            "<img src=\"x\" width=\"5000\" height=\"60\">"
                + "<table width=\"100%\" height=\"-5\"><tr><td width=\"200%\">y</td></tr></table>");

    assertThat(out).contains("<img src=\"x\" height=\"60\">");
    assertThat(out).contains("<table width=\"100%\">");
    assertThat(out).contains("<td>y</td>");
  }

  @Test
  void 크기는_pt도_받고_600pt까지만_남긴다() {
    // WP-1726: Outlook 붙여넣은 서명은 표·칸 폭을 pt 로 준다(600pt = 800px).
    String out =
        clean(
            "<table style=\"width:600pt\"><tr><td style=\"width:120.5pt;height:12pt\">a</td>"
                + "<td style=\"width:601pt\">b</td></tr></table>");

    assertThat(out).contains("<table style=\"width:600pt\">");
    assertThat(out).contains("<td style=\"width:120.5pt;height:12pt\">a</td>");
    assertThat(out).contains("<td>b</td>");
  }

  @Test
  void 붙여넣은_서명의_스크립트와_on속성은_남지_않는다() {
    String out =
        clean(
            "<table onclick=\"x()\"><tr><td style=\"font-family:'Malgun Gothic';font-size:10pt\""
                + " onmouseover=\"y()\">홍길동<script>alert(1)</script></td></tr></table>");

    assertThat(out)
        .doesNotContain("script")
        .doesNotContain("onclick")
        .doesNotContain("onmouseover");
    assertThat(out).contains("font-family:'Malgun Gothic';font-size:10pt");
  }
}
