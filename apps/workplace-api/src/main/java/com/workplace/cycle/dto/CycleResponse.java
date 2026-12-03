package com.workplace.cycle.dto;

import java.time.Instant;
import java.time.LocalDate;

/** 사이클 단건 응답 DTO. capacityMinutes(WP-2308)는 팀 가용량(분), 정하지 않았으면 null. */
public record CycleResponse(
    Long id,
    Long projectId,
    String name,
    String goal,
    LocalDate startDate,
    LocalDate endDate,
    String status,
    Instant createdAt,
    Instant updatedAt,
    Integer capacityMinutes) {}
