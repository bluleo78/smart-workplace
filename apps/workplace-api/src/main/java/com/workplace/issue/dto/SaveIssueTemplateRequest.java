package com.workplace.issue.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * 이슈 템플릿 추가·고치기 요청(WP-2310). typeId 는 추가할 때만 쓴다 — 고칠 때는 유형을 옮기지 않는다(무시).
 *
 * @param name 같은 유형 안에서 고유한 이름(최대 60자)
 * @param body 마크다운 본문(비워도 됨, 최대 20000자)
 * @param defaultPriority 기본 우선순위(null 이면 채우지 않음)
 * @param isDefault 이 유형의 기본 템플릿으로 삼을지 — true 면 같은 유형의 기존 기본은 내려간다
 * @param labelIds 기본 라벨(같은 프로젝트 라벨만)
 */
public record SaveIssueTemplateRequest(
    Long typeId,
    @NotBlank @Size(max = 60) String name,
    @Size(max = 20000) String body,
    @Pattern(regexp = IssuePriorities.REGEX) String defaultPriority,
    Boolean isDefault,
    List<Long> labelIds) {}
