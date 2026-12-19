package com.workplace.auth.dto;

import java.util.List;

/**
 * Task10 — 저장된 자격증명 기준 모델 목록. anthropic 은 Anthropic Models API 실시간 조회(#873, 실패 시 정적 폴백), opencode 는
 * 저장된 payload 로 실시간 프로브(id 에 {@code providerId/} 접두 부여).
 *
 * @param probe Gemini 계정 모델 목록 받기 상태(WP-3014) — {@code PENDING}(받는 중)·{@code FAILED}(실패)이고 목록이 아직
 *     없을 때만, 그 밖에는 null
 */
public record AgentModelsResponse(String provider, List<ModelOption> models, String probe) {

  /** 받기 상태가 없는 응답 — 기존 생성처가 그대로 쓴다. */
  public AgentModelsResponse(String provider, List<ModelOption> models) {
    this(provider, models, null);
  }
}
