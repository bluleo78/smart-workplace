package com.workplace.issue.workflow.domain;

import com.workplace.issue.workflow.domain.WorkflowModel.CompareOp;
import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;

/**
 * 시작 조건과 자동 노드(decision) 연쇄 판정(설계 §6·§8). DB·Spring 없는 순수 함수.
 *
 * <p>왜: 시작·이동의 검증({@link MoveRules#check})과 저장(서비스)이 같은 함수로 최종 노드를 정해야 두 계산이 갈리지 않는다(원장 R1).
 */
public final class WorkflowRouting {

  /** 한 요청에서 지날 수 있는 자동 노드 수 — 넘으면 멈추고 실행을 SUSPENDED 로 둔다. */
  public static final int MAX_AUTO_STEPS = 20;

  private WorkflowRouting() {}

  /**
   * 첫 매치한 start 조건.
   *
   * @param index start 목록 안의 자리
   * @param to 도착 노드
   * @param matched 그 조건에 맞은 지금 이슈 담당(이슈 담당 순서)
   * @param byTypeOrLabel 맞은 줄이 유형·라벨 줄인지(WP-2186) — 시작 담당을 정하지 못할 때 빈 담당으로 시작할지 정한다. 맞은 사람이 빈지로
   *     대신하지 않고 줄 종류를 판정한 이곳이 직접 채운다
   */
  public record StartMatch(int index, String to, List<Long> matched, boolean byTypeOrLabel) {
    /** 매치 목록을 불변으로. */
    public StartMatch {
      matched = List.copyOf(matched);
    }
  }

  /**
   * 지나간 자동 노드 하나 — node_run 을 COMPLETED(entered=left)로 남길 때 쓴다.
   *
   * @param nodeKey 지나간 decision 노드
   * @param to 그 노드가 보낸 곳
   */
  public record Step(String nodeKey, String to) {}

  /**
   * 연쇄 결과.
   *
   * @param passed 지나간 자동 노드(순서대로, 최대 {@link #MAX_AUTO_STEPS})
   * @param stopNode 머무는 노드. 한도를 넘었으면 더 지나지 못한 자동 노드(FAILED 로 남길 자리)
   * @param limitExceeded 한도를 넘었는지
   */
  public record Route(List<Step> passed, String stopNode, boolean limitExceeded) {
    /** 지나간 목록을 불변으로. */
    public Route {
      passed = List.copyOf(passed);
    }
  }

  /** 이슈 유형·라벨을 모르는 호출용 — 이름 조건이 맞지 않도록 빈 목록으로 넘긴다. */
  public static Optional<StartMatch> start(
      WorkflowModel model, Collection<Long> issueAssignees, RunRoleMembers members) {
    return start(model, issueAssignees, members, List.of(), Map.of());
  }

  /**
   * 시작 조건을 위에서부터 보고 첫 매치를 돌려준다. 유형은 현재 이슈의 이름(대소문자·앞뒤 공백 무시)으로, 라벨은 게시할 때 연결한 라벨 ID 로만 맞춘다 — 이슈에 그
   * ID 의 라벨이 붙어 있으면 맞고 지금 이름은 보지 않는다(WP-2186 리뷰 후속). 왜: 이름까지 견주면 켜진 흐름의 라벨 이름을 바꾸는 순간 아무 알림 없이 시작이
   * 멈춘다. 이름이 YAML 과 달라진 것은 정의 상세의 경고(START_ISSUE_LABEL_RENAMED)로 알린다. 게시본은
   * 검사(validateResolvedLabels)를 통과해야 하므로 라벨 줄의 ID 가 늘 채워져 있고, ID 가 없는 줄(검증 전 모델·옛 시험 모델)은 맞지 않는다 —
   * 이름으로 맞추면 게시 검사를 거치지 않은 이름이 시작을 정하게 된다. 유형·라벨 줄의 matched 는 빈 목록으로 둔다. 시스템 유형은 저장 이름(BUG)과 화면
   * 이름(버그)을 둘 다 받으므로 YAML 에 어느 쪽을 적어도 맞는다(WP-2182).
   *
   * <p>start 조건에는 context 를 쓸 수 없다(검증기 START_CONTEXT_UNAVAILABLE). 혹시 있어도 시작 때 context 는 비었으므로 맞지
   * 않는다.
   *
   * @param issueAssignees 지금 이슈 담당(순서 유지)
   * @param members 역할 해석표(역할 밖·비활성은 자연히 빠진다)
   * @param issueTypeNames 이슈 유형의 이름들(null·빈 목록이면 유형 줄은 맞지 않는다)
   * @param issueLabels 이슈에 현재 붙은 라벨 ID → 이름(null·빈 표이면 라벨 줄은 맞지 않는다). 시작 판정은 열쇠(ID)만 쓴다
   */
  public static Optional<StartMatch> start(
      WorkflowModel model,
      Collection<Long> issueAssignees,
      RunRoleMembers members,
      Collection<String> issueTypeNames,
      Map<Long, String> issueLabels) {
    List<Condition> conditions = model.start();
    for (int i = 0; i < conditions.size(); i++) {
      Condition c = conditions.get(i);
      if (c.issueType() != null) {
        // 유형 줄 — 담당과 무관하게 이름만 본다.
        if (issueTypeNames != null
            && issueTypeNames.stream().anyMatch(n -> sameName(c.issueType(), n))) {
          return Optional.of(new StartMatch(i, c.to(), List.of(), true));
        }
        continue;
      }
      if (c.issueLabel() != null) {
        // 라벨 줄 — 게시한 ID 의 라벨이 이슈에 붙어 있는지만 본다(이름은 보지 않는다).
        if (c.issueLabelId() != null
            && issueLabels != null
            && issueLabels.containsKey(c.issueLabelId())) {
          return Optional.of(new StartMatch(i, c.to(), List.of(), true));
        }
        continue;
      }
      if (c.assigneeRole() == null) {
        continue;
      }
      Set<Long> roleIds = members.idSet(c.assigneeRole());
      List<Long> matched = new ArrayList<>();
      if (issueAssignees != null) {
        for (Long id : issueAssignees) {
          if (id != null && roleIds.contains(id) && !matched.contains(id)) {
            matched.add(id);
          }
        }
      }
      if (!matched.isEmpty()) {
        return Optional.of(new StartMatch(i, c.to(), matched, false));
      }
    }
    return Optional.empty();
  }

  /** 이름 비교 — 둘 다 있고 대소문자·앞뒤 공백을 무시해 같으면 참. */
  static boolean sameName(String a, String b) {
    return a != null && b != null && a.strip().equalsIgnoreCase(b.strip());
  }

  /**
   * {@code to} 부터 decision 을 따라가 머무는 노드를 정한다.
   *
   * @param to 결과·start 가 가리키는 첫 노드
   * @param basis assigneeRole 판정의 기준 사람들(담당 확정 <b>전</b> 값 — 설계 §8)
   * @param context 이번 이동의 출력까지 덮은 실행 context
   */
  public static Route route(
      WorkflowModel model,
      String to,
      Collection<Long> basis,
      Map<String, Object> context,
      RunRoleMembers members) {
    List<Step> passed = new ArrayList<>();
    String current = to;
    while (true) {
      Node node = current == null ? null : model.nodes().get(current);
      if (node == null || !"decision".equals(node.type())) {
        // 머무는 노드(task·end). 게시본은 검증을 통과해 없는 노드를 가리키지 않는다.
        return new Route(passed, current, false);
      }
      if (passed.size() >= MAX_AUTO_STEPS) {
        // 21 번째 자동 노드 — 지나지 않고 여기서 멈춘다(무한 순환도 여기서 끊긴다).
        return new Route(passed, current, true);
      }
      String next = decide(node, basis, context, members);
      passed.add(new Step(current, next));
      current = next;
    }
  }

  /** decision 하나의 다음 노드 — 위에서 첫 매치, 없으면 default. */
  private static String decide(
      Node node, Collection<Long> basis, Map<String, Object> context, RunRoleMembers members) {
    for (Condition c : node.conditions()) {
      if (matches(c, basis, context, members)) {
        return c.to();
      }
    }
    return node.defaultTo();
  }

  /** 조건 하나가 맞는지 — assigneeRole 은 기준 사람 중 한 명이라도 그 역할이면, context 는 비교 종류대로 값을 견줘 맞으면. */
  static boolean matches(
      Condition c, Collection<Long> basis, Map<String, Object> context, RunRoleMembers members) {
    if (c.assigneeRole() != null) {
      if (basis == null) {
        return false;
      }
      for (Long id : basis) {
        if (id != null && members.isInRole(id, c.assigneeRole())) {
          return true;
        }
      }
      return false;
    }
    if (c.contextKey() == null) {
      return false;
    }
    return compare(c.op(), contextValue(context, c.contextKey()), c.equalsValue());
  }

  /**
   * context 조건의 비교(WP-2181). 값이 비었으면(null·공백뿐인 글) 「비어 있으면」만 맞을 수 있고, 형이 맞지 않는 비교(수 비교에 글, 들어 있으면에
   * 수)나 모르는 비교 종류(null)는 예외 없이 「맞지 않음」이다.
   *
   * <p>왜: 검사기가 형이 어긋난 조건을 경고·오류로 알리지만 이미 게시된 버전(또는 앞선 버전이 읽지 못하는 비교)이 실행을 멈추게 하면 안 된다 — 맞지 않으면 다음
   * 조건·default 로 간다.
   *
   * @param op 비교 종류(null 이면 늘 맞지 않음)
   * @param actual 실행 context 의 값(없으면 null)
   * @param expected 조건에 적은 값 — 「비어 있으면」은 참(비었을 때)·거짓(값이 있을 때)
   */
  public static boolean compare(CompareOp op, Object actual, Object expected) {
    if (op == null) {
      return false;
    }
    if (op == CompareOp.EMPTY) {
      return expected instanceof Boolean wantEmpty && isEmpty(actual) == wantEmpty;
    }
    // 빈 값(출력을 안 냈거나 공백뿐인 글)은 「비어 있으면」만 맞는다 — 공백끼리 같으면·들어 있으면으로 맞지 않게 한다.
    if (isEmpty(actual)) {
      return false;
    }
    return switch (op) {
      case EQUALS -> valueEquals(actual, expected);
      case CONTAINS -> actual instanceof String a && expected instanceof String e && a.contains(e);
      case GTE, LTE, GT, LT -> compareNumbers(op, actual, expected);
      default -> false;
    };
  }

  /** 비었는지 — 값 없음·빈 글·공백뿐인 글. 수·참거짓은 값이 있는 것이다. */
  private static boolean isEmpty(Object value) {
    return value == null || (value instanceof String s && s.isBlank());
  }

  /** 수 비교(이상·이하·초과·미만) — 둘 다 수일 때만 값으로 견준다(JSONB 를 거치며 8 이 8.0 이 될 수 있다). */
  private static boolean compareNumbers(CompareOp op, Object actual, Object expected) {
    if (!(actual instanceof Number a) || !(expected instanceof Number e)) {
      return false;
    }
    BigDecimal x = decimal(a);
    BigDecimal y = decimal(e);
    if (x == null || y == null) {
      return false;
    }
    int cmp = x.compareTo(y);
    return switch (op) {
      case GTE -> cmp >= 0;
      case LTE -> cmp <= 0;
      case GT -> cmp > 0;
      case LT -> cmp < 0;
      default -> false;
    };
  }

  /** {@code <노드>.<출력>} 의 값(첫 점에서 자른다). 없으면 null. */
  private static Object contextValue(Map<String, Object> context, String key) {
    int dot = key.indexOf('.');
    if (dot <= 0 || context == null) {
      return null;
    }
    Object node = context.get(key.substring(0, dot));
    return node instanceof Map<?, ?> map ? map.get(key.substring(dot + 1)) : null;
  }

  /** 값 비교 — 수는 BigDecimal 값으로(JSONB 를 거치며 1 이 1.0 이 될 수 있다), 나머지는 형까지 같아야 한다(글 "true" ≠ true). */
  static boolean valueEquals(Object actual, Object expected) {
    if (actual == null || expected == null) {
      return false;
    }
    if (actual instanceof Number a && expected instanceof Number e) {
      BigDecimal x = decimal(a);
      BigDecimal y = decimal(e);
      return x != null && y != null && x.compareTo(y) == 0;
    }
    if (actual instanceof Number || expected instanceof Number) {
      return false;
    }
    return Objects.equals(actual, expected);
  }

  /** 수를 BigDecimal 로. NaN·무한은 비교할 수 없어 null. */
  private static BigDecimal decimal(Number n) {
    if (n instanceof BigDecimal d) {
      return d;
    }
    try {
      return new BigDecimal(n.toString());
    } catch (NumberFormatException e) {
      return null;
    }
  }
}
