package com.workplace.board.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeout;

import java.time.Duration;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

/** 목록 요약·표지 추출이 긴 입력에서도 스택을 넘치지 않는지(WP-3168). 작은 스택의 스레드에서 돌려 결정적으로 만든다. */
class BoardPostExcerptTest {

  private static final String LONG = "y".repeat(3_000);

  @Test
  void long_link_and_image_urls_do_not_overflow() throws Throwable {
    assertThat(onSmallStack("[doc](https://x.com/" + LONG + ") 끝", false).summary())
        .isEqualTo("doc 끝");
    assertThat(onSmallStack("![a](https://x.com/" + LONG + ")", false).coverImageUrl())
        .isEqualTo("https://x.com/" + LONG);
    assertThat(
            onSmallStack("[![a](https://x.com/a.png)](https://x.com/" + LONG + ") 끝", false)
                .summary())
        .isEqualTo("끝");
  }

  @Test
  void cut_links_leave_no_fragment_and_do_not_overflow() throws Throwable {
    String image = "[![a](https://x.com/a.png)";
    for (String tail : new String[] {"", "]", "](", "](https://x.com/" + LONG}) {
      BoardPostExcerpt.Excerpt e = onSmallStack("앞 " + image + tail, true);
      assertThat(e.summary()).as(tail).isEqualTo("앞");
      // 바깥 링크만 잘렸으면 안쪽 그림은 온전하다 — 표지는 남는다.
      assertThat(e.coverImageUrl()).as(tail).isEqualTo("https://x.com/a.png");
    }
    assertThat(onSmallStack("앞 [![a](https://x.com/" + LONG, true).summary()).isEqualTo("앞");
    assertThat(onSmallStack("앞 [doc](https://x.com/" + LONG, true).summary()).isEqualTo("앞");
  }

  @Test
  void repeated_brackets_and_block_markers_do_not_overflow() throws Throwable {
    for (String body :
        new String[] {
          "[a](https://x.com/" + "()".repeat(1_900) + ")",
          "![a](https://x.com/" + "()".repeat(1_900) + ")",
          "![" + "[]".repeat(1_900) + "](https://x.com/a.png)",
          ">".repeat(4_000),
          "- ".repeat(2_000),
          "> ".repeat(2_000) + "```"
        }) {
      onSmallStack(body, false);
    }
  }

  private static final String IMG = "![a](https://x.com/a.png)";

  @Test
  void fence_ends_with_its_quote_or_list_container() {
    for (String head :
        new String[] {
          "> ```\n> code\n",
          "> ```\n> code\n\n",
          "- ```\n  code\n",
          "- ```\n  code\n\n  more\n",
          "1. ```\n   code\n",
          "> - ```\n>   code\n"
        }) {
      BoardPostExcerpt.Excerpt e = of(head + "**뒤** " + IMG);
      assertThat(e.coverImageUrl()).as(head).isEqualTo("https://x.com/a.png");
      assertThat(e.summary()).as(head).endsWith("뒤");
      assertThat(e.summary()).as(head).doesNotContain("**", "![");
    }
    // 컨테이너를 끝낸 줄이 새 펜스를 열 수 있다.
    assertThat(of("> ```\n> x\n```\n" + IMG + "\n```").coverImageUrl()).isNull();
  }

  @Test
  void fence_stays_open_inside_its_container() {
    for (String body :
        new String[] {
          "- ```\n\n  " + IMG,
          "> ```\n> " + IMG,
          "- a\n  - b\n\n    ```\n    " + IMG,
          "- a\n    - ```\n      " + IMG,
          "```\n> ```\n" + IMG
        }) {
      assertThat(of(body).coverImageUrl()).as(body).isNull();
    }
  }

  @Test
  void code_block_lines_are_left_out_of_the_summary() {
    assertThat(of("앞\n```\n&nbsp;code @<5>\n```\n뒤").summary()).isEqualTo("앞 뒤");
    assertThat(of("앞\n> ~~~\n> &amp; code\n> ~~~\n뒤").summary()).isEqualTo("앞 뒤");
    // 닫히지 않은 펜스는 끝까지 코드다 — 요약이 코드로 채워지지 않는다.
    assertThat(of("앞\n```java\nint x = 1;").summary()).isEqualTo("앞");
    assertThat(of("```\nint x = 1;").summary()).isEmpty();
  }

  @Test
  void backticks_indented_four_spaces_do_not_open_a_fence() {
    assertThat(of("앞\n\n    ```\n\n" + IMG).coverImageUrl()).isEqualTo("https://x.com/a.png");
  }

  @Test
  void summary_shows_no_markdown_markers() {
    assertThat(of("__굵게__ _기울임_ ___둘다___ **_겹침_**").summary()).isEqualTo("굵게 기울임 둘다 겹침");
    assertThat(of("snake_case_name a__b__c \\_그대로\\_").summary())
        .isEqualTo("snake_case_name a__b__c _그대로_");
    assertThat(of("`_x_` ``a ` b`` `` `c` `` `[d](e)`").summary())
        .isEqualTo("_x_ a ` b `c` [d](e)");
    assertThat(of("[글](https://x.com/a \"제목\") [_b_](<https://x.com/b> '제목')").summary())
        .isEqualTo("글 b");
    assertThat(of("<https://x.com/_a_> https://x.com/_b_ 끝").summary())
        .isEqualTo("https://x.com/_a_ https://x.com/_b_ 끝");
    assertThat(of("| a \\| b |").summary()).isEqualTo("a | b");
  }

  @Test
  void emphasis_around_a_bare_url_is_still_removed() {
    assertThat(of("**https://x.com**입니다").summary()).isEqualTo("https://x.com입니다");
    assertThat(of("*https://x.com*을").summary()).isEqualTo("https://x.com을");
    assertThat(of("~~https://x.com/a_b~~은").summary()).isEqualTo("https://x.com/a_b은");
    assertThat(of("https://x.com/a\\_b").summary()).isEqualTo("https://x.com/a_b");
  }

  @Test
  void task_box_needs_a_following_space_or_line_end() {
    assertThat(of("- [x](https://x.com) 참고\n- [x] 할 일\n- [ ]").summary()).isEqualTo("x 참고 할 일");
  }

  @Test
  void unclosed_image_marker_does_not_erase_following_lines() {
    for (String head : new String[] {"![ 표시\n다음 줄", "[![ 표시\n다음 줄", "[ 표시\n다음 줄"}) {
      assertThat(BoardPostExcerpt.of(1L, head, true).summary()).as(head).endsWith("다음 줄");
    }
  }

  @Test
  void long_inline_and_container_input_does_not_overflow() throws Throwable {
    String x = "y".repeat(3_900);
    for (String body :
        new String[] {
          "__" + x + "__",
          "_" + x + "_",
          "[a](https://x.com/ \"" + x + "\")",
          "<https://x.com/" + x + ">",
          "``" + x + "``",
          "https://x.com/" + x,
          "_a ".repeat(1_300),
          "__a ".repeat(1_000),
          "`".repeat(4_000),
          "[".repeat(4_000),
          "http://".repeat(570),
          "> ".repeat(1_000) + "x\n" + "> y\n".repeat(200),
          "- ".repeat(1_000) + "```\n" + "  y\n".repeat(400),
          "- - - " + "- ".repeat(1_900)
        }) {
      onSmallStack(body, false);
      onSmallStack(body, true);
    }
  }

  /* ───────── 검색 발췌(WP-3444) ───────── */

  @Test
  void around_shows_the_line_inside_a_code_block() {
    assertThat(BoardPostExcerpt.around("설명\n```\nint **needle** = 1;\n```\n끝", "needle"))
        .isEqualTo("int **needle** = 1;");
    assertThat(BoardPostExcerpt.around("> ```\n> <@5> needle\n> ```", "needle"))
        .isEqualTo("needle");
  }

  /** 할 일 상자는 요약({@code of})처럼 발췌에도 남지 않는다. 목록이 아닌 줄과 코드 안의 {@code [ ]} 는 글자다. */
  @Test
  void around_drops_the_task_box_of_a_list_item_only() {
    for (String head : new String[] {"- [ ] ", "* [x] ", "1. [ ] ", "> - [X] ", "  - [ ] "}) {
      assertThat(BoardPostExcerpt.around(head + "휴가 신청서 제출", "휴가")).as(head).isEqualTo("휴가 신청서 제출");
    }
    assertThat(BoardPostExcerpt.around("[ ] 휴가 신청서", "휴가")).isEqualTo("[ ] 휴가 신청서");
    assertThat(BoardPostExcerpt.around("> [ ] 휴가 신청서", "휴가")).isEqualTo("[ ] 휴가 신청서");
    assertThat(BoardPostExcerpt.around("```\n- [ ] 휴가\n```", "휴가")).isEqualTo("- [ ] 휴가");
    assertThat(BoardPostExcerpt.around("- ```\n  [ ] 휴가\n  ```", "휴가")).isEqualTo("[ ] 휴가");
  }

  @Test
  void around_is_not_shifted_by_characters_that_change_length_when_lowercased() {
    String excerpt = BoardPostExcerpt.around("İ".repeat(30) + " NeeDle 끝", "needle");

    assertThat(excerpt).isEqualTo("…" + "İ".repeat(11) + " NeeDle 끝");
  }

  @Test
  void around_cuts_a_long_line_on_both_sides_by_code_points() {
    String excerpt =
        BoardPostExcerpt.around("😀".repeat(100) + "needle" + "가".repeat(200), "NEEDLE");

    assertThat(excerpt)
        .isEqualTo("…" + "😀".repeat(12) + "needle" + "가".repeat(120 - 12 - 6) + "…");
  }

  @Test
  void around_marks_cuts_of_a_very_long_line() {
    String excerpt =
        BoardPostExcerpt.around("가 ".repeat(5_000) + "needle " + "나 ".repeat(5_000), "needle");

    assertThat(excerpt).startsWith("…").endsWith("…").contains("가 needle 나");
    assertThat(excerpt.codePointCount(0, excerpt.length())).isEqualTo(122);
  }

  @Test
  void around_is_null_when_only_hidden_parts_match() {
    assertThat(BoardPostExcerpt.around("[자료](https://x.com/needle)", "needle")).isNull();
    assertThat(BoardPostExcerpt.around("```needle\ncode\n```", "needle")).isNull();
    assertThat(BoardPostExcerpt.around("본문", "needle")).isNull();
    // 앞 줄이 주소에만 맞아도 뒤에 보이는 줄이 있으면 그 줄을 낸다.
    assertThat(BoardPostExcerpt.around("[자료](https://x.com/needle)\n여기 needle", "needle"))
        .isEqualTo("여기 needle");
  }

  @Test
  void around_handles_a_megabyte_body_within_a_second() {
    for (String body :
        new String[] {
          "[a](https://x.com/needle) ".repeat(40_000),
          "__a ".repeat(250_000) + "needle",
          "`".repeat(1_000_000) + " needle",
          "[a](https://x.com/needle)\n".repeat(40_000),
          "가나다\n".repeat(250_000) + "needle"
        }) {
      assertTimeout(Duration.ofSeconds(1), () -> BoardPostExcerpt.around(body, "needle"));
    }
  }

  /** 줄 길이 상한 바로 아래의 줄이 모두 원문에만 맞는 1MB 본문 — 줄마다 평문으로 바꾸는 시간이 쌓이지 않아야 한다. */
  @Test
  void around_bounds_the_total_work_over_many_lines_with_hidden_matches() {
    for (String head :
        new String[] {
          "`a " + "[".repeat(3_900), "_a ".repeat(1_300), "__a ".repeat(990), "![".repeat(1_900)
        }) {
      // 4,000자 바로 아래 줄과, 통째로 평문 변환하는 가장 긴 줄(1,000자 바로 아래).
      for (String line : new String[] {head, head.substring(0, 960)}) {
        String link = "[x](https://x.com/needle)\n";
        String body = (line + link).repeat(1_000_000 / (line.length() + link.length()));
        assertTimeout(
            Duration.ofSeconds(1),
            () -> assertThat(BoardPostExcerpt.around(body, "needle")).isNull(),
            line.length() + " " + head.substring(0, 6));
      }
    }
  }

  /** 이름에 공백이 있는 링크도, 자르는 폭보다 긴 주소·제목도 긴 줄에서 조각으로 새지 않는다(WP-3444 리뷰 후속). */
  @Test
  void around_is_null_for_a_long_address_of_a_link_whose_name_has_spaces() {
    for (int size : new int[] {100, 450, 2_000}) {
      String address = "https://x.com/" + "a".repeat(size) + "needle" + "b".repeat(size);
      for (String link :
          new String[] {
            "[자료](" + address + ")",
            "[회의 자료](" + address + ")",
            "![회의 그림](" + address + ")",
            "[![회의 그림](https://x.com/a.png)](" + address + ")",
            "[회의 ![그림](" + address + ") 자료](https://x.com/b)",
            "[회의 자료](https://x.com/a \"" + "긴 제목 ".repeat(size / 4) + "needle\")"
          }) {
        String line = "가 ".repeat(600) + link + " " + "나 ".repeat(600);
        assertThat(BoardPostExcerpt.around(line, "needle"))
            .as(size + " " + link.substring(0, 12))
            .isNull();
      }
    }
  }

  /** 보이는 일치 바로 앞뒤에 긴 주소의 링크가 있어도 발췌에는 링크 이름만 남는다. */
  @Test
  void around_shows_only_the_name_of_a_long_link_next_to_the_match() {
    for (int size : new int[] {300, 2_000}) {
      String url = "(https://x.com/" + "a".repeat(size) + ")";
      String before = "가 ".repeat(600) + "[회의 자료]" + url + " needle 일정 " + "나 ".repeat(600);
      String name = "가 ".repeat(600) + "[회의 needle 자료]" + url + " 일정 " + "나 ".repeat(600);

      assertThat(BoardPostExcerpt.around(before, "needle"))
          .contains("회의 자료 needle 일정 나")
          .doesNotContain("aaa");
      assertThat(BoardPostExcerpt.around(name, "needle"))
          .contains("회의 needle 자료 일정 나")
          .doesNotContain("aaa");
    }
  }

  /** 긴 줄에서도 인라인 코드 안의 링크 문법과 이름이 빈 링크의 주소는 보이는 글자다. */
  @Test
  void around_keeps_visible_addresses_in_a_long_line() {
    String pad = "가 ".repeat(600);

    assertThat(BoardPostExcerpt.around(pad + "`[a](needle)` 끝", "needle"))
        .endsWith("[a](needle) 끝");
    assertThat(BoardPostExcerpt.around(pad + "`` a ` [x](needle) `` 끝", "needle"))
        .endsWith("a ` [x](needle) 끝");
    assertThat(BoardPostExcerpt.around(pad + "[`arr[` needle 설명](https://x.com/a) 끝", "needle"))
        .endsWith(" arr[ needle 설명 끝");
    assertThat(BoardPostExcerpt.around(pad + "[](https://x.com/needle) 끝", "needle"))
        .endsWith("x.com/needle 끝");
  }

  /** 긴 줄에서 주소를 걷어 내는 일도 줄 길이에 비례해야 한다. */
  @Test
  void around_strips_addresses_of_a_megabyte_line_within_a_second() {
    for (String unit :
        new String[] {
          "[", "![", "[a]", "[a](", "[a](b \"", "[a](b(", "`a", "``a`", "[`", "[![a](b)"
        }) {
      String line = unit.repeat(1_000_000 / unit.length()) + " needle";
      assertTimeout(Duration.ofSeconds(1), () -> BoardPostExcerpt.around(line, "needle"), unit);
    }
    // 앞에 쌓인 여는 대괄호를 뒤의 링크가 하나씩 닫아 이름이 계속 길어지는 줄.
    String nested = "[".repeat(166_000) + "a](b)".repeat(166_000) + " needle";
    assertTimeout(Duration.ofSeconds(1), () -> BoardPostExcerpt.around(nested, "needle"));
  }

  /** 긴 줄의 첫 일치가 링크 주소여도 같은 줄 뒤쪽의 보이는 일치를 낸다. */
  @Test
  void around_reaches_a_visible_match_later_in_the_same_long_line() {
    String line =
        "[자료](https://x.com/needle) " + "가 ".repeat(450) + "needle 일정 " + "나 ".repeat(300);

    assertThat(BoardPostExcerpt.around(line, "needle")).startsWith("…").contains("가 needle 일정 나");
    // 코드 블록 안에서는 멘션 토큰만 보이지 않는다.
    assertThat(BoardPostExcerpt.around("```\n<@12> " + "가 ".repeat(600) + "@12 끝\n```", "@12"))
        .contains("가 @12 끝");
  }

  @Test
  void around_reaches_a_visible_match_after_many_link_lines() {
    String body =
        "- [자료](https://x.com/needle/guide) 를 먼저 읽어 주세요\n".repeat(100) + "여기 needle 이 보입니다";

    assertThat(BoardPostExcerpt.around(body, "needle")).isEqualTo("여기 needle 이 보입니다");
  }

  private static BoardPostExcerpt.Excerpt of(String body) {
    return BoardPostExcerpt.of(1L, body, false);
  }

  private static BoardPostExcerpt.Excerpt onSmallStack(String body, boolean truncated)
      throws Throwable {
    AtomicReference<BoardPostExcerpt.Excerpt> result = new AtomicReference<>();
    AtomicReference<Throwable> error = new AtomicReference<>();
    Thread thread =
        new Thread(
            null,
            () -> {
              try {
                result.set(BoardPostExcerpt.of(1L, body, truncated));
              } catch (Throwable t) {
                error.set(t);
              }
            },
            "small-stack",
            256 * 1024);
    thread.start();
    thread.join();
    if (error.get() != null) {
      throw error.get();
    }
    return result.get();
  }
}
