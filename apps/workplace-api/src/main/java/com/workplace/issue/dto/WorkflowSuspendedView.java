package com.workplace.issue.dto;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.workflow.dto.IssueWorkflowView;
import java.time.Instant;
import java.util.List;

/**
 * 조치 필요(WP-2362) — 이슈의 활성 워크플로우 실행이 SUSPENDED(멈춤)일 때 /me/ai-tasks 행에 싣는 멈춘 지점·까닭 요약. 멈춘 실행은 사람이 풀어
 * 줘야 진행되므로 agent_work 행이 없어도 「조치 필요」로 그린다.
 *
 * @param nodeKey 멈춘 지금 노드 key
 * @param nodeName 모델 노드의 이름(없으면 key)
 * @param suspendReason 멈춘 까닭(rule: UNRESPONSIVE·BLOCKED·FAILED·VISIT_LIMIT, message: 방문 error 또는
 *     null)
 * @param suspendedAt 멈춘 시각 — 멈춤 이벤트 시각(없으면 방문 진입 시각), 행의 마지막 보고 시각
 * @param assignees 멈춘 방문의 담당 사용자(없으면 빈 목록) — AI 작업 기록이 없고 이슈 담당과 노드 담당이 달라도 담당 칸을 채운다
 */
public record WorkflowSuspendedView(
    String nodeKey,
    String nodeName,
    IssueWorkflowView.SuspendReason suspendReason,
    Instant suspendedAt,
    List<UserSummary> assignees) {}
