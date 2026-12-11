package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.AgentAvailabilityResponse;
import com.workplace.issue.service.AgentAvailabilityService;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * AI 가 워크플로우를 넘길 때 일을 시작할 수 없는 AI 를 담당으로 지정하는 것을 막는 안전망(WP-2482).
 *
 * <p>왜: 꺼졌거나(STOPPED) 새 작업을 안 받는(NOT_ACCEPTING) AI 에게 넘기면 일이 아무도 모르게 멈춘다. AI 이동자가 담당을 직접 고른 경우에만
 * 거절해 다른 담당을 고르게 한다. 사람 이동자·자동 배정·사람 담당·{@code agent_task} 가 아닌 도착 노드는 판정하지 않는다. SLOTS_FULL·OFFLINE
 * 은 줄을 서거나 곧 올라올 수 있어 통과시킨다.
 */
@Component
@RequiredArgsConstructor
public class WorkflowAssigneeAvailabilityGuard {

  private final UserRepository userRepository;
  private final AgentAvailabilityService agentAvailabilityService;

  /**
   * 조건이 맞으면 요청한 담당 가운데 시작할 수 없는 AI 를 {@link WorkflowException#assigneeUnavailable} 로 거절한다 — 아니면
   * 아무것도 하지 않는다.
   *
   * <p>꺼짐(STOPPED)은 이미 맡고 있어도 거절한다 — 꺼진 AI 는 맡던 일도 잇지 못한다. 새 작업 받기 꺼짐(NOT_ACCEPTING)만 이미 맡은 사람을 뺀다
   * — 새 작업을 받지 않을 뿐 맡던 일은 잇는다(WP-2482 리뷰 후속).
   *
   * @param actorId 이동자(AI 가 아니면 검사하지 않는다)
   * @param destination 머무는 도착 노드(null·{@code agent_task} 가 아니면 검사하지 않는다)
   * @param requestedAssigneeIds 요청이 명시해 확정된 담당 id(null·빈 목록이면 검사하지 않는다)
   * @param alreadyHolding 이미 이 이슈의 일을 맡은 id — 이동·담당 바꾸기 모두 이슈 담당을 넘긴다(한 기준). NOT_ACCEPTING 판정에서만 뺀다
   */
  public void check(
      long actorId,
      Node destination,
      Collection<Long> requestedAssigneeIds,
      Collection<Long> alreadyHolding) {
    if (destination == null
        || !NodeTypes.AGENT_TASK.equals(destination.type())
        || requestedAssigneeIds == null) {
      return;
    }
    List<Long> requested = requestedAssigneeIds.stream().distinct().toList();
    if (requested.isEmpty()) {
      return;
    }
    // 이동자가 AI 인지 먼저 본다 — 흔한 사람 이동은 담당 조회 없이 끝낸다.
    Long tenant = TenantContext.get();
    boolean actorIsAgent =
        userRepository.findAssigneeInfos(List.of(actorId), tenant).stream()
            .anyMatch(AssigneeInfo::isAgent);
    if (!actorIsAgent) {
      return;
    }
    // 요청 순서대로 AI 담당만 — 사람은 판정하지 않는다.
    Map<Long, AssigneeInfo> infos =
        userRepository.findAssigneeInfos(requested, tenant).stream()
            .collect(Collectors.toMap(AssigneeInfo::id, Function.identity(), (a, b) -> a));
    List<AssigneeInfo> agents =
        requested.stream().map(infos::get).filter(i -> i != null && i.isAgent()).toList();
    if (agents.isEmpty()) {
      return;
    }
    Map<String, AgentAvailabilityResponse.Agent> byName = availabilityOf(agents);
    List<WorkflowException.Rejection> rejections = new ArrayList<>();
    for (AssigneeInfo info : agents) {
      AgentAvailabilityResponse.Agent agent = byName.get(info.username().toLowerCase(Locale.ROOT));
      String reason =
          agent == null ? null : rejectReason(agent, alreadyHolding.contains(info.id()));
      if (reason != null) {
        rejections.add(new WorkflowException.Rejection(info.username(), info.name(), reason));
      }
    }
    if (!rejections.isEmpty()) {
      throw WorkflowException.assigneeUnavailable(rejections);
    }
  }

  /** AI 들의 가용성(소문자 username → 판정) — 조회는 한 번에 상한 개수까지라(넘으면 400) 나눠 읽는다. */
  private Map<String, AgentAvailabilityResponse.Agent> availabilityOf(List<AssigneeInfo> agents) {
    List<String> names = agents.stream().map(AssigneeInfo::username).toList();
    Map<String, AgentAvailabilityResponse.Agent> byName = new HashMap<>();
    int batch = AgentAvailabilityService.MAX_USERNAMES;
    for (int from = 0; from < names.size(); from += batch) {
      List<String> part = names.subList(from, Math.min(from + batch, names.size()));
      for (AgentAvailabilityResponse.Agent a : agentAvailabilityService.get(part).agents()) {
        byName.putIfAbsent(a.username().toLowerCase(Locale.ROOT), a);
      }
    }
    return byName;
  }

  /**
   * 거절 까닭 — 꺼짐이면 STOPPED(이미 맡았어도), 새 작업을 안 받고 아직 맡지 않았으면 NOT_ACCEPTING, 아니면 null(통과).
   *
   * @param holding 이미 이 이슈의 일을 맡았는지
   */
  private static String rejectReason(AgentAvailabilityResponse.Agent agent, boolean holding) {
    if (AgentAvailabilityResponse.REASON_STOPPED.equals(agent.reason())) {
      return AgentAvailabilityResponse.REASON_STOPPED;
    }
    if (!holding && !agent.runtime().acceptNewWork()) {
      return AgentAvailabilityResponse.REASON_NOT_ACCEPTING;
    }
    return null;
  }
}
