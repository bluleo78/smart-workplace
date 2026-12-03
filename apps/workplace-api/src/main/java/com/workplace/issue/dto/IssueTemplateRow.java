package com.workplace.issue.dto;

/** 이슈 템플릿 DB 행(WP-2310) — 라벨은 따로 읽어 응답에서 붙인다. */
public record IssueTemplateRow(
    Long id,
    Long projectId,
    Long typeId,
    String name,
    String body,
    String defaultPriority,
    boolean isDefault,
    int position) {}
