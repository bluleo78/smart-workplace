package com.workplace.issue.workflow.domain;

import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.LinkedList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * 진행 중 실행을 다른 버전으로 옮겨도 되는지 보는 호환 검사(WP-2490) — DB 없는 순수 함수.
 *
 * <p>왜: 실행은 node_run 경로·context·지금 노드를 그대로 두고 버전만 바꾼다. 그래서 지금 단계와 지나온 단계가 새 모델에서도 같은 뜻으로 이어지는지만 보면
 * 된다. 첫 문제에서 멈추지 않고 모든 이유를 모아 관리자가 한 번에 고칠 수 있게 한다.
 *
 * <p>범위: 지금 노드에서 이어지는 자동 라우팅(결과·조건·기본 이동·onError·returnTo)만 본다. 사람이 직접 하는 수동 이동(move·recover)으로 닿는,
 * 자동으로는 닿지 않는 노드는 검사하지 않는다.
 */
public final class WorkflowMigrationCheck {

  public static final String CURRENT_NODE_MISSING = "CURRENT_NODE_MISSING";
  public static final String CURRENT_NODE_TYPE_CHANGED = "CURRENT_NODE_TYPE_CHANGED";
  public static final String CURRENT_OUTCOME_REMOVED = "CURRENT_OUTCOME_REMOVED";
  public static final String CURRENT_ROLE_CHANGED = "CURRENT_ROLE_CHANGED";
  public static final String PASSED_NODE_MISSING = "PASSED_NODE_MISSING";
  public static final String RETURN_TARGET_MISSING = "RETURN_TARGET_MISSING";
  public static final String CONTEXT_OUTPUT_MISSING = "CONTEXT_OUTPUT_MISSING";

  private WorkflowMigrationCheck() {}

  /**
   * 호환 검사. 빈 리스트면 옮길 수 있다.
   *
   * @param from 실행이 지금 따르는 옛 모델(이름·returnTo 의 기준)
   * @param to 옮겨 갈 새 모델
   * @param toVersionNo 새 버전 번호(문구용)
   * @param currentNode 실행의 지금 노드 키
   * @param passedNodeKeys 지나온 노드 키 집합(node_run 키)
   * @param context 실행 context — {@code {노드: {출력: 값}}}
   */
  public static List<MigrationReason> check(
      WorkflowModel from,
      WorkflowModel to,
      int toVersionNo,
      String currentNode,
      Collection<String> passedNodeKeys,
      Map<String, Map<String, Object>> context) {
    List<MigrationReason> out = new ArrayList<>();
    // 지나온 노드 집합은 한 번만 만든다. 지금 노드는 방문 중이라 출력이 아직 없고(루프로 전에 지났더라도 이번 방문 값은 앞으로 생긴다)
    // 4)의 「지나온 단계」 검사에서도 이미 1)에서 다뤘으므로, 지나온 것으로 치지 않게 미리 뺀다.
    Set<String> passed = new LinkedHashSet<>(passedNodeKeys == null ? List.of() : passedNodeKeys);
    passed.remove(currentNode);
    Node oldCur = from.nodes().get(currentNode);
    Node newCur = to.nodes().get(currentNode);

    // 1) 지금 노드 — 없으면 이것 하나만 보고하고 지금 노드 관련 나머지 검사는 건너뛴다(비교할 대상이 없다).
    if (newCur == null) {
      String name = nodeName(oldCur, currentNode);
      out.add(
          new MigrationReason(
              CURRENT_NODE_MISSING,
              currentNode,
              name,
              "지금 단계 「" + name + "」가 버전 " + toVersionNo + "에 없음"));
    } else if (oldCur != null) {
      String name = nodeName(oldCur, currentNode);
      if (!Objects.equals(oldCur.type(), newCur.type())) {
        out.add(
            new MigrationReason(
                CURRENT_NODE_TYPE_CHANGED, currentNode, name, "지금 단계 「" + name + "」의 종류가 바뀜"));
      }
      // 2) 지금 노드에서 나갈 결과 키가 없어지면 그 결과로 가던 길이 끊긴다(추가는 무관).
      if (oldCur.outcomes() != null) {
        oldCur
            .outcomes()
            .forEach(
                (key, oc) -> {
                  if (newCur.outcomes() == null || !newCur.outcomes().containsKey(key)) {
                    String label = blank(oc.name()) ? key : oc.name();
                    out.add(
                        new MigrationReason(
                            CURRENT_OUTCOME_REMOVED,
                            currentNode,
                            label,
                            "지금 단계의 결과 「" + label + "」가 없어짐"));
                  }
                });
      }
      // 3) 역할 — 키가 다르거나 새 모델 roles 에 없으면 담당이 어긋난다. 역할 담당 ↔ 직접 지정(assign: direct) 전환도
      // 같은 역할 키를 둔 채 담당 규칙이 바뀌므로 함께 본다.
      if (!Objects.equals(oldCur.roleKey(), newCur.roleKey())
          || oldCur.assignDirect() != newCur.assignDirect()
          || (newCur.roleKey() != null
              && (to.roles() == null || !to.roles().containsKey(newCur.roleKey())))) {
        out.add(new MigrationReason(CURRENT_ROLE_CHANGED, currentNode, name, "지금 단계의 역할이 바뀜"));
      }
    }

    // 4) 지나온 노드 — 지금 노드는 위에서 이미 다뤘고 passed 에서 빠져 있다.
    for (String key : passed) {
      if (to.nodes().containsKey(key)) {
        continue;
      }
      String name = nodeName(from.nodes().get(key), key);
      out.add(
          new MigrationReason(
              PASSED_NODE_MISSING, key, name, "지나온 단계 「" + name + "」가 버전 " + toVersionNo + "에 없음"));
    }

    // 5) 질문에 답한 뒤 돌아갈 곳 — 옛 지금 노드가 returnTo 를 가졌을 때만. 지금 노드가 없으면 건너뛴다.
    if (newCur != null && oldCur != null && oldCur.returnTo() != null) {
      String back = newCur.returnTo();
      if (!oldCur.returnTo().equals(back) || !to.nodes().containsKey(back)) {
        out.add(
            new MigrationReason(
                RETURN_TARGET_MISSING,
                currentNode,
                nodeName(oldCur, currentNode),
                "질문에 답한 뒤 돌아갈 단계가 없음"));
      }
    }

    // 6) 앞으로 평가될 조건 — 새 모델에서 지금 노드로부터 닿는 모든 노드(고리로 다시 닿는 지나온 노드 포함)의 조건이 읽는 값이
    // 지나온 노드 context 에 있어야 한다. 닿지 않는 노드는 다시 평가되지 않으므로 보지 않는다. 지금 노드가 없으면 위 1)이 이미 막는다.
    if (newCur != null) {
      Set<String> seen = new LinkedHashSet<>();
      // 생산 노드 n 별로 「n 을 거치지 않고 지금 노드에서 닿는 노드」를 한 번만 계산해 둔다.
      Map<String, Set<String>> avoiding = new HashMap<>();
      for (String key : reachable(to, currentNode, null)) {
        Node node = to.nodes().get(key);
        if (node == null || node.conditions() == null) {
          continue;
        }
        for (Condition c : node.conditions()) {
          // 조건 비교가 「비어 있음(EMPTY)」이면 라우팅이 빈 값을 다루므로 막지 않는다.
          if (c.op() == WorkflowModel.CompareOp.EMPTY) {
            continue;
          }
          String ctxKey = c.contextKey();
          if (ctxKey == null || seen.contains(ctxKey)) {
            continue;
          }
          int dot = ctxKey.indexOf('.');
          if (dot < 0) {
            continue;
          }
          String n = ctxKey.substring(0, dot);
          String o = ctxKey.substring(dot + 1);
          // 지금 노드·아직 안 지난 노드의 출력은 앞으로 생기므로 문제 없다 — 지나온 노드(passed)의 출력만 본다.
          if (!passed.contains(n) || hasOutput(context, n, o) || !outputRequired(from, n, o)) {
            continue;
          }
          // 조건 노드에 가기 전에 생산 노드 n 이 반드시 다시 실행되면(n 을 거치지 않는 길이 없으면) 값이 새로 채워지므로 막지 않는다.
          if (!avoiding.computeIfAbsent(n, k -> reachable(to, currentNode, k)).contains(key)) {
            continue;
          }
          seen.add(ctxKey);
          out.add(
              new MigrationReason(
                  CONTEXT_OUTPUT_MISSING, n, ctxKey, "분기 조건이 쓰는 값 「" + ctxKey + "」이 없음"));
        }
      }
    }
    return out;
  }

  /**
   * 그 출력이 반드시 있어야 하는 값인가 — 옛 모델에서 그 노드의 출력이 {@code required=false} 로 선언돼 있을 때만 거짓이다.
   *
   * <p>왜: 선택 출력은 비어도 실행이 정상이고 분기(라우팅)도 빈 값을 다루므로, 값이 없다는 이유로 옮기기를 막지 않는다. 선언이 아예 없는 출력(모델에 없는
   * 노드·출력)은 근거가 없으니 보수적으로 필수로 보아 알린다.
   */
  private static boolean outputRequired(WorkflowModel from, String node, String out) {
    Node n = from == null || from.nodes() == null ? null : from.nodes().get(node);
    if (n == null || n.outputs() == null || !n.outputs().containsKey(out)) {
      return true;
    }
    return n.outputs().get(out).required();
  }

  /**
   * context[node][output] 이 있는지 — null 과 공백뿐인 글은 없음으로 본다.
   *
   * <p>왜: 분기(WorkflowRouting.isEmpty)가 빈 값과 공백을 같게 다루므로, 같은 판정을 공유한다 — 공백 출력은 조건이 읽어도 값이 없는 것과 같다.
   */
  private static boolean hasOutput(Map<String, Map<String, Object>> ctx, String node, String out) {
    Map<String, Object> m = ctx == null ? null : ctx.get(node);
    Object v = m == null ? null : m.get(out);
    return !WorkflowRouting.isEmpty(v);
  }

  /**
   * start 노드에서 출력 결과·조건·기본 이동·onError·returnTo 를 따라 닿는 노드 키(start 자신 포함). 반복문 — 사슬이 길어도 스택이 넘치지
   * 않는다. blocked 가 있으면 그 노드는 지나지 않는다(닿지도 펼치지도 않음) — start 와 같으면 막지 않는다.
   */
  private static Set<String> reachable(WorkflowModel model, String start, String blocked) {
    Set<String> seen = new HashSet<>();
    // 이동 대상이 null 일 수 있어(키 없음) null 을 허용하는 LinkedList 를 큐로 쓰고, 꺼낼 때 null 은 건너뛴다.
    LinkedList<String> todo = new LinkedList<>();
    todo.add(start);
    while (!todo.isEmpty()) {
      String key = todo.poll();
      if (key == null) {
        continue;
      }
      Node node = model.nodes().get(key);
      if (node == null || (!key.equals(start) && key.equals(blocked)) || !seen.add(key)) {
        continue;
      }
      if (node.outcomes() != null) {
        node.outcomes().values().forEach(oc -> todo.add(oc.to()));
      }
      if (node.conditions() != null) {
        node.conditions().forEach(c -> todo.add(c.to()));
      }
      todo.add(node.defaultTo());
      if (node.onError() != null) {
        todo.add(node.onError().to());
      }
      todo.add(node.returnTo());
    }
    return seen;
  }

  /** 노드 이름 — 이름이 없거나 공백이면 키. 모델에 없는 노드도 키로 부른다(일괄 옮기기 목록의 지금 노드 이름도 이 규칙을 쓴다). */
  public static String nodeName(Node node, String key) {
    return node == null || blank(node.name()) ? key : node.name();
  }

  private static boolean blank(String s) {
    return s == null || s.isBlank();
  }
}
