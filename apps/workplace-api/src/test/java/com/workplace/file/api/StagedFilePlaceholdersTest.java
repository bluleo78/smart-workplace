package com.workplace.file.api;

import static org.assertj.core.api.Assertions.assertThat;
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

  @Test
  void replace_keeps_surrounding_text() {
    String replaced =
        StagedFilePlaceholders.replace(
            BODY, StagedFilePlaceholders.find(BODY), p -> "<" + p.rawId() + ">");

    assertThat(replaced).isEqualTo("a <12> b <7>");
  }
}
