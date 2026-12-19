package com.workplace.agentaccount.probe;

import java.time.OffsetDateTime;

/**
 * Gemini 계정 모델 목록 받기 한 건(WP-3014, {@code agent_account_model_probe} 한 행) — 계정의 secret_version 하나에
 * 대한 받기 상태·결과.
 *
 * @param locationId 받기를 맡긴 runner 위치(위치를 못 골라 바로 실패한 행은 null)
 * @param status PENDING·READY·FAILED — 5분이 지난 PENDING 의 유효 상태는 {@link
 *     ModelProbeService#effectiveStatus} 로 본다
 * @param modelsJson READY 일 때 받은 모델 목록(JSON 배열 문자열), 아니면 null
 * @param failReason FAILED 일 때의 짧은 사유 코드(토큰·원문은 담지 않는다), 아니면 null
 */
public record ModelProbeRow(
    long id,
    long accountId,
    long secretVersion,
    Long locationId,
    String status,
    String modelsJson,
    String failReason,
    OffsetDateTime requestedAt,
    OffsetDateTime finishedAt) {}
