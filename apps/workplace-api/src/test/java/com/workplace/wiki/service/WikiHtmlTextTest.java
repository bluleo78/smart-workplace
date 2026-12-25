package com.workplace.wiki.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/** WikiHtmlText.extractStructured — 제목·목록·이미지 구조를 남기고 읽지 못하는 내용을 표시하는지 검증(WP-2632). */
class WikiHtmlTextTest {

  private static final Duration SLOW_LIMIT = Duration.ofSeconds(15);

  @Test
  void extractStructured_keepsHeadingsListsAndMarksUnreadable() {
    String html =
        "<!doctype html><html><head><style>.card{color:red}</style></head><body>"
            + "<h2>고객사 카드</h2>"
            + "<div class=\"card\"><h3>A 제조</h3><p>MES 연동 완료, 4분기 확장 협의 중</p></div>"
            + "<div class=\"card\"><h3>B 물류</h3><p>파일럿 지연 — 데이터 품질 문제</p></div>"
            + "<canvas id=\"c\"></canvas><script>draw()</script></body></html>";
    assertThat(WikiHtmlText.extractStructured(html))
        .isEqualTo(
            "## 고객사 카드\n### A 제조\nMES 연동 완료, 4분기 확장 협의 중\n### B 물류\n"
                + "파일럿 지연 — 데이터 품질 문제\n[스크립트로 그리는 내용 — 읽지 못함]");
  }

  @Test
  void extractStructured_listItemsAndImages() {
    String html = "<ul><li>하나</li><li>둘<ul><li>안</li></ul></li></ul><img alt=\"차트\"><img src=x>";
    assertThat(WikiHtmlText.extractStructured(html))
        .isEqualTo("- 하나\n- 둘\n  - 안\n[이미지: 차트]\n[이미지]");
  }

  @Test
  void extractStructured_prettyPrintedHtmlKeepsPrefixOnTextLine() {
    String html =
        "<h2>\n  제목\n</h2>\n<ul>\n  <li>\n    하나\n    <ul>\n      <li>\n        둘\n"
            + "        <ul>\n          <li>\n            셋\n          </li>\n        </ul>\n"
            + "      </li>\n    </ul>\n  </li>\n</ul>";
    assertThat(WikiHtmlText.extractStructured(html)).isEqualTo("## 제목\n- 하나\n  - 둘\n    - 셋");
  }

  @Test
  void extractStructured_svgTextNotLeakedButMarked() {
    assertThat(WikiHtmlText.extractStructured("<p>글</p><svg><text>숨김</text></svg>"))
        .isEqualTo("글\n[스크립트로 그리는 내용 — 읽지 못함]");
  }

  @Test
  void extractStructured_noUnreadableMarkWhenOnlyText() {
    assertThat(WikiHtmlText.extractStructured("<p>글</p>")).isEqualTo("글");
  }

  @Test
  void extractStructured_titleFirstLine() {
    assertThat(WikiHtmlText.extractStructured("<title>제목</title>")).isEqualTo("제목");
    assertThat(WikiHtmlText.extractStructured("<title>제목</title><p>글</p>")).isEqualTo("제목\n글");
  }

  /** 최종 리뷰 — head 의 스크립트가 빈 div 에 그리는 문서도 읽지 못함 표시가 붙는다. */
  @Test
  void extractStructured_headScriptMarksUnreadable() {
    String html = "<head><script src=echarts.js></script></head><body><div id=c></div></body>";
    assertThat(WikiHtmlText.extractStructured(html)).isEqualTo("[스크립트로 그리는 내용 — 읽지 못함]");
  }

  /** 최종 리뷰 — 항목 안 이미지는 항목 줄에 남는다. */
  @Test
  void extractStructured_imageStaysInsideItem() {
    assertThat(WikiHtmlText.extractStructured("<ul><li><img alt=로고>회사</li></ul>"))
        .isEqualTo("- [이미지: 로고] 회사");
  }

  /** 최종 리뷰 — 자기 글자 없이 중첩 목록만 든 항목도 바깥 표지 줄을 남겨 깊이를 지킨다. */
  @Test
  void extractStructured_textlessOuterItemKeepsDepth() {
    assertThat(WikiHtmlText.extractStructured("<ul><li>가</li><li><ul><li>나</li></ul></li></ul>"))
        .isEqualTo("- 가\n-\n  - 나");
  }

  @Test
  void extractStructured_nullOrBlank() {
    assertThat(WikiHtmlText.extractStructured(null)).isEmpty();
    assertThat(WikiHtmlText.extractStructured("  ")).isEmpty();
  }

  /** 항목 안 장식용 블록(빈 div·p)이 닫혀도 항목 표지를 잃지 않는다(WP-2632 code-review). */
  @Test
  void extractStructured_decorativeBlockInsideItemKeepsMarker() {
    String html =
        "<ul><li><div class=\"dot\"></div>항목 A</li><li><p></p><ul><li>하위</li></ul></li></ul>";
    assertThat(WikiHtmlText.extractStructured(html)).isEqualTo("- 항목 A\n-\n  - 하위");
  }

  /** WP-3585 — 마감을 넘긴 문서의 가벼운 훑기: 줄 구조를 남기고 문자 참조를 푼다. 속성 값은 새지 않는다. */
  @Test
  void extractLightly_keepsTextAndLines() {
    assertThat(
            WikiHtmlText.extract(
                "<title>제목</title><p>가 &amp; 나</p><p title=\"새는 글자\">다<br>라</p><td>1</td><td>2</td>",
                past()))
        .isEqualTo("제목\n가 & 나\n다\n라\n1 2");
  }

  @Test
  void extractLightly_hidesScriptStyleCommentsAndAttributes() {
    assertThat(
            WikiHtmlText.extract(
                "<p>앞</p><SCRIPT>if(a<b)x('<p>숨김</p>')</SCRIPT><style>숨김</style><!-- <p>숨김</p> -->"
                    + "<svg><text>숨김</text></svg><template>숨김</template><noscript>숨김</noscript>"
                    + "<iframe>숨김</iframe><object>숨김</object><a title='1>숨김'>뒤</a>",
                past()))
        .isEqualTo("앞\n뒤");
    assertThat(WikiHtmlText.extract("<p>글</p>수식 a < b", past())).isEqualTo("글\n수식 a < b");
    // 안이 없는 <svg/> 뒤의 글자는 남는다.
    assertThat(WikiHtmlText.extract("<svg/><p>글</p>", past())).isEqualTo("글");
    assertThat(WikiHtmlText.extractStructured("<p>글</p><canvas></canvas>", past()))
        .isEqualTo("글\n[스크립트로 그리는 내용 — 읽지 못함]");
  }

  /** WP-3585 — 브라우저처럼 "--!>" 로 닫힌 주석도 거기서 끝난다. 먼저 나온 쪽이 끝이다. */
  @Test
  void extractLightly_commentEndsWithBang() {
    assertThat(WikiHtmlText.extract("<p>a</p><!-- x --!>보임", past())).isEqualTo("a\n보임");
    assertThat(WikiHtmlText.extract("<!-- x --!>가<!-- y -->나", past())).isEqualTo("가나");
    assertThat(WikiHtmlText.extract("<!-- x -->가<!-- y --!>나", past())).isEqualTo("가나");
    assertThat(WikiHtmlText.extract("<!--!> 숨김 -->보임", past())).isEqualTo("보임");
    assertThat(WikiHtmlText.extract("<!---->가<!-->나", past())).isEqualTo("가나");
  }

  /** WP-3585 — 훑기로 넘어간 까닭은 남기되 문서 내용은 로그에 남기지 않는다. */
  @Test
  void extractLightly_logsReasonWithoutContent() {
    String slow = "<p>비밀</p>" + "<table><b>".repeat(500_000);
    Logger logger = (Logger) LoggerFactory.getLogger(WikiHtmlText.class);
    ListAppender<ILoggingEvent> appender = new ListAppender<>();
    appender.start();
    logger.addAppender(appender);
    try {
      // 읽는 도중 마감이 지나는 문서 — 남는 줄은 하나다.
      WikiHtmlText.extract(slow, System.nanoTime() + Duration.ofMillis(200).toNanos());
      // 처음부터 시간이 없던 문서(앞 블록이 다 썼을 때)는 블록마다 같은 경고를 남기지 않는다.
      WikiHtmlText.extract("<p>비밀</p>", past());
    } finally {
      logger.detachAppender(appender);
    }
    assertThat(appender.list).hasSize(1);
    assertThat(appender.list.getFirst().getFormattedMessage())
        .contains("UncheckedIOException", String.valueOf(slow.length()))
        .doesNotContain("비밀");
    // 예외를 통째로 넘기면 메시지에 내용이 섞일 수 있다.
    assertThat(appender.list.getFirst().getThrowableProxy()).isNull();
  }

  /** WP-3585 — jsoup 이 제곱으로 느려지는 문서도 정해진 시간 안에 글자가 나온다. */
  @Test
  void extract_manyAttributes_finishesInTime() {
    for (int count : new int[] {60_000, 300_000}) {
      StringBuilder html = new StringBuilder();
      for (int i = 0; i < count; i++) html.append("<body a").append(i).append("=x>");
      html.append("<p>찾을 글자</p>");
      assertThat(assertTimeoutPreemptively(SLOW_LIMIT, () -> WikiHtmlText.extract(html.toString())))
          .isEqualTo("찾을 글자");
    }
  }

  /** WP-3585 — 가벼운 훑기는 닫히지 않은 구조가 되풀이돼도 길이에 비례한다. */
  @Test
  void extractLightly_linear() {
    for (String unit :
        new String[] {
          "<!--", "<!-- --!>", "<svg>", "<svg></svg>", "<a b='", "<", "&", "<p>", "</", "<script>"
        }) {
      String html = unit.repeat(5_000_000 / unit.length());
      assertTimeoutPreemptively(
          Duration.ofSeconds(5), () -> WikiHtmlText.extract(html, past()), unit);
    }
  }

  /** 이미 지난 마감 — jsoup 을 거치지 않고 바로 가벼운 훑기로 간다. */
  private static long past() {
    return System.nanoTime() - 1;
  }
}
