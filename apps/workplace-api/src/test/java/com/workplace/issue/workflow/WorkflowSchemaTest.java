package com.workplace.issue.workflow;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import com.workplace.issue.workflow.domain.WorkflowSchema;
import com.workplace.issue.workflow.domain.WorkflowYamlParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/** 워크플로우 스키마 원본(packages)과 서버 사본, 그리고 서버 검사기가 아는 키워드를 지킨다(WP-1984). */
class WorkflowSchemaTest {

  @Test
  @DisplayName("서버 사본은 공용 패키지 원본과 바이트까지 같다")
  void apiCopy_equalsPackageSource() throws IOException {
    Path source = RepoFiles.findUp("packages/mcp-tools-shared/src/workflow-schema.json");
    Path copy =
        RepoFiles.findUp("apps/workplace-api/src/main/resources/workflow/workflow-schema.json");

    assertThat(Files.readAllBytes(copy)).isEqualTo(Files.readAllBytes(source));
  }

  @Test
  @DisplayName("스키마는 노드 assign(direct 만)을 허용하고 role.members 는 deprecated·선택이다(WP-2230)")
  void assign_allowed_membersDeprecated() {
    JsonNode defs = WorkflowSchema.root().get("$defs");
    assertThat(defs.get("Node").get("properties").get("assign").get("enum").toString())
        .isEqualTo("[\"direct\"]");
    assertThat(WorkflowSchema.nodeTypes().get("agent_task").toString()).contains("\"assign\"");
    assertThat(WorkflowSchema.nodeTypes().get("human_task").toString()).contains("\"assign\"");
    JsonNode role = defs.get("Role");
    assertThat(role.has("required")).isFalse();
    assertThat(role.get("properties").get("members").get("deprecated").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("스키마는 검사기가 아는 키워드만 쓰고, 아는 키워드는 모두 쓰인다")
  void onlySupportedKeywords() {
    Set<String> used = new HashSet<>();
    collect(WorkflowSchema.root(), used);

    assertThat(WorkflowSchema.SUPPORTED_KEYWORDS).containsAll(used);
    assertThat(used).containsAll(WorkflowSchema.SUPPORTED_KEYWORDS);
  }

  @Test
  @DisplayName("x-nodeTypes 는 종류별 허용 필드를 주고 예약 종류는 넣지 않는다")
  void nodeTypes_listsAllowedFields() {
    JsonNode types = WorkflowSchema.nodeTypes();

    Set<String> names = new HashSet<>();
    types.propertyNames().forEach(names::add);
    assertThat(names)
        .containsExactlyInAnyOrder("start", "end", "decision", "agent_task", "human_task");
    assertThat(types.get("start").toString()).isEqualTo("[\"type\",\"name\"]");
    assertThat(types.get("agent_task").toString()).contains("\"ask\"").doesNotContain("returnTo");
    assertThat(types.get("human_task").toString())
        .contains("\"returnTo\"")
        .doesNotContain("\"ask\"");
  }

  @Test
  @DisplayName("공유 검사기의 패턴 표는 생성 때 채워진 읽기 전용이다(첫 요청들의 동시 채움 경합이 없다)")
  void sharedCheckerPatterns_arePrecompiledAndReadOnly() throws ReflectiveOperationException {
    var checkerField = WorkflowYamlParser.class.getDeclaredField("CHECKER");
    checkerField.setAccessible(true);
    Object checker = checkerField.get(null);
    var patternsField = checker.getClass().getDeclaredField("patterns");
    patternsField.setAccessible(true);
    @SuppressWarnings("unchecked")
    Map<String, ?> patterns = (Map<String, ?>) patternsField.get(checker);

    assertThat(patterns).containsKey("^[a-z][a-z0-9_]*$");
    assertThatThrownBy(() -> patterns.put("x", null))
        .isInstanceOf(UnsupportedOperationException.class);
  }

  @Test
  @DisplayName("저장 모델 계약 (4) 은 시작 조건의 issueType 과 최상위 triggers 의 꼴·종류를 적는다(WP-2182 리뷰 후속)")
  void storedModelContract_mentionsIssueTypeAndTriggers() {
    String description = WorkflowSchema.root().get("description").asString();
    // (4) 절만 떼어 본다 — 다른 절(2-1)이 같은 낱말을 써도 저장 모델 계약에서 빠지면 잡히게.
    String section4 = description.substring(description.indexOf("(4)"), description.indexOf("(5)"));

    assertThat(section4)
        .contains("issueType")
        .contains("triggers")
        // 일정 트리거(WP-2185)의 schedule 칸과 라벨 ID 조건(WP-2225)의 labelId 칸도 꼴에 적는다.
        .contains("{kind, role?, type?, label?, labelId?, status?, schedule?}");
    for (TriggerKind kind : TriggerKind.values()) {
      assertThat(section4).contains(kind.name());
    }
  }

  /** 스키마를 재귀로 돌며 키워드 위치의 이름만 모은다(properties·$defs 의 이름은 키워드가 아니다). */
  private static void collect(JsonNode schema, Set<String> used) {
    if (!schema.isObject()) {
      return;
    }
    for (var e : schema.properties()) {
      String keyword = e.getKey();
      JsonNode value = e.getValue();
      used.add(keyword);
      switch (keyword) {
        case "properties", "$defs" -> value.properties().forEach(p -> collect(p.getValue(), used));
        case "additionalProperties", "propertyNames", "items", "not" -> collect(value, used);
        case "oneOf" -> value.forEach(s -> collect(s, used));
        default -> {}
      }
    }
  }

  private static final String TRIGGER_DOC =
      """
      schema: genia/workflow@1
      name: t
      roles:
        owner: { members: [owner@example.com] }
      %s
      nodes:
        start: { type: start }
        end: { type: end }
      start:
        - { when: { issueType: 버그 }, to: end }
      """;

  @Test
  @DisplayName("예약 스키마는 올바른 시각과 요일을 읽고 잘못된 필드의 위치를 알린다")
  void schedule_schema() {
    String schedule =
        """
        triggers:
          - on: schedule
            schedule:
              frequency: weekly
              time: "08:05"
              daysOfWeek: [MONDAY, FRIDAY]
              issueTemplate: { title: 점검, type: 태스크 }
        """;
    assertThat(WorkflowYamlParser.parse(TRIGGER_DOC.formatted(schedule)).problems()).isEmpty();
    for (String time : new String[] {"8:05", "24:00", "01:60", "01:01:00", "01:01 ", "08:05\\n"}) {
      var result = WorkflowYamlParser.parse(TRIGGER_DOC.formatted(schedule.replace("08:05", time)));
      assertThat(result.model()).isNull();
      assertThat(result.problems())
          .singleElement()
          .satisfies(
              problem -> {
                assertThat(problem.code()).isEqualTo("SCHEMA_VALUE");
                assertThat(problem.message()).contains("triggers.0.schedule.time");
              });
    }
    var invalidDay =
        WorkflowYamlParser.parse(TRIGGER_DOC.formatted(schedule.replace("MONDAY", "MON")));
    assertThat(invalidDay.problems())
        .singleElement()
        .satisfies(
            problem -> {
              assertThat(problem.code()).isEqualTo("SCHEMA_VALUE");
              assertThat(problem.message()).contains("daysOfWeek");
            });
  }

  /** 겹침 설정은 정한 세 값만 받는다(WP-3364). */
  @Test
  @DisplayName("예약 겹침 설정은 allow·skip·replace 만 받고 다른 값은 위치를 알린다")
  void schedule_overlapValues() {
    String schedule =
        """
        triggers:
          - on: schedule
            schedule:
              frequency: daily
              time: "08:05"
              overlap: skip
              issueTemplate: { title: 점검, type: 태스크 }
        """;
    for (String value : new String[] {"allow", "skip", "replace"}) {
      var result = WorkflowYamlParser.parse(TRIGGER_DOC.formatted(schedule.replace("skip", value)));
      assertThat(result.problems()).isEmpty();
    }
    var invalid =
        WorkflowYamlParser.parse(TRIGGER_DOC.formatted(schedule.replace("skip", "queue")));
    assertThat(invalid.model()).isNull();
    assertThat(invalid.problems())
        .singleElement()
        .satisfies(
            problem -> {
              assertThat(problem.code()).isEqualTo("SCHEMA_VALUE");
              assertThat(problem.message()).contains("triggers.0.schedule.overlap");
            });
  }

  @Test
  @DisplayName("만들 이슈 제목과 이슈 유형은 스키마의 필수 필드다")
  void schedule_requiresIssueTemplateFields() {
    String missing =
        """
        triggers:
          - on: schedule
            schedule:
              frequency: daily
              time: '08:05'
              issueTemplate: {}
        """;
    var result = WorkflowYamlParser.parse(TRIGGER_DOC.formatted(missing));
    assertThat(result.model()).isNull();
    assertThat(result.problems())
        .hasSize(2)
        .allSatisfy(problem -> assertThat(problem.code()).isEqualTo("SCHEMA_REQUIRED"));
    assertThat(result.problems())
        .anySatisfy(problem -> assertThat(problem.message()).contains("'title'"));
    assertThat(result.problems())
        .anySatisfy(problem -> assertThat(problem.message()).contains("'type'"));
  }

  @Test
  @DisplayName("트리거 YAML 은 스키마를 통과하고 on: weekly 는 거절한다")
  void triggers_schema() {
    var ok =
        WorkflowYamlParser.parse(
            TRIGGER_DOC.formatted(
                "triggers:\n  - { on: manual }\n  - { on: labelAdded, label: AI }"));
    assertThat(ok.problems()).isEmpty();

    var bad = WorkflowYamlParser.parse(TRIGGER_DOC.formatted("triggers:\n  - { on: weekly }"));
    assertThat(bad.problems()).isNotEmpty();
    assertThat(bad.problems()).allMatch(p -> p.severity().equals("ERROR"));
  }

  @Test
  @DisplayName("최상위 start 의 issueLabel 조건은 파서가 허용한다")
  void issueLabel_startConditionAccepted() {
    var result =
        WorkflowYamlParser.parse(
            TRIGGER_DOC.formatted("").replace("issueType: 버그", "issueLabel: AI 개발팀"));

    assertThat(result.problems()).isEmpty();
    assertThat(result.model().start().getFirst().issueLabel()).isEqualTo("AI 개발팀");
  }

  @Test
  @DisplayName("decision 의 issueLabel 조건은 스키마 단계에서 거절한다")
  void issueLabel_decisionConditionRejected() {
    var result =
        WorkflowYamlParser.parse(
            """
            schema: genia/workflow@1
            roles: {}
            nodes:
              start: { type: start }
              route:
                type: decision
                conditions:
                  - { when: { issueLabel: AI 개발팀 }, to: end }
                default: end
              end: { type: end }
            start:
              - { when: { issueType: 버그 }, to: route }
            """);

    assertThat(result.model()).isNull();
    assertThat(result.problems())
        .singleElement()
        .satisfies(
            problem -> {
              assertThat(problem.code()).isEqualTo("SCHEMA_VALUE");
              assertThat(problem.message()).startsWith("nodes.route.conditions.0.when:");
            });
  }

  @Test
  @DisplayName("labelAdded 에 label 이 없으면 검사기가 START_TRIGGER_VALUE_REQUIRED 로 거절한다")
  void labelAdded_withoutLabel_rejected() {
    var r = WorkflowYamlParser.parse(TRIGGER_DOC.formatted("triggers:\n  - { on: labelAdded }"));
    // 파서가 모델을 만들었어야 검사기가 거절했다는 증거가 된다(파서 대체 경로가 아니다).
    assertThat(r.model()).as("파서 문제: %s", r.problems()).isNotNull();
    var ps =
        com.workplace.issue.workflow.domain.WorkflowValidator.validate(
            r.model(),
            com.workplace.issue.workflow.domain.ProjectMembers.of(
                java.util.List.of(
                    new com.workplace.issue.workflow.domain.ProjectMembers.Member(
                        "owner@example.com", "USER", null))),
            r.source());
    assertThat(ps).extracting(p -> p.code()).contains("START_TRIGGER_VALUE_REQUIRED");
  }

  @Test
  @DisplayName("스키마는 defaults.unresponsive·노드 unresponsive(off 포함)·irreversible 을 허용한다(WP-2246)")
  void unresponsiveFields_allowed() {
    String yaml =
        """
        schema: genia/workflow@1
        roles:
          owner: {}
        defaults:
          unresponsive: { pickup: PT30M, pickupBusy: PT3H, silence: PT60M }
        nodes:
          start: { type: start }
          end: { type: end }
          a:
            type: agent_task
            irreversible: true
            unresponsive: { silence: PT2H }
            outcomes: { done: { to: b } }
          b:
            type: agent_task
            unresponsive: off
            outcomes: { done: { to: end } }
        start:
          - { when: { assigneeRole: owner }, to: a }
        """;

    assertThat(WorkflowYamlParser.parse(yaml).problems())
        .noneMatch(p -> p.code().startsWith("SCHEMA_"));

    String bad = yaml.replace("unresponsive: off", "unresponsive: maybe");
    assertThat(WorkflowYamlParser.parse(bad).problems())
        .anyMatch(p -> p.code().startsWith("SCHEMA_"));
  }

  @Test
  @DisplayName("스키마는 노드 rebalance(after·{}·off)를 허용하고 모르는 값은 막는다(WP-2778)")
  void rebalanceField_allowed() {
    String yaml =
        """
        schema: genia/workflow@1
        roles:
          owner: {}
        nodes:
          start: { type: start }
          end: { type: end }
          a:
            type: agent_task
            rebalance: { after: PT45M }
            outcomes: { done: { to: b } }
          b:
            type: agent_task
            rebalance: off
            outcomes: { done: { to: c } }
          c:
            type: agent_task
            rebalance: {}
            outcomes: { done: { to: end } }
        start:
          - { when: { assigneeRole: owner }, to: a }
        """;

    assertThat(WorkflowYamlParser.parse(yaml).problems())
        .noneMatch(p -> p.code().startsWith("SCHEMA_"));

    assertThat(
            WorkflowYamlParser.parse(yaml.replace("rebalance: off", "rebalance: maybe")).problems())
        .anyMatch(p -> p.code().startsWith("SCHEMA_"));
    assertThat(
            WorkflowYamlParser.parse(yaml.replace("after: PT45M", "after: PT45M, extra: 1"))
                .problems())
        .anyMatch(p -> p.code().startsWith("SCHEMA_"));
  }
}
