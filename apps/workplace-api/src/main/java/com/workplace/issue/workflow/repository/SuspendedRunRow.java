package com.workplace.issue.workflow.repository;

import java.time.Instant;
import java.util.List;

/**
 * 이슈의 멈춘 실행(WP-2362) 한 건 — 활성 실행이 SUSPENDED 이고, 이 행은 그 실행의 지금 노드에서 가장 최근 방문이다(방문 상태는 따로 검사하지 않는다).
 * 노드 이름은 게시본 모델에서 읽는다.
 *
 * @param nodeName 모델 노드 이름(없으면 null — 부르는 쪽이 key 로 대신한다)
 * @param rule 멈춘 까닭(UNRESPONSIVE·BLOCKED·FAILED, 멈춤 이벤트가 없으면 VISIT_LIMIT)
 * @param message 방문의 error(없으면 null)
 * @param suspendedAt 멈춤 이벤트 시각(없으면 방문 진입 시각)
 * @param cause 반응 없음 멈춤의 세부 까닭(멈춤 이벤트 payload rule — OFFLINE 등, WP-3035). 반응 없음이 아니면 null
 * @param assigneeIds 그 방문의 담당 사용자 id — 「나와 관련」 범위 판정에 쓴다
 */
public record SuspendedRunRow(
    long issueId,
    String nodeKey,
    String nodeName,
    String rule,
    String message,
    Instant suspendedAt,
    List<Long> assigneeIds,
    String cause) {}
