package com.workplace.agentruntime.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;

/**
 * AI 하트비트 요청(WP-2352) — 지금 일하는 이슈의 키. 키 꼴(프로젝트 키-번호)이 아니면 400.
 *
 * @param issueKey 이슈 키(예: WP-2352)
 */
public record HeartbeatRequest(
    @NotBlank @Pattern(regexp = "^[A-Za-z][A-Za-z0-9_]*-\\d+$") String issueKey) {}
