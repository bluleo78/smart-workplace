package com.workplace.agentruntime.dto;

import com.workplace.auth.dto.ModelOption;
import java.util.List;

/**
 * runner 가 보고하는 모델 목록 받기 결과(WP-3014).
 *
 * @param ok 받기 성공 여부
 * @param models 성공 시 받은 모델 목록(없으면 빈 목록으로 본다)
 * @param reason 실패 시 짧은 사유 코드(예: {@code sign_in}) — 토큰·원문은 담지 않는다
 */
public record RunnerModelProbeResultRequest(boolean ok, List<ModelOption> models, String reason) {}
