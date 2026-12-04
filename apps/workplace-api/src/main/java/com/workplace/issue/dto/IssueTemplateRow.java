package com.workplace.issue.dto;

/**
 * 이슈 템플릿 DB 행(WP-2310) — 라벨은 따로 읽어 응답에서 붙인다. createdBy 는 만든 사람 user.id(이전 데이터·탈퇴자는 null, WP-2355).
 */
public record IssueTemplateRow(
    Long id,
    Long projectId,
    Long typeId,
    String name,
    String body,
    String defaultPriority,
    boolean isDefault,
    int position,
    Long createdBy) {}
