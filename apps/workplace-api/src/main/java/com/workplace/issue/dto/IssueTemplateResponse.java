package com.workplace.issue.dto;

import com.workplace.label.dto.LabelSummary;
import java.util.List;

/** 이슈 템플릿 응답(WP-2310) — 설정 절과 새 이슈 창이 함께 쓴다. labels 는 기본 라벨(이름·색 포함). */
public record IssueTemplateResponse(
    Long id,
    Long projectId,
    Long typeId,
    String name,
    String body,
    String defaultPriority,
    boolean isDefault,
    int position,
    List<LabelSummary> labels) {}
