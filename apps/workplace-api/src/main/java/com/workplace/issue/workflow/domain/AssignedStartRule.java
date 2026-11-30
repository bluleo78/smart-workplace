package com.workplace.issue.workflow.domain;

import com.workplace.issue.workflow.domain.WorkflowModel.Trigger;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import com.workplace.issue.workflow.domain.WorkflowRouting.StartMatch;
import java.util.Collection;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * 담당 지정 트리거로 정의 하나가 시작되는지의 한 판정(WP-2182). DB 없는 순수 함수.
 *
 * <p>왜 한곳에 두나: 자동 시작 고르기({@code WorkflowAutoStartService.pick})와 담당 지정의 깨우기 억제({@code
 * WorkflowAgentWorkBridge.couldStartFor})가 같은 판정에서 나와야 한다. 고르기는 {@link #match}, 깨우기 억제는 「고르기 결과 ||
 * 수동 시작 가능」({@link #defersWake})이다 — 억제가 고르기와 다른 기준으로 「시작된다」고 보면 AI 는 깨워지지도 않고 실행도 생기지 않는다.
 */
public final class AssignedStartRule {

  private AssignedStartRule() {}

  /**
   * 이 담당 지정으로 정의가 시작되면 그 시작 매치. 시작되는 때: 실제 시작과 같은 시작 단계 평가(같은 구성원 표·이슈 유형·라벨 이름)의 첫 매치에서 매치한 사람 중
   * 새로 더한 사람이 있고, 담당 지정 트리거가 그 「매치한 새 담당」을 받는다({@link #accepts}). 담당 역할 거르기는 새로 더한 아무나가 아니라 매치한 새
   * 담당에게 건다 — 한 번에 reviewer A 와 developer B 를 더했을 때 A 가 거르기만, B 가 시작 단계만 맞추는 일이 없게({@code
   * StartOverlap.assignedIds} 의 교집합 판정과 같은 기준). 유형·라벨 줄이 먼저 맞으면 그 줄에 매치한 담당이 없으므로 담당 지정으로 시작하지 않는다.
   *
   * @param assigneesAfter 지정 뒤의 이슈 담당
   * @param added 이번에 새로 더한 사람
   * @param issueTypeNames 이슈 유형의 이름들(시스템 유형은 저장·화면 이름)
   * @param issueLabels 이슈에 현재 붙은 라벨 ID → 이름
   */
  public static Optional<StartMatch> match(
      WorkflowModel model,
      RunRoleMembers members,
      Collection<Long> assigneesAfter,
      Set<Long> added,
      Collection<String> issueTypeNames,
      Map<Long, String> issueLabels) {
    if (added == null || added.isEmpty() || assigneesAfter == null || assigneesAfter.isEmpty()) {
      return Optional.empty();
    }
    Optional<StartMatch> match =
        WorkflowRouting.start(model, assigneesAfter, members, issueTypeNames, issueLabels);
    if (match.isEmpty()) {
      return Optional.empty();
    }
    // 매치한 사람 ∩ 새로 더한 사람 — 이 사람들이 담당 지정 트리거(역할 거르기 포함)에 맞아야 시작한다.
    Set<Long> matchedAdded = new HashSet<>(match.get().matched());
    matchedAdded.retainAll(added);
    if (matchedAdded.isEmpty() || !accepts(model, members, matchedAdded)) {
      return Optional.empty();
    }
    return match;
  }

  /**
   * 이 담당 지정에서 AI 깨우기를 미룰지(WP-1986 「시작될 수 있으면 시작 때까지 깨우지 않는다」, WP-2182) — (a) 이 지정으로 자동 시작되거나({@link
   * #match}, 자동 시작 고르기와 같은 판정), (b) 정의에 수동 시작 트리거가 있고 지금 담당·이슈 유형·라벨로 시작 단계가 맞아(같은 시작 단계 평가) 사람이 곧
   * 시작할 수 있을 때. 둘 다 아니면 워크플로우가 깨울 일이 없으므로 지금처럼 담당 지정이 깨운다.
   *
   * @param assigneesAfter 지정 뒤의 이슈 담당
   * @param added 이번에 새로 더한 사람
   * @param issueTypeNames 이슈 유형의 이름들(시스템 유형은 저장·화면 이름)
   * @param issueLabels 이슈에 현재 붙은 라벨 ID → 이름
   */
  public static boolean defersWake(
      WorkflowModel model,
      RunRoleMembers members,
      Collection<Long> assigneesAfter,
      Set<Long> added,
      Collection<String> issueTypeNames,
      Map<Long, String> issueLabels) {
    if (match(model, members, assigneesAfter, added, issueTypeNames, issueLabels).isPresent()) {
      return true;
    }
    return model.hasTrigger(TriggerKind.MANUAL)
        && assigneesAfter != null
        && WorkflowRouting.start(model, assigneesAfter, members, issueTypeNames, issueLabels)
            .isPresent();
  }

  /**
   * 담당 지정 트리거가 매치한 새 담당({@code candidates})을 받는지 — 담당 지정 트리거가 하나라도 있고, 그중 담당 역할 거르기가 없거나 candidates
   * 중 그 역할 구성원이 있는 것이 있으면 참. triggers 키가 없는 옛 정의는 기본(수동 시작 + 담당 지정)으로 읽혀 지금처럼 참이다.
   */
  static boolean accepts(WorkflowModel model, RunRoleMembers members, Set<Long> candidates) {
    for (Trigger t : model.effectiveTriggers()) {
      if (t.kind() != TriggerKind.ASSIGNED) {
        continue;
      }
      if (t.role() == null) {
        return true;
      }
      if (candidates.stream().anyMatch(id -> id != null && members.isInRole(id, t.role()))) {
        return true;
      }
    }
    return false;
  }
}
