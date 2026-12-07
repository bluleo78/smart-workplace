package com.workplace.cycle.dto;

import java.time.Instant;
import java.time.LocalDate;

/**
 * 사이클 단건 응답 DTO. capacityMinutes(WP-2308)는 팀 가용량(분), 정하지 않았으면 null. completedAt(WP-2503)은 완료 처리 시각,
 * 완료 상태가 아니거나 옛 완료 사이클이면 null.
 */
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
    Integer capacityMinutes,
    Instant completedAt) {

  /** CycleRow → CycleResponse 변환. 사이클 서비스와 결과 조회(issue 모듈)가 같은 변환을 쓰도록 DTO 에 둔다. */
  public static CycleResponse from(CycleRow r) {
    return new CycleResponse(
        r.id(),
        r.projectId(),
        r.name(),
        r.goal(),
        r.startDate(),
        r.endDate(),
        r.status(),
        r.createdAt(),
        r.updatedAt(),
        r.capacityMinutes(),
        r.completedAt());
  }
}
