package com.workplace.issue.dto;

import java.time.Instant;
import tools.jackson.databind.JsonNode;

/** 필드 정의 응답 DTO. options 는 null 또는 string 배열 JsonNode. */
public record IssueFieldDefResponse(
    Long id,
    Long projectId,
    String name,
    String type,
    JsonNode options,
    int position,
    int version,
    Instant createdAt,
    Instant updatedAt) {}
