package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.junit.jupiter.api.Test;

/** BoundedHtml — 마감 안에서는 jsoup 과 같은 결과, 마감이 지나면 오류(WP-3585). */
class BoundedHtmlTest {

  private static final List<String> SAMPLES =
      List.of("<td>칸</td>", "<style>a{}</style><p>글", "<p <b>깨진</i> 태그<div", "<body class=x><p>글");

  @Test
  void parse_sameAsJsoup() {
    for (String html : SAMPLES) {
      assertThat(BoundedHtml.parse(html, BoundedHtml.deadline()).outerHtml())
          .isEqualTo(Jsoup.parse(html).outerHtml());
    }
  }

  @Test
  void parseBodyFragment_sameAsJsoup() {
    for (String html : SAMPLES) {
      assertThat(BoundedHtml.parseBodyFragment(html, BoundedHtml.deadline()).outerHtml())
          .isEqualTo(Jsoup.parseBodyFragment(html).outerHtml());
    }
  }

  @Test
  void parseBytes_sameAsJsoup() throws IOException {
    record Input(byte[] bytes, String charset) {}
    Charset eucKr = Charset.forName("EUC-KR");
    String page = "<html><head><title>한글 제목</title></head><body>글</body></html>";
    List<Input> inputs =
        List.of(
            new Input(page.getBytes(StandardCharsets.UTF_8), "UTF-8"),
            new Input(page.getBytes(eucKr), "EUC-KR"),
            // 헤더 charset 이 없으면 meta·BOM 으로 판단한다(WP-3595).
            new Input(("<meta charset=\"euc-kr\">" + page).getBytes(eucKr), null),
            // jsoup 이 charset 을 찾으려 처음 읽는 분량을 넘어, 알아낸 charset 으로 다시 읽는 큰 문서.
            new Input(
                ("<meta charset=\"euc-kr\">" + page + "<p>글</p>".repeat(20_000)).getBytes(eucKr),
                null),
            new Input(("\uFEFF" + page).getBytes(StandardCharsets.UTF_8), null));
    for (Input in : inputs) {
      Document bounded =
          BoundedHtml.parse(
              in.bytes(), in.charset(), "https://example.com/", BoundedHtml.deadline());
      Document plain =
          Jsoup.parse(new ByteArrayInputStream(in.bytes()), in.charset(), "https://example.com/");
      assertThat(bounded.outerHtml()).isEqualTo(plain.outerHtml());
      assertThat(bounded.title()).isEqualTo("한글 제목");
    }
  }

  @Test
  void parseBytes_timeUp_throws() {
    long past = System.nanoTime() - 1;
    byte[] html = "<p>글</p>".getBytes(StandardCharsets.UTF_8);
    assertThatThrownBy(() -> BoundedHtml.parse(html, null, "https://example.com/", past))
        .isInstanceOf(UncheckedIOException.class);
  }

  @Test
  void parse_timeUp_throws() {
    long past = System.nanoTime() - 1;
    assertThatThrownBy(() -> BoundedHtml.parse("<p>글</p>", past))
        .isInstanceOf(UncheckedIOException.class);
    assertThatThrownBy(() -> BoundedHtml.parseBodyFragment("<p>글</p>", past))
        .isInstanceOf(UncheckedIOException.class);
  }
}
