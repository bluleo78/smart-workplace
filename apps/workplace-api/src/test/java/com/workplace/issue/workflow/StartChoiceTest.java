package com.workplace.issue.workflow;

import static com.workplace.issue.workflow.RunModels.byRole;
import static com.workplace.issue.workflow.RunModels.decision;
import static com.workplace.issue.workflow.RunModels.end;
import static com.workplace.issue.workflow.RunModels.model;
import static com.workplace.issue.workflow.RunModels.start;
import static com.workplace.issue.workflow.RunModels.task;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.StartChoice;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 시작 단계 고르기 판정(규칙 도착 단계·고를 수 있는 노드)을 DB·Spring 없이 확인한다(WP-2911). */
class StartChoiceTest {

  /** 시작 줄 한 개(조건 없음) — 도착 노드만 가진다. */
  private static Condition startTo(String to) {
    return new Condition(null, null, null, null, to);
  }

  @Test
  @DisplayName("ruleTargets: 시작 줄이 task 로 바로 가면 그 노드 하나")
  void ruleTargets_directTask() {
    WorkflowModel m =
        model(List.of(), List.of(startTo("triage")), start("s"), task("triage", null), end("e"));
    assertThat(StartChoice.ruleTargets(m)).containsExactly("triage");
  }

  @Test
  @DisplayName("ruleTargets: decision 을 지나면 조건 분기와 기본 분기 모두 모은다")
  void ruleTargets_throughDecision_collectsAllBranches() {
    WorkflowModel m =
        model(
            List.of(),
            List.of(startTo("gate")),
            start("s"),
            decision("gate", "triage", byRole("lead", "dev")),
            task("dev", null),
            task("triage", null),
            end("e"));
    assertThat(StartChoice.ruleTargets(m)).containsExactlyInAnyOrder("dev", "triage");
  }

  @Test
  @DisplayName("ruleTargets: decision 이 서로 돌아도 끝난다")
  void ruleTargets_decisionCycle_terminates() {
    WorkflowModel m =
        model(
            List.of(),
            List.of(startTo("a")),
            start("s"),
            decision("a", "b", byRole("lead", "dev")),
            decision("b", "a"),
            task("dev", null),
            end("e"));
    assertThat(StartChoice.ruleTargets(m)).containsExactly("dev");
  }

  /** start→d1→…→d{n}→T 사슬 — decision 마다 기본 도착이 다음 노드다. */
  private static WorkflowModel chain(int decisions) {
    List<WorkflowModel.Node> nodes = new ArrayList<>();
    nodes.add(start("s"));
    for (int i = 1; i <= decisions; i++) {
      nodes.add(decision("d" + i, i == decisions ? "T" : "d" + (i + 1)));
    }
    nodes.add(task("T", null));
    nodes.add(end("e"));
    return model(List.of(), List.of(startTo("d1")), nodes.toArray(new WorkflowModel.Node[0]));
  }

  @Test
  @DisplayName("ruleTargets: 자동 단계 상한(20)을 넘는 decision 뒤의 task 는 뺀다")
  void ruleTargets_beyondAutoStepLimit_excluded() {
    assertThat(StartChoice.ruleTargets(chain(21))).isEmpty();
    assertThat(StartChoice.ruleTargets(chain(20))).containsExactly("T");
  }

  @Test
  @DisplayName("choosableNodes: start·end·decision 은 빼고 모델 순서를 지킨다")
  void choosableNodes_excludesStartEndDecision_inModelOrder() {
    WorkflowModel m =
        model(
            List.of(),
            List.of(),
            start("s"),
            task("b", null),
            decision("g", "b"),
            task("a", null),
            end("e"));
    assertThat(StartChoice.choosableNodes(m))
        .extracting(WorkflowModel.Node::key)
        .containsExactly("b", "a");
    assertThat(StartChoice.isChoosable(m.nodes().get("g"))).isFalse();
    assertThat(StartChoice.isChoosable(m.nodes().get("a"))).isTrue();
  }
}
