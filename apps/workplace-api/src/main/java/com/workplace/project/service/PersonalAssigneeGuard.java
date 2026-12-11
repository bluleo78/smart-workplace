package com.workplace.project.service;

import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.auth.repository.WorkspaceAssistantRepository;
import com.workplace.issue.exception.PersonalAssigneeNotAssistantException;
import com.workplace.project.dto.ProjectRow;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.dto.UserKind;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.function.Predicate;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 개인 작업의 AI 담당 제한(WP-2639) — 개인(PERSONAL) 프로젝트 이슈의 담당 AI 는 <b>주인을 대신해 일하는 비서</b>만 둘 수 있다.
 *
 * <ul>
 *   <li>허용: 그 프로젝트 주인의 개인 비서, 공용 비서(개인 비서가 없는 사용자를 위해 — 개인 작업에서는 둘 다 주인을 대행한다, WP-1314).
 *   <li>금지: 자기 권한으로 일하는 일반 AI 구성원(AI 팀장·AI 개발자 등), 남의 개인 비서(주인의 AI 자격으로 도는 주인 전용 AI 라 주인이 아닌 사람의
 *       작업에는 둘 수 없다).
 *   <li>사람 담당은 이 규칙이 보지 않는다. 팀·열린 프로젝트도 보지 않는다.
 * </ul>
 *
 * 새로 담당이 되는 사람에게만 적용한다 — 이미 들어가 있는 담당은 그대로 두고(호출측이 추가분만 넘긴다), 반복 실행도 건드리지 않는다. 담당 지정의 모든 진입점(이슈
 * 만들기·담당 교체·claim·MCP — 모두 서비스 한 곳으로 모인다)이 이 가드를 같이 쓰고, 멤버 목록의 「담당으로 고를 수 있는가」 표시도 같은 판정을 쓴다.
 */
@Component
@RequiredArgsConstructor
public class PersonalAssigneeGuard {

  private final PersonalAssistantRepository personalAssistantRepository;
  private final WorkspaceAssistantRepository workspaceAssistantRepository;

  /**
   * 이 개인 프로젝트에 담당으로 둘 수 없는 AI 의 id — 주어진 AI id 중 주인의 개인 비서도 공용 비서도 아닌 것. 개인 프로젝트가 아니거나 후보가 없으면 빈
   * 집합.
   *
   * @param agentIds AI(AGENT) 사용자 id 만 — 사람은 넘기지 않는다
   */
  public Set<Long> disallowedAgents(ProjectRow project, Collection<Long> agentIds) {
    if (!project.isPersonal() || agentIds.isEmpty()) return Set.of();
    var owners = personalAssistantRepository.findOwnerIds(agentIds);
    Long shared = workspaceAssistantRepository.findAgentId().orElse(null);
    Set<Long> out = new HashSet<>();
    for (Long id : agentIds) {
      boolean ownersAssistant = Objects.equals(owners.get(id), project.ownerId());
      if (!ownersAssistant && !Objects.equals(id, shared)) out.add(id);
    }
    return out;
  }

  /**
   * 한 AI 가 여러 프로젝트에서 담당으로 허용되는지 판정하는 함수 — AI 의 개인 비서 주인·공용 비서 여부를 호출 때 한 번만 읽고, 프로젝트마다 메모리에서 판정한다.
   * 프로젝트 목록을 돌며 {@link #disallowedAgents} 를 부르면 프로젝트마다 쿼리 2개가 반복되므로(WP-2639 후속) 그런 반복문은 이 함수를 쓴다.
   * 판정 기준은 {@link #disallowedAgents} 와 같다 — 개인 프로젝트가 아니면 늘 true.
   *
   * @param agentId AI(AGENT) 사용자 id
   */
  public Predicate<ProjectRow> allowedIn(long agentId) {
    Long owner = personalAssistantRepository.findOwnerIds(List.of(agentId)).get(agentId);
    boolean shared =
        workspaceAssistantRepository.findAgentId().map(id -> id == agentId).orElse(false);
    return project -> !project.isPersonal() || shared || Objects.equals(owner, project.ownerId());
  }

  /**
   * 새로 담당이 되는 사람 중에 개인 작업에 둘 수 없는 AI 가 있으면 거절한다.
   *
   * @throws PersonalAssigneeNotAssistantException 개인 프로젝트에 개인 비서·공용 비서가 아닌 AI 를 넣으려 할 때
   */
  public void requireAllowed(ProjectRow project, Collection<AssigneeInfo> newAssignees) {
    if (!disallowedAmong(project, newAssignees).isEmpty()) {
      throw new PersonalAssigneeNotAssistantException();
    }
  }

  /**
   * 주어진 사용자 중 이 개인 프로젝트에 담당으로 둘 수 없는 AI 의 id — 사람은 보지 않고 AI 만 {@link #disallowedAgents} 로 판정한다. 개인
   * 프로젝트가 아니면 빈 집합(조회하지 않는다).
   */
  public Set<Long> disallowedAmong(ProjectRow project, Collection<AssigneeInfo> users) {
    if (!project.isPersonal()) return Set.of();
    List<Long> agentIds =
        users.stream().filter(u -> UserKind.isAgent(u.kind())).map(AssigneeInfo::id).toList();
    return disallowedAgents(project, agentIds);
  }
}
