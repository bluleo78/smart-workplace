package com.workplace.board.service;

import static org.assertj.core.api.Assertions.assertThat;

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
