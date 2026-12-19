package com.workplace.agentruntime.dto;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * runner 가 받아 가는 「이 위치에 떠 있어야 할 AI」 목록(WP-1249). runner 는 목록에 없는 자기 라벨 리소스를 지운다 — 끄기·위치 이동·삭제가 모두
 * 같은 규칙이다.
 *
 * @param pollIntervalSeconds 변경 스트림을 놓쳐도 맞춰지도록 runner 가 다시 조회할 주기(초)
 * @param mcpUrl AI 가 붙을 MCP 주소
 * @param apiUrl AI 가 부를 REST 주소({@code /api/v1} 까지)
 * @param modelProbes 이 위치에서 runner 가 일회성 Pod 로 돌릴 Gemini 계정 모델 목록 받기(WP-3014) — 없으면 빈 목록
 */
public record RunnerDesiredResponse(
    long locationId,
    String locationName,
    OffsetDateTime generatedAt,
    int pollIntervalSeconds,
    String mcpUrl,
    String apiUrl,
    List<RunnerDesiredAgent> agents,
    List<RunnerModelProbe> modelProbes) {}
