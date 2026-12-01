package com.workplace.issue.workflow.domain;

import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/**
 * 워크플로우의 담당 지정표 — 역할 키별·노드 키별 지정된 사용자 id(WP-2230, 표 workflow_assignment).
 *
 * <p>왜: 정의(YAML)가 아니라 별도 표가 「누가 이 역할·노드의 후보인가」를 가진다. 도메인은 DB 를 모르므로 서비스가 표를 읽어 이 값으로 넘기고, {@link
 * RunRoleMembers} 가 지금 활성 구성원과 맞춘다.
 *
 * @param roles 역할 키 → 지정된 사용자 id
 * @param nodes 노드 키 → 지정된 사용자 id(노드 지정 노드만)
 */
public record WorkflowAssignments(Map<String, Set<Long>> roles, Map<String, Set<Long>> nodes) {

  /** 없는 맵은 빈 값, 집합은 순서를 지켜 불변으로 복사한다(소비자가 null 을 보지 않게). */
  public WorkflowAssignments {
    roles = copy(roles);
    nodes = copy(nodes);
  }

  /** 지정이 하나도 없는 표(후보 0명 — 막힘). */
  public static WorkflowAssignments empty() {
    return new WorkflowAssignments(Map.of(), Map.of());
  }

  /**
   * 한 키의 지정을 주어진 사용자들로 바꾼 새 표(이 표는 그대로). kind 는 ROLE → 역할, 그 밖(NODE) → 노드. 저장 전에 「바꾼 뒤의 표」로 판정할 때
   * 쓴다.
   */
  public WorkflowAssignments with(String kind, String key, Collection<Long> ids) {
    Map<String, Set<Long>> r = new LinkedHashMap<>(roles);
    Map<String, Set<Long>> n = new LinkedHashMap<>(nodes);
    ("ROLE".equals(kind) ? r : n).put(key, new LinkedHashSet<>(ids));
    return new WorkflowAssignments(r, n);
  }

  /**
   * 키 이름을 바꿔 지정을 옮긴 새 표 — 저장소 renameKey 와 같은 규칙: 원본에 지정이 없거나 이름이 같으면 그대로이고, 옮길 지정이 있는데 새 키에도 지정이
   * 있으면 IllegalStateException 이다. keepOld 면 옛 키 지정을 남기고 새 키로 복사한다.
   */
  public WorkflowAssignments renamed(String kind, String from, String to, boolean keepOld) {
    Map<String, Set<Long>> m = "ROLE".equals(kind) ? roles : nodes;
    if (from.equals(to) || m.getOrDefault(from, Set.of()).isEmpty()) {
      return this;
    }
    if (!m.getOrDefault(to, Set.of()).isEmpty()) {
      throw new IllegalStateException("이미 지정이 있는 키로는 바꿀 수 없다: " + kind + "/" + to);
    }
    Map<String, Set<Long>> moved = new LinkedHashMap<>(m);
    moved.put(to, keepOld ? moved.get(from) : moved.remove(from));
    return "ROLE".equals(kind)
        ? new WorkflowAssignments(moved, nodes)
        : new WorkflowAssignments(roles, moved);
  }

  private static Map<String, Set<Long>> copy(Map<String, Set<Long>> src) {
    Map<String, Set<Long>> out = new LinkedHashMap<>();
    if (src != null) {
      src.forEach(
          (k, v) ->
              out.put(
                  k, v == null ? Set.of() : Collections.unmodifiableSet(new LinkedHashSet<>(v))));
    }
    return Collections.unmodifiableMap(out);
  }
}
