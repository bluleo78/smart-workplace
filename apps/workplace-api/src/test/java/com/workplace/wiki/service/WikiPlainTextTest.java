package com.workplace.wiki.service;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * 노트 본문 → 평문 추출(WP-1243). WP-1240(페이지 스타일·스타일 컨테이너)·WP-1242(HTML 블록) 본문 모양마다 글자만 남는지, 마크다운·멘션·코드
 * 블록이 예전 미리보기·검색과 같게 다뤄지는지 본다.
 */
class WikiPlainTextTest {

  @Test
  void empty_for_null_and_blank() {
    assertThat(WikiPlainText.fromMarkdown(null)).isEmpty();
    assertThat(WikiPlainText.fromMarkdown(" \n\t ")).isEmpty();
    assertThat(WikiPlainText.fromMarkdownKeepingLines(null)).isEmpty();
  }

  /** WP-1240 — 페이지 스타일은 CSS 째, 스타일 컨테이너·span 은 태그만 지우고 안 글자는 남긴다. */
  @Test
  void drops_page_style_and_unwraps_styled_containers() {
    String md =
        "<style data-wp-style>\n.card{color:red}\n#x > p { margin: 0 }\n</style>\n\n"
            + "<div class=\"card\" style=\"padding:8px\">\n\n## 매출 보고\n\n"
            + "이번 달 <span class=\"badge\" style=\"color:#0a0\">좋음</span>\n\n</div>\n\n"
            + "<section class=\"wrap\">\n\n<article>\n\n- 항목 하나\n\n</article>\n\n</section>";
    String out = WikiPlainText.fromMarkdown(md);
    assertThat(out).isEqualTo("매출 보고 이번 달 좋음 항목 하나");
    assertThat(out).doesNotContain("div", "card", "style", "span", "color", "section", "<", ">");
  }

  /**
   * WP-1305 — 선택 서식 도구의 저장 형식. 정렬 감싸개 {@code <div align>}·밑줄·색 {@code <span style>} 은 태그만 빠지고 글자는
   * 남는다(검색·AI 요약 입력에 태그 글자가 새지 않고 내용도 잃지 않는다).
   */
  @Test
  void unwraps_align_wrappers_and_format_spans() {
    String md =
        "<div align=\"center\">\n\n## 가운데 제목\n\n"
            + "<span style=\"text-decoration: underline; color: var(--wiki-text-red, #dc2626)\">빨강 밑줄</span>"
            + "\n\n</div>\n\n- <div align=\"right\">\n\n  오른쪽 항목\n\n  </div>";
    assertThat(WikiPlainText.fromMarkdown(md)).isEqualTo("가운데 제목 빨강 밑줄 오른쪽 항목");
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md)).isEqualTo("## 가운데 제목\n빨강 밑줄\n- 오른쪽 항목");
    assertThat(
            WikiPlainText.fromMarkdownKeepingLines(
                "- a\n- <div align=\"right\">\n\n  오른쪽 항목\n\n  </div>\n- c"))
        .isEqualTo("- a\n- 오른쪽 항목\n- c");
  }

  /** 닫는 태그가 없는 스타일(앞부분만 잘라 읽은 본문)은 끝까지 지운다. */
  @Test
  void unclosed_style_is_dropped_to_the_end() {
    assertThat(WikiPlainText.fromMarkdown("앞 글\n\n<STYLE data-wp-style>\n.a{color:red}"))
        .isEqualTo("앞 글");
  }

  /**
   * WP-1242 — HTML 블록의 소스(태그·CSS·스크립트 글자)는 검색에 걸리지 않는다. WP-2632 부터 블록의 보이는 글자(제목·본문 글자)는 그 자리에 남는다.
   * 앞뒤 글자도 남는다.
   */
  @Test
  void html_embed_keeps_visible_text_but_drops_source() {
    String md =
        "앞 문단\n\n```html-embed\n<!doctype html><html><head><title>차트</title>"
            + "<style>body{margin:0}</style></head><body><canvas id=\"c\"></canvas>"
            + "<script>new Chart(document.getElementById('c'))</script>숨은글자</body></html>\n```\n\n뒤 문단";
    String out = WikiPlainText.fromMarkdown(md);
    assertThat(out).isEqualTo("앞 문단 차트 숨은글자 뒤 문단");
    assertThat(out).doesNotContain("Chart", "margin", "canvas", "<", "html-embed");
  }

  /** 소스에 백틱 3개가 있어 펜스가 더 긴 HTML 블록(웹 htmlEmbedFence), 목록 안 HTML 블록도 소스는 빼고 보이는 글자만 남긴다(WP-2632). */
  @Test
  void long_fence_and_list_nested_html_embeds_keep_visible_text() {
    String longFence = "가\n\n````html-embed\n<pre>```코드```</pre>\n<p>소스</p>\n````\n\n나";
    assertThat(WikiPlainText.fromMarkdown(longFence)).isEqualTo("가 ```코드``` 소스 나");
    String inList = "- 항목\n  ```html-embed\n  <b>소스</b>\n  ```\n- 다음";
    assertThat(WikiPlainText.fromMarkdown(inList)).isEqualTo("항목 소스 다음");
  }

  /** 닫는 펜스 없이 끝난 HTML 블록(링크 미리보기가 앞 4000자만 읽은 경우)도 끝까지 지운다. */
  @Test
  void unclosed_html_embed_is_dropped_to_the_end() {
    assertThat(WikiPlainText.fromMarkdown("소개 글\n\n```html-embed\n<div>소스 앞부분")).isEqualTo("소개 글");
  }

  /** 일반 코드 블록은 펜스 줄만 빼고 내용 글자를 남긴다(예전 검색이 원문으로 코드도 찾았다). 코드 안의 html-embed 예시 줄은 HTML 블록이 아니다. */
  @Test
  void keeps_text_of_other_code_blocks() {
    assertThat(WikiPlainText.fromMarkdown("설명\n\n```java\nint total = a*b*c;\n```\n\n끝"))
        .isEqualTo("설명 int total = a*b*c; 끝");
    String example = "````markdown\n```html-embed\n<b>예시</b>\n```\n````";
    assertThat(WikiPlainText.fromMarkdown(example)).contains("예시");
  }

  /** 코드 속 꺾쇠는 HTML 이 아니다 — 인라인 코드의 <style>·<!-- 가 뒤 글자를 끝까지 지우지 않고, 코드 블록 속 태그 글자도 남는다. */
  @Test
  void html_inside_code_is_kept_as_text() {
    assertThat(WikiPlainText.fromMarkdown("`<style>` 태그를 쓴다.\n\n뒤 문단 `<!--` 주석\n\n끝 글자"))
        .isEqualTo("<style> 태그를 쓴다. 뒤 문단 <!-- 주석 끝 글자");
    assertThat(WikiPlainText.fromMarkdown("예시\n\n```html\n<script>run()</script>\n```\n\n끝"))
        .isEqualTo("예시 <script>run()</script> 끝");
  }

  /** 마크다운 표기 — 링크 미리보기(WP-895)가 지우던 것과 같다. */
  @Test
  void strips_markdown_like_the_link_preview() {
    String md =
        "# 제목\n> 인용 문장\n\n| 열1 | 열2 |\n| --- | --- |\n| 가 | 나 |\n\n---\n- [x] 끝낸 일\n"
            + "![그림](a.png) <u>밑줄</u> [링크](https://x.y) **굵게** *기울임* ~~취소~~ `코드`";
    assertThat(WikiPlainText.fromMarkdown(md))
        .isEqualTo("제목 인용 문장 열1 열2 가 나 끝낸 일 그림 밑줄 링크 굵게 기울임 취소 코드");
  }

  /** 멘션 토큰(마크다운·표 HTML 폴백 칩·이스케이프 형태)은 숫자 id 라 지운다. */
  @Test
  void removes_mention_tokens() {
    String md =
        "<@12> 님께 <#issue:34> 와 <#page:5> 참고\n\n"
            + "| <span data-mtype=\"USER\" data-id=\"7\">&lt;@7&gt;</span> | 담당 |";
    assertThat(WikiPlainText.fromMarkdown(md)).isEqualTo("님께 와 참고 담당");
  }

  /** 비교식·엔티티 — 태그가 아닌 꺾쇠는 남기고, 엔티티는 글자로 푼다. 글자로 쓴 &lt;div&gt; 는 글자다. */
  @Test
  void keeps_comparisons_and_unescapes_entities() {
    assertThat(WikiPlainText.fromMarkdown("조건 a<b 이면\n결과 c>d, 값 &amp; 글자 &lt;div&gt;"))
        .isEqualTo("조건 a<b 이면 결과 c>d, 값 & 글자 <div>");
  }

  /** HTML 주석은 내용째 지운다. */
  @Test
  void drops_html_comments() {
    assertThat(WikiPlainText.fromMarkdown("가 <!-- 숨김 --> 나")).isEqualTo("가 나");
  }

  /** 줄 구조 유지 판(AI 요약) — 줄 안 공백은 접고 빈 줄은 하나로. */
  @Test
  void keeping_lines_variant_keeps_line_breaks() {
    String md =
        "<style data-wp-style>.a{}</style>\n\n# 회의\n\n\n첫  줄\n\n<div class=\"x\">\n\n둘째 줄\n\n</div>";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md)).isEqualTo("# 회의\n첫 줄\n둘째 줄");
  }

  /** WP-2499 — 요약 입력은 목록 깊이를 2칸 들여쓰기로 남긴다. */
  @Test
  void keepingLines_preserves_list_depth_with_two_space_indent() {
    String md =
        "- 스토리지\n  - SAN LUN passthrough\n    - 티베로 TAC\n  - 스토리지 암호화\n    - 구현 진행중\n- 네트워크";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md))
        .isEqualTo(
            "- 스토리지\n  - SAN LUN passthrough\n    - 티베로 TAC\n  - 스토리지 암호화\n    - 구현 진행중\n- 네트워크");
  }

  @Test
  void keepingLines_depth_is_relative_for_four_space_and_tab_indent() {
    String md = "* 컴퓨트\n    * zconverter?\n\t\t* veeam\n    * cmp 연계 지원\n1. 공통";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md))
        .isEqualTo("- 컴퓨트\n  - zconverter?\n    - veeam\n  - cmp 연계 지원\n- 공통");
  }

  @Test
  void keepingLines_keeps_heading_markers_and_strips_inline_marks() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("## 결정\n- **배포** 확정\n  - [x] 공지"))
        .isEqualTo("## 결정\n- 배포 확정\n  - [x] 공지");
  }

  /** 펜스 안의 "- 코드 줄" 은 목록 항목이 아니라 코드 글자 그대로라 깊이 없이 남는다. */
  @Test
  void keepingLines_does_not_turn_fenced_code_lines_into_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("```\n  - 코드 줄\n```\n- 항목"))
        .isEqualTo("- 코드 줄\n- 항목");
  }

  @Test
  void keepingLines_continuation_paragraph_is_not_a_list_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- 항목\n\n  이어지는   문단\n- 다음"))
        .isEqualTo("- 항목\n  이어지는 문단\n- 다음");
  }

  @Test
  void keepingLines_flush_left_paragraph_after_blank_line_ends_the_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n- b\n\n일반 문단"))
        .isEqualTo("- a\n- b\n일반 문단");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n\n일반 문단")).isEqualTo("- a\n일반 문단");
  }

  @Test
  void keepingLines_empty_item_swallows_empty_continuations_before_the_first_text() {
    assertThat(
            WikiPlainText.fromMarkdownKeepingLines(
                "- <span></span>\n  <span></span>\n  <span></span>\n  내용"))
        .isEqualTo("- 내용");
  }

  @Test
  void keepingLines_hard_break_continuation_stays_indented() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- 항목\n이어짐\n- 다음"))
        .isEqualTo("- 항목\n  이어짐\n- 다음");
  }

  @Test
  void keepingLines_continuation_is_indented_under_the_current_item_depth() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- 가\n  - 나\n    이어짐\n- 다"))
        .isEqualTo("- 가\n  - 나\n    이어짐\n- 다");
  }

  @Test
  void keepingLines_no_double_space_when_leading_text_was_removed() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- <span style=\"color:red\">빨강</span> 글"))
        .isEqualTo("- 빨강 글");
  }

  @Test
  void keepingLines_normalizes_decomposed_hangul_to_nfc() {
    String nfd = java.text.Normalizer.normalize("- 테넌트 컨셉", java.text.Normalizer.Form.NFD);
    assertThat(WikiPlainText.fromMarkdownKeepingLines(nfd)).isEqualTo("- 테넌트 컨셉");
  }

  @Test
  void fromMarkdown_single_line_output_is_unchanged_for_lists() {
    assertThat(WikiPlainText.fromMarkdown("- 가\n  - 나\n## 다")).isEqualTo("가 나 다");
  }

  /** 한 줄 백틱 묶음은 인라인 코드라 펜스가 아니다 — 뒤 목록의 깊이가 유지돼야 한다. */
  @Test
  void keepingLines_one_line_backtick_span_does_not_open_a_fence() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("```a``` 끝\n- 가\n  - 나"))
        .isEqualTo("``a`` 끝\n- 가\n  - 나");
  }

  /** 본문에 섞인 자리표시 글자(원문·HTML 엔티티)는 가짜 표시가 되지 않는다 — 들여쓰기가 폭발하면 안 된다. */
  @Test
  void keepingLines_injected_marker_chars_do_not_become_marks() {
    String raw = "\uE0B0\uFFFF 글";
    String entity = "&#xE0B0;&#xFFFF; 글";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(raw)).isEqualTo("\uFFFF 글");
    assertThat(WikiPlainText.fromMarkdownKeepingLines(entity)).isEqualTo("\uFFFF 글");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- 가\n" + entity))
        .isEqualTo("- 가\n  \uFFFF 글");
    String many = (raw + "\n").repeat(5000) + (entity + "\n").repeat(5000);
    assertThat(WikiPlainText.fromMarkdownKeepingLines(many).length()).isLessThan(60_000);
  }

  /** 빈 항목은 지워지고 그 아래 하위 항목은 한 단계 올라온다 — 윗 항목의 자식으로 잘못 붙지 않게. */
  @Test
  void keepingLines_children_of_an_empty_item_shift_up_one_level() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- A\n- <@12>\n  - 결정: 배포 연기\n- B"))
        .isEqualTo("- A\n- 결정: 배포 연기\n- B");
    assertThat(
            WikiPlainText.fromMarkdownKeepingLines(
                "- A\n- <@12>\n  - 가\n    - 나\n  - 다\n- B\n  - 라"))
        .isEqualTo("- A\n- 가\n  - 나\n- 다\n- B\n  - 라");
  }

  /** 빈 줄만으로는 목록이 끝나지 않는다 — 빈 줄이 둘이어도 깊이가 유지된다. */
  @Test
  void keepingLines_two_blank_lines_do_not_reset_list_depth() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- 회의\n\n\n  - 일정 확정"))
        .isEqualTo("- 회의\n  - 일정 확정");
  }

  /** 복원 들여쓰기는 6단계까지만 — 깊은 개요가 입력 상한을 먹지 않게. */
  @Test
  void keepingLines_caps_restored_indent_depth() {
    StringBuilder md = new StringBuilder();
    for (int i = 0; i < 12; i++) {
      md.append("  ".repeat(i)).append("- 단계").append(i).append('\n');
    }
    String out = WikiPlainText.fromMarkdownKeepingLines(md.toString());
    assertThat(out)
        .contains("\n" + "  ".repeat(5) + "- 단계5")
        .contains("\n" + "  ".repeat(5) + "- 단계11");
    assertThat(out).doesNotContain("  ".repeat(6) + "- ");
  }

  /** ATX 닫는 # 은 제목 글자가 아니다. */
  @Test
  void keepingLines_strips_atx_closing_sequence() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("## 일정 ##\n### C# ###\n## C#"))
        .isEqualTo("## 일정\n### C#\n## C#");
  }

  /** 빈 할 일 항목 {@code - [ ]} 의 줄바꿈이 먹혀 다음 항목과 한 줄로 붙으면 안 된다. */
  @Test
  void keepingLines_empty_task_item_does_not_swallow_the_newline() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n- [ ]\n- next"))
        .isEqualTo("- a\n- next");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- [x] 완료\n- [ ] 할 일"))
        .isEqualTo("- [x] 완료\n- [ ] 할 일");
  }

  /** 전각 공백뿐인 항목도 빈 항목이다 — 표시줄은 지워지고 하위 항목은 한 단계 올라온다. */
  @Test
  void keepingLines_item_with_only_ideographic_space_is_empty() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- A\n- \u3000\n  - 하위\n- B"))
        .isEqualTo("- A\n- 하위\n- B");
  }

  /** 하위 목록 뒤 빈 줄과 윗 항목 내용 열의 문단은 그 윗 항목에 딸린다(번호 목록은 내용 열이 3). */
  @Test
  void keepingLines_paragraph_after_sublist_stays_with_matching_upper_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - b\n\n  a의 문단\n- c"))
        .isEqualTo("- a\n  - b\n  a의 문단\n- c");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("1. 가\n   - 나\n\n   가의 문단\n2. 다"))
        .isEqualTo("- 가\n  - 나\n  가의 문단\n- 다");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - b\n\n일반 문단"))
        .isEqualTo("- a\n  - b\n일반 문단");
  }

  /** 항목 안의 들여쓴 제목은 목록을 끝내지 않는다 — 뒤 하위 항목의 깊이가 유지된다. */
  @Test
  void keepingLines_indented_heading_does_not_end_the_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  ## 소제목\n  - 하위"))
        .isEqualTo("- a\n  ## 소제목\n  - 하위");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n## 제목\n- b"))
        .isEqualTo("- a\n## 제목\n- b");
  }

  /** 글자 없이 줄 끝에 표시만 있는 항목({@code -})도 항목이다. */
  @Test
  void keepingLines_bare_marker_at_line_end_is_an_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n-\n  - 하위\n- b"))
        .isEqualTo("- a\n- 하위\n- b");
  }

  /** 엔티티 줄바꿈({@code &#10;})은 풀린 뒤 가짜 줄이 되지 않고 공백이 된다. */
  @Test
  void keepingLines_decoded_newline_entity_does_not_create_a_line() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - b&#10;- c"))
        .isEqualTo("- a\n  - b - c");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - b&#13;&#10;c"))
        .isEqualTo("- a\n  - b c");
  }

  /** 문단 바로 뒤의 표시뿐인 줄은 빈 항목이 아니다(CommonMark: 빈 항목은 문단을 끊지 못한다) — 뒤 글자가 항목이 되면 안 된다. */
  @Test
  void keepingLines_bare_marker_right_after_a_paragraph_is_not_an_item() {
    for (String marker : new String[] {"-", "*", "+", "1.", "1)"}) {
      assertThat(WikiPlainText.fromMarkdownKeepingLines("제목\n" + marker + "\n본문"))
          .doesNotContain("- 본문");
    }
    // 문서 맨 앞·빈 줄 뒤·열린 목록 안에서는 계속 항목이다.
    assertThat(WikiPlainText.fromMarkdownKeepingLines("-\n  - 하위")).isEqualTo("- 하위");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("문단\n\n-\n  - 하위")).isEqualTo("문단\n- 하위");
  }

  /** 항목 내용 열보다 덜 들여쓴 제목은 목록을 끝낸다 — 뒤 문단이 항목에 딸리지 않는다. */
  @Test
  void keepingLines_heading_indented_less_than_item_content_ends_the_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n\n ## 제목\n본문"))
        .isEqualTo("- a\n## 제목\n본문");
  }

  /** 항목 안에 남는 들여쓴 제목은 빈 항목 하위 올리기를 끊지 않는다. */
  @Test
  void keepingLines_indented_heading_inside_item_keeps_lifting_children_of_empty_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- <span></span>\n  ## h\n  - child"))
        .isEqualTo("## h\n- child");
  }

  /** 탭은 다음 4의 배수 칸까지 — {@code -\tfoo} 의 내용 열은 4 다. */
  @Test
  void keepingLines_tab_after_marker_advances_to_tab_stop() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("-\tfoo\n\n    문단")).isEqualTo("- foo\n  문단");
  }

  /** 표시 뒤 줄바꿈을 건너 다음 줄의 {@code [x]} 를 할 일 상자로 읽지 않는다. */
  @Test
  void keepingLines_task_box_does_not_match_across_newline() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("-\n[x] 텍스트")).contains("[x] 텍스트");
  }

  /** 유니코드 줄 구분자 엔티티도 공백이 된다. */
  @Test
  void keepingLines_decoded_unicode_line_separator_becomes_space() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - b&#x2028;- c&#x85;d&#x2029;e"))
        .isEqualTo("- a\n  - b - c d e");
  }

  /** 번호 항목 아래 하위 항목과 문단이 같은 소속 기준을 쓴다. */
  @Test
  void child_and_paragraph_under_ordered_item_share_one_membership_rule() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("1. 가\n  - 나\n\n  문단"))
        .isEqualTo("- 가\n  - 나\n  문단");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("1. 가\n   - 나\n\n   문단"))
        .isEqualTo("- 가\n  - 나\n  문단");
  }

  /** 1칸 들여쓴 항목은 하위가 아니라 형제다. */
  @Test
  void one_space_indented_item_is_a_sibling() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n - b")).isEqualTo("- a\n- b");
  }

  /** 뒤 공백만 있는 빈 항목을 지워도 뒤따르는 문단은 남는다. */
  @Test
  void blank_item_with_trailing_spaces_keeps_following_paragraph() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("-   \n\n  문단")).isEqualTo("- 문단");
  }

  /** 제목 바로 다음 줄은 빈 줄 뒤 문단처럼 자기 들여쓰기로 소속을 가른다. */
  @Test
  void unindented_line_right_after_nested_heading_leaves_the_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  ## h\n본문"))
        .isEqualTo("- a\n  ## h\n본문");
    // 들여쓴 줄은 여전히 항목 안
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  ## h\n  본문"))
        .isEqualTo("- a\n  ## h\n  본문");
  }

  /** 목록에 남은 들여쓴 제목은 소속 항목(깊이 1)의 글자 정렬 위치로 들여써 복원된다 — 안 들이면 목록 밖 제목으로 읽힌다. */
  @Test
  void heading_kept_in_list_is_indented_to_its_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - b\n   ## h\n  c"))
        .isEqualTo("- a\n  - b\n  ## h\n  c");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\n  ## h"))
        .isEqualTo("- a\n  ## h");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  ## x &amp; y"))
        .isEqualTo("- a\n  ## x & y");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  ## <span></span>\n- b"))
        .isEqualTo("- a\n- b");
  }

  /** 날것의 줄 구분 글자(NEL·LS·PS)는 가짜 줄이 아니라 공백이 된다(요약 경로만 — 검색 색인 fromMarkdown 결과는 그대로). */
  @Test
  void raw_line_separator_chars_do_not_make_fake_lines() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\u2028- b")).isEqualTo("- a - b");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\u2029- b")).isEqualTo("- a - b");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\u0085- b")).isEqualTo("- a - b");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("가 나\u0085다")).isEqualTo("가 나 다");
    // 검색 색인 경로는 줄 구분 글자를 건드리지 않는다
    assertThat(WikiPlainText.fromMarkdown("- a\u2028- b")).isEqualTo("a\u2028- b");
  }

  /** 홀로 쓰인 CR(옛 맥 줄 끝)은 줄바꿈으로 읽어 목록 깊이를 그대로 남긴다. */
  @Test
  void lone_carriage_return_is_a_line_break() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\r  - b\r- c"))
        .isEqualTo("- a\n  - b\n- c");
  }

  /** 지워질 빈 항목에 딸린 이어지는 줄도 한 단계 올린다. */
  @Test
  void continuation_of_removed_empty_item_is_lifted() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- <span></span>\n  ## h\n  text"))
        .isEqualTo("## h\ntext");
    // 들여쓴 줄이 4칸이면 제목이 아니라 글자라(CommonMark 들여쓴 코드) 빈 항목에 합쳐지므로, 하위 항목 뒤 문단으로 확인한다.
    assertThat(
            WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\n    - b\n\n    text"))
        .isEqualTo("- a\n  - b\n  text");
    // 빈 줄 없이 이어지는 줄(느슨한 이음)도 같다.
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\n    - b\n  text"))
        .isEqualTo("- a\n  - b\n    text");
  }

  /** 빈 항목을 합칠 때 이어지는 줄의 깊이가 같아야 한다 — 윗 항목에 딸린 줄을 삼키지 않는다(WP-2502). */
  @Test
  void continuation_of_parent_after_removed_empty_child_stays_with_parent() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\n\n  text"))
        .isEqualTo("- a\n  text");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\n  text"))
        .isEqualTo("- a\n  text");
    // 같은 깊이의 이어지는 줄은 여전히 빈 항목의 내용이다
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\n    text"))
        .isEqualTo("- a\n  - text");
  }

  /** 들여쓰지 않은 여는 펜스는 목록을 끝내고, 소속 열에 닿는 펜스는 목록 안에 남는다(WP-2502). */
  @Test
  void unindented_fence_ends_the_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n```\ncode\n```\n  b"))
        .isEqualTo("- a\ncode\nb");
    // 항목 소속 열에 닿게 들여쓴 펜스는 목록 안 — 뒤 줄도 항목에 딸린다
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  ```\n  code\n  ```\n  b"))
        .isEqualTo("- a\ncode\n  b");
  }

  /** 빈 항목 바로 뒤(빈 줄 없음)의 들여쓰지 않은 게으른 이어짐은 목록을 끝내지 않는다 — 맨 아래 항목은 남는다(WP-2502). */
  @Test
  void lazy_continuation_after_empty_item_keeps_bottom_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- <span></span>\ntext")).isEqualTo("- text");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\n  text"))
        .isEqualTo("- a\n  text");
    // 윗 항목 소속 열에 못 닿는 이어짐도 맨 아래 항목은 남기되 윗 항목에 딸린다
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span></span>\ntext"))
        .isEqualTo("- a\n  text");
    // 펜스·코드 줄을 지나면 빈 항목 바로 뒤가 아니다 — 들여쓰지 않은 펜스가 목록을 끝내 뒤 줄은 목록 밖
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- <span></span>\n```\ncode\n```\ntext"))
        .isEqualTo("code\ntext");
  }

  /**
   * 목록 표시로 시작하는 펜스({@code - ```})는 그 표시가 새 항목이다 — 코드가 그 항목의 글자가 되어 뒤 이어지는 줄이 앞 항목이 아닌 이 항목에 딸린 것으로
   * 읽힌다(WP-2502 리뷰 후속). 빈 코드 블록이면 빈 항목이라 지워진다.
   */
  @Test
  void fence_opened_on_a_list_marker_keeps_the_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n- ```\n  code\n  ```\n  more"))
        .isEqualTo("- a\n- code\n  more");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n- ```js\n  l1\n  l2\n  ```\n- b"))
        .isEqualTo("- a\n- l1\n  l2\n- b");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n- ```\n  ```\n- b"))
        .isEqualTo("- a\n- b");
    // 항목 소속 열에 못 닿는 코드 줄은 항목 글자로 붙이지 않는다
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n- ```\ncode\n```"))
        .isEqualTo("- a\ncode");
    // 검색 색인은 그대로
    assertThat(WikiPlainText.fromMarkdown("- a\n- ```\n  code\n  ```\n  more"))
        .isEqualTo("a code more");
  }

  /** 항목 안 인용 — 인용 표시만 떼고 들여쓰기는 남겨 목록을 끝내지 않는다(인용 펜스 포함). */
  @Test
  void quoted_fence_inside_item_keeps_the_list() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  > ```\n  > code\n  > ```\n  b"))
        .isEqualTo("- a\ncode\n  b");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  > 인용\n- b"))
        .isEqualTo("- a\n  인용\n- b");
    // 검색 색인은 그대로
    assertThat(WikiPlainText.fromMarkdown("- a\n  > ```\n  > code\n  > ```\n  b"))
        .isEqualTo("a code b");
  }

  /** 하위 항목 표시 위에서 연 펜스는 그 표시가 새 항목이라 뒤 이어지는 줄이 그 항목에 딸린다. */
  @Test
  void fence_opened_on_a_nested_marker_is_a_new_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - ```\n    code\n    ```\n    more"))
        .isEqualTo("- a\n  - code\n    more");
  }

  /**
   * 강조·링크 표기만 남은 항목은 뒤 단계에서도 글자가 남아 빈 항목이 아니다 — 뒤 줄은 빈 항목 뒤 줄처럼 윗 항목으로 올라가지 않고 그 항목의 이어지는 줄이다 (남는
   * 표기 글자 모양은 이 테스트가 정하지 않는다).
   */
  @Test
  void markup_only_item_left_by_later_steps_is_not_empty() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - **<span></span>**\n  text"))
        .startsWith("- a\n  - ")
        .endsWith("\n    text");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - [](url)\n  text"))
        .startsWith("- a\n  - ")
        .endsWith("\n    text");
  }

  /** 멘션 칩만 든 항목도 태그만 든 항목처럼 빈 항목이다 — 뒤 줄이 지워질 항목에 합쳐지지 않는다. */
  @Test
  void mention_only_item_is_an_empty_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <@12>\ntext"))
        .isEqualTo("- a\n  text");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - <span><@12></span>\n  text"))
        .isEqualTo("- a\n  text");
  }

  /**
   * 풀면 공백인 엔티티({@code &nbsp;}·{@code &#32;})만 든 항목도 빈 항목이다 — 글자 엔티티({@code &amp;})는 글자라 항목에
   * 남는다(WP-2502 리뷰 후속).
   */
  @Test
  void whitespace_entity_only_item_is_an_empty_item() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - &nbsp;\n  text"))
        .isEqualTo("- a\n  text");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - &#32;\n  text"))
        .isEqualTo("- a\n  text");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - &amp;\n  text"))
        .isEqualTo("- a\n  - &\n    text");
    // 글자로 든 NBSP 도 엔티티와 같게 빈 항목이다
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- a\n  - \u00A0\n  text"))
        .isEqualTo("- a\n  text");
  }

  /** WP-2632 이슈 본문 「재현」 예시 노트 — 이미지·HTML 블록·할 일 상태가 든 노트. */
  private static final String ISSUE_EXAMPLE =
      "# 3분기 영업 회고\n"
          + "이번 분기 신규 계약은 **4건**, 목표 대비 80% 였다. 아래 그림은 지역별 매출이다.\n"
          + "![지역별 매출 막대 차트](https://example.com/files/123/region.png)\n"
          + "## 주요 고객 현황\n"
          + "```html-embed\n"
          + "<!doctype html><html><head><style>.card{border:1px solid #ccc}</style></head><body>\n"
          + "<h2>고객사 카드</h2>\n"
          + "<div class=\"card\"><h3>A 제조</h3><p>MES 연동 완료, 4분기 확장 협의 중</p></div>\n"
          + "<div class=\"card\"><h3>B 물류</h3><p>파일럿 지연 — 데이터 품질 문제</p></div>\n"
          + "<canvas id=\"c\"></canvas><script>new Chart(...data:[12,7]...)</script>\n"
          + "</body></html>\n"
          + "```\n"
          + "## 다음 분기 할 일\n"
          + "- [ ] B 물류 데이터 정제 지원\n"
          + "- [x] A 제조 확장 견적 발송\n";

  /** WP-2632 — 요약 입력은 제목·할 일 상태·이미지 대체 글자·HTML 블록의 구조 보존 글자를 남긴다(이슈 「고칠 방향」 모양 그대로). */
  @Test
  void summaryInput_issueExample() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines(ISSUE_EXAMPLE))
        .isEqualTo(
            "# 3분기 영업 회고\n"
                + "이번 분기 신규 계약은 4건, 목표 대비 80% 였다. 아래 그림은 지역별 매출이다.\n"
                + "[이미지: 지역별 매출 막대 차트]\n"
                + "## 주요 고객 현황\n"
                + "[HTML 블록 시작]\n"
                + "## 고객사 카드\n"
                + "### A 제조\n"
                + "MES 연동 완료, 4분기 확장 협의 중\n"
                + "### B 물류\n"
                + "파일럿 지연 — 데이터 품질 문제\n"
                + "[스크립트로 그리는 내용 — 읽지 못함]\n"
                + "[HTML 블록 끝]\n"
                + "## 다음 분기 할 일\n"
                + "- [ ] B 물류 데이터 정제 지원\n"
                + "- [x] A 제조 확장 견적 발송");
  }

  /** WP-2632 — 검색 평문에는 HTML 블록의 보이는 글자와 이미지 대체 글자가 들어가고, 소스 글자·표시 문구는 들어가지 않는다. */
  @Test
  void searchText_includesEmbedTextAndAlt() {
    String out = WikiPlainText.fromMarkdown(ISSUE_EXAMPLE);
    assertThat(out).contains("MES 연동 완료", "지역별 매출 막대 차트", "파일럿 지연");
    assertThat(out).doesNotContain(".card{", "new Chart(", "<div", "[HTML 블록", "[이미지", "\n");
  }

  /** WP-2632 — HTML 블록에서 뽑은 글자의 마크다운처럼 보이는 글자(*·#·|·엔티티)는 뒤 규칙을 타지 않고 그대로 남는다. */
  @Test
  void htmlEmbedTextKeepsMarkdownLikeChars() {
    String md = "앞\n\n```html-embed\n<p>a*b* #1 | x &amp;lt; y</p>\n```\n";
    assertThat(WikiPlainText.fromMarkdown(md)).isEqualTo("앞 a*b* #1 | x &lt; y");
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md))
        .isEqualTo("앞\n[HTML 블록 시작]\na*b* #1 | x &lt; y\n[HTML 블록 끝]");
  }

  /** WP-2632 — 본문에 자리표시 글자를 직접(원문·엔티티) 넣어도 HTML 블록 글자가 끼워지지 않고 그 글자는 지워진다. */
  @Test
  void strayPlaceholderCharsIgnored() {
    String block = "\n\n```html-embed\n<p>블록</p>\n```\n";
    String raw = "가\uE0E00\uE0E1나\uE0E2\uE0E3" + block;
    String entity = "가&#xE0E0;0&#xE0E1;나&#xE0E2;&#xE0E3;" + block;
    for (String md : new String[] {raw, entity}) {
      assertThat(WikiPlainText.fromMarkdown(md)).isEqualTo("가0나 블록");
      assertThat(WikiPlainText.fromMarkdownKeepingLines(md))
          .isEqualTo("가0나\n[HTML 블록 시작]\n블록\n[HTML 블록 끝]");
    }
    // 블록이 없는 본문의 자리표시 글자도 그냥 지워진다
    assertThat(WikiPlainText.fromMarkdown("가\uE0E00\uE0E1나")).isEqualTo("가0나");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- 가&#xE0E2;나")).isEqualTo("- 가나");
  }

  /** WP-2632 — 대체 글자 없는 이미지는 요약에 [이미지], 검색에는 아무것도 넣지 않는다. 대체 글자의 엔티티는 글자로 푼다. */
  @Test
  void imageWithoutAlt() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("![](u.png)")).isEqualTo("[이미지]");
    assertThat(WikiPlainText.fromMarkdown("![](u.png)")).isEmpty();
    assertThat(WikiPlainText.fromMarkdownKeepingLines("글 ![a &amp; *b*](u.png) 끝"))
        .isEqualTo("글 [이미지: a & *b*] 끝");
    assertThat(WikiPlainText.fromMarkdown("글 ![a &amp; *b*](u.png) 끝")).isEqualTo("글 a & *b* 끝");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- ![](u.png)\n- 다음"))
        .isEqualTo("- [이미지]\n- 다음");
  }

  /** WP-2632 최종 리뷰 — 대체 글자 안 태그·멘션 토큰은 요약·검색에 새지 않는다(태그만 떼고 안 글자는 남김). */
  @Test
  void imageAltTagsAndMentionsStripped() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("![&lt;b&gt;굵&lt;/b&gt; 대체](u.png)"))
        .isEqualTo("[이미지: 굵 대체]");
    String search = WikiPlainText.fromMarkdown("![&lt;b&gt;굵&lt;/b&gt; 대체](u.png)");
    assertThat(search).contains("굵 대체").doesNotContain("<b>", "</b>");
  }

  /** WP-2632 — 요약 입력은 할 일 상태를 남기고 대문자 X 는 x 로 쓴다. 검색은 상자를 지운다. */
  @Test
  void taskBoxUppercaseX() {
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- [X] 끝")).isEqualTo("- [x] 끝");
    assertThat(WikiPlainText.fromMarkdown("- [X] 끝")).isEqualTo("끝");
    assertThat(WikiPlainText.fromMarkdownKeepingLines("- [ ] <b>굵은</b> 일\n  - [x] &amp; 하위"))
        .isEqualTo("- [ ] 굵은 일\n  - [x] & 하위");
  }

  /** WP-2632 — 닫히지 않은 HTML 블록은 HTML 블록이 아니어서 지금처럼 끝까지 지운다(요약·검색 모두). */
  @Test
  void unclosedEmbedStillDropped() {
    String md = "소개 글\n\n```html-embed\n<div>소스 앞부분";
    assertThat(WikiPlainText.fromMarkdown(md)).isEqualTo("소개 글");
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md)).isEqualTo("소개 글");
  }

  /** WP-2632 — 목록 항목 안 HTML 블록은 항목 들여쓰기에 맞춰 끼워져 목록을 깨지 않는다. */
  @Test
  void embedInListItem() {
    String inList = "- 항목\n  ```html-embed\n  <b>소스</b>\n  ```\n- 다음";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(inList))
        .isEqualTo("- 항목\n  [HTML 블록 시작]\n  소스\n  [HTML 블록 끝]\n- 다음");
    assertThat(WikiPlainText.fromMarkdown(inList)).isEqualTo("항목 소스 다음");
  }

  /** HTML 블록 안 멘션 토큰은 검색·요약 모두에서 지운다(WP-2632 code-review). */
  @Test
  void htmlEmbedMentionTokensRemoved() {
    String md = "앞\n\n```html-embed\n<p>담당 &lt;@42&gt; 확인</p>\n```\n";
    assertThat(WikiPlainText.fromMarkdown(md)).contains("담당").doesNotContain("@42");
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md)).contains("담당").doesNotContain("@42");
  }

  /** 최상위 인용 안 HTML 블록은 앞 목록 항목에 딸려 들여 쓰이지 않는다(WP-2632 code-review). */
  @Test
  void htmlEmbedInTopLevelQuoteNotIndentedUnderItem() {
    String md = "- 항목\n\n> ```html-embed\n> <p>표</p>\n> ```\n";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md))
        .isEqualTo("- 항목\n[HTML 블록 시작]\n표\n[HTML 블록 끝]");
  }

  /** WP-2632 후속 — 목록 표지 위에서 연 HTML 블록은 요약 입력에서도 항목 표지를 잃지 않고, 검색 평문도 깨지지 않는다. */
  @Test
  void embedOnListMarkerKeepsItem() {
    String md = "- 앞\n- ```html-embed\n  <b>소스</b>\n  ```\n- 뒤";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(md))
        .isEqualTo("- 앞\n- [HTML 블록 시작]\n  소스\n  [HTML 블록 끝]\n- 뒤");
    assertThat(WikiPlainText.fromMarkdown(md)).isEqualTo("앞 소스 뒤");
    String numbered = "1. 앞\n2. ```html-embed\n   <b>소스</b>\n   ```\n3. 뒤";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(numbered))
        .contains("- [HTML 블록 시작]")
        .contains("소스");
  }

  /** WP-2632 후속 — 겹친 표지(탭 뒤 펜스는 공유 스캐너가 HTML 블록으로 보지 않는다) 뒤 펜스도 항목으로 남는다(번호는 세 자리까지). */
  @Test
  void embedOnStackedMarkerKeepsItem() {
    String stacked = "- 1. ```html-embed\n     <b>소스</b>\n     ```\n- 뒤";
    assertThat(WikiPlainText.fromMarkdownKeepingLines(stacked))
        .contains("- [HTML 블록 시작]")
        .contains("소스")
        .doesNotContain("html-embed")
        .endsWith("- 뒤");
  }
}
