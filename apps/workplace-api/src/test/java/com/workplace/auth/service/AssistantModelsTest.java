package com.workplace.auth.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.ModelOption;
import java.util.List;
import org.junit.jupiter.api.Test;

/** WP-3207 — 별칭(opus·sonnet) 덧붙이기 규칙. */
class AssistantModelsTest {

  private static final List<String> OPUS = List.of("LOW", "HIGH", "MAX");
  private static final List<String> SONNET = List.of("LOW", "MEDIUM", "HIGH");

  @Test
  void 계열_첫_항목의_efforts_를_복사해_맨_앞에_붙인다() {
    var in =
        List.of(
            new ModelOption("claude-opus-5-6", "Claude Opus 5.6", OPUS),
            new ModelOption("claude-sonnet-5-6", "Claude Sonnet 5.6", SONNET),
            new ModelOption("claude-opus-5-5", "Claude Opus 5.5", List.of("LOW")));

    var out = AssistantModels.withAliases(in);

    assertThat(out).hasSize(5);
    assertThat(out.get(0)).isEqualTo(new ModelOption("opus", "Opus(최신)", OPUS));
    assertThat(out.get(1)).isEqualTo(new ModelOption("sonnet", "Sonnet(최신)", SONNET));
    assertThat(out.subList(2, 5)).isEqualTo(in);
  }

  @Test
  void 한_계열만_있으면_그_별칭만_앞에_붙고_efforts_를_복사한다() {
    var in =
        List.of(
            new ModelOption("claude-sonnet-5-6", "Claude Sonnet 5.6", SONNET),
            new ModelOption("claude-haiku-5-5", "Claude Haiku 5.5"));

    var out = AssistantModels.withAliases(in);

    assertThat(out)
        .extracting(ModelOption::id)
        .containsExactly("sonnet", "claude-sonnet-5-6", "claude-haiku-5-5");
    assertThat(out.get(0).efforts()).isEqualTo(SONNET);
  }

  @Test
  void 계열이_없으면_그_별칭은_붙이지_않는다() {
    var out = AssistantModels.withAliases(List.of(new ModelOption("claude-haiku-5-5", "H")));

    assertThat(out).extracting(ModelOption::id).containsExactly("claude-haiku-5-5");
  }

  @Test
  void 입력에_이미_별칭이_있으면_그_별칭은_더하지_않는다() {
    var in =
        List.of(
            new ModelOption("sonnet", "Sonnet(최신)"),
            new ModelOption("claude-opus-5-6", "o"),
            new ModelOption("claude-sonnet-5-6", "s"));

    var out = AssistantModels.withAliases(in);

    assertThat(out)
        .extracting(ModelOption::id)
        .containsExactly("opus", "sonnet", "claude-opus-5-6", "claude-sonnet-5-6");
  }

  @Test
  void 접두가_붙은_id_는_계열로_보지_않는다() {
    var in = List.of(new ModelOption("openai/claude-opus-5-6", "o", OPUS));

    var out = AssistantModels.withAliases(in);

    assertThat(out).extracting(ModelOption::id).containsExactly("openai/claude-opus-5-6");
  }

  @Test
  void 폴백_목록은_별칭_뒤에_5_6_세대다() {
    assertThat(AssistantModels.ANTHROPIC)
        .extracting(ModelOption::id)
        .containsExactly(
            "opus",
            "sonnet",
            "claude-sonnet-5-6",
            "claude-opus-5-6",
            "claude-fable-5-2",
            "claude-haiku-5-5",
            "claude-haiku-4-5-20251001");
  }
}
