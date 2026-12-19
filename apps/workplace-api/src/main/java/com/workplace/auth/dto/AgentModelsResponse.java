package com.workplace.auth.dto;

import java.util.List;

/**
 * Task10 — 저장된 자격증명 기준 모델 목록. anthropic 은 Anthropic Models API 실시간 조회(#873, 실패 시 정적 폴백), opencode 는
 * 저장된 payload 로 실시간 프로브(id 에 {@code providerId/} 접두 부여).
 *
 * @param probe Gemini 계정 모델 목록 받기 상태(WP-3014) — {@code PENDING}(받는 중)·{@code FAILED}(실패)이고 목록이 아직
 *     없을 때만, 그 밖에는 null
 * @param canProbe 관리자가 「다시 받기」로 받기를 걸 수 있는가(WP-3014 리뷰 후속) — 묶인 Gemini 계정일 때만 true. 이관 전 옛 Gemini
 *     연결(묶인 계정 없음)은 받기 행을 둘 계정이 없어 다시 받기가 늘 400 이므로 false — 화면은 단추 대신 Pod 보고를 기다린다고 안내한다
 */
public record AgentModelsResponse(
    String provider, List<ModelOption> models, String probe, boolean canProbe) {

  /** 받기 상태가 없는 응답 — 기존 생성처가 그대로 쓴다(받기를 걸 수 없다). */
  public AgentModelsResponse(String provider, List<ModelOption> models) {
    this(provider, models, null, false);
  }
}
