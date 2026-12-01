package com.workplace.issue.workflow.domain;

import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowModel.Outcome;
import com.workplace.issue.workflow.domain.WorkflowRouting.Route;
import com.workplace.issue.workflow.domain.WorkflowRouting.StartMatch;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * 머무는 노드의 담당 정하기(설계 §6 시작·§7 표·§11 options). DB·Spring 없는 순수 함수. 생략 결과의 담당은 지금 담당 → 이전 담당 → 도착 역할
 * 구성원 순이다(WP-2183) — 이번 방문에 사람이 이슈에서 뺀 지금 담당은 이전 담당·유일 후보로 자동으로 되살리지 않는다.
 *
 * <p>왜: 이동 검증({@link MoveRules#check})·저장·조회 view 가 같은 후보(pool)·기준을 써야 「view 는 고르라 했는데 이동은 거절」 같은
 * 어긋남이 없다(원장 R1). 역할 구성원은 {@link RunRoleMembers} 의 정확한 username 해석만 쓴다.
 */
public final class AssigneeResolution {

  /** 담당을 그대로 두라는 assignTo 값. */
  public static final String KEEP = "keep";

  private AssigneeResolution() {}

  /**
   * 담당 판정 결과.
   *
   * @param assignees 머무는 노드의 담당(위반이 있으면 빈 목록)
   * @param violation 위반(없으면 null)
   */
  public record Resolution(List<Long> assignees, MoveViolation violation) {
    /** 담당 목록을 불변으로. */
    public Resolution {
      assignees = assignees == null ? List.of() : List.copyOf(assignees);
    }

    static Resolution ok(List<Long> assignees) {
      return new Resolution(assignees, null);
    }

    static Resolution fail(MoveViolation violation) {
      return new Resolution(List.of(), violation);
    }
  }

  /**
   * view 의 결과별 담당 후보.
   *
   * @param candidates 후보 id
   * @param required assigneeIds 가 필요한지. decision 을 지나 목적을 미리 모르면 null
   */
  public record Options(List<Long> candidates, Boolean required) {
    /** 후보 목록을 불변으로. */
    public Options {
      candidates = candidates == null ? List.of() : List.copyOf(candidates);
    }
  }

  /** assignTo 가 역할(keep·생략이 아님)인지. */
  public static boolean assignsRole(Outcome outcome) {
    return outcome.assignTo() != null && !KEEP.equals(outcome.assignTo());
  }

  /**
   * assigneeRole 판정의 기준 사람들(설계 §8) — assignTo 가 역할이면 assigneeIds(모두 그 역할의 지금 구성원일 때만) 또는 그 역할의 지금
   * 구성원, keep·생략이면 현재 노드 담당 ∩ 지금 이슈 담당. 담당 확정보다 먼저 정한다. (생략의 ②·③ 은 도착 노드를 알아야 해서 라우팅 기준에는 쓰지 않는다.)
   *
   * <p>왜 이슈 담당과 교집합: {@link #forMove} 의 생략 기준·{@link MoveActor} 의 담당 판정처럼 사람이 이슈에서 뺀 노드 담당은 더 이상 그
   * 노드의 담당이 아니다(원장 R1 — check·plan·options 가 같은 기준). 교집합이 비면 기준도 비어 assigneeRole 조건은 맞지 않고 decision
   * 의 다른 조건·default 로 간다 — 기준이 빈 다른 경로({@code WorkflowRouting} 의 판정)와 같다.
   *
   * <p>왜 검증된 id 만 쓰나: 연쇄가 end 에 닿거나 한도를 넘으면 담당 고르기({@link #forMove})가 그 id 들을 담당으로 쓰지 않는다. 아무 id 나
   * 기준으로 받으면 이동자가 decision 을 end 로 몰 수 있다(코드 리뷰 R28). 역할 밖 id 가 섞이면 보내지 않은 것처럼 역할 구성원으로 판정하고, 그 id
   * 들은 forMove 가 거절한다. keep·생략은 판정 전에 맞춰 볼 역할이 없고 end 에서는 assigneeIds 를 보지 않으므로(§7 표) 기준에도 쓰지 않는다 —
   * 머무는 task 의 고르기에서만 검증된다.
   */
  public static List<Long> routingBasis(
      Outcome outcome, List<Long> requested, RunState state, RunRoleMembers members) {
    if (assignsRole(outcome)) {
      List<Long> roleIds = members.ids(outcome.assignTo());
      List<Long> req = distinct(requested);
      return !req.isEmpty() && roleIds.containsAll(req) ? req : roleIds;
    }
    return keepIn(state.nodeAssignees(), state.issueAssignees());
  }

  /**
   * 이동의 담당(설계 §7 표). 생략(assignTo 없음)은 ① 지금 담당 ∩ Y → ② 그 노드의 이전 담당 ∩ Y → ③ Y 구성원(한 명이면 자동, 여럿이면 고르기,
   * 없으면 남은 구성원 없음) 순으로 정한다(WP-2183). 이번 방문에 사람이 이슈에서 뺀 지금 담당은 ② 기준·③ 자동 배정으로 되살리지 않는다(고르기).
   *
   * <p>연쇄 한도를 넘었거나 end 면 담당을 바꾸지 않으므로 빈 결과다 — 한도면 이동은 200 으로 SUSPENDED 가 된다(§8). 단 assignTo 역할 밖
   * assigneeIds 는 여기서도 NOT_IN_ROLE 이다(R28).
   *
   * @param requested 요청 assigneeIds(빈 목록은 보내지 않은 것, 중복은 한 번)
   */
  public static Resolution forMove(
      Outcome outcome, Route route, List<Long> requested, RunState state, RunRoleMembers members) {
    List<Long> req = distinct(requested);
    Node target = state.model().nodes().get(route.stopNode());
    if (route.limitExceeded() || target == null || "end".equals(target.type())) {
      // 담당을 정하지 않는 자리 — 그래도 assignTo 역할 밖 id 는 거절한다(Y 를 모르니 X 기준). 라우팅이 그 id 를 기준으로 쓰지 않았어도
      // 통과시키면 「역할 밖 사람을 보내도 된다」로 읽히고, view 의 decision 후보(X 구성원)와도 어긋난다(코드 리뷰 R28).
      if (assignsRole(outcome) && !req.isEmpty()) {
        List<Long> roleIds = members.ids(outcome.assignTo());
        if (!roleIds.containsAll(req)) {
          return Resolution.fail(
              MoveViolation.assigneeNotInRole(outcome.assignTo(), usernames(roleIds, members)));
        }
      }
      return Resolution.ok(List.of());
    }
    String y = roleLabel(target);
    if (assignsRole(outcome)) {
      List<Long> pool = rolePool(outcome.assignTo(), target, !route.passed().isEmpty(), members);
      return pickFromPool(pool, req, y, members);
    }
    List<Long> basis = basis(outcome, route.stopNode(), target, state, members);
    if (!basis.isEmpty()) {
      // 기준이 있으면 그대로 — 다른 사람(일부만 고른 것 포함)을 보내면 거절한다.
      if (req.isEmpty() || new LinkedHashSet<>(req).equals(new LinkedHashSet<>(basis))) {
        return Resolution.ok(basis);
      }
      return Resolution.fail(MoveViolation.assigneeNotBasis(y, usernames(basis, members)));
    }
    if (!KEEP.equals(outcome.assignTo())) {
      // 생략 + 기준 없음 ③ — 도착 역할 구성원에서 정한다(한 명이면 자동, 여럿이면 고르기, 0명이면 남은 구성원 없음).
      List<Long> roleIds = members.nodeIds(target);
      if (req.isEmpty() && onlyMemberRemovedFromIssue(roleIds, state)) {
        // 그 한 명이 방금 사람이 이슈에서 뺀 지금 담당이면 자동으로 되살리지 않고 고르게 한다(코드 리뷰 — 뺀 사람을 조용히 다시 넣지 않는다).
        return Resolution.fail(
            MoveViolation.assigneeRequired(
                y, usernames(roleIds, members), "다음 단계 담당을 이 역할 중에서 골라 주세요."));
      }
      return pickFromPool(roleIds, req, y, members);
    }
    // keep 인데 기준이 없으면 Y 안에서 골라야 한다(한 명이어도 — 「그 사람에게」라는 뜻이라 자동 배정하지 않는다).
    List<Long> roleIds = members.nodeIds(target);
    if (req.isEmpty()) {
      return Resolution.fail(
          MoveViolation.assigneeRequired(
              y, usernames(roleIds, members), "다음 단계 담당을 이 역할 중에서 골라 주세요."));
    }
    if (!roleIds.containsAll(req)) {
      return Resolution.fail(MoveViolation.assigneeNotInRole(y, usernames(roleIds, members)));
    }
    return Resolution.ok(req);
  }

  /**
   * 시작의 담당(설계 §6 의 6) — 매치된 사람 ∩ Y, 비면 지금 이슈 담당 ∩ Y, 비면 Y 가 한 명일 때 그 사람, 그래도 없으면 ASSIGNEE_REQUIRED.
   *
   * <p>예외(WP-2186): 시작 줄이 담당 역할 줄이 아니면(유형·라벨 줄 — 매치한 사람이 없다) 담당을 정하지 못해도 위반이 아니라 빈 담당으로 시작한다. 왜:
   * 라벨·유형으로 들어온 대기열 이슈는 담당 없이 오는 것이 보통이라, 거절하면 대기열이 실행 화면에 보이지 않는다. 역할 구성원이 이슈 담당이 되는 순간 노드 담당으로
   * 채운다. 담당 역할 줄은 매치한 사람이 늘 있어 이 예외에 걸리지 않는다.
   */
  public static Resolution forStart(
      WorkflowModel model,
      StartMatch match,
      Route route,
      Collection<Long> issueAssignees,
      RunRoleMembers members) {
    if (route.limitExceeded()) {
      return Resolution.ok(List.of());
    }
    Node target = model.nodes().get(route.stopNode());
    if (target == null || "end".equals(target.type())) {
      return Resolution.ok(List.of());
    }
    String y = roleLabel(target);
    List<Long> roleIds = members.nodeIds(target);
    List<Long> fromMatch = keepIn(match.matched(), roleIds);
    if (!fromMatch.isEmpty()) {
      return Resolution.ok(fromMatch);
    }
    List<Long> fromIssue = keepIn(issueAssignees, roleIds);
    if (!fromIssue.isEmpty()) {
      return Resolution.ok(fromIssue);
    }
    if (roleIds.size() == 1) {
      return Resolution.ok(roleIds);
    }
    if (match.byTypeOrLabel()) {
      // 유형·라벨 줄(줄 종류는 시작 판정이 채운다) — 담당을 정할 수 없으면 빈 담당으로 먼저 시작한다(구성원이 0명이어도 같다).
      return Resolution.ok(List.of());
    }
    return Resolution.fail(
        MoveViolation.assigneeRequired(
            y, usernames(roleIds, members), "이 역할 중 한 명을 이슈 담당으로 넣고 시작해 주세요."));
  }

  /**
   * view 의 결과별 후보(설계 §11) — 바로 task 는 표대로, 바로 end 는 빈 목록·false, decision 을 지나면 목적을 모르므로 역할이면 X
   * 구성원·아니면 빈 목록이고 required 는 null.
   *
   * <p>생략 결과의 후보는 ① 지금 담당(역할 안) → ② 도착 노드의 이전 담당(역할 안) → ③ 역할 구성원 순으로 정하고, 이때 required 는 {@code
   * size != 1} 이다(한 명이면 자동, 여럿이면 고름). 이번 방문에 사람이 이슈에서 뺀 지금 담당은 ② 에 쓰지 않고, ③ 의 유일 후보면 고르기 필수다.
   *
   * @param from 쓰지 않음(계획 서명 호환). 생략의 기준은 state 의 지금 node_run 담당(①)과 노드별 이전 담당(②), 역할 구성원(③)으로 본다
   */
  public static Options options(
      Node from, Outcome outcome, RunState state, RunRoleMembers members) {
    Node direct = outcome.to() == null ? null : state.model().nodes().get(outcome.to());
    if (direct == null) {
      return new Options(List.of(), null);
    }
    if ("end".equals(direct.type())) {
      return new Options(List.of(), false);
    }
    if ("decision".equals(direct.type())) {
      return new Options(assignsRole(outcome) ? members.ids(outcome.assignTo()) : List.of(), null);
    }
    if (assignsRole(outcome)) {
      List<Long> pool = rolePool(outcome.assignTo(), direct, false, members);
      // 한 명이면 그 사람으로 정해진다. 여럿이거나 아무도 없으면 요청이 담당을 보내야 한다.
      return new Options(pool, pool.size() != 1);
    }
    List<Long> basis = basis(outcome, direct.key(), direct, state, members);
    if (!basis.isEmpty()) {
      return new Options(basis, false);
    }
    List<Long> roleIds = members.nodeIds(direct);
    if (KEEP.equals(outcome.assignTo())) {
      return new Options(roleIds, true);
    }
    // 생략 + 기준 없음 ③ — 한 명이면 자동으로 정해지므로 고르기 불필요, 여럿·0명이면 요청이 보내야 한다.
    // 그 한 명이 사람이 이슈에서 뺀 지금 담당이면 forMove 와 같게 고르기 필수.
    return new Options(roleIds, roleIds.size() != 1 || onlyMemberRemovedFromIssue(roleIds, state));
  }

  /**
   * ③ 의 유일한 후보가 지금 노드 담당이었는데 사람이 이슈에서 뺀 사람인가 — 그렇다면 자동 배정하면 뺀 사람이 조용히 되돌아온다. forMove·options 가 같은
   * 판정을 써야 이동 검증과 화면의 필수 표시가 어긋나지 않는다(원장 R1).
   */
  private static boolean onlyMemberRemovedFromIssue(List<Long> roleIds, RunState state) {
    if (roleIds.size() != 1) {
      return false;
    }
    return removedFromIssueThisVisit(roleIds.get(0), state);
  }

  /** 역할 X 의 후보 — X ∩ 도착 노드 후보(노드 후보 순서), decision 을 지났고 비면 도착 노드 후보. */
  private static List<Long> rolePool(
      String x, Node target, boolean throughDecision, RunRoleMembers members) {
    List<Long> pool = keepIn(members.nodeIds(target), members.ids(x));
    if (pool.isEmpty() && throughDecision) {
      return members.nodeIds(target);
    }
    return pool;
  }

  /**
   * keep·생략의 기준. keep 은 최종 노드의 가장 최근 담당 ∩ Y. 생략은 ① 지금 노드 담당 ∩ 지금 이슈 담당 ∩ Y, 비면 ② 같은 실행에서 최종 노드의 가장
   * 최근 담당 ∩ Y(그중 이번 방문에 사람이 이슈에서 뺀 지금 노드 담당이 있으면 쓰지 않는다). 둘 다 비면 빈 목록(호출자가 ③ 역할 구성원으로 정한다).
   *
   * <p>왜 ② 는 도착이 지금 노드와 다를 때만: lastAssigneesByNode 는 지금 노드도 들고 이슈 담당 필터가 없어, 같은 노드로 돌아갈 때 쓰면 사람이
   * 이슈에서 뺀 담당을 되살린다. ② 에 이슈 담당 필터를 걸지 않는 이유는 이동이 앞 노드 담당을 이슈에서 빼므로(assigneeDiff) 「이전 담당에게 되돌림」이 깨지기
   * 때문이다.
   */
  private static List<Long> basis(
      Outcome outcome, String stopNode, Node target, RunState state, RunRoleMembers members) {
    List<Long> roleIds = members.nodeIds(target);
    if (KEEP.equals(outcome.assignTo())) {
      return keepIn(state.lastAssigneesByNode().get(stopNode), roleIds);
    }
    List<Long> current = keepIn(keepIn(state.nodeAssignees(), state.issueAssignees()), roleIds);
    if (!current.isEmpty() || stopNode.equals(state.currentNode())) {
      return current;
    }
    // ② 의 이전 담당 중 이번 방문에 이슈에서 뺀 사람이 있으면 ③ 으로 넘긴다(되살리지 않되, ③ 에서 직접 고를 수는 있게).
    List<Long> previous = keepIn(state.lastAssigneesByNode().get(stopNode), roleIds);
    return previous.stream().anyMatch(id -> removedFromIssueThisVisit(id, state))
        ? List.of()
        : previous;
  }

  /** 지금 노드 담당이었는데 사람이 이슈에서 뺀 사람인가(이번 방문 동안). */
  private static boolean removedFromIssueThisVisit(Long id, RunState state) {
    return state.nodeAssignees().contains(id) && !state.issueAssignees().contains(id);
  }

  /** 후보에서 고르기 — 보냈으면 모두 후보 안이어야, 안 보냈으면 한 명일 때만 그 사람. */
  private static Resolution pickFromPool(
      List<Long> pool, List<Long> req, String y, RunRoleMembers members) {
    if (!req.isEmpty()) {
      return pool.containsAll(req)
          ? Resolution.ok(req)
          : Resolution.fail(MoveViolation.assigneeNotInRole(y, usernames(pool, members)));
    }
    if (pool.size() == 1) {
      return Resolution.ok(pool);
    }
    if (pool.isEmpty()) {
      return Resolution.fail(
          MoveViolation.assigneeRequired(y, "", "다음 단계 역할에 넘길 수 있는 구성원이 남아 있지 않습니다."));
    }
    return Resolution.fail(
        MoveViolation.assigneeRequired(y, usernames(pool, members), "다음 단계 담당을 후보 중에서 골라 주세요."));
  }

  /**
   * 위반의 role 칸에 보일 도착 노드 담당 이름 — 역할 키, 직접 지정 노드는 「assign: direct」, 역할도 지정도 없으면 「지정 없음」(WP-2230). 빈
   * 글이나 null 이 아니라 읽을 수 있는 말을 보인다.
   */
  public static String roleLabel(Node target) {
    if (target.roleKey() != null) {
      return target.roleKey();
    }
    return target.assignDirect() ? "assign: direct" : "지정 없음";
  }

  /** source 순서를 지키며 allowed 에 든 것만(중복·null 제외). */
  private static List<Long> keepIn(Collection<Long> source, Collection<Long> allowed) {
    List<Long> out = new ArrayList<>();
    if (source == null) {
      return out;
    }
    Set<Long> allow = new LinkedHashSet<>(allowed);
    for (Long id : source) {
      if (id != null && allow.contains(id) && !out.contains(id)) {
        out.add(id);
      }
    }
    return out;
  }

  /** null·중복을 뺀 목록(null 이면 빈 목록). */
  private static List<Long> distinct(List<Long> ids) {
    if (ids == null) {
      return List.of();
    }
    List<Long> out = new ArrayList<>();
    for (Long id : ids) {
      if (id != null && !out.contains(id)) {
        out.add(id);
      }
    }
    return out;
  }

  /** 후보 username 쉼표 목록(오류 errors.candidates). */
  private static String usernames(List<Long> ids, RunRoleMembers members) {
    List<String> names = new ArrayList<>();
    for (Long id : ids) {
      members.username(id).ifPresent(names::add);
    }
    return String.join(",", names);
  }
}
