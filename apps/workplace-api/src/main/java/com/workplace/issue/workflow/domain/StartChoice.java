package com.workplace.issue.workflow.domain;

import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * 시작 단계 고르기의 순수 판정(WP-2911) — 시작 창이 보여 줄 선택지와 규칙이 닿는 단계를 Spring 없이 가린다.
 *
 * <p>왜: 시작 API·start-options 가 같은 규칙으로 「고를 수 있는 노드」와 「규칙 도착 단계」를 읽게 한 곳에 둔다.
 */
public final class StartChoice {

  /** 너비 우선 탐색의 한 걸음 — 노드 키와 거기까지 지나온 decision 수. */
  private record Step(String key, int passed) {}

  private StartChoice() {}

  /** 시작 단계로 고를 수 있는 노드인지 — 사람·AI 가 머무는 task 노드(agent_task·human_task)만 참. */
  public static boolean isChoosable(Node node) {
    return node != null && NodeTypes.isTask(node);
  }

  /** 고를 수 있는 노드 목록 — 모델에 적힌 순서를 지킨다(start·end·decision 제외). */
  public static List<Node> choosableNodes(WorkflowModel model) {
    return model.nodes().values().stream().filter(StartChoice::isChoosable).toList();
  }

  /**
   * 시작 규칙이 닿을 수 있는 task 노드 키 — start 줄마다 도착 노드에서 decision 을 정적으로 따라간다(조건 도착·기본 도착 모두). 조건 값은 실행 때만
   * 알 수 있어 가능한 가지를 모두 모은다. 방문 집합으로 decision 순환을 끊고, 실제 경로 계산({@link WorkflowRouting#route})처럼
   * decision 을 {@link WorkflowRouting#MAX_AUTO_STEPS}개까지만 지난다 — 그보다 깊은 decision 뒤의 task 는 실행에서 닿지
   * 않으므로 넣지 않는다.
   */
  public static Set<String> ruleTargets(WorkflowModel model) {
    Set<String> targets = new LinkedHashSet<>();
    Set<String> visited = new HashSet<>();
    // (노드 키, 거기까지 지나온 decision 수) — 너비 우선이라 처음 닿는 깊이가 가장 얕다.
    Deque<Step> pending = new ArrayDeque<>();
    for (Condition c : model.start()) {
      pending.add(new Step(c.to(), 0));
    }
    while (!pending.isEmpty()) {
      Step step = pending.poll();
      String key = step.key();
      int passed = step.passed();
      Node node = model.nodes().get(key);
      if (node == null || !visited.add(key)) {
        continue;
      }
      if (isChoosable(node)) {
        targets.add(key);
      } else if (NodeTypes.DECISION.equals(node.type())
          && passed < WorkflowRouting.MAX_AUTO_STEPS) {
        // decision 은 머물지 않는다 — 조건 도착과 기본 도착을 모두 이어 따라간다(상한 이상 지났으면 멈춘다).
        for (Condition c : node.conditions()) {
          pending.add(new Step(c.to(), passed + 1));
        }
        if (node.defaultTo() != null) {
          pending.add(new Step(node.defaultTo(), passed + 1));
        }
      }
    }
    return targets;
  }
}
