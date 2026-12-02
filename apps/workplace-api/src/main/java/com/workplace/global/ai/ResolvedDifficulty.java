package com.workplace.global.ai;

import org.jspecify.annotations.Nullable;

/**
 * 실제 적용되는 AI 난이도(WP-2245) — 값과 출처, 그리고 화면이 「기본 — 상 (도구)」 를 보여 주도록 도구 기본값·도구 이름을 함께 담는다.
 *
 * @param value 적용 값(저장 값이 있으면 그것, 없으면 기본값)
 * @param source 저장 값이면 SET, 기본값이면 DEFAULT
 * @param defaultValue 도구 기준 기본값
 * @param tool 기본값의 근거 도구(모르면 null)
 */
public record ResolvedDifficulty(
    AgentDifficulty value,
    DifficultySource source,
    AgentDifficulty defaultValue,
    @Nullable String tool) {

  /** 저장 값(없을 수 있음)과 도구로 적용 난이도를 정한다. */
  public static ResolvedDifficulty resolve(
      @Nullable AgentDifficulty stored, @Nullable String tool) {
    AgentDifficulty def = AgentDifficulty.defaultFor(tool);
    return stored == null
        ? new ResolvedDifficulty(def, DifficultySource.DEFAULT, def, tool)
        : new ResolvedDifficulty(stored, DifficultySource.SET, def, tool);
  }

  /** DB 에서 읽은 저장 문자열(대문자 HIGH·MID·LOW 아니면 없는 것으로 본다)과 도구로 적용 난이도를 정한다. */
  public static ResolvedDifficulty resolve(@Nullable String storedRaw, @Nullable String tool) {
    return resolve(AgentDifficulty.parse(storedRaw).orElse(null), tool);
  }
}
