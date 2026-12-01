package com.workplace.issue.workflow.dto;

import java.util.List;

/**
 * 워크플로우의 담당 지정 요약(WP-2230) — 역할·노드별 담당 사용자와 경고. GET /workflows/{id}/assignments 의 응답이자
 * WorkflowDetail 의 assignments 칸이다.
 *
 * @param roles 초안 YAML 의 역할(적힌 순서) 뒤에 YAML 에 없지만 지정이 남은 키(unused)
 * @param nodes 초안 YAML 의 {@code assign: direct} 노드 뒤에 YAML 에 없지만 지정이 남은 키(unused)
 * @param warnings NO_ASSIGNEE·UNUSED·RENAMED_KEY
 */
public record WorkflowAssignmentsView(
    List<Entry> roles, List<Entry> nodes, List<Warning> warnings) {

  /**
   * 키 하나의 지정.
   *
   * @param name 표시 이름(역할·노드에 이름이 없으면 null)
   * @param unused 지정은 남았는데 초안 YAML 에는 없는 키
   */
  public record Entry(String key, String name, List<UserRef> users, boolean unused) {}

  /**
   * 지정된 사용자.
   *
   * @param active 지금 프로젝트의 활성 실효 구성원인가(나갔거나 정지면 false)
   */
  public record UserRef(long id, String username, String name, boolean active) {}

  /**
   * 경고 한 건.
   *
   * @param kind NO_ASSIGNEE | UNUSED | RENAMED_KEY
   */
  public record Warning(String kind, String key, String message) {}
}
