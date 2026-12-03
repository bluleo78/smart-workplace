package com.workplace.issue.dto;

import java.time.Instant;

/**
 * 유형 정의 단건 응답. 관리 페이지에서 사용.
 *
 * @param templateCount 이 유형에 딸린 이슈 템플릿 수(WP-2310) — 유형 삭제 확인 창이 함께 지워짐을 알린다. 목록·고치기 응답이 채운다(새로 만든
 *     유형은 0)
 */
public record IssueTypeResponse(
    Long id,
    Long projectId,
    String name,
    String colorToken,
    String icon,
    boolean isSystem,
    int position,
    Instant createdAt,
    Instant updatedAt,
    int templateCount) {}
