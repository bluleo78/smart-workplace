package com.workplace.home.dto;

import java.time.Instant;

/**
 * 활동 피드 1건 — 이슈 컨텍스트 + 행위자 + 이벤트. id 는 이력 id 이고, 음수면 이력이 아닌 이슈 생성 행(-issue.id, eventType CREATED,
 * WP-3531)이다.
 */
public record ActivityEntryResponse(
    Long id,
    Long issueId,
    String projectKey,
    Integer issueNumber,
    String issueTitle,
    Long actorId,
    String actorName,
    String actorKind,
    String eventType,
    Instant createdAt) {}
