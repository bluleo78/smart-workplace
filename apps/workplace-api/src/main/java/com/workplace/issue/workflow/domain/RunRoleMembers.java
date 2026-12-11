package com.workplace.issue.workflow.domain;

import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * 역할·노드 → 지금의 활성 구성원(id) 해석표(WP-2230: 담당 지정표 기준).
 *
 * <p>왜: 후보는 정의의 username 이 아니라 지정표({@link WorkflowAssignments}) ∩ 지금 활성 구성원이다(설계 §7). 나간 사람은 자연히
 * 빠진다. 한 번 만들어 이동 판정·담당 고르기·options 가 같은 표를 쓰게 해 두 계산이 갈리지 않게 한다. 구성원 순서는 활성 입력 순서로 고정해 결정적이다. 지정이
 * 없는 역할·노드 지정 노드는 빈 목록(막힘)이고, 역할도 노드 지정도 없는 노드만 활성 전체다.
 */
public final class RunRoleMembers {

  /** 지금 활성 구성원 전체(입력 순서, id 중복은 처음 것만). */
  private final List<ActiveMember> all;

  /** 역할 키 → 구성원(활성 순서). */
  private final Map<String, List<ActiveMember>> byRole;

  /** 노드 키 → 지정 사용자 id(노드 지정 노드 해석용). */
  private final Map<String, Set<Long>> nodeAssigned;

  /** id → 구성원(활성 전체). */
  private final Map<Long, ActiveMember> byId;

  /** 열린 노드(역할·직접 지정 없음)의 후보에서만 빼는 사용자 id(WP-2714). 기본은 빈 집합. */
  private final Set<Long> openExcluded;

  /** 열린 노드의 후보 — 활성 전체에서 {@link #openExcluded} 를 뺀 것. 만들 때 한 번 계산해 둔다(nodeMembers 는 자주 불린다). */
  private final List<ActiveMember> openMembers;

  private RunRoleMembers(
      List<ActiveMember> all,
      Map<String, List<ActiveMember>> byRole,
      Map<String, Set<Long>> nodeAssigned,
      Map<Long, ActiveMember> byId,
      Set<Long> openExcluded) {
    this.all = all;
    this.byRole = byRole;
    this.nodeAssigned = nodeAssigned;
    this.byId = byId;
    this.openExcluded = openExcluded;
    this.openMembers =
        openExcluded.isEmpty()
            ? all
            : all.stream().filter(m -> !openExcluded.contains(m.id())).toList();
  }

  /**
   * 열린 노드 후보에서만 뺄 사용자 id 를 바꾼 새 인스턴스(나머지 표는 그대로). null·빈 집합이면 {@code this}.
   *
   * <p>왜: 개인 프로젝트에서 담당으로 둘 수 없는 AI(WP-2639)는 역할·직접 지정 없는 노드의 「활성 전체」 후보에서만 빠져야 한다. 역할 구성원·노드 지정은
   * 사람이 명시한 것이라 그대로 두고, 공용 조회를 거르면 역할·일정·정의 검증까지 달라지므로 실행 모습에서만 건다.
   */
  public RunRoleMembers withOpenExcluded(Set<Long> ids) {
    if (ids == null || ids.isEmpty()) {
      return this;
    }
    return new RunRoleMembers(all, byRole, nodeAssigned, byId, Set.copyOf(ids));
  }

  /**
   * 그 노드에서 후보로부터 뺀 사용자 id — 열린 노드면 열린 노드 제외 집합, 역할·직접 지정 노드면 빈 집합(불변). 담당 바꾸기가 「지금 담당이라 남기는」 예외를 후보
   * 거르기와 같은 노드 판정으로 정하게 한다.
   */
  public Set<Long> excludedFor(Node node) {
    return isOpen(node) ? openExcluded : Set.of();
  }

  /** 역할도 직접 지정도 없는 노드(후보가 활성 전체인 노드)인지. */
  private static boolean isOpen(Node node) {
    return node.roleKey() == null && !node.assignDirect();
  }

  /**
   * 모델의 역할마다 지정표의 지정 ∩ 지금 활성 구성원을 찾는다.
   *
   * @param model 실행이 고정한 게시본 모델(역할 키 목록)
   * @param active 프로젝트의 지금 활성 실효 구성원(null 항목은 건너뛰고 같은 id 가 겹치면 먼저 온 것)
   * @param assignments 그 워크플로우의 담당 지정표
   */
  public static RunRoleMembers of(
      WorkflowModel model, Collection<ActiveMember> active, WorkflowAssignments assignments) {
    WorkflowAssignments asg = assignments == null ? WorkflowAssignments.empty() : assignments;
    Map<Long, ActiveMember> byId = new LinkedHashMap<>();
    if (active != null) {
      for (ActiveMember m : active) {
        if (m != null) {
          byId.putIfAbsent(m.id(), m);
        }
      }
    }
    List<ActiveMember> all = List.copyOf(byId.values());
    Map<String, List<ActiveMember>> byRole = new LinkedHashMap<>();
    model.roles().keySet().forEach(key -> byRole.put(key, filter(all, asg.roles().get(key))));
    return new RunRoleMembers(all, byRole, asg.nodes(), byId, Set.of());
  }

  /** active 순서를 지키며 지정 id 에 든 사람만(지정이 null 이면 빈 목록 — 막힘). */
  private static List<ActiveMember> filter(List<ActiveMember> all, Set<Long> assigned) {
    if (assigned == null || assigned.isEmpty()) {
      return List.of();
    }
    List<ActiveMember> out = new ArrayList<>();
    for (ActiveMember m : all) {
      if (assigned.contains(m.id())) {
        out.add(m);
      }
    }
    return List.copyOf(out);
  }

  /** 역할의 지금 구성원(활성 순서). 없는 역할·null 이면 빈 목록. */
  public List<ActiveMember> members(String roleKey) {
    if (roleKey == null) {
      return List.of();
    }
    return byRole.getOrDefault(roleKey, List.of());
  }

  /** 역할의 지금 구성원 id(활성 순서). */
  public List<Long> ids(String roleKey) {
    return idsOf(members(roleKey));
  }

  /**
   * 노드의 담당 후보 — 역할이 있으면 그 역할, 노드 지정이면 그 노드의 지정, 둘 다 없으면 활성 전체(열린 노드 제외 집합은 뺀다).
   *
   * <p>왜: 역할 키가 있는데 지정이 0명이면 빈 목록이어야 한다(막힘). 활성 전체로 되돌리면 지정을 비운 흐름이 아무나에게 열린다.
   */
  public List<ActiveMember> nodeMembers(Node node) {
    if (node.roleKey() != null) {
      return members(node.roleKey());
    }
    if (node.assignDirect()) {
      return filter(all, nodeAssigned.get(node.key()));
    }
    // 열린 노드만 지정 불가 사용자를 뺀다(WP-2714).
    return openMembers;
  }

  /** 노드의 담당 후보 id. */
  public List<Long> nodeIds(Node node) {
    return idsOf(nodeMembers(node));
  }

  /** 그 사람이 역할의 지금 구성원인지. */
  public boolean isInRole(long id, String roleKey) {
    return ids(roleKey).contains(id);
  }

  /** 지금 활성 구성원의 username(오류의 candidates 글에 쓴다 — 역할 밖 id 도 찾는다). */
  public Optional<String> username(long id) {
    ActiveMember m = byId.get(id);
    return m == null ? Optional.empty() : Optional.ofNullable(m.username());
  }

  /** 역할 구성원 id 집합(순서 유지) — 교집합 계산용. */
  Set<Long> idSet(String roleKey) {
    return new LinkedHashSet<>(ids(roleKey));
  }

  private static List<Long> idsOf(List<ActiveMember> members) {
    List<Long> ids = new ArrayList<>();
    for (ActiveMember m : members) {
      ids.add(m.id());
    }
    return Collections.unmodifiableList(ids);
  }
}
