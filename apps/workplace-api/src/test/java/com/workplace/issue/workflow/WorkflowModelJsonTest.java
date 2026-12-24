package com.workplace.issue.workflow;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.json.JsonMappers;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModelJson;
import com.workplace.issue.workflow.domain.WorkflowYamlParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

/** 저장용 model JSON 이 순서·기간 표기를 지키고 왕복해도 같은지 확인한다(WP-1984). */
class WorkflowModelJsonTest {

  @Test
  @DisplayName("assignDirect 는 JSON 으로 왕복하고, 키가 없는 옛 JSON 은 false 로 읽는다(WP-2230)")
  void assignDirect_roundTrip() {
    String yaml =
        "schema: genia/workflow@1\nroles:\n  owner: {}\nnodes:\n  start: { type: start }\n"
            + "  end: { type: end }\n  w:\n    type: human_task\n    assign: direct\n"
            + "    outcomes: { done: { to: end } }\n"
            + "start:\n  - { when: { assigneeRole: owner }, to: w }\n";
    WorkflowModel model = WorkflowYamlParser.parse(yaml).model();
    assertThat(model).isNotNull();
    assertThat(model.nodes().get("w").assignDirect()).isTrue();

    String json = WorkflowModelJson.write(model);

    assertThat(json).contains("\"assignDirect\":true");
    assertThat(WorkflowModelJson.read(json)).isEqualTo(model);
    String old = json.replace(",\"assignDirect\":true", "");
    assertThat(old).doesNotContain("assignDirect");
    assertThat(WorkflowModelJson.read(old).nodes().get("w").assignDirect()).isFalse();
  }

  @Test
  @DisplayName("nodes·outcomes 는 key 가 든 배열, 기간은 ISO, 읽은 뒤에도 값·순서가 같다")
  void roundTrip_keepsOrder() throws IOException {
    String yaml =
        Files.readString(
            Path.of("src/test/resources/workflow/spec-example.yaml"), StandardCharsets.UTF_8);
    WorkflowModel model = WorkflowYamlParser.parse(yaml).model();
    assertThat(model).isNotNull();

    String json = WorkflowModelJson.write(model);
    JsonNode tree = JsonMappers.JACKSON2.readTree(json);

    assertThat(tree.get("nodes").isArray()).isTrue();
    assertThat(tree.get("nodes").get(0).get("key").asString()).isEqualTo("start");
    JsonNode dev = null;
    for (JsonNode n : tree.get("nodes")) {
      if ("dev".equals(n.get("key").asString())) {
        dev = n;
      }
    }
    assertThat(dev).isNotNull();
    assertThat(dev.get("outcomes").isArray()).isTrue();
    assertThat(dev.get("outcomes").get(1).get("key").asString()).isEqualTo("ask");
    assertThat(json).contains("\"after\":\"PT48H\"");

    WorkflowModel back = WorkflowModelJson.read(json);

    assertThat(back).isEqualTo(model);
    assertThat(new ArrayList<>(back.nodes().keySet()))
        .isEqualTo(new ArrayList<>(model.nodes().keySet()));
    List<String> outcomeKeys = new ArrayList<>(back.nodes().get("dev").outcomes().keySet());
    assertThat(outcomeKeys).containsExactly("submitted", "ask");
    assertThat(WorkflowModelJson.write(back)).isEqualTo(json);
  }

  @Test
  @DisplayName("결과·출력 name 은 있을 때만 칸이 생기고 왕복하며, 칸 없는 옛 JSON 은 null 로 읽는다")
  void outcomeAndOutputName_roundTrips() throws IOException {
    var outputs = new java.util.LinkedHashMap<String, WorkflowModel.OutputSpec>();
    outputs.put("tag", new WorkflowModel.OutputSpec("string", false, "태그", null));
    outputs.put("raw", new WorkflowModel.OutputSpec("string", true, null, null));
    var outcomes = new java.util.LinkedHashMap<String, WorkflowModel.Outcome>();
    outcomes.put("approve", new WorkflowModel.Outcome("approve", "end", null, false, "승인"));
    outcomes.put("drop", new WorkflowModel.Outcome("drop", "end", null, false, null));
    var node =
        new WorkflowModel.Node(
            "dev",
            "agent_task",
            "개발",
            null,
            null,
            null,
            null,
            outputs,
            outcomes,
            null,
            null,
            null,
            null,
            null,
            null);
    var nodes = new java.util.LinkedHashMap<String, WorkflowModel.Node>();
    nodes.put("dev", node);
    WorkflowModel m = new WorkflowModel("genia/workflow@1", "n", null, null, nodes, null, null);

    String json = WorkflowModelJson.write(m);
    JsonNode dev = JsonMappers.JACKSON2.readTree(json).get("nodes").get(0);

    assertThat(dev.get("outcomes").get(0).get("name").asString()).isEqualTo("승인");
    assertThat(dev.get("outcomes").get(1).has("name")).isFalse();
    assertThat(dev.get("outputs").get(0).get("name").asString()).isEqualTo("태그");
    assertThat(dev.get("outputs").get(1).has("name")).isFalse();
    assertThat(WorkflowModelJson.read(json)).isEqualTo(m);

    // 옛 JSON(name 칸 없음)도 예외 없이 name null 로 읽는다.
    WorkflowModel legacy =
        WorkflowModelJson.read(
            WorkflowModelJson.write(m)
                .replace(",\"name\":\"승인\"", "")
                .replace(",\"name\":\"태그\"", ""));
    assertThat(legacy.nodes().get("dev").outcomes().get("approve").name()).isNull();
    assertThat(legacy.nodes().get("dev").outputs().get("tag").name()).isNull();
  }

  @Test
  @DisplayName("시작 단계의 프로젝트 라벨 이름과 ID 는 저장 JSON 에서 왕복한다")
  void issueLabelStart_roundTrips() {
    WorkflowModel model =
        WorkflowModelJson.read(
            """
            {"schema":"genia/workflow@1","start":[{"issueLabel":"AI 개발팀","issueLabelId":123,"to":"work"}]}
            """);

    String json = WorkflowModelJson.write(model);
    JsonNode condition = JsonMappers.JACKSON2.readTree(json).path("start").path(0);

    assertThat(condition.path("issueLabel").asString()).isEqualTo("AI 개발팀");
    assertThat(condition.path("issueLabelId").asLong()).isEqualTo(123L);
    assertThat(condition.path("to").asString()).isEqualTo("work");
    assertThat(WorkflowModelJson.read(json)).isEqualTo(model);
  }

  @Test
  @DisplayName("조건의 equals 값은 글·수·불리언을 구분해 왕복한다")
  void conditionEqualsValue_roundTrips() {
    var conds =
        List.of(
            new WorkflowModel.Condition(null, "a.b", WorkflowModel.CompareOp.EQUALS, "5", "x"),
            new WorkflowModel.Condition(null, "a.b", WorkflowModel.CompareOp.EQUALS, 5L, "x"),
            new WorkflowModel.Condition(null, "a.b", WorkflowModel.CompareOp.EQUALS, 1.5, "x"),
            new WorkflowModel.Condition(null, "a.b", WorkflowModel.CompareOp.EQUALS, true, "x"),
            new WorkflowModel.Condition("lead", null, null, null, "x"));
    WorkflowModel m =
        new WorkflowModel(
            "genia/workflow@1", "n", null, null, new java.util.LinkedHashMap<>(), conds, null);

    WorkflowModel back = WorkflowModelJson.read(WorkflowModelJson.write(m));

    assertThat(back.start()).isEqualTo(conds);
    assertThat(back.roles()).isEmpty();
    assertThat(back.layout()).isEmpty();
  }

  @Test
  @DisplayName("비교 종류는 EQUALS 가 아닐 때만 op 칸, 선택 항목은 있을 때만 options 칸으로 쓰고 왕복한다(WP-2181)")
  void roundTripsOpAndOptions() {
    var outputs = new java.util.LinkedHashMap<String, WorkflowModel.OutputSpec>();
    outputs.put("size", new WorkflowModel.OutputSpec("choice", true, "규모", List.of("큼", "작음")));
    outputs.put("memo", new WorkflowModel.OutputSpec("string", false, null, null));
    var conds =
        List.of(
            new WorkflowModel.Condition(null, "a.size", WorkflowModel.CompareOp.EQUALS, "큼", "x"),
            new WorkflowModel.Condition(null, "a.n", WorkflowModel.CompareOp.GTE, 8L, "x"),
            new WorkflowModel.Condition(null, "a.n", WorkflowModel.CompareOp.LT, 1.5, "x"),
            new WorkflowModel.Condition(null, "a.t", WorkflowModel.CompareOp.CONTAINS, "결제", "x"),
            new WorkflowModel.Condition(null, "a.t", WorkflowModel.CompareOp.EMPTY, false, "x"),
            new WorkflowModel.Condition("lead", null, null, null, "x"));
    var node =
        new WorkflowModel.Node(
            "a",
            "decision",
            null,
            null,
            null,
            null,
            null,
            outputs,
            null,
            conds,
            "x",
            null,
            null,
            null,
            null);
    var nodes = new java.util.LinkedHashMap<String, WorkflowModel.Node>();
    nodes.put("a", node);
    WorkflowModel m = new WorkflowModel("genia/workflow@1", "n", null, null, nodes, null, null);

    String json = WorkflowModelJson.write(m);
    JsonNode a = JsonMappers.JACKSON2.readTree(json).get("nodes").get(0);

    assertThat(a.get("conditions").get(0).has("op")).isFalse();
    assertThat(a.get("conditions").get(1).get("op").asString()).isEqualTo("GTE");
    assertThat(a.get("conditions").get(4).get("op").asString()).isEqualTo("EMPTY");
    assertThat(a.get("conditions").get(5).has("op")).isFalse();
    assertThat(a.get("outputs").get(0).get("options").toString()).isEqualTo("[\"큼\",\"작음\"]");
    assertThat(a.get("outputs").get(1).has("options")).isFalse();
    WorkflowModel back = WorkflowModelJson.read(json);
    assertThat(back).isEqualTo(m);
    assertThat(back.nodes().get("a").conditions()).isEqualTo(conds);
  }

  @Test
  @DisplayName("op 칸이 없는 옛 조건 JSON 은 EQUALS 로, 역할 조건은 op 없이 읽는다(WP-2181)")
  void readsLegacyConditionWithoutOpAsEquals() {
    String json =
        "{\"schema\":\"genia/workflow@1\",\"start\":["
            + "{\"contextKey\":\"a.s\",\"equalsValue\":\"큼\",\"to\":\"x\"},"
            + "{\"assigneeRole\":\"lead\",\"to\":\"x\"}]}";

    WorkflowModel m = WorkflowModelJson.read(json);

    assertThat(m.start())
        .containsExactly(
            new WorkflowModel.Condition(null, "a.s", WorkflowModel.CompareOp.EQUALS, "큼", "x"),
            new WorkflowModel.Condition("lead", null, null, null, "x"));
  }

  @Test
  @DisplayName("모르는 op 글은 예외 없이 비교 종류 없음(null)으로 읽어 실행에서 늘 맞지 않게 한다(WP-2181)")
  void readsUnknownOpAsNull() {
    String json =
        "{\"schema\":\"genia/workflow@1\",\"start\":["
            + "{\"contextKey\":\"a.s\",\"op\":\"REGEX\",\"equalsValue\":\"큼\",\"to\":\"x\"}]}";

    WorkflowModel m = WorkflowModelJson.read(json);

    assertThat(m.start()).containsExactly(new WorkflowModel.Condition(null, "a.s", null, "큼", "x"));
  }

  /** 같은 해시를 내는 블록(a,b)을 이어 만든 충돌 이름 count 개. */
  private static List<String> collidingKeys(String a, String b, int count) {
    List<String> keys = new ArrayList<>();
    for (int i = 0; i < count; i++) {
      StringBuilder sb = new StringBuilder();
      for (int bit = 0; bit < 10; bit++) {
        sb.append(((i >> bit) & 1) == 0 ? a : b);
      }
      keys.add(sb.toString());
    }
    return keys;
  }

  /** 접두 문서(머리말) 뒤에 노드·start 꼬리를 붙인 최소 정의. */
  private static String doc(String roles, String shared, String nodeExtra, String layout) {
    return "schema: genia/workflow@1\nname: t\n"
        + shared
        + "roles:\n"
        + roles
        + "nodes:\n  start: { type: start }\n  end: { type: end }\n"
        + nodeExtra
        + "start:\n  - { when: { assigneeRole: owner }, to: end }\n"
        + layout;
  }

  @Test
  @DisplayName("충돌하는 사용자 이름 600개(shared·roles·outputs·layout)도 parse → write → read 가 같다")
  void collidingNames_roundTrip() {
    List<String> upper = collidingKeys("Ab", "BA", 600);
    List<String> lower = collidingKeys("ar", "c0", 600);
    StringBuilder shared = new StringBuilder("shared:\n");
    upper.forEach(k -> shared.append("  ").append(k).append(": t\n"));
    StringBuilder roles = new StringBuilder("  owner: { members: [] }\n");
    lower.forEach(k -> roles.append("  ").append(k).append(": { members: [] }\n"));
    StringBuilder outputs =
        new StringBuilder("  w:\n    type: agent_task\n    role: owner\n    outputs:\n");
    lower.forEach(k -> outputs.append("      ").append(k).append(": { type: string }\n"));
    StringBuilder layout = new StringBuilder("layout:\n");
    upper.forEach(k -> layout.append("  ").append(k).append(": { x: 1, y: 2 }\n"));

    String[] docs = {
      doc("  owner: { members: [] }\n", shared.toString(), "", ""),
      doc(roles.toString(), "", "", ""),
      doc("  owner: { members: [] }\n", "", outputs.toString(), ""),
      doc("  owner: { members: [] }\n", "", "", layout.toString())
    };
    String[] names = {"shared", "roles", "outputs", "layout"};
    for (int i = 0; i < docs.length; i++) {
      var parsed = WorkflowYamlParser.parse(docs[i]);
      assertThat(parsed.problems()).as(names[i]).isEmpty();
      WorkflowModel model = parsed.model();
      String json = WorkflowModelJson.write(model);
      WorkflowModel back = WorkflowModelJson.read(json);
      assertThat(back).as(names[i]).isEqualTo(model);
      assertThat(new ArrayList<>(back.shared().keySet()))
          .isEqualTo(new ArrayList<>(model.shared().keySet()));
      assertThat(new ArrayList<>(back.roles().keySet()))
          .isEqualTo(new ArrayList<>(model.roles().keySet()));
      assertThat(new ArrayList<>(back.layout().keySet()))
          .isEqualTo(new ArrayList<>(model.layout().keySet()));
    }
  }

  @Test
  @DisplayName("사용자가 정한 글은 JSON 필드 이름이 아니라 key 가 든 배열로 쓴다(roles·shared·layout·outputs)")
  void userNames_areKeyedArrays() {
    String yaml =
        "schema: genia/workflow@1\nname: t\nshared:\n  s1: 가\nroles:\n  owner: { members: [a@x.com] }\n"
            + "nodes:\n  start: { type: start }\n  w:\n    type: agent_task\n    role: owner\n"
            + "    outputs:\n      o1: { type: string, required: true }\n  end: { type: end }\n"
            + "start:\n  - { when: { assigneeRole: owner }, to: end }\n"
            + "layout:\n  w: { x: 1, y: 2 }\n";
    WorkflowModel model = WorkflowYamlParser.parse(yaml).model();
    assertThat(model).isNotNull();

    JsonNode tree = JsonMappers.JACKSON2.readTree(WorkflowModelJson.write(model));

    assertThat(tree.get("roles").isArray()).isTrue();
    assertThat(tree.get("roles").get(0).get("key").asString()).isEqualTo("owner");
    assertThat(tree.get("roles").get(0).get("memberUsernames").isArray()).isTrue();
    assertThat(tree.get("shared").isArray()).isTrue();
    assertThat(tree.get("shared").get(0).get("key").asString()).isEqualTo("s1");
    assertThat(tree.get("shared").get(0).get("text").asString()).isEqualTo("가");
    assertThat(tree.get("layout").isArray()).isTrue();
    assertThat(tree.get("layout").get(0).get("key").asString()).isEqualTo("w");
    assertThat(tree.get("layout").get(0).get("x").asDouble()).isEqualTo(1.0);
    JsonNode w = null;
    for (JsonNode n : tree.get("nodes")) {
      if ("w".equals(n.get("key").asString())) {
        w = n;
      }
    }
    assertThat(w).isNotNull();
    assertThat(w.get("outputs").isArray()).isTrue();
    assertThat(w.get("outputs").get(0).get("key").asString()).isEqualTo("o1");
    assertThat(w.get("outputs").get(0).get("required").asBoolean()).isTrue();
  }

  @Test
  @DisplayName("트리거(빈 목록 포함)와 유형 시작 조건은 JSON 으로 왕복한다")
  void triggers_roundTrip() {
    var triggers =
        List.of(
            new WorkflowModel.Trigger(WorkflowModel.TriggerKind.MANUAL, null, null, null, null),
            new WorkflowModel.Trigger(WorkflowModel.TriggerKind.ASSIGNED, "lead", null, null, null),
            new WorkflowModel.Trigger(
                WorkflowModel.TriggerKind.ISSUE_CREATED, null, "버그", "AI", null),
            new WorkflowModel.Trigger(
                WorkflowModel.TriggerKind.STATUS_CHANGED, null, null, null, "진행 중"));
    var start = List.of(new WorkflowModel.Condition(null, null, null, null, "x", "버그"));
    WorkflowModel m =
        new WorkflowModel(
            "genia/workflow@1",
            "n",
            null,
            null,
            new java.util.LinkedHashMap<>(),
            start,
            null,
            triggers);

    assertThat(WorkflowModelJson.read(WorkflowModelJson.write(m))).isEqualTo(m);

    WorkflowModel empty =
        new WorkflowModel("genia/workflow@1", "n", null, null, null, null, null, List.of());
    WorkflowModel back = WorkflowModelJson.read(WorkflowModelJson.write(empty));
    assertThat(back.triggers()).isNotNull().isEmpty();
  }

  @Test
  @DisplayName("트리거 라벨 ID 는 JSON 으로 왕복하고 없으면 키를 쓰지 않는다(WP-2225)")
  void triggerLabelId_roundTrips() {
    var withId =
        new WorkflowModel.Trigger(
            WorkflowModel.TriggerKind.LABEL_ADDED, null, null, "Queue", null, null, 5L);
    var noId =
        new WorkflowModel.Trigger(
            WorkflowModel.TriggerKind.ISSUE_CREATED, null, null, "Queue", null);
    WorkflowModel m =
        new WorkflowModel(
            "genia/workflow@1", "n", null, null, null, null, null, List.of(withId, noId));
    String json = WorkflowModelJson.write(m);
    WorkflowModel back = WorkflowModelJson.read(json);
    assertThat(back.triggers().get(0).labelId()).isEqualTo(5L);
    assertThat(back.triggers().get(1).labelId()).isNull();
    JsonNode root = JsonMappers.JACKSON2.readTree(json);
    assertThat(root.get("triggers").get(0).has("labelId")).isTrue();
    assertThat(root.get("triggers").get(1).has("labelId")).isFalse();
  }

  @Test
  @DisplayName("모르는 종류의 트리거(더 새 버전이 쓴 종류)는 쓸 때 건너뛴다 — NPE 없이 아는 줄만 남는다")
  void unknownTriggerKind_skippedOnWrite() {
    String json =
        """
        {"schema":"genia/workflow@1","name":"n","roles":[],"shared":[],
          "nodes":[],"start":[],"layout":[],"triggers":[
            {"kind":"FUTURE_KIND","label":"x","schedule":{"daysOfWeek":["HOLIDAY"]}},
            {"kind":"MANUAL"}
          ]}
        """;
    WorkflowModel m = WorkflowModelJson.read(json);
    assertThat(m.triggers())
        .extracting(WorkflowModel.Trigger::kind)
        .containsExactly(null, WorkflowModel.TriggerKind.MANUAL);

    WorkflowModel back = WorkflowModelJson.read(WorkflowModelJson.write(m));

    assertThat(back.triggers())
        .extracting(WorkflowModel.Trigger::kind)
        .containsExactly(WorkflowModel.TriggerKind.MANUAL);
  }

  @Test
  @DisplayName("게시 JSON 은 일정과 기존 트리거를 함께 보존한다")
  void schedule_roundTrip() {
    String published =
        """
        {"schema":"genia/workflow@1","triggers":[
          {"kind":"ASSIGNED","role":"owner"},
          {"kind":"SCHEDULE","schedule":{"frequency":"weekly","time":"08:05",
            "daysOfWeek":["MONDAY","FRIDAY"],
            "issueTemplate":{"title":"주간 점검 #번호 (날짜)","type":"태스크","parentIssueKey":"WP-10","assigneeUsername":"owner"}}},
          {"kind":"SCHEDULE","schedule":{"frequency":"daily","time":"00:00",
            "issueTemplate":{"title":"일일 점검","type":"태스크"}}}
        ]}
        """;
    var model = WorkflowModelJson.read(published);
    String saved = WorkflowModelJson.write(model);
    assertThat(WorkflowModelJson.read(saved)).isEqualTo(model);
    assertThat(JsonMappers.JACKSON2.readTree(saved).get("triggers"))
        .isEqualTo(JsonMappers.JACKSON2.readTree(published).get("triggers"));
  }

  /** 겹침 설정은 게시 JSON 으로 왕복하고, 기본값은 키를 쓰지 않아 옛 게시본과 같은 꼴이다(WP-3364). */
  @Test
  @DisplayName("게시 JSON 은 겹침 설정을 보존하고 ALLOW 는 키를 쓰지 않는다")
  void schedule_overlapRoundTrip() {
    String published =
        """
        {"schema":"genia/workflow@1","triggers":[
          {"kind":"SCHEDULE","schedule":{"frequency":"daily","time":"00:00"%s,
            "issueTemplate":{"title":"일일 점검","type":"태스크"}}}
        ]}
        """;

    var replace = WorkflowModelJson.read(published.formatted(",\"overlap\":\"replace\""));
    String saved = WorkflowModelJson.write(replace);
    assertThat(replace.triggers().get(0).schedule().overlap())
        .isEqualTo(WorkflowModel.ScheduleOverlap.REPLACE);
    assertThat(WorkflowModelJson.read(saved)).isEqualTo(replace);

    // 키가 없는 옛 JSON 은 ALLOW 로 읽고, 다시 써도 키가 생기지 않는다.
    var legacy = WorkflowModelJson.read(published.formatted(""));
    assertThat(legacy.triggers().get(0).schedule().overlap())
        .isEqualTo(WorkflowModel.ScheduleOverlap.ALLOW);
    assertThat(
            JsonMappers.JACKSON2
                .readTree(WorkflowModelJson.write(legacy))
                .get("triggers")
                .get(0)
                .get("schedule")
                .has("overlap"))
        .isFalse();
  }

  @Test
  @DisplayName("트리거 키가 없는 옛 JSON 은 triggers=null 로 읽혀 수동 시작·담당 지정이 그대로다")
  void legacyJsonWithoutTriggers_readsNull() {
    String legacy =
        "{\"schema\":\"genia/workflow@1\",\"name\":\"n\",\"roles\":[],\"shared\":[],"
            + "\"nodes\":[],\"start\":[],\"layout\":[]}";

    WorkflowModel m = WorkflowModelJson.read(legacy);

    assertThat(m.triggers()).isNull();
    assertThat(m.effectiveTriggers())
        .extracting(WorkflowModel.Trigger::kind)
        .containsExactly(WorkflowModel.TriggerKind.MANUAL, WorkflowModel.TriggerKind.ASSIGNED);
    // 키 없음은 쓸 때도 키를 만들지 않는다(옛 게시본과 같은 꼴).
    assertThat(WorkflowModelJson.write(m)).doesNotContain("triggers");
  }

  @Test
  @DisplayName("rebalance 는 JSON 으로 왕복하고, 미설정이면 키를 쓰지 않는다(WP-2778)")
  void rebalance_roundTrip() {
    String yaml =
        "schema: genia/workflow@1\nroles:\n  owner: {}\n"
            + "nodes:\n  start: { type: start }\n  end: { type: end }\n"
            + "  w:\n    type: agent_task\n    rebalance: { after: PT45M }\n"
            + "    outcomes: { done: { to: x } }\n"
            + "  x:\n    type: agent_task\n    rebalance: {}\n"
            + "    outcomes: { done: { to: y } }\n"
            + "  y:\n    type: agent_task\n    rebalance: off\n"
            + "    outcomes: { done: { to: end } }\n"
            + "start:\n  - { when: { assigneeRole: owner }, to: w }\n";
    WorkflowModel model = WorkflowYamlParser.parse(yaml).model();
    assertThat(model).isNotNull();

    WorkflowModel back = WorkflowModelJson.read(WorkflowModelJson.write(model));

    assertThat(back).isEqualTo(model);
    assertThat(back.rebalanceAfter(back.nodes().get("w")))
        .isEqualTo(java.time.Duration.ofMinutes(45));
    assertThat(back.rebalanceAfter(back.nodes().get("x")))
        .isEqualTo(java.time.Duration.ofMinutes(30));
    assertThat(back.nodes().get("y").rebalance().off()).isTrue();
    assertThat(back.rebalanceAfter(back.nodes().get("y"))).isNull();

    String plainJson =
        WorkflowModelJson.write(
            WorkflowYamlParser.parse(
                    yaml.replace("    rebalance: { after: PT45M }\n", "")
                        .replace("    rebalance: {}\n", "")
                        .replace("    rebalance: off\n", ""))
                .model());
    assertThat(plainJson).doesNotContain("rebalance");
    assertThat(WorkflowModelJson.read(plainJson).nodes().get("w").rebalance()).isNull();
  }

  @Test
  @DisplayName("rebalance.returnAfter 는 JSON 으로 왕복하고, 없으면 키를 쓰지 않는다(WP-3028)")
  void rebalanceReturnAfter_roundTrip() {
    String yaml =
        "schema: genia/workflow@1\nroles:\n  owner: {}\n"
            + "nodes:\n  start: { type: start }\n  end: { type: end }\n"
            + "  w:\n    type: agent_task\n    rebalance: { after: PT30M, returnAfter: PT2H }\n"
            + "    outcomes: { done: { to: end } }\n"
            + "start:\n  - { when: { assigneeRole: owner }, to: w }\n";
    WorkflowModel model = WorkflowYamlParser.parse(yaml).model();
    assertThat(model).isNotNull();
    String json = WorkflowModelJson.write(model);
    WorkflowModel back = WorkflowModelJson.read(json);
    assertThat(back).isEqualTo(model);
    assertThat(back.rebalanceReturnAfter(back.nodes().get("w")))
        .isEqualTo(java.time.Duration.ofHours(2));

    String plain =
        WorkflowModelJson.write(
            WorkflowYamlParser.parse(yaml.replace(", returnAfter: PT2H", "")).model());
    assertThat(plain).doesNotContain("returnAfter");
  }

  @Test
  @DisplayName(
      "unresponsive·irreversible·defaults 는 JSON 으로 왕복하고, 새 칸 없는 옛 JSON 은 null·false 로 읽는다(WP-2246)")
  void unresponsive_roundTrip() {
    String yaml =
        "schema: genia/workflow@1\nroles:\n  owner: {}\n"
            + "defaults:\n  unresponsive: { pickup: PT20M, silence: PT90M }\n"
            + "nodes:\n  start: { type: start }\n  end: { type: end }\n"
            + "  w:\n    type: agent_task\n    irreversible: true\n"
            + "    unresponsive: { pickupBusy: PT4H }\n"
            + "    outcomes: { done: { to: end } }\n"
            + "  x:\n    type: agent_task\n    unresponsive: off\n"
            + "    outcomes: { done: { to: end } }\n"
            + "start:\n  - { when: { assigneeRole: owner }, to: w }\n";
    WorkflowModel model = WorkflowYamlParser.parse(yaml).model();
    assertThat(model).isNotNull();

    String json = WorkflowModelJson.write(model);
    WorkflowModel back = WorkflowModelJson.read(json);

    assertThat(back).isEqualTo(model);
    assertThat(back.unresponsiveDefaults().pickup()).isEqualTo(java.time.Duration.ofMinutes(20));
    assertThat(back.nodes().get("w").unresponsive().pickupBusy())
        .isEqualTo(java.time.Duration.ofHours(4));
    assertThat(back.nodes().get("w").irreversible()).isTrue();
    assertThat(back.nodes().get("x").unresponsive().off()).isTrue();

    WorkflowModel plain =
        WorkflowYamlParser.parse(
                yaml.replace("defaults:\n  unresponsive: { pickup: PT20M, silence: PT90M }\n", "")
                    .replace("    irreversible: true\n", "")
                    .replace("    unresponsive: { pickupBusy: PT4H }\n", "")
                    .replace("    unresponsive: off\n", ""))
            .model();
    String oldJson = WorkflowModelJson.write(plain);
    assertThat(oldJson).doesNotContain("unresponsive").doesNotContain("irreversible");
    WorkflowModel old = WorkflowModelJson.read(oldJson);
    assertThat(old.unresponsiveDefaults()).isNull();
    assertThat(old.nodes().get("w").unresponsive()).isNull();
    assertThat(old.nodes().get("w").irreversible()).isFalse();
  }

  @Test
  @DisplayName("결과의 review 는 JSON 으로 왕복하고, 없으면 JSON 에 칸이 없다(WP-2364)")
  void outcomeReview_roundTrip() {
    String yaml =
        "schema: genia/workflow@1\nroles:\n  owner: {}\nnodes:\n  start: { type: start }\n"
            + "  end: { type: end }\n  w:\n    type: agent_task\n"
            + "    outcomes:\n      accept: { to: end, review: 머지됨 }\n"
            + "start:\n  - { when: { assigneeRole: owner }, to: w }\n";
    WorkflowModel model = WorkflowYamlParser.parse(yaml).model();
    String json = WorkflowModelJson.write(model);
    assertThat(json).contains("\"review\":\"머지됨\"");
    assertThat(WorkflowModelJson.read(json)).isEqualTo(model);

    String without =
        WorkflowModelJson.write(
            WorkflowYamlParser.parse(yaml.replace(", review: 머지됨", "")).model());
    assertThat(without).doesNotContain("review");
  }
}
