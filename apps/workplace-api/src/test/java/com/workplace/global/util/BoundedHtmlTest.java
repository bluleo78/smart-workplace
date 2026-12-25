package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.UncheckedIOException;
import java.util.List;
import org.jsoup.Jsoup;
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
  void parse_timeUp_throws() {
    long past = System.nanoTime() - 1;
    assertThatThrownBy(() -> BoundedHtml.parse("<p>글</p>", past))
        .isInstanceOf(UncheckedIOException.class);
    assertThatThrownBy(() -> BoundedHtml.parseBodyFragment("<p>글</p>", past))
        .isInstanceOf(UncheckedIOException.class);
  }
}
