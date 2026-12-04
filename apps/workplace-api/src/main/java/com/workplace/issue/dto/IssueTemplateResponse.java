package com.workplace.issue.dto;

import com.workplace.label.dto.LabelSummary;
import java.util.List;

/**
 * 이슈 템플릿 응답(WP-2310) — 설정 절과 새 이슈 창이 함께 쓴다. labels 는 기본 라벨(이름·색 포함). createdBy 는 만든 사람(이전 데이터·탈퇴자는
 * null), viewerCanManage 는 호출자가 이 템플릿을 고치고 지울 수 있는지(WP-2355).
 */
public record IssueTemplateResponse(
    Long id,
    Long projectId,
    Long typeId,
    String name,
    String body,
    String defaultPriority,
    boolean isDefault,
    int position,
    List<LabelSummary> labels,
    IssueTemplateCreator createdBy,
    boolean viewerCanManage) {}
