package com.workplace.issue.dto;

import java.time.Instant;

/** 이슈 히스토리 한 건 응답 DTO. actor 표시 이름 + kind 포함 (USER/AGENT 시각 구분용). */
public record IssueHistoryEntryResponse(
    Long id,
    Long actorId,
    String actorName,
    String actorKind,
    String eventType,
    String fromValue,
    String toValue,
    Instant createdAt,
    // 행위자 username — AI 도구가 표시 이름 대신 이 값으로 사람을 가리킨다(WP-307).
    String actorUsername) {

  /** toValue 만 바꾼 사본 — 이력 가림(redact)처럼 나머지 필드는 그대로 두고 페이로드만 교체할 때 쓴다. */
  public IssueHistoryEntryResponse withToValue(String toValue) {
    return new IssueHistoryEntryResponse(
        id, actorId, actorName, actorKind, eventType, fromValue, toValue, createdAt, actorUsername);
  }
}
