package com.workplace.file.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.workplace.file.api.StagedFilePlaceholders.Placeholder;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 이슈·게시판이 함께 쓰는 {@code file:<id>} 자리표시 파서(WP-3447) — 스프링 없는 단위 테스트. */
class StagedFilePlaceholdersTest {

  private static final String BODY = "a ![그림](file:12) b [문서](file:7)";

  @Test
  void finds_image_and_link_forms_in_order() {
    List<Placeholder> found = StagedFilePlaceholders.find(BODY);

    assertThat(found).extracting(Placeholder::rawId).containsExactly("12", "7");
    assertThat(found).extracting(Placeholder::alt).containsExactly("그림", "문서");
  }

  /** 코드 안의 자리표시는 예시로 쓴 글이라 찾지 않는다. */
  @Test
  void ignores_code() {
    assertThat(StagedFilePlaceholders.find("```\n![x](file:1)\n```")).isEmpty();
    assertThat(StagedFilePlaceholders.find("~~~\n![x](file:1)\n~~~")).isEmpty();
    assertThat(StagedFilePlaceholders.find("앞 `![x](file:1)` 뒤")).isEmpty();
  }

  @Test
  void ignores_non_placeholder() {
    assertThat(StagedFilePlaceholders.find("![x](file:abc)")).isEmpty();
    assertThat(StagedFilePlaceholders.find("![x](file:12.png)")).isEmpty();
    assertThat(StagedFilePlaceholders.find("![x](/api/v1/x)")).isEmpty();
    assertThat(StagedFilePlaceholders.find(null)).isEmpty();
  }

  /** 파일 이름에 흔한 대괄호가 설명에 있어도 찾는다 — 놓치면 깨진 그림인 채로 게시된다. */
  @Test
  void finds_description_with_brackets() {
    assertThat(StagedFilePlaceholders.find("![[공지] 안내.png](file:5)"))
        .extracting(Placeholder::start, Placeholder::alt, Placeholder::rawId)
        .containsExactly(tuple(0, "[공지] 안내.png", "5"));
    assertThat(StagedFilePlaceholders.find("![\\[공지\\] 안내](file:5)"))
        .extracting(Placeholder::start, Placeholder::alt)
        .containsExactly(tuple(0, "\\[공지\\] 안내"));
    // 짝이 없는 여는 대괄호는 앞 글이다 — 가장 가까운 짝에서 시작한다.
    assertThat(StagedFilePlaceholders.find("[참고 ![그림](file:5)"))
        .extracting(Placeholder::start, Placeholder::alt)
        .containsExactly(tuple(4, "그림"));
  }

  /** 백슬래시로 막은 표기는 글자 그대로 보이려고 쓴 글이라 찾지 않는다 — 웹 편집기가 글자 대괄호를 이렇게 저장한다. */
  @Test
  void ignores_escaped_brackets() {
    assertThat(StagedFilePlaceholders.find("\\[이름\\](file:123)")).isEmpty();
    assertThat(StagedFilePlaceholders.find("!\\[이름](file:123)")).isEmpty();
    assertThat(StagedFilePlaceholders.find("[이름\\](file:123)")).isEmpty();
  }

  /** 여는 대괄호가 없거나 다른 줄에 있으면 찾지 않는다. */
  @Test
  void ignores_unopened_description() {
    assertThat(StagedFilePlaceholders.find("이름](file:1)")).isEmpty();
    assertThat(StagedFilePlaceholders.find("[이\n름](file:1)")).isEmpty();
    assertThat(StagedFilePlaceholders.find("[가] 나](file:1)")).isEmpty();
  }

  /** 자리표시를 안에 든 파일 링크는 둘 다 살릴 수 없다 — 바깥 것을 말없이 남기면 깨진 링크로 게시된다. */
  @Test
  void rejects_file_link_around_placeholder() {
    assertThatThrownBy(() -> StagedFilePlaceholders.find("[![a](file:1)](file:2)"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("file:2");
    // 바깥이 파일이 아니면 안쪽 그림만 바꾼다.
    assertThat(StagedFilePlaceholders.find("[![a](file:1)](https://x.y)"))
        .extracting(Placeholder::start, Placeholder::rawId)
        .containsExactly(tuple(1, "1"));
    // 나란한 자리표시는 겹친 것이 아니다.
    assertThat(StagedFilePlaceholders.find("![a](file:1)[b](file:2)")).hasSize(2);
  }

  /** 마크다운이 받는 다른 꼴 — 제목, 꺾쇠, 안쪽 공백. */
  @Test
  void finds_target_with_title_or_angle_brackets() {
    for (String target :
        List.of(
            "file:12 \"제목 (1)\"",
            "file:12 '제목'",
            "file:12 (제목)",
            "file:12 \"큰 \\\"따옴표\\\"\"",
            "file:12 (그림 \\(1\\))",
            "<file:12>",
            " file:12 ")) {
      String body = "![x](" + target + ")";
      // 제목까지 자리표시에 들어가 바꿀 때 함께 빠진다.
      assertThat(StagedFilePlaceholders.find(body))
          .as(target)
          .containsExactly(new Placeholder(0, body.length(), "x", "12"));
    }
    assertThat(StagedFilePlaceholders.find("![x](file:12 제목)")).isEmpty();
    assertThat(StagedFilePlaceholders.find("![x](<file:12)")).isEmpty();
  }

  /** 설명의 인라인 코드 안 대괄호는 글자라 짝으로 세지 않는다. */
  @Test
  void ignores_brackets_in_code_of_description() {
    assertThat(StagedFilePlaceholders.find("![배열 `a[` 설명](file:5)"))
        .extracting(Placeholder::start, Placeholder::alt)
        .containsExactly(tuple(0, "배열 `a[` 설명"));
    assertThat(StagedFilePlaceholders.find("![배열 `a]` 설명](file:5)"))
        .extracting(Placeholder::start)
        .containsExactly(0);
  }

  /** 백슬래시로 막은 백틱은 글자라 인라인 코드를 열지 않는다. */
  @Test
  void escaped_backtick_does_not_open_inline_code() {
    assertThat(StagedFilePlaceholders.find("\\`![x](file:1)\\`"))
        .extracting(Placeholder::rawId)
        .containsExactly("1");
    // 막힌 백슬래시 뒤의 백틱은 코드를 연다.
    assertThat(StagedFilePlaceholders.find("\\\\`![x](file:1)`")).isEmpty();
  }

  /** 백틱 세 개를 같은 줄에서 닫으면 펜스가 아니라 인라인 코드다. */
  @Test
  void backticks_closed_on_the_same_line_do_not_open_a_fence() {
    assertThat(StagedFilePlaceholders.find("```![x](file:1)``` 뒤\n![y](file:2)"))
        .extracting(Placeholder::rawId)
        .containsExactly("2");
    // 물결은 뒤에 물결이 와도 펜스다.
    assertThat(StagedFilePlaceholders.find("~~~ a~b\n![x](file:1)\n~~~")).isEmpty();
  }

  @Test
  void replace_keeps_surrounding_text() {
    String replaced =
        StagedFilePlaceholders.replace(
            BODY, StagedFilePlaceholders.find(BODY), p -> "<" + p.rawId() + ">");

    assertThat(replaced).isEqualTo("a <12> b <7>");
  }
}
