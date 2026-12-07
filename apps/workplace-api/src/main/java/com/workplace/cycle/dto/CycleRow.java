package com.workplace.cycle.dto;

import java.time.Instant;
import java.time.LocalDate;

/** 리포지토리 → 서비스 전달용 내부 사이클 row. */
public record CycleRow(
    Long id,
    Long projectId,
    String name,
    String goal,
    LocalDate startDate,
    LocalDate endDate,
    String status,
    // WP-2308 팀 가용량(분) — null 이면 정하지 않음
    Integer capacityMinutes,
    Instant createdAt,
    Instant updatedAt,
    // WP-2503 완료 처리 시각 — COMPLETED 가 아니거나 옛 완료 사이클이면 null
    Instant completedAt) {}
