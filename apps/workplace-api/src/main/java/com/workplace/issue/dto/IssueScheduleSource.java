package com.workplace.issue.dto;

/**
 * 워크플로우 일정이 만든 이슈의 출처(WP-2185) — 상세 응답이 「시스템 · <워크플로우 이름>」을 보일 수 있게 싣는다. 정의를 지운 뒤에도 이름 사본은 남는다.
 *
 * @param workflowId 이슈를 만든 워크플로우 정의 id(정의가 지워졌으면 null)
 * @param workflowName 이슈를 만들 당시의 정의 이름
 */
public record IssueScheduleSource(Long workflowId, String workflowName) {}
