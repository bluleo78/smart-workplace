package com.workplace.issue.workflow.dto;

import java.time.OffsetDateTime;

/**
 * 노드를 거쳐 간 방문 한 건(WP-2179, {@code GET /workflows/{id}/node-visits}) — 노드 서랍의 「최근 이 노드를 거친 이슈」 줄.
 *
 * @param issueKey 「프로젝트 키-번호」
 * @param outcome 방문이 고른 결과 키
 * @param outcomeName 그 결과의 표시 이름(실행이 고정한 버전 모델 기준, 그 버전에 결과가 없으면 null)
 * @param enteredAt 노드에 들어간 시각
 * @param leftAt 노드를 나간 시각
 */
public record WorkflowNodeVisit(
    long runId,
    long issueId,
    String issueKey,
    String title,
    String outcome,
    String outcomeName,
    OffsetDateTime enteredAt,
    OffsetDateTime leftAt) {}
