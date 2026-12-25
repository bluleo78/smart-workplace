package com.workplace.messaging.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.messaging.service.OpenGraphParser.OgMeta;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

/** WP-874: 고정 HTML 에서 og → twitter → title/description 순서·상대 이미지 절대화·길이 상한. */
class OpenGraphParserTest {

  private static OgMeta parse(String html) {
    return OpenGraphParser.parse(
        html.getBytes(StandardCharsets.UTF_8), "UTF-8", "https://example.com/blog/post");
  }

  @Test
  void openGraph_wins_and_relativeImage_absolutized() {
    OgMeta m =
        parse(
            """
            <html><head><title>문서 제목</title>
            <meta property="og:title" content="  OG   제목 ">
            <meta property="og:description" content="OG 설명">
            <meta property="og:site_name" content="예제">
            <meta property="og:image" content="/img/cover.png">
            <meta name="twitter:title" content="트위터 제목">
            </head><body></body></html>""");
    assertThat(m.title()).isEqualTo("OG 제목");
    assertThat(m.description()).isEqualTo("OG 설명");
    assertThat(m.siteName()).isEqualTo("예제");
    assertThat(m.imageUrl()).isEqualTo("https://example.com/img/cover.png");
  }

  @Test
  void fallsBack_to_twitter_then_title_and_metaDescription() {
    OgMeta tw =
        parse(
            """
            <head><meta name="twitter:title" content="트위터 제목">
            <meta name="twitter:image" content="https://cdn.example.com/a.jpg"></head>""");
    assertThat(tw.title()).isEqualTo("트위터 제목");
    assertThat(tw.imageUrl()).isEqualTo("https://cdn.example.com/a.jpg");

    OgMeta plain =
        parse(
            """
            <head><title>그냥 제목</title><meta name="description" content="그냥 설명"></head>""");
    assertThat(plain.title()).isEqualTo("그냥 제목");
    assertThat(plain.description()).isEqualTo("그냥 설명");
    assertThat(plain.siteName()).isNull();
    assertThat(plain.imageUrl()).isNull();
  }

  @Test
  void noTitle_and_nonHttpImage_ignored() {
    OgMeta m =
        parse(
            """
            <head><meta property="og:image" content="javascript:alert(1)"></head>""");
    assertThat(m.title()).isNull();
    assertThat(m.imageUrl()).isNull();
  }

  @Test
  void long_values_cut() {
    String longTitle = "가".repeat(400);
    String longDesc = "나".repeat(800);
    OgMeta m =
        parse(
            "<head><meta property=\"og:title\" content=\""
                + longTitle
                + "\"><meta property=\"og:description\" content=\""
                + longDesc
                + "\"><meta property=\"og:site_name\" content=\""
                + "다".repeat(200)
                + "\"></head>");
    assertThat(m.title()).hasSize(OpenGraphParser.MAX_TITLE);
    assertThat(m.description()).hasSize(OpenGraphParser.MAX_DESCRIPTION);
    assertThat(m.siteName()).hasSize(OpenGraphParser.MAX_SITE);
  }

  /**
   * 읽기 한도를 넘는 페이지(약 0.9MB). 되풀이된 {@code <body>} 태그의 속성은 body 하나에 쌓여 jsoup 이 제곱으로 느려진다(태그 하나는
   * 512개까지만 읽으므로 나눠 적는다).
   */
  static byte[] heavyPage() {
    StringBuilder html = new StringBuilder("<html><head><title>제목</title></head><body>");
    for (int i = 0; i < 60_000; i++) html.append("<body a").append(i).append("=x>");
    return html.append("본문</body></html>").toString().getBytes(StandardCharsets.UTF_8);
  }

  /** 한도에서 끊고, 먼저 읽은 제목으로도 미리보기를 만들지 않는다(WP-3595). */
  @Test
  void tooManyAttributes_stopsInTime_noPreview() {
    byte[] page = heavyPage();

    long start = System.nanoTime();
    OgMeta m = OpenGraphParser.parse(page, null, "https://example.com/");
    long elapsedMs = (System.nanoTime() - start) / 1_000_000;

    assertThat(m.title()).isNull();
    assertThat(m.description()).isNull();
    assertThat(m.siteName()).isNull();
    assertThat(m.imageUrl()).isNull();
    // 한도 2초 + 느린 CI 여유 — 한도가 없으면 약 30초 넘게 걸린다.
    assertThat(elapsedMs).isLessThan(10_000);
  }

  @Test
  void emptyBody_noTitle() {
    assertThat(OpenGraphParser.parse(new byte[0], null, "https://example.com/").title()).isNull();
  }

  @Test
  void charset_fromMeta_whenHeaderMissing() {
    byte[] eucKr =
        "<html><head><meta charset=\"euc-kr\"><title>한글 제목</title></head></html>"
            .getBytes(java.nio.charset.Charset.forName("EUC-KR"));
    assertThat(OpenGraphParser.parse(eucKr, null, "https://example.com/").title())
        .isEqualTo("한글 제목");
  }
}
