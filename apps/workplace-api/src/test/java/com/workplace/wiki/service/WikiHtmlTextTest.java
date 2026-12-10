package com.workplace.wiki.service;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** WikiHtmlText.extractStructured — 제목·목록·이미지 구조를 남기고 읽지 못하는 내용을 표시하는지 검증(WP-2632). */
class WikiHtmlTextTest {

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
}
