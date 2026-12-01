package com.workplace.issue.workflow.service;

import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.WorkflowAssignments;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.repository.WorkflowAssignmentRepository;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 워크플로우의 담당 지정표를 도메인 값({@link WorkflowAssignments})으로 옮긴다(WP-2230).
 *
 * <p>왜: 도메인({@code RunRoleMembers})은 DB 를 모르므로 서비스가 지정표를 읽어 넘겨야 한다. 후보는 수시로 바뀌므로 {@link
 * WorkflowMemberLookup} 처럼 담아 두지 않고 부를 때마다 읽는다. 부르는 쪽 트랜잭션 안에서 돈다(RLS).
 */
@Component
@RequiredArgsConstructor
class WorkflowAssignmentLookup {

  private final WorkflowAssignmentRepository assignmentRepository;

  /** 워크플로우(정의) id 의 역할·노드 지정표. 지정이 없으면 빈 표(후보 0명). */
  WorkflowAssignments assignmentsOf(long workflowId) {
    // 한 번의 조회로 두 종류를 나눈다(키·사용자 순서를 지킨다).
    Map<String, Set<Long>> roles = new LinkedHashMap<>();
    Map<String, Set<Long>> nodes = new LinkedHashMap<>();
    for (WorkflowAssignmentRepository.Row r : assignmentRepository.listAll(workflowId)) {
      ("ROLE".equals(r.kind()) ? roles : nodes)
          .computeIfAbsent(r.key(), k -> new LinkedHashSet<>())
          .add(r.userId());
    }
    return new WorkflowAssignments(roles, nodes);
  }

  /** 실행 판정용 역할·노드 해석표 — 모델과 지금 활성 구성원에 그 정의의 지정표를 맞춘다. */
  RunRoleMembers membersOf(WorkflowModel model, Collection<ActiveMember> active, long workflowId) {
    return RunRoleMembers.of(model, active, assignmentsOf(workflowId));
  }

  /**
   * 여러 워크플로우의 지정표를 종류마다 쿼리 한 번으로 읽는다(정의별 반복문의 N+1 방지). 지정이 없는 정의도 키로 담기며 값은 빈 표다. 결과는 요청한 id 순서를
   * 지킨다.
   */
  Map<Long, WorkflowAssignments> assignmentsOf(Collection<Long> workflowIds) {
    Map<Long, Map<String, Set<Long>>> roles = assignmentRepository.roleUserIds(workflowIds);
    Map<Long, Map<String, Set<Long>>> nodes = assignmentRepository.nodeUserIds(workflowIds);
    Map<Long, WorkflowAssignments> out = new LinkedHashMap<>();
    for (Long id : workflowIds) {
      out.put(id, new WorkflowAssignments(roles.get(id), nodes.get(id)));
    }
    return out;
  }
}
