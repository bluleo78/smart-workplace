package com.workplace.issue.workflow;

import static com.workplace.issue.workflow.RunModels.byRole;
import static com.workplace.issue.workflow.RunModels.end;
import static com.workplace.issue.workflow.RunModels.out;
import static com.workplace.issue.workflow.RunModels.start;
import static com.workplace.issue.workflow.RunModels.task;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.AssigneeResolution;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.WorkflowAssignments;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowRouting;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 지정표(workflow_assignment)로 역할·노드 후보를 푸는 {@link RunRoleMembers} 의 순수 도메인 시험(WP-2230). */
class RunRoleMembersTest {

  private static final ActiveMember A = new ActiveMember(11L, "a");
  private static final ActiveMember B = new ActiveMember(12L, "b");
  private static final ActiveMember C = new ActiveMember(13L, "c");

  /** 역할 y 를 가진 모델 — 노드 t(역할 y), d(노드 지정), o(역할도 지정도 없음). */
  private static WorkflowModel model() {
    return RunModels.model(
        List.of(RunModels.role("y")),
        List.of(byRole("y", "t")),
        start("start"),
        task("t", "y", out("done", "end", null)),
        RunModels.taskDirect("d", out("done", "end", null)),
        task("o", null, out("done", "end", null)),
        end("end"));
  }

  @Test
  @DisplayName("역할 지정 ∩ 활성 — 활성 입력 순서로 결정적이고 나간 사람·중복은 뺀다")
  void role_intersectsActive_inActiveOrder() {
    WorkflowAssignments asg = new WorkflowAssignments(Map.of("y", Set.of(13L, 11L, 99L)), Map.of());
    RunRoleMembers m = RunRoleMembers.of(model(), List.of(A, B, C, A), asg);
    assertThat(m.ids("y")).containsExactly(11L, 13L);
    assertThat(m.isInRole(99L, "y")).isFalse();
    // 역할 밖 id 도 username 은 활성 전체에서 찾는다.
    assertThat(m.username(12L)).contains("b");
  }

  @Test
  @DisplayName("지정이 0명인 역할은 빈 목록(막힘) — 활성 전체가 아니다")
  void role_noAssignment_isEmpty() {
    RunRoleMembers m = RunRoleMembers.of(model(), List.of(A, B), WorkflowAssignments.empty());
    assertThat(m.ids("y")).isEmpty();
    Node t = model().nodes().get("t");
    assertThat(m.nodeIds(t)).isEmpty();
    // 지정된 사람이 모두 비활성이어도 같다.
    RunRoleMembers gone =
        RunRoleMembers.of(
            model(), List.of(A), new WorkflowAssignments(Map.of("y", Set.of(99L)), Map.of()));
    assertThat(gone.nodeIds(t)).isEmpty();
  }

  @Test
  @DisplayName("노드 지정(direct) — 그 노드 지정 ∩ 활성만 후보")
  void node_direct_usesNodeAssignment() {
    WorkflowAssignments asg = new WorkflowAssignments(Map.of(), Map.of("d", Set.of(12L, 99L)));
    RunRoleMembers m = RunRoleMembers.of(model(), List.of(A, B, C), asg);
    Node d = model().nodes().get("d");
    assertThat(m.nodeIds(d)).containsExactly(12L);
    assertThat(m.nodeIds(d).contains(12L)).isTrue();
    assertThat(m.nodeIds(d).contains(11L)).isFalse();
    // 지정이 없으면 막힘(활성 전체 아님).
    RunRoleMembers none = RunRoleMembers.of(model(), List.of(A, B, C), WorkflowAssignments.empty());
    assertThat(none.nodeIds(d)).isEmpty();
  }

  @Test
  @DisplayName("역할도 노드 지정도 없는 노드는 활성 전체(입력 순서)")
  void node_open_isEveryone() {
    RunRoleMembers m = RunRoleMembers.of(model(), List.of(B, A, C), WorkflowAssignments.empty());
    Node o = model().nodes().get("o");
    assertThat(m.nodeIds(o)).containsExactly(12L, 11L, 13L);
    assertThat(m.nodeMembers(o)).containsExactly(B, A, C);
  }

  @Test
  @DisplayName("노드 지정 한 명이면 이동 시 담당이 자동으로 정해진다(WP-2183)")
  void direct_singleMember_autoAssigned() {
    WorkflowModel model =
        RunModels.model(
            List.of(RunModels.role("y")),
            List.of(byRole("y", "f")),
            start("start"),
            task("f", "y", out("go", "d", null)),
            RunModels.taskDirect("d", out("done", "end", null)),
            end("end"));
    WorkflowAssignments asg =
        new WorkflowAssignments(Map.of("y", Set.of(11L)), Map.of("d", Set.of(12L)));
    RunRoleMembers m = RunRoleMembers.of(model, List.of(A, B), asg);
    var state = RunModels.state(model, "f", 1, List.of(11L), Set.of(11L), Map.of(), Map.of());
    Node from = model.nodes().get("f");
    var outcome = from.outcomes().get("go");
    var route = WorkflowRouting.route(model, outcome.to(), List.of(11L), Map.of(), m);
    var res = AssigneeResolution.forMove(outcome, route, List.of(), state, m);
    assertThat(res.violation()).isNull();
    assertThat(res.assignees()).containsExactly(12L);
  }
}
