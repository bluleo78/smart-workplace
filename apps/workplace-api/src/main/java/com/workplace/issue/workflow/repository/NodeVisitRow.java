package com.workplace.issue.workflow.repository;

import java.time.OffsetDateTime;

/**
 * 노드 방문 조회 한 줄(WP-2179) — 나간 방문에 실행·이슈 번호·제목과 실행이 고정한 버전 id 를 붙인 것.
 *
 * @param versionId 실행이 고정한 게시 버전 id(결과 이름을 그 버전 모델에서 찾는다)
 */
public record NodeVisitRow(
    long runId,
    long issueId,
    int issueNumber,
    String title,
    long versionId,
    String outcome,
    OffsetDateTime enteredAt,
    OffsetDateTime leftAt) {}
