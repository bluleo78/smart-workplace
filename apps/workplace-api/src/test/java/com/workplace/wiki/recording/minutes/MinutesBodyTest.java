package com.workplace.wiki.recording.minutes;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.wiki.recording.minutes.MinutesItem.EvidenceRef;
import com.workplace.wiki.recording.minutes.MinutesItem.Section;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** MinutesBody 순수 함수 단위 테스트 — Spring 컨텍스트 없이 본문 문자열을 전체 비교한다. */
class MinutesBodyTest {

  private static final MinutesFacts FACTS =
      new MinutesFacts("12월 22일 (화) 15:10–16:00", "3층 회의실", List.of("김하나", "이둘"));

  /** meetingNote.ts 의 meetingNoteTemplate(일시·장소·참석 있음)이 내는 마크다운. */
  private static final String TEMPLATE =
      "- 일시: 12월 22일 (화) 15:10–16:00\n- 장소: 3층 회의실\n- 참석: 김하나, 이둘\n\n## 안건\n\n## 결정\n\n## 할 일\n";

  private static MinutesItem item(
      Section s, String text, String owner, String due, EvidenceRef... r) {
    return new MinutesItem(s, text, owner, due, List.of(r));
  }

  private static MinutesItem agenda(String text, long rec, long ms) {
    return item(Section.AGENDA, text, null, null, new EvidenceRef(rec, ms));
  }

  @Test
  void 틀이_없으면_맨_아래에_넣는다() {
    var facts = new MinutesFacts("12월 22일", null, List.of());
    var c =
        MinutesBody.compose(
            "메모",
            MinutesBody.Mode.FILL,
            facts,
            List.of(
                agenda("예산 논의", 7, 1122_000),
                item(Section.TODO, "견적 받기", "김하나", "12/24", new EvidenceRef(7, 3723_000))),
            null,
            List.of(),
            Set.of());
    assertThat(c.body())
        .isEqualTo(
            "메모\n\n- 일시: 12월 22일\n\n## 안건\n\n- 예산 논의 [▶ 18:42](/wiki/recordings/7?t=1122)\n\n"
                + "## 결정\n\n## 할 일\n\n- 견적 받기 · 김하나 · 12/24 [▶ 1:02:03](/wiki/recordings/7?t=3723)");
    assertThat(c.factLines()).containsExactly("- 일시: 12월 22일");
    assertThat(c.body()).doesNotContain("확인 필요");
  }

  @Test
  void 확인_필요_항목이_있으면_그_제목을_만든다() {
    var c =
        MinutesBody.compose(
            "",
            MinutesBody.Mode.FILL,
            new MinutesFacts(null, null, null),
            List.of(item(Section.CHECK, "예산 확정?", null, null)),
            null,
            List.of(),
            Set.of());
    assertThat(c.body()).isEqualTo("## 안건\n\n## 결정\n\n## 할 일\n\n## 확인 필요\n\n- 예산 확정?");
  }

  @Test
  void 빈_틀을_채운다() {
    var c =
        MinutesBody.compose(
            TEMPLATE,
            MinutesBody.Mode.FILL,
            FACTS,
            List.of(
                agenda("예산", 7, 60_000),
                item(Section.DECISION, "A안", null, null, new EvidenceRef(7, 120_000))),
            null,
            List.of(),
            Set.of());
    assertThat(c.body())
        .isEqualTo(
            "- 일시: 12월 22일 (화) 15:10–16:00\n- 장소: 3층 회의실\n- 참석: 김하나, 이둘\n\n"
                + "## 안건\n\n- 예산 [▶ 1:00](/wiki/recordings/7?t=60)\n\n"
                + "## 결정\n\n- A안 [▶ 2:00](/wiki/recordings/7?t=120)\n\n## 할 일\n");
  }

  @Test
  void 사람이_쓴_글_뒤에_채운다() {
    var c =
        MinutesBody.compose(
            "## 안건\n\n- 내가 쓴 줄\n\n## 결정\n\n## 할 일\n",
            MinutesBody.Mode.FILL,
            new MinutesFacts(null, null, null),
            List.of(agenda("새 안건", 3, 5_000)),
            null,
            List.of(),
            Set.of());
    assertThat(c.body())
        .isEqualTo(
            "## 안건\n\n- 내가 쓴 줄\n- 새 안건 [▶ 0:05](/wiki/recordings/3?t=5)\n\n## 결정\n\n## 할 일\n");
  }

  @Test
  void 바꾸기는_근거_있는_항목만_바꾼다() {
    String body =
        "## 안건\n\n- 옛 안건 [▶ 0:05](/wiki/recordings/3?t=5)\n- 사람 줄\n\n"
            + "## 결정\n\n- 옛 결정 [▶ 0:09](/wiki/recordings/3?t=9)\n\n## 할 일\n";
    var items = List.of(agenda("새 안건", 3, 10_000));
    var facts = new MinutesFacts(null, null, null);
    var once =
        MinutesBody.compose(
            body, MinutesBody.Mode.REPLACE, facts, items, null, List.of(), Set.of(3L));
    assertThat(once.body())
        .isEqualTo(
            "## 안건\n\n- 사람 줄\n- 새 안건 [▶ 0:10](/wiki/recordings/3?t=10)\n\n## 결정\n\n## 할 일\n");
    var twice =
        MinutesBody.compose(
            once.body(), MinutesBody.Mode.REPLACE, facts, items, null, List.of(), Set.of(3L));
    assertThat(twice.body()).isEqualTo(once.body());
  }

  @Test
  void 근거_있는_항목_아래의_사람_줄은_한_단계_올려_남긴다() {
    String body =
        "## 안건\n\n- 옛 [▶ 0:05](/wiki/recordings/3?t=5)\n  - 내 메모\n  - 근거 [▶ 0:06](/wiki/recordings/3?t=6)\n- 다음 사람 줄\n\n"
            + "## 결정\n\n## 할 일\n";
    var c =
        MinutesBody.compose(
            body,
            MinutesBody.Mode.REPLACE,
            new MinutesFacts(null, null, null),
            List.of(),
            null,
            List.of(),
            Set.of(3L));
    assertThat(c.body()).isEqualTo("## 안건\n\n- 내 메모\n- 다음 사람 줄\n\n## 결정\n\n## 할 일\n");
  }

  @Test
  void 같은_이름의_사실_줄이_둘이어도_사람_줄을_지우지_않는다() {
    // 사람이 참석 줄을 하나 더 적었다 — 첫 줄은 지난번에 만든 그대로라 새 값으로 바뀌고 둘째 줄은 남는다.
    String body = "- 참석: 김하나\n- 참석: (외부) 박셋\n\n## 안건\n\n## 결정\n\n## 할 일\n";
    var c =
        MinutesBody.compose(
            body, MinutesBody.Mode.REPLACE, FACTS, List.of(), null, List.of("- 참석: 김하나"), Set.of());
    assertThat(c.body())
        .isEqualTo(
            "- 참석: 김하나, 이둘\n- 참석: (외부) 박셋\n- 일시: 12월 22일 (화) 15:10–16:00\n- 장소: 3층 회의실\n\n"
                + "## 안건\n\n## 결정\n\n## 할 일\n");

    // 첫 줄을 사람이 고쳤으면 두 줄 모두 그대로 두고 없는 이름만 더한다.
    var kept =
        MinutesBody.compose(
            "- 참석: 김, 이\n- 참석: (외부) 박\n\n## 안건\n\n## 결정\n\n## 할 일\n",
            MinutesBody.Mode.REPLACE,
            new MinutesFacts(null, null, List.of("김하나")),
            List.of(),
            null,
            List.of("- 참석: 김하나"),
            Set.of());
    assertThat(kept.body()).isEqualTo("- 참석: 김, 이\n- 참석: (외부) 박\n\n## 안건\n\n## 결정\n\n## 할 일\n");
  }

  @Test
  void 빈_줄_뒤의_자식_줄도_지운_항목과_함께_처리한다() {
    // 근거 항목의 자식 사이에 빈 줄이 있다 — 빈 줄 뒤 근거 자식은 지우고 사람 자식은 한 단계 올린다.
    String body =
        "## 안건\n\n- 옛 [▶ 0:05](/wiki/recordings/3?t=5)\n  - 첫 메모\n\n  - 근거 [▶ 0:06](/wiki/recordings/3?t=6)\n  - 둘째 메모\n- 다음 사람 줄\n\n"
            + "## 결정\n\n## 할 일\n";
    var c =
        MinutesBody.compose(
            body,
            MinutesBody.Mode.REPLACE,
            new MinutesFacts(null, null, null),
            List.of(),
            null,
            List.of(),
            Set.of(3L));
    assertThat(c.body()).isEqualTo("## 안건\n\n- 첫 메모\n\n- 둘째 메모\n- 다음 사람 줄\n\n## 결정\n\n## 할 일\n");
  }

  @Test
  void 사람이_고친_참석_줄은_두고_그대로인_줄만_바꾼다() {
    String body = "- 일시: 옛 일시\n- 장소: 내가 고친 장소\n- 참석: 김하나\n\n## 안건\n\n## 결정\n\n## 할 일\n";
    var c =
        MinutesBody.compose(
            body,
            MinutesBody.Mode.REPLACE,
            FACTS,
            List.of(),
            null,
            List.of("- 일시: 옛 일시", "- 장소: 옛 장소", "- 참석: 김하나"),
            Set.of());
    assertThat(c.body())
        .startsWith("- 일시: 12월 22일 (화) 15:10–16:00\n- 장소: 내가 고친 장소\n- 참석: 김하나, 이둘\n\n## 안건");
    assertThat(c.factLines())
        .containsExactly("- 일시: 12월 22일 (화) 15:10–16:00", "- 장소: 3층 회의실", "- 참석: 김하나, 이둘");
  }

  @Test
  void 새로_추가는_한_단계_낮은_제목() {
    var c =
        MinutesBody.compose(
            TEMPLATE,
            MinutesBody.Mode.ADD,
            new MinutesFacts("12월 22일", null, null),
            List.of(agenda("두 번째", 9, 61_000)),
            "회의록 · 12월 22일 15:10",
            List.of(),
            Set.of());
    assertThat(c.body())
        .isEqualTo(
            TEMPLATE
                + "\n## 회의록 · 12월 22일 15:10\n\n- 일시: 12월 22일\n\n### 안건\n\n- 두 번째 [▶ 1:01](/wiki/recordings/9?t=61)\n\n### 결정\n\n### 할 일");
    assertThat(MinutesBody.hasMinutes(c.body())).isTrue();
    assertThat(MinutesBody.hasMinutes(TEMPLATE)).isFalse();
    assertThat(MinutesBody.lastTemplateRecordings(c.body())).containsExactly(9L);
    assertThat(MinutesBody.referencedRecordings(c.body())).containsExactly(9L);
  }

  @Test
  void 코드_블록_안의_제목은_틀이_아니다() {
    for (String fence : List.of("```", "~~~")) {
      String body = fence + "\n## 안건\n\n## 결정\n\n## 할 일\n" + fence;
      var c =
          MinutesBody.compose(
              body,
              MinutesBody.Mode.FILL,
              new MinutesFacts(null, null, null),
              List.of(agenda("x", 1, 0)),
              null,
              List.of(),
              Set.of());
      assertThat(c.body()).startsWith(body + "\n\n## 안건\n\n- x");
    }
  }

  @Test
  void 순서가_다르거나_하나가_없으면_틀이_아니다() {
    assertThat(
            MinutesBody.hasMinutes("## 결정\n\n- a [▶ 0:01](/wiki/recordings/1?t=1)\n## 안건\n## 할 일"))
        .isFalse();
    assertThat(MinutesBody.hasMinutes("## 안건\n\n- a [▶ 0:01](/wiki/recordings/1?t=1)\n## 결정\n"))
        .isFalse();
  }

  @Test
  void AI_글의_마크다운은_글자로_넣는다() {
    var c =
        MinutesBody.compose(
            "",
            MinutesBody.Mode.FILL,
            new MinutesFacts(null, null, null),
            List.of(item(Section.AGENDA, "# 제목\n<b>[x](javascript:1) <@3>", null, null)),
            null,
            List.of(),
            Set.of());
    String line = c.body().lines().filter(l -> l.startsWith("- ")).findFirst().orElseThrow();
    assertThat(c.body().lines().filter(l -> l.startsWith("- ")).count()).isEqualTo(1);
    assertThat(line).isEqualTo("- \\# 제목 \\<b\\>\\[x\\]\\(javascript:1\\) \\<@3\\>");
    assertThat(c.body()).doesNotContain("\n# ").doesNotContain("<b>").doesNotContain("[x](");
  }

  @Test
  void 동기화_서버가_정규화한_본문에서도_찾는다() {
    String body =
        "* 일시: 12월 22일\n\n## 안건\n\n* 예산 \\[▶ 18:42\\](/wiki/recordings/7?t=1122)\n\n"
            + "## 결정\n\n## 할 일\n";
    assertThat(MinutesBody.hasMinutes(body)).isTrue();
    assertThat(MinutesBody.referencedRecordings(body)).isEqualTo(Set.of(7L));
    var c =
        MinutesBody.compose(
            body,
            MinutesBody.Mode.REPLACE,
            new MinutesFacts("12월 22일", null, null),
            List.of(),
            null,
            List.of("- 일시: 12월 22일"),
            Set.of(7L));
    assertThat(c.body()).isEqualTo("* 일시: 12월 22일\n\n## 안건\n\n## 결정\n\n## 할 일\n");
  }

  @Test
  void 근거는_앞의_세_개까지() {
    var c =
        MinutesBody.compose(
            "",
            MinutesBody.Mode.FILL,
            new MinutesFacts(null, null, null),
            List.of(
                item(
                    Section.AGENDA,
                    "많은 근거",
                    null,
                    null,
                    new EvidenceRef(1, 1000),
                    new EvidenceRef(1, 2000),
                    new EvidenceRef(1, 3000),
                    new EvidenceRef(1, 4000))),
            null,
            List.of(),
            Set.of());
    assertThat(c.body())
        .contains(
            "- 많은 근거 [▶ 0:01](/wiki/recordings/1?t=1) [▶ 0:02](/wiki/recordings/1?t=2) [▶ 0:03](/wiki/recordings/1?t=3)\n")
        .doesNotContain("t=4");
  }

  @Test
  void 사실_줄의_마크다운도_글자로_넣는다() {
    var facts =
        new MinutesFacts(
            "12월 22일 (화) 15:10", "[x](javascript:1) <b>3층</b> <@3>", List.of("*별*", "a_b"));
    var c =
        MinutesBody.compose("", MinutesBody.Mode.FILL, facts, List.of(), null, List.of(), Set.of());
    assertThat(c.factLines())
        .containsExactly(
            "- 일시: 12월 22일 (화) 15:10",
            "- 장소: \\[x\\](javascript:1) \\<b\\>3층\\</b\\> \\<@3\\>",
            "- 참석: \\*별\\*, a\\_b");
    assertThat(c.body()).doesNotContain("[x](").doesNotContain("<b>").doesNotContain("<@3>");
    // 동기화 서버가 이스케이프를 걷어 낸 줄도 지난번 그대로인 줄로 보고 새 값으로 바꾼다.
    String normalized = "- 일시: 옛 일시\n- 장소: 옛 \\[장소\\]\n\n## 안건\n\n## 결정\n\n## 할 일\n";
    var again =
        MinutesBody.compose(
            normalized.replace("\\[장소\\]", "[장소]"),
            MinutesBody.Mode.REPLACE,
            new MinutesFacts("새 일시", "새 장소", null),
            List.of(),
            null,
            List.of("- 일시: 옛 일시", "- 장소: 옛 \\[장소\\]"),
            Set.of());
    assertThat(again.body()).startsWith("- 일시: 새 일시\n- 장소: 새 장소\n\n## 안건");
  }

  @Test
  void AI_글이_목록_표식으로_시작해도_중첩_목록이_되지_않는다() {
    var items =
        List.of(
            new MinutesItem(Section.AGENDA, "- 첫째", null, null, List.of(new EvidenceRef(1L, 1000))),
            new MinutesItem(Section.AGENDA, "+ 둘째", null, null, List.of(new EvidenceRef(1L, 2000))),
            new MinutesItem(
                Section.AGENDA, "3. 셋째", null, null, List.of(new EvidenceRef(1L, 3000))),
            new MinutesItem(
                Section.AGENDA, "2026년 계획", null, null, List.of(new EvidenceRef(1L, 4000))));
    var c =
        MinutesBody.compose(
            "",
            MinutesBody.Mode.FILL,
            new MinutesFacts(null, null, null),
            items,
            null,
            List.of(),
            Set.of());
    assertThat(c.body())
        .contains("- \\- 첫째 [▶ 0:01]")
        .contains("- \\+ 둘째 [▶ 0:02]")
        .contains("- 3\\. 셋째 [▶ 0:03]")
        .contains("- 2026년 계획 [▶ 0:04]");
  }

  @Test
  void 코드_울타리_안의_근거_링크는_쓴_녹음으로_세지_않는다() {
    String body =
        "예시:\n\n```md\n- 결정 [▶ 0:01](/wiki/recordings/9?t=1)\n```\n\n"
            + "## 안건\n\n- 예산 [▶ 0:02](/wiki/recordings/7?t=2)\n\n## 결정\n\n## 할 일\n";
    // 제목 찾기(headings)와 같은 울타리 규칙 — 코드 예시 속 링크는 본문에 쓴 근거가 아니다.
    assertThat(MinutesBody.referencedRecordings(body)).containsExactly(7L);
    assertThat(MinutesBody.lastTemplateRecordings(body)).containsExactly(7L);
  }

  @Test
  void 바꾸기는_다시_뽑는_녹음을_근거로_댄_항목만_걷어_낸다() {
    String body =
        "## 안건\n\n- 예산 [▶ 0:01](/wiki/recordings/7?t=1)\n"
            + "- 일정 [▶ 0:02](/wiki/recordings/9?t=2)\n"
            + "  - 사람 메모 [▶ 0:03](/wiki/recordings/9?t=3)\n\n## 결정\n\n## 할 일\n";
    var c =
        MinutesBody.compose(
            body,
            MinutesBody.Mode.REPLACE,
            null,
            List.of(agenda("새 예산", 7, 5_000)),
            null,
            List.of(),
            Set.of(7L));
    assertThat(c.body())
        .isEqualTo(
            "## 안건\n\n- 일정 [▶ 0:02](/wiki/recordings/9?t=2)\n"
                + "  - 사람 메모 [▶ 0:03](/wiki/recordings/9?t=3)\n"
                + "- 새 예산 [▶ 0:05](/wiki/recordings/7?t=5)\n\n## 결정\n\n## 할 일\n");
  }

  @Test
  void 이미_넣었는지는_새로_넣은_항목_줄로_본다() {
    String base = "메모";
    String next =
        MinutesBody.compose(
                base,
                MinutesBody.Mode.FILL,
                null,
                List.of(agenda("예산", 7, 1_000)),
                null,
                List.of(),
                Set.of())
            .body();
    assertThat(MinutesBody.landed(base, next, base)).isFalse();
    assertThat(MinutesBody.landed(base, next, next)).isTrue();
    // 그사이 동료가 고쳐도, 동기화 서버가 목록 표식·링크를 정규화해도 같은 줄로 본다.
    assertThat(MinutesBody.landed(base, next, "동료 줄\n" + next)).isTrue();
    assertThat(
            MinutesBody.landed(
                base,
                next,
                "메모\n\n## 안건\n\n* 예산 \\[▶ 0:01\\](https://w.example.com/wiki/recordings/7?t=1)"))
        .isTrue();
    // 코드 울타리 안에만 있으면 들어간 것이 아니다.
    assertThat(MinutesBody.landed(base, next, "```\n- 예산 [▶ 0:01](/wiki/recordings/7?t=1)\n```"))
        .isFalse();
  }

  @Test
  void 바꾸기는_같은_녹음의_옛_항목이_있어도_새_항목_줄로_넣었는지_본다() {
    String base = "## 안건\n\n- 옛 예산 [▶ 0:01](/wiki/recordings/7?t=1)\n\n## 결정\n\n## 할 일\n";
    String next =
        MinutesBody.compose(
                base,
                MinutesBody.Mode.REPLACE,
                null,
                List.of(agenda("새 예산", 7, 2_000)),
                null,
                List.of(),
                Set.of(7L))
            .body();
    // 지금 본문에 같은 녹음 링크(옛 항목)만 있으면 아직 넣지 않은 것이다.
    assertThat(MinutesBody.landed(base, next, base + "\n동료 줄")).isFalse();
    assertThat(MinutesBody.landed(base, next, next + "\n동료 줄")).isTrue();
    // 새로 넣은 항목 줄이 없으면(같은 항목으로 바꿈) 본문이 같을 때만 넣은 것이다.
    assertThat(MinutesBody.landed(base, base, base)).isTrue();
    assertThat(MinutesBody.landed(base, base, base + "\n동료 줄")).isFalse();
  }

  @Test
  void 네_번째_뒤의_근거로만_쓰인_녹음도_링크_하나는_남는다() {
    var c =
        MinutesBody.compose(
            "",
            MinutesBody.Mode.FILL,
            new MinutesFacts(null, null, null),
            List.of(
                item(
                    Section.AGENDA,
                    "예산",
                    null,
                    null,
                    new EvidenceRef(1, 1000),
                    new EvidenceRef(1, 2000),
                    new EvidenceRef(1, 3000),
                    new EvidenceRef(1, 4000),
                    new EvidenceRef(2, 5000),
                    new EvidenceRef(2, 6000),
                    new EvidenceRef(3, 7000))),
            null,
            List.of(),
            Set.of());
    assertThat(c.body())
        .contains(
            "- 예산 [▶ 0:01](/wiki/recordings/1?t=1) [▶ 0:02](/wiki/recordings/1?t=2)"
                + " [▶ 0:03](/wiki/recordings/1?t=3) [▶ 0:05](/wiki/recordings/2?t=5)"
                + " [▶ 0:07](/wiki/recordings/3?t=7)")
        .doesNotContain("?t=4")
        .doesNotContain("?t=6");
    assertThat(MinutesBody.referencedRecordings(c.body())).containsExactlyInAnyOrder(1L, 2L, 3L);
  }

  @Test
  void 되돌려졌는지는_넣은_항목_줄이_사라졌는지로_본다() {
    String base = "메모";
    String next = "메모\n\n## 안건\n\n- 예산 [▶ 0:01](/wiki/recordings/7?t=1)";
    // 아직 있음 · 넣기 전 본문과 같음 · 그사이 동료가 쓴 줄이 있어도 항목은 사라짐
    assertThat(MinutesBody.reverted(base, next, next, next + "\n동료 줄")).isFalse();
    assertThat(MinutesBody.reverted(base, next, next, base)).isTrue();
    assertThat(MinutesBody.reverted(base, next, next, base + "\n동료 줄")).isTrue();
    // 되돌리기 전에 이미 사람이 항목을 지웠으면 없다는 것만으로 되돌렸다고 보지 않는다.
    assertThat(MinutesBody.reverted(base, next, "메모\n\n## 안건", "메모\n\n## 안건")).isFalse();
  }
}
