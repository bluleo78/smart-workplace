package com.workplace.issue.workflow.dto;

/**
 * 한 건 옮기기 응답(WP-2490).
 *
 * @param fromVersionNo 옮기기 전 버전 번호
 * @param toVersionNo 옮길(옮긴) 최신 게시 버전 번호
 * @param dryRun 검사만 한 요청이었는가
 * @param migrated 실제로 옮겼는가(dryRun 이면 false)
 * @param workflow 옮긴 뒤 실행 view(dryRun 이면 지금 그대로)
 */
public record WorkflowMigrateResponse(
    int fromVersionNo,
    int toVersionNo,
    boolean dryRun,
    boolean migrated,
    IssueWorkflowView workflow) {}
