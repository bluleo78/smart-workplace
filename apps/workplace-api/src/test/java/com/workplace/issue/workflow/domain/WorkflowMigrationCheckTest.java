package com.workplace.issue.workflow.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 실행 버전 옮기기 호환 검사(WP-2490)를 DB 없이 본다. 기준 모델 v1 을 문자열 치환으로 바꿔 v2 를 만들고, 거절 이유 코드·문구·모으기를 확인한다. */
class WorkflowMigrationCheckTest {

  /**
   * 기준 v1 — start → work(ask → q, done → review) · q(returnTo work) · review(조건 work.prUrl) → end.
   */
  private static final String V1 =
      """
      schema: genia/workflow@1
      name: t
      roles:
        dev: { members: [dev@example.com] }
        qa: { members: [qa@example.com] }
      nodes:
        start: { type: start }
        work:
          type: agent_task
          name: 작업
          role: dev
          instructions: 옛 지시
          outputs: { prUrl: { type: string, required: true } }
          outcomes:
            done: { to: review, name: 완료 }
            ask: { to: q, name: 질문 }
        q:
          type: human_task
          name: 답변
          role: qa
          returnTo: work
          outcomes: { done: { to: work } }
        review:
          type: decision
          conditions:
            - { when: { context: work.prUrl, equals: x }, to: end }
          default: end
        end: { type: end }
      start:
        - { when: { assigneeRole: dev }, to: work }
      """;

  private static WorkflowModel model(String yaml) {
    return WorkflowYamlParser.parse(yaml).model();
  }

  private static final WorkflowModel FROM = model(V1);

  private static List<MigrationReason> check(
      String v2, String current, List<String> passed, Map<String, Map<String, Object>> ctx) {
    return WorkflowMigrationCheck.check(FROM, model(v2), 2, current, passed, ctx);
  }

  private static List<String> codes(List<MigrationReason> rs) {
    return rs.stream().map(MigrationReason::code).toList();
  }

  private static final Map<String, Map<String, Object>> CTX_WITH_PR =
      Map.of("work", Map.of("prUrl", "http://pr/1"));

  @Test
  @DisplayName("지시·노드 이름·남은 노드 추가만 다르면 호환")
  void instructionsAndNamesOnly_compatible() {
    String v2 =
        V1.replace("옛 지시", "새 지시")
            .replace("name: 작업", "name: 일하기")
            .replace("  end: { type: end }", "  extra: { type: end }\n  end: { type: end }");

    assertThat(check(v2, "work", List.of("start"), Map.of())).isEmpty();
  }

  @Test
  @DisplayName("지금 노드가 없으면 CURRENT_NODE_MISSING 하나만(다른 CURRENT_* 없음)")
  void currentNodeMissing() {
    String v2 = V1.replace("work:", "job:");

    List<MigrationReason> rs = check(v2, "work", List.of("start"), Map.of());

    assertThat(rs)
        .extracting(MigrationReason::code)
        .contains(WorkflowMigrationCheck.CURRENT_NODE_MISSING);
    assertThat(
            rs.stream().filter(r -> r.code().equals(WorkflowMigrationCheck.CURRENT_NODE_MISSING)))
        .singleElement()
        .satisfies(
            r -> {
              assertThat(r.message()).isEqualTo("지금 단계 「작업」가 버전 2에 없음");
              assertThat(r.nodeKey()).isEqualTo("work");
              assertThat(r.label()).isEqualTo("작업");
            });
    assertThat(codes(rs))
        .noneMatch(
            c ->
                c.equals(WorkflowMigrationCheck.CURRENT_NODE_TYPE_CHANGED)
                    || c.equals(WorkflowMigrationCheck.CURRENT_OUTCOME_REMOVED)
                    || c.equals(WorkflowMigrationCheck.CURRENT_ROLE_CHANGED)
                    || c.equals(WorkflowMigrationCheck.RETURN_TARGET_MISSING));
  }

  @Test
  @DisplayName("지금 노드 종류가 바뀌면 CURRENT_NODE_TYPE_CHANGED")
  void currentNodeTypeChanged() {
    String v2 = V1.replace("type: agent_task", "type: human_task");

    List<MigrationReason> rs = check(v2, "work", List.of("start"), Map.of());

    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CURRENT_NODE_TYPE_CHANGED);
    assertThat(rs.get(0).message()).isEqualTo("지금 단계 「작업」의 종류가 바뀜");
  }

  @Test
  @DisplayName("지금 노드의 결과가 사라지면 그 결과마다 CURRENT_OUTCOME_REMOVED, 추가만이면 통과")
  void currentOutcomeRemoved() {
    String removed = V1.replace("      done: { to: review, name: 완료 }\n", "");

    List<MigrationReason> rs = check(removed, "work", List.of("start"), Map.of());

    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CURRENT_OUTCOME_REMOVED);
    assertThat(rs.get(0).label()).isEqualTo("완료");
    assertThat(rs.get(0).message()).isEqualTo("지금 단계의 결과 「완료」가 없어짐");

    String added = V1.replace("      ask:", "      retry: { to: work }\n      ask:");
    assertThat(check(added, "work", List.of("start"), Map.of())).isEmpty();
  }

  @Test
  @DisplayName("지금 노드의 역할이 바뀌면 CURRENT_ROLE_CHANGED")
  void currentRoleChanged() {
    String v2 = V1.replace("role: dev", "role: qa");

    List<MigrationReason> rs = check(v2, "work", List.of("start"), Map.of());

    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CURRENT_ROLE_CHANGED);
    assertThat(rs.get(0).message()).isEqualTo("지금 단계의 역할이 바뀜");
  }

  @Test
  @DisplayName("지나온 노드가 사라지면 PASSED_NODE_MISSING — 지금 노드는 이 코드로 보고하지 않는다")
  void passedNodeMissing() {
    // 지금 review, 지나온 start·work·q 중 q 를 지운다.
    String v2 =
        V1.replace(
                "  q:\n    type: human_task\n    name: 답변\n    role: qa\n"
                    + "    returnTo: work\n    outcomes: { done: { to: work } }\n",
                "")
            .replace("ask: { to: q, name: 질문 }", "ask: { to: end, name: 질문 }");

    List<MigrationReason> rs =
        check(v2, "review", List.of("start", "work", "q", "review"), CTX_WITH_PR);

    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.PASSED_NODE_MISSING);
    assertThat(rs.get(0).nodeKey()).isEqualTo("q");
    assertThat(rs.get(0).message()).isEqualTo("지나온 단계 「답변」가 버전 2에 없음");
  }

  @Test
  @DisplayName("지금 노드가 q 인데 새 q 의 returnTo 가 다르거나 없으면 RETURN_TARGET_MISSING")
  void returnTargetMissing() {
    String changed = V1.replace("returnTo: work", "returnTo: review");
    String removed = V1.replace("    returnTo: work\n", "");

    for (String v2 : List.of(changed, removed)) {
      List<MigrationReason> rs = check(v2, "q", List.of("start", "work"), CTX_WITH_PR);
      assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.RETURN_TARGET_MISSING);
      assertThat(rs.get(0).message()).isEqualTo("질문에 답한 뒤 돌아갈 단계가 없음");
    }
    assertThat(check(V1, "q", List.of("start", "work"), CTX_WITH_PR)).isEmpty();
  }

  @Test
  @DisplayName("남은 노드 조건이 쓰는 값이 지나온 노드의 context 에 없으면 CONTEXT_OUTPUT_MISSING")
  void contextOutputMissing() {
    List<String> passed = List.of("start", "work");
    // q 가 review 로 바로 가는 길을 둬, work 를 다시 거치지 않고 조건에 닿게 한다.
    String direct =
        V1.replace("outcomes: { done: { to: work } }", "outcomes: { done: { to: review } }");

    List<MigrationReason> rs = check(direct, "q", passed, Map.of("work", Map.of("other", 1)));
    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
    assertThat(rs.get(0).label()).isEqualTo("work.prUrl");
    assertThat(rs.get(0).message()).isEqualTo("분기 조건이 쓰는 값 「work.prUrl」이 없음");

    // context 에 있으면 통과
    assertThat(check(direct, "q", passed, CTX_WITH_PR)).isEmpty();
    // work 를 아직 안 지났으면 통과(나중에 만들어질 값)
    assertThat(check(V1, "work", List.of("start"), Map.of())).isEmpty();
  }

  @Test
  @DisplayName("지금 노드의 출력은 아직 없어도 된다 — 지금 노드를 지나온 것으로 치지 않는다(CONTEXT_OUTPUT_MISSING 아님)")
  void currentNodeOutputNotYetProduced() {
    // 지금 work(방문 중, node_run 에는 있음) — 뒤의 review 조건이 work.prUrl 을 읽지만 work 가 아직 끝나지 않아 값이 없는 것이
    // 정상이다.
    assertThat(check(V1, "work", List.of("start", "work"), Map.of())).isEmpty();
  }

  @Test
  @DisplayName("선택 출력(required=false)은 비어 있어도 막지 않고, 선언이 없는 출력은 막는다")
  void optionalOutputMayBeEmpty() {
    // q 가 review 로 바로 가는 길을 둬, work 를 다시 거치지 않고 조건에 닿게 한다.
    String base =
        V1.replace("outcomes: { done: { to: work } }", "outcomes: { done: { to: review } }");
    String optional = base.replace("required: true", "required: false");
    List<String> passed = List.of("start", "work");
    Map<String, Map<String, Object>> empty = Map.of("work", Map.of());
    // 선택 출력: 값이 없거나 null 이어도 통과
    WorkflowModel opt = model(optional); // 옛 모델이 선택 출력으로 선언한 경우만 본다(FROM 이 아님)
    assertThat(WorkflowMigrationCheck.check(opt, opt, 2, "q", passed, empty)).isEmpty();
    java.util.HashMap<String, Object> nulled = new java.util.HashMap<>();
    nulled.put("prUrl", null);
    assertThat(WorkflowMigrationCheck.check(opt, opt, 2, "q", passed, Map.of("work", nulled)))
        .isEmpty();
    // 필수 출력: 없으면 알린다
    assertThat(codes(check(base, "q", passed, empty)))
        .containsExactly(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
    // 선언이 없는 출력(조건만 읽는 값)은 보수적으로 알린다
    String undeclared =
        base.replace("          outputs: { prUrl: { type: string, required: true } }\n", "");
    List<MigrationReason> rs =
        WorkflowMigrationCheck.check(model(undeclared), model(undeclared), 2, "q", passed, empty);
    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
  }

  @Test
  @DisplayName("고리로 다시 닿는 지나온 decision 의 새 조건이 없는 출력을 읽으면 CONTEXT_OUTPUT_MISSING")
  void loopReachablePassedDecisionConditionChecked() {
    // review(이미 지남)가 default 로 q 로 돌아오고 q 가 work 를 거쳐 다시 review 로 닿는다 — 새 조건은 work.score 를 읽는다.
    // q 는 review 로 바로도 갈 수 있어 work 를 거치지 않고 닿는다.
    String v2 =
        V1.replace("default: end", "default: q")
            .replace("outcomes: { done: { to: work } }", "outcomes: { done: { to: review } }")
            .replace("work.prUrl", "work.score");

    List<MigrationReason> rs =
        check(v2, "q", List.of("start", "work", "review"), Map.of("work", Map.of("prUrl", "x")));

    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
    assertThat(rs.get(0).label()).isEqualTo("work.score");
  }

  @Test
  @DisplayName("조건 노드에 가기 전에 생산 노드가 다시 실행되면 CONTEXT_OUTPUT_MISSING 으로 막지 않는다")
  void producerRerunsBeforeCondition_notFlagged() {
    // q → work → review 뿐이라 review 조건이 work.score 를 읽기 전에 work 가 반드시 다시 돈다.
    String v2 = V1.replace("work.prUrl", "work.score");

    List<MigrationReason> rs =
        check(v2, "q", List.of("start", "work"), Map.of("work", Map.of("prUrl", "x")));

    assertThat(codes(rs)).doesNotContain(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
  }

  @Test
  @DisplayName("조건 비교가 empty 이면 값이 없어도 막지 않는다")
  void emptyComparisonNotFlagged() {
    String direct =
        V1.replace("outcomes: { done: { to: work } }", "outcomes: { done: { to: review } }");
    String v2 =
        direct.replace(
            "{ when: { context: work.prUrl, equals: x }, to: end }",
            "{ when: { context: work.score, empty: true }, to: end }");

    List<MigrationReason> rs =
        check(v2, "q", List.of("start", "work"), Map.of("work", Map.of("prUrl", "x")));

    assertThat(codes(rs)).doesNotContain(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
  }

  @Test
  @DisplayName("지금 노드에서 닿지 않는 지나온 노드의 조건은 보지 않는다")
  void unreachablePassedConditionIgnored() {
    // q 가 end 로 끝나고 returnTo 도 없어 review 에 닿지 않는다.
    String v2 =
        V1.replace("    returnTo: work\n", "")
            .replace("outcomes: { done: { to: work } }", "outcomes: { done: { to: end } }")
            .replace("work.prUrl", "work.score");

    List<MigrationReason> rs =
        check(v2, "q", List.of("start", "work", "review"), Map.of("work", Map.of("prUrl", "x")));

    assertThat(codes(rs)).doesNotContain(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
  }

  @Test
  @DisplayName("공백뿐인 출력 값은 없는 값으로 본다")
  void blankOutputIsMissing() {
    List<MigrationReason> rs =
        check(
            V1.replace("outcomes: { done: { to: work } }", "outcomes: { done: { to: review } }"),
            "q",
            List.of("start", "work"),
            Map.of("work", Map.of("prUrl", "   ")));

    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CONTEXT_OUTPUT_MISSING);
  }

  @Test
  @DisplayName("지금 노드가 역할 담당과 직접 지정 사이로 바뀌면 CURRENT_ROLE_CHANGED")
  void assignDirectChanged() {
    String v2 = V1.replace("    role: dev\n", "    role: dev\n    assign: direct\n");

    List<MigrationReason> rs = check(v2, "work", List.of("start"), Map.of());

    assertThat(codes(rs)).containsExactly(WorkflowMigrationCheck.CURRENT_ROLE_CHANGED);
  }

  @Test
  @DisplayName("문제가 둘이면 둘 다 모은다")
  void collectsAllReasons() {
    String v2 = V1.replace("role: dev", "role: qa").replace("returnTo: work", "returnTo: review");
    // 지금 work: 역할 바뀜 + (지금 work 의 returnTo 는 없음). 지나온 q 의 returnTo 는 검사 대상 아님.
    String both = v2.replace("type: agent_task", "type: human_task");

    List<MigrationReason> rs = check(both, "work", List.of("start"), Map.of());

    assertThat(codes(rs))
        .containsExactly(
            WorkflowMigrationCheck.CURRENT_NODE_TYPE_CHANGED,
            WorkflowMigrationCheck.CURRENT_ROLE_CHANGED);
  }
}
