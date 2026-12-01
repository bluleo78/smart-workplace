package com.workplace.issue.workflow;

import static com.workplace.issue.workflow.RunModels.DEV1;
import static com.workplace.issue.workflow.RunModels.DEV2;
import static com.workplace.issue.workflow.RunModels.LEAD;
import static com.workplace.issue.workflow.RunModels.OWNER;
import static com.workplace.issue.workflow.RunModels.byContext;
import static com.workplace.issue.workflow.RunModels.byRole;
import static com.workplace.issue.workflow.RunModels.decision;
import static com.workplace.issue.workflow.RunModels.end;
import static com.workplace.issue.workflow.RunModels.ids;
import static com.workplace.issue.workflow.RunModels.list;
import static com.workplace.issue.workflow.RunModels.out;
import static com.workplace.issue.workflow.RunModels.role;
import static com.workplace.issue.workflow.RunModels.start;
import static com.workplace.issue.workflow.RunModels.task;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.MoveRules;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.CompareOp;
import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowRouting;
import com.workplace.issue.workflow.domain.WorkflowRouting.Route;
import com.workplace.issue.workflow.domain.WorkflowRouting.StartMatch;
import com.workplace.issue.workflow.dto.MoveRequest;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 시작 조건·자동 노드 연쇄(설계 §6·§8)를 DB·Spring 없이 확인한다(WP-1985). */
class WorkflowRoutingTest {

  private static final WorkflowModel SPEC = RunModels.spec();
  private static final RunRoleMembers SPEC_MEMBERS = RunModels.specMembers(SPEC);

  /** decision 하나: plan.score == 1 → a, plan.flag == "true" → b, 그 밖 → c. */
  private static final WorkflowModel DECIDE =
      RunModels.model(
          List.of(role("developer", "dev1@example.com")),
          List.of(),
          start("start"),
          decision("d", "c", byContext("plan.score", 1L, "a"), byContext("plan.flag", "true", "b")),
          task("a", "developer", out("go", "z", null)),
          task("b", "developer", out("go", "z", null)),
          task("c", "developer", out("go", "z", null)),
          end("z"));

  private static String stop(Map<String, Object> context) {
    Route r = WorkflowRouting.route(DECIDE, "d", List.of(), context, SPEC_MEMBERS);
    assertThat(r.limitExceeded()).isFalse();
    return r.stopNode();
  }

  @Test
  @DisplayName("start 조건은 위에서 첫 매치 — 매치된 구성원만 담는다")
  void start_firstConditionWins() {
    Optional<StartMatch> m = WorkflowRouting.start(SPEC, ids(DEV1, LEAD), SPEC_MEMBERS);
    assertThat(m).isPresent();
    assertThat(m.get().to()).isEqualTo("triage");
    assertThat(m.get().matched()).containsExactly(LEAD);

    Optional<StartMatch> devOnly = WorkflowRouting.start(SPEC, ids(DEV2, DEV1), SPEC_MEMBERS);
    assertThat(devOnly.get().to()).isEqualTo("dev");
    assertThat(devOnly.get().matched()).containsExactly(DEV2, DEV1);
  }

  /** 유형 줄 하나·역할 줄 하나를 가진 모델 — 유형 줄이 위인지 아래인지 고른다. */
  private static WorkflowModel typeStartModel(boolean typeFirst) {
    Condition type = new Condition(null, null, null, null, "b", "버그");
    Condition role = byRole("developer", "a");
    return RunModels.model(
        List.of(role("developer", "dev1@example.com")),
        typeFirst ? List.of(type, role) : List.of(role, type),
        start("start"),
        task("a", "developer", out("go", "z", null)),
        task("b", "developer", out("go", "z", null)),
        end("z"));
  }

  @Test
  @DisplayName("유형 줄은 이슈 유형 이름이 같으면 맞는다 — matched 는 빈 목록")
  void start_issueType_matches() {
    WorkflowModel m = typeStartModel(true);
    Optional<StartMatch> r =
        WorkflowRouting.start(m, ids(), SPEC_MEMBERS_OF(m), List.of("버그"), Map.of());
    assertThat(r).isPresent();
    assertThat(r.get().to()).isEqualTo("b");
    assertThat(r.get().matched()).isEmpty();
  }

  @Test
  @DisplayName("유형 이름 비교는 대소문자·앞뒤 공백을 무시한다")
  void start_issueType_caseInsensitive() {
    WorkflowModel m =
        RunModels.model(
            List.of(role("developer", "dev1@example.com")),
            List.of(new Condition(null, null, null, null, "a", "Bug")),
            start("start"),
            task("a", "developer", out("go", "z", null)),
            end("z"));
    assertThat(WorkflowRouting.start(m, ids(), SPEC_MEMBERS_OF(m), List.of("  bUG "), Map.of()))
        .isPresent();
    assertThat(WorkflowRouting.start(m, ids(), SPEC_MEMBERS_OF(m), List.of("Task"), Map.of()))
        .isEmpty();
    assertThat(WorkflowRouting.start(m, ids(), SPEC_MEMBERS_OF(m), null, Map.of())).isEmpty();
  }

  @Test
  @DisplayName("위에서 아래로 첫 매치 — 유형 줄이 위면 담당이 있어도 유형으로 시작")
  void start_order_firstMatchWins() {
    WorkflowModel top = typeStartModel(true);
    RunRoleMembers members = SPEC_MEMBERS_OF(top);
    assertThat(WorkflowRouting.start(top, ids(DEV1), members, List.of("버그"), Map.of()).get().to())
        .isEqualTo("b");
    WorkflowModel bottom = typeStartModel(false);
    assertThat(
            WorkflowRouting.start(bottom, ids(DEV1), members, List.of("버그"), Map.of()).get().to())
        .isEqualTo("a");
  }

  @Test
  @DisplayName("유형도 담당도 맞지 않으면 빈 값")
  void start_noMatch_emptyForType() {
    WorkflowModel m = typeStartModel(true);
    assertThat(WorkflowRouting.start(m, ids(LEAD), SPEC_MEMBERS_OF(m), List.of("작업"), Map.of()))
        .isEmpty();
  }

  @Test
  @DisplayName("여러 라벨이 맞으면 라벨 이름의 대소문자·공백을 무시해 첫 시작 조건을 고른다")
  void start_label_firstMatchWins() {
    WorkflowModel model = labelStartModel();

    assertThat(
            WorkflowRouting.start(
                model,
                ids(DEV1),
                SPEC_MEMBERS_OF(model),
                List.of("BUG"),
                Map.of(1L, " dev queue ", 2L, "AI Review")))
        .contains(new StartMatch(0, "queue", List.of(), true));
  }

  @Test
  @DisplayName("첫 라벨이 맞지 않으면 다음 라벨을 본다")
  void start_label_fallsThroughToNextLabel() {
    WorkflowModel model = labelStartModel();

    assertThat(
            WorkflowRouting.start(
                model, ids(DEV1), SPEC_MEMBERS_OF(model), List.of("BUG"), Map.of(2L, "AI Review")))
        .contains(new StartMatch(1, "review", List.of(), true));
  }

  @Test
  @DisplayName("라벨이 맞지 않으면 기존 유형·담당 역할 조건을 순서대로 본다")
  void start_label_fallsThroughToExistingConditions() {
    WorkflowModel model = labelStartModel();
    RunRoleMembers members = SPEC_MEMBERS_OF(model);

    assertThat(WorkflowRouting.start(model, ids(DEV1), members, List.of("BUG"), Map.of()))
        .contains(new StartMatch(2, "type", List.of(), true));
    assertThat(
            WorkflowRouting.start(model, ids(DEV1), members, List.of("TASK"), Map.of(3L, "Other")))
        .contains(new StartMatch(3, "role", List.of(DEV1), false));
  }

  @Test
  @DisplayName("라벨·유형·담당 역할 어디에도 맞지 않으면 시작할 노드가 없다")
  void start_label_noneMatch() {
    WorkflowModel model = labelStartModel();

    assertThat(
            WorkflowRouting.start(
                model, ids(), SPEC_MEMBERS_OF(model), List.of("TASK"), Map.of(3L, "Other")))
        .isEmpty();
  }

  @Test
  @DisplayName("게시한 라벨 ID 가 이슈에 붙어 있으면 이름이 바뀌었어도 맞는다(WP-2186 리뷰 후속)")
  void start_label_renamedButSameId_matches() {
    WorkflowModel model = labelStartModel();

    assertThat(
            WorkflowRouting.start(
                model, ids(), SPEC_MEMBERS_OF(model), List.of("TASK"), Map.of(1L, "개발 대기열")))
        .contains(new StartMatch(0, "queue", List.of(), true));
  }

  @Test
  @DisplayName("이름이 같아도 게시한 ID 와 다른 라벨이면 맞지 않는다")
  void start_label_sameNameDifferentId_noMatch() {
    WorkflowModel model = labelStartModel();

    assertThat(
            WorkflowRouting.start(
                model, ids(), SPEC_MEMBERS_OF(model), List.of("TASK"), Map.of(9L, "Dev Queue")))
        .isEmpty();
  }

  @Test
  @DisplayName("ID 가 없는 라벨 줄(검증 전 모델)은 이름이 같아도 맞지 않는다")
  void start_label_withoutId_noMatch() {
    WorkflowModel model =
        RunModels.model(
            List.of(role("developer", "dev1@example.com")),
            List.of(new Condition(null, null, null, null, "queue", null, "Dev Queue", null)));

    assertThat(
            WorkflowRouting.start(
                model, ids(), SPEC_MEMBERS_OF(model), List.of(), Map.of(1L, "Dev Queue")))
        .isEmpty();
  }

  /** 라벨 두 줄 뒤에 기존 유형과 역할이 이어지는 시작 목록. */
  private static WorkflowModel labelStartModel() {
    return RunModels.model(
        List.of(role("developer", "dev1@example.com")),
        List.of(
            new Condition(null, null, null, null, "queue", null, " Dev Queue ", 1L),
            new Condition(null, null, null, null, "review", null, "AI Review", 2L),
            new Condition(null, null, null, null, "type", "BUG"),
            byRole("developer", "role")));
  }

  /** 모델의 역할 구성원 표 — dev1 만 활성. */
  private static RunRoleMembers SPEC_MEMBERS_OF(WorkflowModel m) {
    return RunModels.members(
        m, List.of(new com.workplace.issue.workflow.domain.ActiveMember(DEV1, "dev1@example.com")));
  }

  @Test
  @DisplayName("어느 start 조건에도 맞는 담당이 없으면 빈 값")
  void start_noMatch_empty() {
    assertThat(WorkflowRouting.start(SPEC, ids(OWNER), SPEC_MEMBERS)).isEmpty();
    assertThat(WorkflowRouting.start(SPEC, ids(), SPEC_MEMBERS)).isEmpty();
    assertThat(WorkflowRouting.start(SPEC, ids(99L), SPEC_MEMBERS)).isEmpty();
  }

  @Test
  @DisplayName("context 값이 없으면 불일치 — default 로 간다")
  void contextMissing_goesDefault() {
    assertThat(stop(Map.of())).isEqualTo("c");
    assertThat(stop(Map.of("plan", Map.of()))).isEqualTo("c");
    assertThat(stop(Map.of("plan", "not-a-map"))).isEqualTo("c");
  }

  @Test
  @DisplayName("수는 값으로 비교한다 — 1L 과 1.0 과 1.00 은 같다")
  void numberEquals_byValue() {
    assertThat(stop(Map.of("plan", Map.of("score", 1.0)))).isEqualTo("a");
    assertThat(stop(Map.of("plan", Map.of("score", 1)))).isEqualTo("a");
    assertThat(stop(Map.of("plan", Map.of("score", new BigDecimal("1.00"))))).isEqualTo("a");
    assertThat(stop(Map.of("plan", Map.of("score", 1.5)))).isEqualTo("c");
    assertThat(stop(Map.of("plan", Map.of("score", "1")))).isEqualTo("c");
  }

  @Test
  @DisplayName("글 \"true\" 는 불리언 true 와 같지 않다")
  void stringTrue_notEqualsBoolean() {
    assertThat(stop(Map.of("plan", Map.of("flag", Boolean.TRUE)))).isEqualTo("c");
    assertThat(stop(Map.of("plan", Map.of("flag", "true")))).isEqualTo("b");
  }

  @Test
  @DisplayName("assigneeRole 은 담당 확정 전의 기준 사람들로 판정한다")
  void assigneeRole_usesBasisBeforeResolution() {
    // triage(lead) --go(assignTo developer)--> route: developer 면 dev, 아니면 review
    WorkflowModel model =
        RunModels.model(
            List.of(
                role("lead", "teamleader@iacloud.kr"),
                role("developer", "dev1@example.com", "dev2@example.com")),
            List.of(),
            start("start"),
            task("triage", "lead", out("go", "route", "developer"), out("keep", "route", "keep")),
            decision("route", "review", byRole("developer", "dev")),
            task("dev", "developer", out("done", "end", null)),
            task("review", "lead", out("done", "end", null)),
            end("end"));
    RunRoleMembers members = RunModels.specMembers(model);

    assertThat(WorkflowRouting.route(model, "route", list(DEV1), Map.of(), members).stopNode())
        .isEqualTo("dev");
    assertThat(WorkflowRouting.route(model, "route", list(LEAD), Map.of(), members).stopNode())
        .isEqualTo("review");

    RunState s = RunModels.state(model, "triage", 0, list(LEAD), ids(LEAD), Map.of(), Map.of());
    // assigneeIds 없음 + 역할 → 그 역할의 지금 구성원이 기준: dev 로 가고 담당은 아직 둘이라 고르라 한다
    MoveRules.MovePlan go =
        MoveRules.plan(new MoveRequest("triage", "go", null, null, null, 0, "k"), s, members);
    assertThat(go.basis()).containsExactly(DEV1, DEV2);
    assertThat(go.route().stopNode()).isEqualTo("dev");
    assertThat(go.resolution().violation().code()).isEqualTo("WORKFLOW_ASSIGNEE_REQUIRED");
    // keep → 현재 노드 담당(lead)이 기준: review
    MoveRules.MovePlan keep =
        MoveRules.plan(new MoveRequest("triage", "keep", null, null, null, 0, "k"), s, members);
    assertThat(keep.basis()).containsExactly(LEAD);
    assertThat(keep.route().stopNode()).isEqualTo("review");
    // keep·생략의 assigneeIds 는 기준이 아니다(R28 — end 에선 보지 않는 id 로 decision 을 몰 수 없게). 기준은 그대로 lead
    MoveRules.MovePlan explicit =
        MoveRules.plan(
            new MoveRequest("triage", "keep", null, list(DEV2), null, 0, "k"), s, members);
    assertThat(explicit.basis()).containsExactly(LEAD);
    assertThat(explicit.route().stopNode()).isEqualTo("review");
    // 역할 assignTo 의 assigneeIds 는 모두 그 역할 구성원이면 기준이다
    MoveRules.MovePlan picked =
        MoveRules.plan(new MoveRequest("triage", "go", null, list(DEV2), null, 0, "k"), s, members);
    assertThat(picked.basis()).containsExactly(DEV2);
    assertThat(picked.route().stopNode()).isEqualTo("dev");
  }

  /** decision n 개가 줄지어 있고 끝에 task 하나가 있는 모델. */
  private static WorkflowModel chain(int decisions) {
    List<Node> nodes = new ArrayList<>();
    nodes.add(start("start"));
    for (int i = 1; i <= decisions; i++) {
      String next = i == decisions ? "work" : "d" + (i + 1);
      nodes.add(decision("d" + i, next));
    }
    nodes.add(task("work", "developer", out("done", "end", null)));
    nodes.add(end("end"));
    return RunModels.model(
        List.of(role("developer", "dev1@example.com")), List.of(), nodes.toArray(Node[]::new));
  }

  @Test
  @DisplayName("자동 노드 20 단계까지는 통과한다")
  void twentySteps_ok() {
    Route r = WorkflowRouting.route(chain(20), "d1", List.of(), Map.of(), SPEC_MEMBERS);
    assertThat(r.limitExceeded()).isFalse();
    assertThat(r.stopNode()).isEqualTo("work");
    assertThat(r.passed()).hasSize(20);
    assertThat(r.passed().get(0).nodeKey()).isEqualTo("d1");
    assertThat(r.passed().get(0).to()).isEqualTo("d2");
  }

  @Test
  @DisplayName("21 번째 자동 노드에서 멈추고 한도 초과로 알린다")
  void twentyOneSteps_limitExceeded() {
    Route r = WorkflowRouting.route(chain(21), "d1", List.of(), Map.of(), SPEC_MEMBERS);
    assertThat(r.limitExceeded()).isTrue();
    assertThat(r.passed()).hasSize(20);
    assertThat(r.stopNode()).isEqualTo("d21");
  }

  @Test
  @DisplayName("목적이 task 면 지나는 노드 없이 그 자리에 선다")
  void taskTarget_stopsImmediately() {
    Route r = WorkflowRouting.route(SPEC, "review", List.of(), Map.of(), SPEC_MEMBERS);
    assertThat(r.passed()).isEmpty();
    assertThat(r.stopNode()).isEqualTo("review");
    assertThat(r.limitExceeded()).isFalse();
  }

  // ───────────────────────── 비교 종류(WP-2181) ─────────────────────────

  /** context 조건(비교 종류 지정). */
  private static Condition when(String context, CompareOp op, Object value, String to) {
    return new Condition(null, context, op, value, to);
  }

  @Test
  @DisplayName("수 비교 — 이상·초과·미만은 값으로 견주고, Long 8 과 Double 8.0 은 같다")
  void compareNumbers() {
    assertThat(WorkflowRouting.compare(CompareOp.GTE, 8L, 8L)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.GTE, 7L, 8L)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.GT, 8.0, 8L)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.GT, 8.5, 8L)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.LT, 9L, 8L)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.LT, 7.9, 8L)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.LTE, 8L, 8.0)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.EQUALS, 8L, 8.0)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.GTE, new BigDecimal("8.00"), 8L)).isTrue();
  }

  @Test
  @DisplayName("들어 있으면 — 글 안에 그 글이 있으면 맞는다")
  void containsText() {
    assertThat(WorkflowRouting.compare(CompareOp.CONTAINS, "결제 연동", "결제")).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.CONTAINS, "결제", "연동")).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.CONTAINS, 12L, "1")).isFalse();
  }

  @Test
  @DisplayName("비어 있으면 — 값 없음·빈 글·공백은 비었고, empty: false 는 값이 있을 때 맞는다")
  void emptyMatches() {
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, null, true)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, "", true)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, "  ", true)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, "x", true)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, "x", false)).isTrue();
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, null, false)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, 0L, false)).isTrue();
    // 비어 있음의 값이 참/거짓이 아니면 맞지 않는다(검사기가 알린다)
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, null, "true")).isFalse();
  }

  @Test
  @DisplayName("값이 없거나 공백뿐이면 비어 있으면 말고는 맞지 않는다")
  void missingValueOnlyEmptyMatches() {
    assertThat(WorkflowRouting.compare(CompareOp.EQUALS, null, "x")).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.CONTAINS, null, "x")).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.GTE, null, 1L)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.EMPTY, null, true)).isTrue();
    // 공백뿐인 글도 빈 값이라 같으면·들어 있으면으로 맞지 않는다
    assertThat(WorkflowRouting.compare(CompareOp.EQUALS, "  ", "  ")).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.CONTAINS, "", "")).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.CONTAINS, "  ", " ")).isFalse();
  }

  @Test
  @DisplayName("형이 다르면(수 비교에 글, 모르는 비교) 맞지 않고 예외도 내지 않는다")
  void typeMismatchNeverMatches() {
    assertThat(WorkflowRouting.compare(CompareOp.GTE, "8", 8L)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.GTE, 8L, "8")).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.LT, Double.NaN, 8L)).isFalse();
    assertThat(WorkflowRouting.compare(CompareOp.EQUALS, "8", 8L)).isFalse();
    assertThat(WorkflowRouting.compare(null, "x", "x")).isFalse();
  }

  @Test
  @DisplayName("조건은 위에서 첫 매치가 이기고, 아무것도 안 맞으면 default")
  void firstMatchWinsThenDefault() {
    WorkflowModel model =
        RunModels.model(
            List.of(role("developer", "dev1@example.com")),
            List.of(),
            start("start"),
            decision(
                "d",
                "c",
                when("plan.score", CompareOp.GTE, 8L, "a"),
                when("plan.score", CompareOp.GTE, 5L, "b")),
            task("a", "developer", out("go", "z", null)),
            task("b", "developer", out("go", "z", null)),
            task("c", "developer", out("go", "z", null)),
            end("z"));
    RunRoleMembers members = RunModels.specMembers(model);
    Function<Object, String> stopAt =
        score -> {
          Map<String, Object> plan = new HashMap<>();
          plan.put("score", score);
          return WorkflowRouting.route(model, "d", List.of(), Map.of("plan", plan), members)
              .stopNode();
        };

    assertThat(stopAt.apply(9L)).isEqualTo("a");
    assertThat(stopAt.apply(6.5)).isEqualTo("b");
    assertThat(stopAt.apply(3L)).isEqualTo("c");
    assertThat(stopAt.apply("9")).isEqualTo("c");
    assertThat(stopAt.apply(null)).isEqualTo("c");
  }

  @Test
  @DisplayName("비교 종류를 모르는(null) context 조건은 늘 맞지 않는다")
  void unknownOpNeverMatches() {
    WorkflowModel model =
        RunModels.model(
            List.of(role("developer", "dev1@example.com")),
            List.of(),
            start("start"),
            decision("d", "c", new Condition(null, "plan.size", null, "큼", "a")),
            task("a", "developer", out("go", "z", null)),
            task("c", "developer", out("go", "z", null)),
            end("z"));
    Map<String, Object> context = Map.of("plan", Map.of("size", "큼"));
    assertThat(
            WorkflowRouting.route(model, "d", List.of(), context, RunModels.specMembers(model))
                .stopNode())
        .isEqualTo("c");
  }
}
