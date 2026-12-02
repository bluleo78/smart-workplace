package com.workplace.issue.workflow.repository;

import java.time.Instant;
import java.util.List;

/**
 * 이슈의 사람 차례(WP-2265) 한 건 — 활성 실행의 지금 노드가 human_task 인 방문. 노드 이름·질문 대기 여부는 게시본 모델에서 읽는다.
 *
 * @param nodeName 모델 노드 이름(없으면 null — 부르는 쪽이 key 로 대신한다)
 * @param asking 노드에 returnTo 가 있는 질문 대기인지
 */
public record HumanTurnRow(
    long issueId,
    String nodeKey,
    String nodeName,
    List<Long> assigneeIds,
    Instant enteredAt,
    boolean asking) {}
