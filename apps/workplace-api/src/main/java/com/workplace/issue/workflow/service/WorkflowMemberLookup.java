package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.ProjectMembers;
import com.workplace.project.dto.MemberResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 프로젝트의 활성 실효 구성원(직접 + 조직도 부서)을 검증기의 {@link ProjectMembers} 로 옮긴다. 구성원·정지·AI 실행 방식은 수시로 바뀌므로 담아 두지
 * 않고 부를 때마다 읽는다. 부르는 쪽 트랜잭션 안에서 돈다(RLS).
 */
@Component
@RequiredArgsConstructor
class WorkflowMemberLookup {

  private final ProjectMemberRepository memberRepository;
  private final UserRepository userRepository;

  /**
   * 지금의 활성 구성원을 id·저장된 username 으로(WP-1985 실행 판정용). {@link #snapshotOf} 와 같은 걸러내기라 정의 검증과 실행이 같은
   * 사람을 구성원으로 본다. 역할·노드와의 맞춤은 지정표의 사용자 id 로 {@code RunRoleMembers} 가 한다(WP-2230).
   */
  List<ActiveMember> activeMembersOf(long projectId) {
    return activeInfos(projectId).stream()
        .map(u -> new ActiveMember(u.id(), u.username()))
        .toList();
  }

  /**
   * 검증용 구성원 두 꼴(username 표·id 목록)을 한 번의 조회로 만든다(WP-2230 — 담당 지정 검사는 id 로, 일정 담당·내부 AI 판정은 username
   * 으로 본다). 같은 조회에서 나와 두 꼴이 같은 사람들을 가리킨다. 종류(kind)는 사용자 행의 값 그대로 쓴다 — 사람도 agent_runtime 이 INTERNAL
   * 이라 실행 방식으로 AI 를 추정하면 사람을 내부 AI 로 잘못 본다.
   */
  Snapshot snapshotOf(long projectId) {
    List<AssigneeInfo> infos = activeInfos(projectId);
    return new Snapshot(
        ProjectMembers.of(
            infos.stream()
                .map(
                    u ->
                        new ProjectMembers.Member(
                            u.username(), u.kind(), u.agentRuntime(), u.name()))
                .toList()),
        infos.stream().map(u -> new ActiveMember(u.id(), u.username())).toList());
  }

  /**
   * 한 번에 읽은 활성 구성원의 두 꼴.
   *
   * @param members username 조회표(검증기 입력)
   * @param active id·username 목록(담당 지정 검사 입력)
   */
  record Snapshot(ProjectMembers members, List<ActiveMember> active) {}

  /** 실효 구성원 중 프로젝트 활성 + 워크스페이스 활성인 사용자 정보. */
  private List<AssigneeInfo> activeInfos(long projectId) {
    List<String> usernames =
        memberRepository.findEffectiveByProject(projectId).stream()
            .filter(MemberResponse::active)
            .map(MemberResponse::username)
            .toList();
    return userRepository.findAssigneeInfosByUsernames(usernames, TenantContext.get()).stream()
        .filter(AssigneeInfo::isActive)
        .toList();
  }
}
