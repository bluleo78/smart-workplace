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

  /** WP-2632 후속 — 읽지 못함 표시는 그림을 그리는 자리에만, iframe 은 별도 표시. */
  @Test
  void unreadableMarkOnlyWhereScriptDraws() {
    String mark = "[스크립트로 그리는 내용 — 읽지 못함]";
    String embed = "[외부 삽입 내용 — 읽지 못함]";
    // 글자 없는 svg 아이콘·데이터 script·빈 type 아닌 JSON 은 표시 없음
    assertThat(WikiHtmlText.extractStructured("<p>글</p><svg><path d='M0 0'/></svg>"))
        .isEqualTo("글");
    assertThat(
            WikiHtmlText.extractStructured(
                "<p>글</p><script type=\"application/json\">{\"a\":1}</script>"
                    + "<script type=\"importmap\">{}</script><div id='x'></div>"))
        .isEqualTo("글");
    // 토글 script 만 있으면(빈 컨테이너 없음) 표시 없음
    assertThat(
            WikiHtmlText.extractStructured(
                "<button id='b'>열기</button><div id='p'>내용</div>"
                    + "<script>document.getElementById('b').onclick=function(){}</script>"))
        .doesNotContain(mark);
    // 라벨 달린 svg 차트
    assertThat(WikiHtmlText.extractStructured("<p>글</p><svg><text>3분기</text></svg>"))
        .endsWith(mark);
    // 실행 script + 빈 컨테이너(id 또는 class), type 변형 포함
    assertThat(
            WikiHtmlText.extractStructured(
                "<div id='chart'></div><script>new Chart('chart',{})</script>"))
        .endsWith(mark);
    assertThat(
            WikiHtmlText.extractStructured(
                "<figure class='chart'></figure><script type='text/javascript; charset=utf-8'>1</script>"))
        .endsWith(mark);
    assertThat(
            WikiHtmlText.extractStructured(
                "<div class='c'></div><script type='text/babel'>1</script>"))
        .endsWith(mark);
    assertThat(WikiHtmlText.extractStructured("<canvas id='c'></canvas>")).endsWith(mark);
    // iframe 은 별도 표시
    assertThat(WikiHtmlText.extractStructured("<p>글</p><iframe src='x'></iframe>"))
        .isEqualTo("글\n" + embed);
  }

  /** WP-2632 후속 — img alt 의 줄바꿈·연속 공백은 한 칸으로 접어 이미지 표시가 한 줄로 남는다. */
  @Test
  void imageAltWhitespaceFolded() {
    assertThat(WikiHtmlText.extractStructured("<img alt=\"매출\n   막대  차트\">"))
        .isEqualTo("[이미지: 매출 막대 차트]");
  }

  /** WP-2632 후속 — 항목 안 둘째 이미지와 뒤 글자는 같은 항목 줄에 잇는다. */
  @Test
  void secondImageInItemStaysOnItemLine() {
    assertThat(
            WikiHtmlText.extractStructured(
                "<ul><li><img alt='가'><img alt='나'>설명</li><li>다음</li></ul>"))
        .isEqualTo("- [이미지: 가] [이미지: 나] 설명\n- 다음");
  }
}
