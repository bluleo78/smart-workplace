package com.workplace.global.ai;

import java.util.Arrays;
import java.util.Optional;
import org.jspecify.annotations.Nullable;

/**
 * AI 가 맡을 수 있는 난이도(WP-2245) — 선언 순서가 낮은→높은이며, 「개발자 할당 단계가 이슈 난이도 이상을 맡을 수 있는 AI」 를 고를 때 {@link
 * #compareTo} 로 비교한다. 문자열 값은 대문자 HIGH·MID·LOW 만 인정한다.
 */
public enum AgentDifficulty {
  LOW,
  MID,
  HIGH;

  /**
   * 도구별 기본 난이도 — claude-code(·claude-code-* 변형)는 HIGH, opencode 는 LOW, 그 밖이나 도구를 모르면 MID. 저장 값이 없는
   * AI 에 적용한다.
   */
  public static AgentDifficulty defaultFor(@Nullable String tool) {
    if (tool == null) return MID;
    if (tool.equals("claude-code") || tool.startsWith("claude-code-")) return HIGH;
    if (tool.equals("opencode")) return LOW;
    return MID;
  }

  /** 문자열 해석 — 정확히 대문자 HIGH·MID·LOW 만 받고(소문자·공백·null·빈 값은 빈 결과) 그 밖은 비어 있다. */
  public static Optional<AgentDifficulty> parse(@Nullable String raw) {
    if (raw == null) return Optional.empty();
    return Arrays.stream(values()).filter(d -> d.name().equals(raw)).findFirst();
  }
}
