package com.workplace.issue.dto;

import com.workplace.global.dto.UserSummary;
import java.time.Instant;
import java.util.List;

/**
 * 사람 차례(WP-2265) — 활성 워크플로우 실행의 지금 노드가 사람 노드(human_task)일 때, /me/ai-tasks 행에 싣는 그 노드의 요약.
 * agent_work 행 없이 실행 위치로 계산하므로 AI 작업이 없는 이슈도 「답변 필요」로 그릴 수 있다.
 *
 * @param nodeKey 지금 노드 key
 * @param nodeName 모델 노드의 이름(없으면 key)
 * @param assignees 이 방문의 담당 사용자(없으면 빈 목록)
 * @param enteredAt 노드에 들어온 시각 — 행의 마지막 보고 시각
 * @param asking 질문 대기(노드에 returnTo 가 있는 human_task)인지 — 웹이 이슈 챗으로 연결할지 가른다
 */
public record WorkflowTurnView(
    String nodeKey,
    String nodeName,
    List<UserSummary> assignees,
    Instant enteredAt,
    boolean asking) {}
