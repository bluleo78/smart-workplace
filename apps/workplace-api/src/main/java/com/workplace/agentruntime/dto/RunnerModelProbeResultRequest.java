package com.workplace.agentruntime.dto;

import com.workplace.auth.dto.ModelOption;
import java.util.List;
import tools.jackson.databind.JsonNode;

/**
 * runner 가 보고하는 모델 목록 받기 결과(WP-3014).
 *
 * @param ok 받기 성공 여부
 * @param models 성공 시 받은 모델 목록(없으면 빈 목록으로 본다)
 * @param reason 실패 시 짧은 사유 코드(예: {@code sign_in}) — 토큰·원문은 담지 않는다
 * @param usage 받기 Pod 가 함께 돌린 사용량(WP-3043) — 없을 수 있다. 모양({"fiveHour"?:{…},"weekly"?:{…}})은 일부러 느슨한
 *     JSON 으로 받고 서비스가 읽는다(모양이 틀린 사용량이 모델 결과까지 400 으로 막지 않게)
 */
public record RunnerModelProbeResultRequest(
    boolean ok, List<ModelOption> models, String reason, JsonNode usage) {}
