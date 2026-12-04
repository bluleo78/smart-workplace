package com.workplace.agentruntime.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * runner 가 본 노드 하나의 디스크 상태(WP-2361) — 관찰 보고의 nodeDisks 항목. 측정(OK·OVER)과 압박(PRESSURE)은 같은 노드라도 따로
 * 온다.
 *
 * @param node k8s 노드 이름, 노드를 아직 모르는 Pending Pod 는 「(배치 전)」
 * @param state OK(기준 아래)·OVER(기준 넘음)·PRESSURE(디스크 압박으로 Pod 가 쫓겨나거나 못 뜸)
 * @param usedPercent 사용률(%) — PRESSURE 는 null
 * @param availableBytes 남은 바이트 — PRESSURE 는 null
 * @param thresholdPercent runner 의 경고 기준(%)
 * @param topAgents OVER 일 때 디스크를 많이 쓰는 AI(최대 3, 상한은 넉넉히 20)
 * @param pressureAgents PRESSURE 신호를 낸 AI와 사유
 */
public record RunnerNodeDisk(
    @NotBlank @Size(max = 253) String node,
    @NotNull @Pattern(regexp = "OK|OVER|PRESSURE") String state,
    @Min(0) @Max(100) Integer usedPercent,
    @PositiveOrZero Long availableBytes,
    @Min(1) @Max(99) Integer thresholdPercent,
    @Size(max = 20) List<@Valid RunnerNodeDiskAgent> topAgents,
    @Size(max = 50) List<@Valid RunnerNodeDiskAgent> pressureAgents) {}
