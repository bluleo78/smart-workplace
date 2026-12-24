package com.workplace.issue.workflow.domain;

import com.workplace.global.json.JsonMappers;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * 모델 ↔ 저장용 JSON 변환.
 *
 * <p>왜: JSONB 는 객체 키 순서를 보존하지 않는데 노드·결과의 적힌 순서는 뜻이다(화면 순서·「첫 조건」). 그래서 {@code nodes}·{@code
 * outcomes}·{@code roles}·{@code shared}·{@code layout}·노드의 {@code outputs} 는 모두 {@code key} 가 든
 * <b>배열</b>로 쓰고, 읽을 때 LinkedHashMap 으로 되살린다. 사용자가 정한 글을 JSON 필드 이름으로 쓰지 않는 이유는 하나 더 있다 — Jackson 은
 * 해시가 같은 필드 이름이 많으면(150개 초과 충돌) 읽기를 거절하므로, 충돌하는 이름을 일부러 만든 문서가 저장된 뒤 영영 읽히지 않게 된다. 기간은 ISO-8601
 * 문자열(예 PT48H)이다. 필드 이름은 모델 레코드의 이름과 같다. 값이 없는 필드는 쓰지 않고, 읽을 때 없으면 빈 값/null 이 된다.
 */
public final class WorkflowModelJson {

  private WorkflowModelJson() {}

  /** 모델을 JSON 글로 쓴다. */
  public static String write(WorkflowModel m) {
    ObjectNode root = JsonMappers.JACKSON2.createObjectNode();
    root.put("schema", m.schema());
    putIfPresent(root, "name", m.name());

    ArrayNode roles = root.putArray("roles");
    m.roles()
        .forEach(
            (k, r) -> {
              ObjectNode o = roles.addObject();
              o.put("key", k);
              putIfPresent(o, "name", r.name());
              ArrayNode members = o.putArray("memberUsernames");
              r.memberUsernames().forEach(members::add);
            });

    ArrayNode shared = root.putArray("shared");
    m.shared()
        .forEach(
            (k, text) -> {
              ObjectNode o = shared.addObject();
              o.put("key", k);
              o.put("text", text);
            });

    ArrayNode nodes = root.putArray("nodes");
    m.nodes().values().forEach(n -> nodes.add(writeNode(n)));

    ArrayNode start = root.putArray("start");
    m.start().forEach(c -> start.add(writeCondition(c)));

    // 키 없음(null)은 JSON 에도 키를 쓰지 않아 옛 게시본과 같은 꼴을 지킨다. 빈 목록은 빈 배열.
    if (m.triggers() != null) {
      ArrayNode triggers = root.putArray("triggers");
      for (WorkflowModel.Trigger t : m.triggers()) {
        // 종류를 모르는 줄(더 새 버전이 쓴 종류 등)은 어떤 사건에도 맞지 않으므로 적지 않는다 — 그대로 두면 kind().name() 에서 NPE.
        if (t.kind() == null) {
          continue;
        }
        ObjectNode o = triggers.addObject();
        o.put("kind", t.kind().name());
        putIfPresent(o, "role", t.role());
        putIfPresent(o, "type", t.type());
        putIfPresent(o, "label", t.label());
        putIfPresent(o, "status", t.status());
        // 게시 때 이은 라벨 ID — 없으면 키를 쓰지 않는다(WP-2225).
        if (t.labelId() != null) {
          o.put("labelId", t.labelId().longValue());
        }
        if (t.schedule() != null) {
          writeSchedule(o.putObject("schedule"), t.schedule());
        }
      }
    }

    // 정의 기본 반응 없음 기준 — 없으면 키를 쓰지 않아 옛 게시본과 같은 꼴을 지킨다(WP-2246).
    if (m.unresponsiveDefaults() != null) {
      writeUnresponsive(root.putObject("unresponsiveDefaults"), m.unresponsiveDefaults());
    }

    ArrayNode layout = root.putArray("layout");
    m.layout()
        .forEach(
            (k, p) -> {
              ObjectNode o = layout.addObject();
              o.put("key", k);
              o.put("x", p.x());
              o.put("y", p.y());
            });
    return JsonMappers.JACKSON2.writeValueAsString(root);
  }

  /** JSON 글을 모델로 읽는다(쓴 순서 그대로). 형식이 틀리면 예외. */
  public static WorkflowModel read(String json) {
    JsonNode root = JsonMappers.JACKSON2.readTree(json);

    Map<String, WorkflowModel.Role> roles = new LinkedHashMap<>();
    for (JsonNode r : root.path("roles")) {
      roles.put(
          text(r, "key"),
          new WorkflowModel.Role(
              text(r, "key"), text(r, "name"), strings(r.path("memberUsernames"))));
    }
    Map<String, String> shared = new LinkedHashMap<>();
    for (JsonNode e : root.path("shared")) {
      shared.put(text(e, "key"), text(e, "text"));
    }
    LinkedHashMap<String, WorkflowModel.Node> nodes = new LinkedHashMap<>();
    for (JsonNode n : root.path("nodes")) {
      WorkflowModel.Node node = readNode(n);
      nodes.put(node.key(), node);
    }
    List<WorkflowModel.Condition> start = new ArrayList<>();
    for (JsonNode c : root.path("start")) {
      start.add(readCondition(c));
    }
    Map<String, WorkflowModel.Point> layout = new LinkedHashMap<>();
    for (JsonNode e : root.path("layout")) {
      layout.put(
          text(e, "key"), new WorkflowModel.Point(e.path("x").asDouble(), e.path("y").asDouble()));
    }
    // 트리거 키가 없는 옛 게시본은 null(기본 — 수동 시작 + 담당 지정)로 읽는다.
    List<WorkflowModel.Trigger> triggers = null;
    if (root.has("triggers") && root.get("triggers").isArray()) {
      triggers = new ArrayList<>();
      for (JsonNode t : root.get("triggers")) {
        WorkflowModel.TriggerKind kind = triggerKind(text(t, "kind"));
        // 새 버전이 추가한 종류의 설정은 해석하지 않아 같은 게시본의 기존 트리거를 읽을 수 있다.
        triggers.add(
            new WorkflowModel.Trigger(
                kind,
                text(t, "role"),
                text(t, "type"),
                text(t, "label"),
                text(t, "status"),
                kind == WorkflowModel.TriggerKind.SCHEDULE ? readSchedule(t.get("schedule")) : null,
                t.hasNonNull("labelId") ? Long.valueOf(t.get("labelId").asLong()) : null));
      }
    }
    WorkflowModel.Unresponsive defaults =
        root.hasNonNull("unresponsiveDefaults")
            ? readUnresponsive(root.get("unresponsiveDefaults"))
            : null;
    return new WorkflowModel(
        text(root, "schema"),
        text(root, "name"),
        roles,
        shared,
        nodes,
        start,
        layout,
        triggers,
        defaults);
  }

  /** 반응 없음 기준을 쓴다 — 적지 않은 기간은 쓰지 않고, off 는 참일 때만 쓴다(WP-2246). */
  private static void writeUnresponsive(ObjectNode out, WorkflowModel.Unresponsive u) {
    if (u.pickup() != null) {
      out.put("pickup", u.pickup().toString());
    }
    if (u.pickupBusy() != null) {
      out.put("pickupBusy", u.pickupBusy().toString());
    }
    if (u.silence() != null) {
      out.put("silence", u.silence().toString());
    }
    if (u.off()) {
      out.put("off", true);
    }
  }

  /** 반응 없음 기준을 읽는다 — 없는 칸은 null·false. */
  private static WorkflowModel.Unresponsive readUnresponsive(JsonNode o) {
    return new WorkflowModel.Unresponsive(
        o.hasNonNull("pickup") ? Duration.parse(text(o, "pickup")) : null,
        o.hasNonNull("pickupBusy") ? Duration.parse(text(o, "pickupBusy")) : null,
        o.hasNonNull("silence") ? Duration.parse(text(o, "silence")) : null,
        o.path("off").asBoolean(false));
  }

  /** 예약 설정을 YAML 과 같은 필드·값으로 남겨 게시본을 원래 의미로 실행한다. */
  private static void writeSchedule(ObjectNode out, WorkflowModel.Schedule schedule) {
    if (schedule.frequency() != null) {
      out.put("frequency", schedule.frequency().key());
    }
    if (schedule.time() != null) {
      out.put("time", schedule.time().toString());
    }
    if (!schedule.daysOfWeek().isEmpty()) {
      ArrayNode days = out.putArray("daysOfWeek");
      schedule.daysOfWeek().forEach(day -> days.add(day.name()));
    }
    // 기본값(함께 시작)은 키를 쓰지 않아 옛 게시본과 같은 꼴을 지킨다(WP-3364).
    if (schedule.overlap() != WorkflowModel.ScheduleOverlap.ALLOW) {
      out.put("overlap", schedule.overlap().key());
    }
    if (schedule.issueTemplate() != null) {
      WorkflowModel.ScheduledIssueTemplate template = schedule.issueTemplate();
      ObjectNode issue = out.putObject("issueTemplate");
      putIfPresent(issue, "title", template.title());
      putIfPresent(issue, "type", template.type());
      putIfPresent(issue, "parentIssueKey", template.parentIssueKey());
      putIfPresent(issue, "assigneeUsername", template.assigneeUsername());
    }
  }

  /** 기존 트리거의 게시본에는 schedule 키가 없으므로 null 로 읽는다. */
  private static WorkflowModel.Schedule readSchedule(JsonNode node) {
    if (node == null || !node.isObject()) {
      return null;
    }
    JsonNode issue = node.path("issueTemplate");
    WorkflowModel.ScheduledIssueTemplate template =
        issue.isObject()
            ? new WorkflowModel.ScheduledIssueTemplate(
                text(issue, "title"),
                text(issue, "type"),
                text(issue, "parentIssueKey"),
                text(issue, "assigneeUsername"))
            : null;
    String time = text(node, "time");
    return new WorkflowModel.Schedule(
        WorkflowModel.ScheduleFrequency.fromKey(text(node, "frequency")),
        time == null ? null : LocalTime.parse(time),
        strings(node.path("daysOfWeek")).stream().map(DayOfWeek::valueOf).toList(),
        WorkflowModel.ScheduleOverlap.fromKey(text(node, "overlap")),
        template);
  }

  /** 노드 하나를 JSON 객체로 쓴다(결과는 배열). */
  private static ObjectNode writeNode(WorkflowModel.Node n) {
    ObjectNode o = JsonMappers.JACKSON2.createObjectNode();
    o.put("key", n.key());
    putIfPresent(o, "type", n.type());
    putIfPresent(o, "name", n.name());
    putIfPresent(o, "roleKey", n.roleKey());
    putIfPresent(o, "instructions", n.instructions());
    ArrayNode use = o.putArray("use");
    n.use().forEach(use::add);
    ArrayNode requires = o.putArray("requires");
    n.requires().forEach(requires::add);
    ArrayNode outputs = o.putArray("outputs");
    n.outputs()
        .forEach(
            (k, spec) -> {
              ObjectNode so = outputs.addObject();
              so.put("key", k);
              so.put("type", spec.type());
              so.put("required", spec.required());
              putIfPresent(so, "name", spec.name());
              if (spec.options() != null) {
                ArrayNode options = so.putArray("options");
                spec.options().forEach(options::add);
              }
            });
    ArrayNode outcomes = o.putArray("outcomes");
    n.outcomes()
        .values()
        .forEach(
            oc -> {
              ObjectNode oo = outcomes.addObject();
              oo.put("key", oc.key());
              oo.put("to", oc.to());
              putIfPresent(oo, "assignTo", oc.assignTo());
              oo.put("requireComment", oc.requireComment());
              putIfPresent(oo, "name", oc.name());
              // 검토 라벨(WP-2364) — 없으면 키를 쓰지 않아 옛 게시본과 같은 꼴을 지킨다.
              putIfPresent(oo, "review", oc.review());
            });
    ArrayNode conditions = o.putArray("conditions");
    n.conditions().forEach(c -> conditions.add(writeCondition(c)));
    putIfPresent(o, "defaultTo", n.defaultTo());
    if (n.maxVisits() != null) {
      o.put("maxVisits", n.maxVisits().intValue());
    }
    if (n.timeout() != null) {
      ObjectNode t = o.putObject("timeout");
      t.put("after", n.timeout().after().toString());
      putIfPresent(t, "then", n.timeout().then());
    }
    if (n.onError() != null) {
      ObjectNode t = o.putObject("onError");
      t.put("to", n.onError().to());
      putIfPresent(t, "assignTo", n.onError().assignTo());
    }
    putIfPresent(o, "returnTo", n.returnTo());
    // 직접 지정(assign: direct)일 때만 쓴다 — 없으면 false 로 읽어 옛 게시본과 같은 꼴을 지킨다(WP-2230).
    if (n.assignDirect()) {
      o.put("assignDirect", true);
    }
    // 반응 없음 기준·되돌릴 수 없음 표시(WP-2246) — 없으면 키를 쓰지 않는다.
    if (n.unresponsive() != null) {
      writeUnresponsive(o.putObject("unresponsive"), n.unresponsive());
    }
    if (n.irreversible()) {
      o.put("irreversible", true);
    }
    // 재배정 설정(WP-2778) — 없으면 키를 쓰지 않는다. 기간을 적지 않은 {} 는 빈 객체로 남겨 기본 30분 뜻을 지킨다.
    if (n.rebalance() != null) {
      ObjectNode r = o.putObject("rebalance");
      if (n.rebalance().after() != null) {
        r.put("after", n.rebalance().after().toString());
      }
      if (n.rebalance().off()) {
        r.put("off", true);
      }
      // 돌아온 방문 기다림(WP-3028) — 없으면 키를 쓰지 않는다.
      if (n.rebalance().returnAfter() != null) {
        r.put("returnAfter", n.rebalance().returnAfter().toString());
      }
    }
    return o;
  }

  /** JSON 객체를 노드로 읽는다. */
  private static WorkflowModel.Node readNode(JsonNode o) {
    Map<String, WorkflowModel.OutputSpec> outputs = new LinkedHashMap<>();
    for (JsonNode e : o.path("outputs")) {
      outputs.put(
          text(e, "key"),
          new WorkflowModel.OutputSpec(
              text(e, "type"),
              e.path("required").asBoolean(false),
              text(e, "name"),
              e.has("options") ? strings(e.get("options")) : null));
    }
    LinkedHashMap<String, WorkflowModel.Outcome> outcomes = new LinkedHashMap<>();
    for (JsonNode oc : o.path("outcomes")) {
      outcomes.put(
          text(oc, "key"),
          new WorkflowModel.Outcome(
              text(oc, "key"),
              text(oc, "to"),
              text(oc, "assignTo"),
              oc.path("requireComment").asBoolean(false),
              text(oc, "name"),
              text(oc, "review")));
    }
    List<WorkflowModel.Condition> conditions = new ArrayList<>();
    for (JsonNode c : o.path("conditions")) {
      conditions.add(readCondition(c));
    }
    WorkflowModel.Timeout timeout = null;
    if (o.hasNonNull("timeout")) {
      JsonNode t = o.get("timeout");
      timeout = new WorkflowModel.Timeout(Duration.parse(text(t, "after")), text(t, "then"));
    }
    WorkflowModel.Target onError = null;
    if (o.hasNonNull("onError")) {
      JsonNode t = o.get("onError");
      onError = new WorkflowModel.Target(text(t, "to"), text(t, "assignTo"));
    }
    return new WorkflowModel.Node(
        text(o, "key"),
        text(o, "type"),
        text(o, "name"),
        text(o, "roleKey"),
        text(o, "instructions"),
        strings(o.path("use")),
        strings(o.path("requires")),
        outputs,
        outcomes,
        conditions,
        text(o, "defaultTo"),
        o.hasNonNull("maxVisits") ? Integer.valueOf(o.get("maxVisits").asInt()) : null,
        timeout,
        onError,
        text(o, "returnTo"),
        o.path("assignDirect").asBoolean(false),
        o.hasNonNull("unresponsive") ? readUnresponsive(o.get("unresponsive")) : null,
        o.path("irreversible").asBoolean(false),
        o.hasNonNull("rebalance") ? readRebalance(o.get("rebalance")) : null);
  }

  /** 재배정 설정을 읽는다 — 없는 칸은 null(기본 30분)·false. */
  private static WorkflowModel.Rebalance readRebalance(JsonNode o) {
    return new WorkflowModel.Rebalance(
        o.hasNonNull("after") ? Duration.parse(text(o, "after")) : null,
        o.path("off").asBoolean(false),
        o.hasNonNull("returnAfter") ? Duration.parse(text(o, "returnAfter")) : null);
  }

  /**
   * 조건을 쓴다. equalsValue 는 글·수·불리언을 JSON 타입으로 구분해 쓴다. 비교 종류 op 는 EQUALS 가 아닐 때만 쓴다 — 옛 게시 버전(op 칸
   * 없음)과 같은 꼴을 지켜 같은 조건이 같은 JSON 이 되게 한다(WP-2181).
   */
  private static ObjectNode writeCondition(WorkflowModel.Condition c) {
    ObjectNode o = JsonMappers.JACKSON2.createObjectNode();
    putIfPresent(o, "assigneeRole", c.assigneeRole());
    putIfPresent(o, "contextKey", c.contextKey());
    putIfPresent(o, "issueType", c.issueType());
    putIfPresent(o, "issueLabel", c.issueLabel());
    if (c.issueLabelId() != null) {
      o.put("issueLabelId", c.issueLabelId().longValue());
    }
    if (c.op() != null && c.op() != WorkflowModel.CompareOp.EQUALS) {
      o.put("op", c.op().name());
    }
    Object v = c.equalsValue();
    if (v instanceof Boolean b) {
      o.put("equalsValue", b.booleanValue());
    } else if (v instanceof Double d) {
      o.put("equalsValue", d.doubleValue());
    } else if (v instanceof Number n) {
      o.put("equalsValue", n.longValue());
    } else if (v != null) {
      o.put("equalsValue", v.toString());
    }
    o.put("to", c.to());
    return o;
  }

  /**
   * 조건을 읽는다(정수는 Long, 소수는 Double). context 조건에 op 칸이 없으면 옛 꼴이라 EQUALS 로 읽고, 역할 조건은 op 없이 둔다. 모르는 op
   * 는 null.
   */
  private static WorkflowModel.Condition readCondition(JsonNode o) {
    Object v = null;
    JsonNode e = o.get("equalsValue");
    if (e != null && !e.isNull()) {
      if (e.isBoolean()) {
        v = e.asBoolean();
      } else if (e.isIntegralNumber() && e.canConvertToLong()) {
        v = e.asLong();
      } else if (e.isNumber()) {
        v = e.asDouble();
      } else {
        v = e.asString();
      }
    }
    String contextKey = text(o, "contextKey");
    String op = text(o, "op");
    WorkflowModel.CompareOp compare =
        op != null ? compareOp(op) : contextKey != null ? WorkflowModel.CompareOp.EQUALS : null;
    return new WorkflowModel.Condition(
        text(o, "assigneeRole"),
        contextKey,
        compare,
        v,
        text(o, "to"),
        text(o, "issueType"),
        text(o, "issueLabel"),
        o.hasNonNull("issueLabelId") ? Long.valueOf(o.get("issueLabelId").asLong()) : null);
  }

  /**
   * op 칸 글을 비교 종류로 — 모르는 글(뒤 버전이 더한 비교 등)은 예외 대신 null 로 읽어 실행에서 늘 맞지 않게 한다({@link
   * WorkflowRouting#compare}). 게시본 하나 때문에 실행 조회·이동 전체가 깨지지 않게 하려는 것이다.
   */
  private static WorkflowModel.CompareOp compareOp(String op) {
    for (WorkflowModel.CompareOp c : WorkflowModel.CompareOp.values()) {
      if (c.name().equals(op)) {
        return c;
      }
    }
    return null;
  }

  /** 트리거 종류 글을 종류로 — 모르는 글(뒤 버전이 더한 종류)은 null 이라 시작 평가에서 어디에도 맞지 않는다. */
  private static WorkflowModel.TriggerKind triggerKind(String name) {
    for (WorkflowModel.TriggerKind k : WorkflowModel.TriggerKind.values()) {
      if (k.name().equals(name)) {
        return k;
      }
    }
    return null;
  }

  /** 있을 때만 글 필드를 쓴다. */
  private static void putIfPresent(ObjectNode o, String field, String value) {
    if (value != null) {
      o.put(field, value);
    }
  }

  /** 글 필드를 읽는다(없거나 null 이면 null). */
  private static String text(JsonNode o, String field) {
    JsonNode v = o.get(field);
    return v == null || v.isNull() ? null : v.asString();
  }

  /** 글 배열을 목록으로 읽는다. */
  private static List<String> strings(JsonNode arr) {
    List<String> out = new ArrayList<>();
    for (JsonNode n : arr) {
      out.add(n.asString());
    }
    return out;
  }
}
