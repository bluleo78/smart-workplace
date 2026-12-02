package com.workplace.global.ai;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** AI 가 맡을 수 있는 난이도(WP-2245) — 도구별 기본값, 대문자만 받는 해석, 저장 값·기본값 합성을 검증한다. */
class AgentDifficultyTest {

  @Test
  void defaultFor_mapsToolToDefault() {
    assertThat(AgentDifficulty.defaultFor("claude-code")).isEqualTo(AgentDifficulty.HIGH);
    assertThat(AgentDifficulty.defaultFor("claude-code-deploy")).isEqualTo(AgentDifficulty.HIGH);
    assertThat(AgentDifficulty.defaultFor("opencode")).isEqualTo(AgentDifficulty.LOW);
    assertThat(AgentDifficulty.defaultFor("codex")).isEqualTo(AgentDifficulty.MID);
    assertThat(AgentDifficulty.defaultFor(null)).isEqualTo(AgentDifficulty.MID);
  }

  @Test
  void parse_acceptsUppercaseOnly() {
    assertThat(AgentDifficulty.parse("HIGH")).contains(AgentDifficulty.HIGH);
    assertThat(AgentDifficulty.parse("MID")).contains(AgentDifficulty.MID);
    assertThat(AgentDifficulty.parse("LOW")).contains(AgentDifficulty.LOW);
    assertThat(AgentDifficulty.parse("high")).isEmpty();
    assertThat(AgentDifficulty.parse("TOP")).isEmpty();
    assertThat(AgentDifficulty.parse(" HIGH")).isEmpty();
    assertThat(AgentDifficulty.parse("")).isEmpty();
    assertThat(AgentDifficulty.parse(null)).isEmpty();
  }

  @Test
  void order_isLowToHigh() {
    assertThat(AgentDifficulty.LOW).isLessThan(AgentDifficulty.MID);
    assertThat(AgentDifficulty.MID).isLessThan(AgentDifficulty.HIGH);
  }

  @Test
  void resolve_withoutStored_usesToolDefault() {
    ResolvedDifficulty r = ResolvedDifficulty.resolve((AgentDifficulty) null, "opencode");
    assertThat(r.value()).isEqualTo(AgentDifficulty.LOW);
    assertThat(r.source()).isEqualTo(DifficultySource.DEFAULT);
    assertThat(r.defaultValue()).isEqualTo(AgentDifficulty.LOW);
    assertThat(r.tool()).isEqualTo("opencode");
  }

  @Test
  void resolve_withStored_keepsStoredAndReportsDefault() {
    ResolvedDifficulty r = ResolvedDifficulty.resolve(AgentDifficulty.MID, "claude-code");
    assertThat(r.value()).isEqualTo(AgentDifficulty.MID);
    assertThat(r.source()).isEqualTo(DifficultySource.SET);
    assertThat(r.defaultValue()).isEqualTo(AgentDifficulty.HIGH);
  }
}
