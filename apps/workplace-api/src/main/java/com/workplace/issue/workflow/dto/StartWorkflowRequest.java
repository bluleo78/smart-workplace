package com.workplace.issue.workflow.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * 워크플로우 시작 요청(WP-1985, 시작 단계·담당 WP-2911).
 *
 * @param workflowId 시작할 워크플로우(같은 프로젝트의 것만, 활성 게시 버전으로 시작한다)
 * @param dryRun true 면 저장하지 않고 같은 판정으로 시작했을 때의 view 만 돌려준다(빠지면 false)
 * @param startNode 시작할 단계(노드 키, agent_task·human_task 만). 빠지거나 비면 시작 규칙이 단계를 정한다(지금과 같다)
 * @param assigneeIds 그 단계의 담당(그 노드 역할 후보 안, 중복은 한 번). 빠지거나 비면 이슈 담당·후보에서 정한다
 */
public record StartWorkflowRequest(
    @NotNull Long workflowId,
    Boolean dryRun,
    @Size(max = 100) String startNode,
    @Size(max = 20) List<Long> assigneeIds) {

  /** 옛 2칸 생성자 — 시작 단계·담당 없이 시작 규칙으로 시작한다. 새 칸을 모르는 호출부가 같은 모양으로 읽히게 둔다. */
  public StartWorkflowRequest(Long workflowId, Boolean dryRun) {
    this(workflowId, dryRun, null, null);
  }

  /** dryRun 이 빠졌으면 실제 시작으로 본다. */
  public boolean isDryRun() {
    return Boolean.TRUE.equals(dryRun);
  }
}
