package com.workplace.issue.workflow.dto;

import com.workplace.global.dto.UserSummary;
import java.util.List;

/**
 * 시작 창의 선택지·기본값(WP-2911) — {@code GET /issues/{id}/workflow/start-options} 의 응답.
 *
 * @param workflowId 정의 id
 * @param manager 호출자가 프로젝트 관리자인지 — 관리자만 규칙 밖 단계(managerOnly)를 고를 수 있다
 * @param nodes 시작 단계로 고를 수 있는 모든 task 노드(모델에 적힌 순서)
 * @param defaultNode 시작 규칙이 정할 단계(정할 수 없으면 null)
 * @param defaultAssigneeIds 그 단계의 기본 담당(정할 수 없으면 빈 목록)
 * @param ruleStart 인자 없는 시작(시작 규칙)이 기본 단계·담당과 똑같이 시작하는지(WP-2912 리뷰 후속) — 참이면 창은 기본값을 바꾸지 않았을 때
 *     startNode·assigneeIds 를 빼고 보내 「직접 고른 시작」 검사(담당 가용성 등)를 타지 않는다
 */
public record StartOptionsView(
    long workflowId,
    boolean manager,
    List<StartNodeOption> nodes,
    String defaultNode,
    List<Long> defaultAssigneeIds,
    boolean ruleStart) {

  /**
   * 고를 수 있는 단계 하나.
   *
   * @param managerOnly 시작 규칙이 닿지 않는 단계라 관리자만 고를 수 있는지
   * @param candidates 이 단계의 담당 후보(역할·직접 지정·열린 노드 규칙대로)
   */
  public record StartNodeOption(
      String key,
      String name,
      String type,
      String roleKey,
      boolean managerOnly,
      List<UserSummary> candidates) {}
}
