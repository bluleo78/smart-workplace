package com.workplace.issue.workflow.domain;

import com.workplace.global.util.KoreanParticles;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.IssueTextLimits;
import com.workplace.issue.workflow.dto.WorkflowProblem;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import tools.jackson.databind.JsonNode;

/**
 * 워크플로우 정의 정적 검증기(설계 §6). 모델과 프로젝트 구성원, 위치표를 받아 문제 목록을 줄·열·code 순으로 돌려준다.
 *
 * <p>왜: 파서는 문법·형태만 잡고, 종류·참조·구조·구성원 규칙은 여기서 본다. 게시는 ERROR 가 하나라도 있으면 거절되므로 ERROR 는 절대 빠지면 안 된다 —
 * 그래서 ERROR·WARNING 을 따로 100건씩 센다. 순수 계산이다(DB·YAML·로그 없음). 키·값·username 은 모두 믿을 수 없는 입력이라 문구에 되비출 때
 * 80자로 자른다. 모델은 형태만 보장되므로 type·참조·종류별 필수 필드는 null 일 수 있다고 보고 널 안전하게 읽는다. 그래프 계산은 {@link
 * WorkflowGraph} 에 맡긴다.
 */
public final class WorkflowValidator {

  /** members 사용 경고 문구(WP-2230 — 웹·MCP 가 같은 글을 보인다). */
  public static final String MEMBERS_DEPRECATED_MESSAGE = "members 는 더 쓰지 않습니다 — 담당 지정으로 옮겨졌습니다";

  /** 고를 수 있는 노드 종류 목록 문구 — 화면 이름을 앞세우고 YAML 값은 괄호에만 둔다(WP-3682). */
  private static final String TYPE_CHOICES =
      Stream.of(
              NodeTypes.START,
              NodeTypes.END,
              NodeTypes.DECISION,
              NodeTypes.AGENT_TASK,
              NodeTypes.HUMAN_TASK)
          .map(type -> WorkflowDisplayNames.nodeType(type) + "(" + type + ")")
          .collect(Collectors.joining("·"));

  /** 알려진 능력은 하나뿐이다. 다른 값은 오타일 수 있어 경고한다. */
  private static final String CAP_LOCAL_REPO = "local-repo";

  /** 아직 지원하지 않는 예약 종류. */
  private static final Set<String> RESERVED_TYPES = Set.of("wait", "fork", "join");

  /** 노드 필드 검사 순서 — 스키마에 필드를 더하면 이 검사에도 바로 들어오게 스키마에서 읽는다. */
  private static final List<String> NODE_FIELDS = WorkflowSchema.nodeFields();

  /** 종류별 허용 필드(스키마 x-nodeTypes 가 단일 원본). */
  private static final Map<String, Set<String>> ALLOWED = loadAllowed();

  /**
   * 출력 유형 하나의 비교 규칙 — 허용 비교(ops)와 문구에 쓰는 화면 비교 이름들(choices, 「·」로 잇는다). 체크박스·URL 은 같은 비교 키를 값에 따라 두
   * 이름(체크됨/체크 안 됨, 있으면/없으면)으로 보여 이름 수와 비교 수가 다를 수 있다.
   */
  private record OpRule(Set<WorkflowModel.CompareOp> ops, String choices) {}

  /**
   * 출력 유형별로 화면에서 고를 수 있는 비교(WP-2181 이슈 표) — 허용 비교와 그 화면 이름을 한 표에 둔다. 이 표에 없는 유형(모르는 유형·null)은 비교를
   * 보지 않는다.
   */
  private static final Map<String, OpRule> OP_RULES =
      Map.of(
          "string",
          new OpRule(
              Set.of(
                  WorkflowModel.CompareOp.EQUALS,
                  WorkflowModel.CompareOp.CONTAINS,
                  WorkflowModel.CompareOp.EMPTY),
              "같으면·들어 있으면·비어 있으면"),
          "url",
          new OpRule(Set.of(WorkflowModel.CompareOp.EMPTY), "있으면·없으면"),
          "number",
          new OpRule(
              Set.of(
                  WorkflowModel.CompareOp.EQUALS,
                  WorkflowModel.CompareOp.GTE,
                  WorkflowModel.CompareOp.LTE,
                  WorkflowModel.CompareOp.GT,
                  WorkflowModel.CompareOp.LT),
              "같으면·이상·이하·초과·미만"),
          "boolean",
          new OpRule(Set.of(WorkflowModel.CompareOp.EQUALS), "체크됨·체크 안 됨"),
          "choice",
          new OpRule(Set.of(WorkflowModel.CompareOp.EQUALS), "같으면"));

  /** 선택 항목 개수 상한(설계 — 선택 항목은 1~50개). */
  private static final int MAX_CHOICE_OPTIONS = 50;

  /** 노드 종류 분류. */
  private enum Kind {
    START,
    END,
    DECISION,
    AGENT,
    HUMAN,
    RESERVED,
    UNKNOWN;

    /** 사용자가 아직 지원하지 않거나 모르는 종류(종류 문제만 낸다). */
    boolean untyped() {
      return this == RESERVED || this == UNKNOWN;
    }

    /** agent_task·human_task 인지. */
    boolean task() {
      return this == AGENT || this == HUMAN;
    }

    /** 사람 개입 없이 자동으로 넘어가는 노드(start·decision). */
    boolean auto() {
      return this == START || this == DECISION;
    }
  }

  /** 선의 출처. */
  private enum EdgeKind {
    START_LIST,
    OUTCOME,
    CONDITION,
    DEFAULT,
    ON_ERROR
  }

  /**
   * 적힌 선 하나(없는 노드로 가는 것도 포함).
   *
   * @param from 출발 노드 번호(최상위 start 목록은 -1)
   * @param to 도착 노드 키(null 이면 비어 있음)
   * @param toIdx 도착 노드 번호(없는 노드는 -1)
   * @param path 도착 키 자리의 위치 경로
   * @param nodeKey 문제에 붙일 노드 키(최상위 start 는 null)
   */
  private record Edge(
      int from, String to, int toIdx, EdgeKind kind, List<String> path, String nodeKey) {}

  /**
   * 담당 지정 검사의 입력(WP-2230) — 사람은 YAML 이 아니라 담당 지정표에 있으므로 서비스가 그 정의의 지정표와 지금 활성 구성원을 넘긴다.
   *
   * <p>왜: 워크플로우 id 가 없는(저장 전 자유 YAML) 검증은 지정표가 없어 이 입력 없이(null) 부르고, 그때는 지정에 기대는 검사(지정 없음·활성 없음·옛
   * 키·겹침·내부 AI)를 건너뛴다. 문법 검사(assign: direct 와 role 동시, members 사용)는 늘 한다.
   *
   * @param assignments 그 정의의 역할·노드 지정표
   * @param active 프로젝트의 지금 활성 구성원(id·username) — 지정 ∩ 활성이 실제 후보다
   */
  public record AssignmentCheck(WorkflowAssignments assignments, List<ActiveMember> active) {

    /** null 을 빈 값으로 바꾼다(검사가 null 을 보지 않게). */
    public AssignmentCheck {
      assignments = assignments == null ? WorkflowAssignments.empty() : assignments;
      active = active == null ? List.of() : List.copyOf(active);
    }
  }

  private final WorkflowModel model;
  private final ProjectMembers members;

  /** 담당 지정 검사 입력(null 이면 지정 검사를 건너뛴다). */
  private final AssignmentCheck assignment;

  /** 지정표 ∩ 활성 구성원 해석표 — 실행과 같은 표로 겹침·내부 AI 를 본다(assignment 가 null 이면 null). */
  private final RunRoleMembers runMembers;

  /** 구성원 목록을 받았는지(WP-2185) — 받지 않은(null) 검증은 만들 이슈 담당자의 구성원 여부를 보지 않는다. */
  private final boolean membersKnown;

  private final SourceMap src;

  /** 프로젝트 유형·라벨·상태 이름(WP-2182) — EMPTY 면 이름 검사를 하지 않는다. */
  private final ProjectVocabulary vocab;

  private final boolean requireStartLabelIds;

  /** 켜기 때 게시본의 라벨 ID 만 검사하는지 — 지워진 라벨 문구에 다시 게시 안내를 더할지 정한다(WP-2186 리뷰 후속). */
  private final boolean checkingPublished;

  private final List<String> keys;
  private final List<WorkflowModel.Node> nodes;
  private final Map<String, Integer> index = new HashMap<>();
  private final Kind[] kinds;
  private final List<Edge> edges = new ArrayList<>();
  private final int[] written;
  private final boolean[] noExitReported;

  /** 노드·결과·조건·start 가 가리킨 역할 키(쓰이지 않는 역할 판정용). */
  private final Set<String> usedRoles = new HashSet<>();

  /** 어느 노드의 role 로든 쓰인 역할 키(ROLE_EMPTY 가 나는 조건과 같은 집합 — 노드 순서와 무관하게 먼저 모은다). */
  private final Set<String> nodeRoles = new HashSet<>();

  /**
   * task 아닌 곳(decision·end)으로 가는 시작 조건·담당 바꾸기에 쓰인 빈 역할 → 처음 쓴 노드 키(start 목록은 null). 겹침 검사는 task 로
   * 가는 선만 보므로 따로 모아 ROLE_EMPTY 로 낸다.
   */
  private final Map<String, String> emptyMoveRoles = new HashMap<>();

  private final Map<String, Boolean> overlapMemo = new HashMap<>();
  private final Map<String, List<String>> internalAiMemo = new HashMap<>();
  private final Set<String> seenRoleRefs = new HashSet<>();

  private final List<WorkflowProblem> out = new ArrayList<>();
  private int errorCount;
  private int warningCount;

  /** 검증 한 번의 상태를 만든다. 구성원·위치표가 없으면 빈 값으로 둬 규칙마다 null 을 보지 않게 한다. */
  private WorkflowValidator(
      WorkflowModel model,
      ProjectMembers members,
      SourceMap src,
      ProjectVocabulary vocab,
      boolean requireStartLabelIds,
      boolean checkingPublished,
      AssignmentCheck assignment) {
    this.model = model;
    this.members = members == null ? ProjectMembers.of(List.of()) : members;
    this.assignment = assignment;
    this.runMembers =
        assignment == null
            ? null
            : RunRoleMembers.of(model, assignment.active(), assignment.assignments());
    this.membersKnown = members != null;
    this.src = src == null ? SourceMap.empty() : src;
    this.vocab = vocab == null ? ProjectVocabulary.EMPTY : vocab;
    this.requireStartLabelIds = requireStartLabelIds;
    this.checkingPublished = checkingPublished;
    this.keys = new ArrayList<>(model.nodes().keySet());
    this.nodes = new ArrayList<>(model.nodes().values());
    this.kinds = new Kind[keys.size()];
    this.written = new int[keys.size()];
    this.noExitReported = new boolean[keys.size()];
  }

  /** 위치표 없이 검증한다(모든 위치가 1행 1열). */
  public static List<WorkflowProblem> validate(WorkflowModel m, ProjectMembers members) {
    return validate(m, members, SourceMap.empty());
  }

  /** 위치표로 줄·열을 채워 검증한다. 결과는 줄·열·code 순(같으면 발견 순서). */
  public static List<WorkflowProblem> validate(
      WorkflowModel m, ProjectMembers members, SourceMap source) {
    return validate(m, members, source, ProjectVocabulary.EMPTY);
  }

  /**
   * 프로젝트 어휘까지 받아 검증한다. 프로젝트에 없는 시작 라벨은 오류로, 없는 유형과 트리거 거르기 값은 경고로 알린다. 어휘가 {@link
   * ProjectVocabulary#EMPTY} 면 3인자 꼴과 같다.
   */
  public static List<WorkflowProblem> validate(
      WorkflowModel m, ProjectMembers members, SourceMap source, ProjectVocabulary vocab) {
    return validate(m, members, source, vocab, null);
  }

  /**
   * 담당 지정표까지 받아 검증한다(WP-2230). assignment 가 null 이면 4인자 꼴과 같다(지정 검사 생략).
   *
   * @param assignment 그 정의의 지정표·활성 구성원·게시 여부
   */
  public static List<WorkflowProblem> validate(
      WorkflowModel m,
      ProjectMembers members,
      SourceMap source,
      ProjectVocabulary vocab,
      AssignmentCheck assignment) {
    return new WorkflowValidator(m, members, source, vocab, false, false, assignment).run();
  }

  /**
   * 프로젝트 어휘로 연결한 시작 라벨을 검사한다 — 라벨 줄에는 연결한 ID 가 있어야 하고(없으면 오류), 그 ID 의 라벨이 남아 있는데 이름만 YAML 과 다르면
   * 경고(START_ISSUE_LABEL_RENAMED)다(WP-2186 리뷰 후속).
   */
  public static List<WorkflowProblem> validateResolvedLabels(
      WorkflowModel m, ProjectMembers members, SourceMap source, ProjectVocabulary vocab) {
    return validateResolvedLabels(m, members, source, vocab, null);
  }

  /** 연결한 시작 라벨 검사에 담당 지정 검사(WP-2230)를 더한다. assignment 가 null 이면 지정 검사를 건너뛴다. */
  public static List<WorkflowProblem> validateResolvedLabels(
      WorkflowModel m,
      ProjectMembers members,
      SourceMap source,
      ProjectVocabulary vocab,
      AssignmentCheck assignment) {
    return new WorkflowValidator(m, members, source, vocab, true, false, assignment).run();
  }

  /**
   * 게시본을 다시 켤 때는 지금도 같은 라벨을 가리키는지만 확인한다. 이 경로에서는 지워진 라벨의 오류 문구에, 같은 이름의 라벨이 있으면 다시 게시해 이으라는 안내를
   * 더한다(WP-2186 리뷰 후속 — 켜기는 게시본을 그대로 보므로 초안이 이미 이어졌어도 다시 게시해야 한다).
   */
  public static List<WorkflowProblem> validatePublishedLabelIds(
      WorkflowModel m, SourceMap source, ProjectVocabulary vocab) {
    WorkflowValidator validator = new WorkflowValidator(m, null, source, vocab, true, true, null);
    for (int i = 0; i < m.start().size(); i++) {
      WorkflowModel.Condition condition = m.start().get(i);
      if (condition.issueLabel() != null) {
        validator.checkStartLabel(condition, i);
      }
    }
    validator.checkPublishedTriggerLabels();
    return List.copyOf(validator.out);
  }

  /**
   * 게시본 트리거가 이은 라벨 ID 의 라벨이 지워졌으면 켜기를 막는 오류(START_TRIGGER_LABEL_UNKNOWN)를 낸다(WP-2225). 라벨 ID 가 없는 옛
   * 게시본 트리거는 이름으로 맞추므로 이 검사를 하지 않는다.
   */
  private void checkPublishedTriggerLabels() {
    List<WorkflowModel.Trigger> triggers = model.triggers();
    if (triggers == null) {
      return;
    }
    for (int i = 0; i < triggers.size(); i++) {
      WorkflowModel.Trigger t = triggers.get(i);
      if (t.usesLabelFilter() && t.labelId() != null && !vocab.hasLabelId(t.labelId())) {
        String label = t.label();
        // 같은 이름의 라벨이 하나 있으면 다시 게시할 때 그 라벨로 이어진다.
        boolean sameName = vocab.labelId(label) != null;
        error(
            "START_TRIGGER_LABEL_UNKNOWN",
            () ->
                "프로젝트에서 처음 지정한 "
                    + q(label.strip())
                    + " 트리거 라벨을 찾을 수 없습니다. "
                    + (sameName ? "같은 이름의 라벨이 있으니 다시 게시해 이어 주세요." : "라벨을 고르고 다시 게시해 주세요."),
            path("triggers", Integer.toString(i), "label"),
            null);
      }
    }
  }

  // ───────────────────────── 진행 ─────────────────────────

  /** 검사를 차례로 돌린다. 쓰인 역할·선을 먼저 모아야 뒤 검사가 쓸 수 있고, 응답은 편집기에서 읽는 순서(줄·열)로 낸다. */
  private List<WorkflowProblem> run() {
    for (int i = 0; i < keys.size(); i++) {
      index.put(keys.get(i), i);
      kinds[i] = kindOf(nodes.get(i).type());
      if (nodes.get(i).roleKey() != null) {
        nodeRoles.add(nodes.get(i).roleKey());
      }
    }
    collectEdges();
    for (int i = 0; i < keys.size(); i++) {
      checkNode(i);
    }
    checkEdges();
    checkTriggers();
    if (model.unresponsiveDefaults() != null) {
      checkUnresponsiveDurations(
          model.unresponsiveDefaults(), path("defaults", "unresponsive"), null);
    }
    checkRoles();
    checkStructure();
    out.sort(
        Comparator.comparingInt(WorkflowProblem::line)
            .thenComparingInt(WorkflowProblem::column)
            .thenComparing(WorkflowProblem::code));
    return out;
  }

  /** type 글을 종류로 분류한다(null·모르는 글은 UNKNOWN). */
  private static Kind kindOf(String type) {
    if (type == null) {
      return Kind.UNKNOWN;
    }
    return switch (type) {
      case "start" -> Kind.START;
      case "end" -> Kind.END;
      case "decision" -> Kind.DECISION;
      case "agent_task" -> Kind.AGENT;
      case "human_task" -> Kind.HUMAN;
      default -> RESERVED_TYPES.contains(type) ? Kind.RESERVED : Kind.UNKNOWN;
    };
  }

  /** 스키마 x-nodeTypes 를 종류 → 허용 필드 집합으로 읽는다. */
  private static Map<String, Set<String>> loadAllowed() {
    Map<String, Set<String>> map = new HashMap<>();
    JsonNode types = WorkflowSchema.nodeTypes();
    for (var e : types.properties()) {
      Set<String> fields = new HashSet<>();
      e.getValue().forEach(f -> fields.add(f.asString()));
      map.put(e.getKey(), fields);
    }
    return map;
  }

  // ───────────────────────── 문제 담기 ─────────────────────────

  /** 경로의 원문 위치 — 위치표에 없으면 가까운 부모라 문제마다 줄이 있다. */
  private SourceMap.Pos at(List<String> path) {
    return src.at(path);
  }

  /** 위치 경로를 만든다 — 키에 점이 들 수 있어 글로 잇지 않고 조각 목록으로 다룬다. */
  private static List<String> path(String... segments) {
    return List.of(segments);
  }

  /** 글을 80자까지만 되비춘다(없으면 「(없음)」). */
  private static String q(String text) {
    return text == null ? "(없음)" : "'" + ParseSession.clip(text) + "'";
  }

  /** 게시를 막는 문제를 담는다. */
  private void error(String code, Supplier<String> message, List<String> path, String nodeKey) {
    add(WorkflowProblem.ERROR, code, message, path, nodeKey);
  }

  /** 게시는 되지만 알려 줄 문제를 담는다. */
  private void warning(String code, Supplier<String> message, List<String> path, String nodeKey) {
    add(WorkflowProblem.WARNING, code, message, path, nodeKey);
  }

  /** 심각도별 상한(100건)에서 멈춘다 — 경고가 많아도 ERROR 는 빠지지 않는다. 문구는 담을 때만 만든다. */
  private void add(
      String severity, String code, Supplier<String> message, List<String> path, String nodeKey) {
    boolean isError = WorkflowProblem.ERROR.equals(severity);
    if ((isError ? errorCount : warningCount) >= ParseSession.MAX_PROBLEMS) {
      return;
    }
    SourceMap.Pos pos = at(path);
    out.add(
        new WorkflowProblem(
            severity,
            code,
            ParseSession.limitMessage(message.get()),
            pos.line(),
            pos.column(),
            ParseSession.limitNodeKey(nodeKey)));
    if (isError) {
      errorCount++;
    } else {
      warningCount++;
    }
  }

  // ───────────────────────── 선 모으기 ─────────────────────────

  /** 모든 적힌 선(start 목록·결과·조건·default·onError)을 모은다. 노드별 「적힌 나가는 길」 수도 센다(onError 제외). */
  private void collectEdges() {
    List<WorkflowModel.Condition> start = model.start();
    for (int i = 0; i < start.size(); i++) {
      addEdge(
          -1,
          start.get(i).to(),
          EdgeKind.START_LIST,
          path("start", Integer.toString(i), "to"),
          null);
    }
    for (int i = 0; i < keys.size(); i++) {
      String k = keys.get(i);
      WorkflowModel.Node n = nodes.get(i);
      for (Map.Entry<String, WorkflowModel.Outcome> o : n.outcomes().entrySet()) {
        addEdge(
            i,
            o.getValue().to(),
            EdgeKind.OUTCOME,
            path("nodes", k, "outcomes", o.getKey(), "to"),
            k);
      }
      for (int c = 0; c < n.conditions().size(); c++) {
        addEdge(
            i,
            n.conditions().get(c).to(),
            EdgeKind.CONDITION,
            path("nodes", k, "conditions", Integer.toString(c), "to"),
            k);
      }
      if (n.defaultTo() != null) {
        addEdge(i, n.defaultTo(), EdgeKind.DEFAULT, path("nodes", k, "default"), k);
      }
      if (n.onError() != null) {
        addEdge(i, n.onError().to(), EdgeKind.ON_ERROR, path("nodes", k, "onError", "to"), k);
      }
    }
  }

  /** 선 하나를 담는다. onError 는 사람 조치라 막다름 판정의 「적힌 나가는 길」에 세지 않는다. */
  private void addEdge(int from, String to, EdgeKind kind, List<String> path, String nodeKey) {
    Integer idx = to == null ? null : index.get(to);
    edges.add(new Edge(from, to, idx == null ? -1 : idx, kind, path, nodeKey));
    if (from >= 0 && kind != EdgeKind.ON_ERROR) {
      written[from]++;
    }
  }

  // ───────────────────────── 노드 하나 ─────────────────────────

  /** 노드 하나의 종류·필드·필수·참조(shared·역할·returnTo)·능력·ask 규칙. */
  private void checkNode(int i) {
    String k = keys.get(i);
    WorkflowModel.Node n = nodes.get(i);
    Kind kind = kinds[i];

    if (kind == Kind.RESERVED) {
      error(
          "NODE_TYPE_RESERVED",
          () ->
              "노드 종류 "
                  + q(n.type())
                  + " 은(는) 아직 지원하지 않음 — 지금은 쓸 수 없습니다. "
                  + TYPE_CHOICES
                  + " 중에서 골라 주세요.",
          path("nodes", k, "type"),
          k);
    } else if (kind == Kind.UNKNOWN) {
      error(
          "NODE_TYPE_UNKNOWN",
          () ->
              n.type() == null
                  ? "노드 종류(type)가 없습니다. " + TYPE_CHOICES + " 중에서 골라 주세요."
                  : "노드 종류 " + q(n.type()) + " 을(를) 알 수 없습니다. " + TYPE_CHOICES + " 중에서 골라 주세요.",
          path("nodes", k, "type"),
          k);
    } else {
      checkFieldsAllowed(k, n);
      checkRequired(i, k, n);
      checkUnresponsiveAndIrreversible(k, n);
      checkRebalance(k, n);
    }

    for (int u = 0; u < n.use().size(); u++) {
      String name = n.use().get(u);
      if (name == null || !model.shared().containsKey(name)) {
        error(
            "REF_SHARED_UNKNOWN",
            () -> "use 에 적은 공용 지시 " + q(name) + " 이(가) shared 에 없습니다.",
            path("nodes", k, "use", Integer.toString(u)),
            k);
      }
    }

    if (n.roleKey() != null) {
      refRole(n.roleKey(), path("nodes", k, "role"), k);
    }
    if (kind == Kind.HUMAN) {
      checkOutcomeNames(k, n);
    }
    checkOutcomeReviews(k, kind, n);
    for (Map.Entry<String, WorkflowModel.Outcome> o : n.outcomes().entrySet()) {
      checkAssign(
          o.getValue().assignTo(),
          o.getValue().to(),
          path("nodes", k, "outcomes", o.getKey(), "assignTo"),
          k);
    }
    if (n.onError() != null) {
      checkAssign(
          n.onError().assignTo(), n.onError().to(), path("nodes", k, "onError", "assignTo"), k);
    }
    for (int c = 0; c < n.conditions().size(); c++) {
      WorkflowModel.Condition condition = n.conditions().get(c);
      String at = Integer.toString(c);
      if (condition.assigneeRole() != null) {
        refRole(
            condition.assigneeRole(),
            path("nodes", k, "conditions", at, "when", "assigneeRole"),
            k);
      } else if (condition.issueType() != null) {
        error(
            "CONDITION_ISSUE_TYPE_START_ONLY",
            () -> "유형 조건은 시작 단계에서만 쓸 수 있습니다.",
            path("nodes", k, "conditions", at, "when", "issueType"),
            k);
      } else if (condition.issueLabel() != null) {
        error(
            "CONDITION_ISSUE_LABEL_START_ONLY",
            () -> "라벨 조건은 시작 단계에서만 쓸 수 있습니다.",
            path("nodes", k, "conditions", at, "when", "issueLabel"),
            k);
      } else if (kind == Kind.DECISION) {
        checkContext(k, at, condition);
      }
    }

    checkOutputs(k, n);
    if (n.returnTo() != null) {
      checkReturnTo(i, k, n);
    }
    if (kind == Kind.AGENT) {
      checkRequires(k, n);
      checkAskPath(k, n);
    }
  }

  /**
   * 결과의 review(검토 대기 보고 라벨, WP-2364)를 검사한다. 에이전트 노드 결과에만 쓸 수 있고(사람이 누르는 결과에는 의미가 없다) 1~40자(코드 포인트
   * 기준 — 스키마 maxLength 와 같다)여야 한다. 왜: 스키마는 yaml 문서만 거르므로 모델을 직접 받는 경로(저장본·API)에서도 같은 계약을 지키려고 여기서도
   * 본다.
   */
  private void checkOutcomeReviews(String k, Kind kind, WorkflowModel.Node n) {
    for (Map.Entry<String, WorkflowModel.Outcome> o : n.outcomes().entrySet()) {
      String review = o.getValue().review();
      if (review == null) {
        continue;
      }
      List<String> at = path("nodes", k, "outcomes", o.getKey(), "review");
      if (kind != Kind.AGENT) {
        error(
            "OUTCOME_REVIEW_NOT_ALLOWED",
            () -> "review 는 AI 작업(agent_task) 노드의 결과에만 쓸 수 있습니다.",
            at,
            k);
      } else if (review.isBlank() || review.codePointCount(0, review.length()) > 40) {
        error("OUTCOME_REVIEW_LENGTH", () -> "review 는 1자 이상 40자 이하여야 합니다.", at, k);
      }
    }
  }

  /**
   * 사람 노드의 결과에 표시 이름(name)이 없거나 공백뿐이면 OUTCOME_NAME_MISSING(WARNING) — 화면 버튼이 key 로 대신 보이기 때문이다. 게시를
   * 막지는 않는다. 예약 결과(ask·answered)는 화면이 자체 문구를 쓰므로 거르고, 에이전트 노드 결과는 사람이 누르지 않아 검사하지 않는다.
   */
  private void checkOutcomeNames(String k, WorkflowModel.Node n) {
    for (Map.Entry<String, WorkflowModel.Outcome> o : n.outcomes().entrySet()) {
      String key = o.getKey();
      if (WorkflowDisplayNames.reservedOutcomeName(key) != null) {
        continue;
      }
      String name = o.getValue().name();
      if (name == null || name.isBlank()) {
        warning(
            "OUTCOME_NAME_MISSING",
            () -> "사람이 고르는 결과 " + q(key) + " 에 이름(name)이 없어 단추에 키가 그대로 보입니다 — 사람이 읽을 이름을 적어 주세요.",
            path("nodes", k, "outcomes", key),
            k);
      }
    }
  }

  /** 종류에 없는 필드는 NODE_FIELD_NOT_ALLOWED. 모델에 값이 있거나 원문에 적혀 있으면(ask 는 모델에 없다) 적힌 것으로 본다. */
  private void checkFieldsAllowed(String k, WorkflowModel.Node n) {
    Set<String> allowed = ALLOWED.getOrDefault(n.type(), Set.of());
    for (String field : NODE_FIELDS) {
      // unresponsive·irreversible·rebalance 는 전용
      // 코드(UNRESPONSIVE_NOT_AGENT_TASK·IRREVERSIBLE_NOT_TASK·
      // REBALANCE_NOT_AGENT_TASK)로 알린다.
      if (field.equals("unresponsive")
          || field.equals("irreversible")
          || field.equals("rebalance")) {
        continue;
      }
      if (allowed.contains(field) || !(hasValue(n, field) || src.has(path("nodes", k, field)))) {
        continue;
      }
      error(
          "NODE_FIELD_NOT_ALLOWED",
          () ->
              WorkflowDisplayNames.nodeType(n.type())
                  + " 노드에는 '"
                  + field
                  + "' 를 쓸 수 없습니다. 이 필드를 지워 주세요.",
          path("nodes", k, field),
          k);
    }
  }

  /** 감시 기준이 너무 짧다고 볼 하한(WP-2246). */
  private static final Duration UNRESPONSIVE_MIN = Duration.ofMinutes(5);

  /**
   * unresponsive 는 agent_task 에만(UNRESPONSIVE_NOT_AGENT_TASK), 기간은 5분 이상(UNRESPONSIVE_TOO_SHORT),
   * irreversible 은 task 노드(agent_task·human_task)에만(IRREVERSIBLE_NOT_TASK) 쓸 수 있다(WP-2246).
   *
   * <p>왜: 사람 작업·분기 노드에는 감시할 AI 가 없고, 너무 짧은 기준은 정상 작업을 반응 없음으로 멈춘다.
   */
  private void checkUnresponsiveAndIrreversible(String k, WorkflowModel.Node n) {
    if (n.unresponsive() != null) {
      if (!"agent_task".equals(n.type())) {
        error(
            "UNRESPONSIVE_NOT_AGENT_TASK",
            () ->
                WorkflowDisplayNames.nodeType(n.type())
                    + " 노드에는 'unresponsive' 를 쓸 수 없습니다. AI 작업(agent_task) 노드에만 적을 수 있습니다.",
            path("nodes", k, "unresponsive"),
            k);
      } else {
        checkUnresponsiveDurations(n.unresponsive(), path("nodes", k, "unresponsive"), k);
      }
    }
    if (n.irreversible() && !"agent_task".equals(n.type()) && !"human_task".equals(n.type())) {
      error(
          "IRREVERSIBLE_NOT_TASK",
          () ->
              WorkflowDisplayNames.nodeType(n.type())
                  + " 노드에는 'irreversible' 을 쓸 수 없습니다. AI 작업·사람 차례 노드에만 적을 수 있습니다.",
          path("nodes", k, "irreversible"),
          k);
    }
  }

  /**
   * rebalance 는 agent_task 에만(REBALANCE_NOT_AGENT_TASK), after 는 5분
   * 이상(REBALANCE_TOO_SHORT)이다(WP-2778).
   *
   * <p>왜: 사람 작업·분기 노드에는 옮길 AI 담당이 없고, 너무 짧은 기준은 정상 시작 전에 담당을 바꿔 버린다(unresponsive 와 같은 하한).
   */
  private void checkRebalance(String k, WorkflowModel.Node n) {
    if (n.rebalance() == null) {
      return;
    }
    if (!"agent_task".equals(n.type())) {
      error(
          "REBALANCE_NOT_AGENT_TASK",
          () ->
              WorkflowDisplayNames.nodeType(n.type())
                  + " 노드에는 'rebalance' 를 쓸 수 없습니다. AI 작업(agent_task) 노드에만 적을 수 있습니다.",
          path("nodes", k, "rebalance"),
          k);
    } else if (n.rebalance().after() != null
        && n.rebalance().after().compareTo(UNRESPONSIVE_MIN) < 0) {
      error(
          "REBALANCE_TOO_SHORT",
          () -> "rebalance.after 은(는) 5분 이상이어야 합니다.",
          path("nodes", k, "rebalance", "after"),
          k);
    }
    // 돌아온 방문 기다림(WP-3028)도 같은 하한이다.
    if ("agent_task".equals(n.type())
        && n.rebalance().returnAfter() != null
        && n.rebalance().returnAfter().compareTo(UNRESPONSIVE_MIN) < 0) {
      error(
          "REBALANCE_TOO_SHORT",
          () -> "rebalance.returnAfter 은(는) 5분 이상이어야 합니다.",
          path("nodes", k, "rebalance", "returnAfter"),
          k);
    }
  }

  /** 기간 칸마다 5분 미만이면 UNRESPONSIVE_TOO_SHORT(적지 않은 칸은 건너뜀). */
  private void checkUnresponsiveDurations(
      WorkflowModel.Unresponsive u, List<String> base, String nodeKey) {
    Map<String, Duration> values = new LinkedHashMap<>();
    values.put("pickup", u.pickup());
    values.put("pickupBusy", u.pickupBusy());
    values.put("silence", u.silence());
    values.forEach(
        (name, d) -> {
          if (d != null && d.compareTo(UNRESPONSIVE_MIN) < 0) {
            List<String> p = new ArrayList<>(base);
            p.add(name);
            error(
                "UNRESPONSIVE_TOO_SHORT",
                () -> "unresponsive." + name + " 은(는) 5분 이상이어야 합니다.",
                p,
                nodeKey);
          }
        });
  }

  /** 모델에 이 필드 값이 들어 있는지. */
  private static boolean hasValue(WorkflowModel.Node n, String field) {
    return switch (field) {
      case "name" -> n.name() != null;
      case "role" -> n.roleKey() != null;
      case "instructions" -> n.instructions() != null;
      case "use" -> !n.use().isEmpty();
      case "requires" -> !n.requires().isEmpty();
      case "outputs" -> !n.outputs().isEmpty();
      case "outcomes" -> !n.outcomes().isEmpty();
      case "conditions" -> !n.conditions().isEmpty();
      case "default" -> n.defaultTo() != null;
      case "maxVisits" -> n.maxVisits() != null;
      case "timeout" -> n.timeout() != null;
      case "onError" -> n.onError() != null;
      case "returnTo" -> n.returnTo() != null;
      case "assign" -> n.assignDirect();
      case "unresponsive" -> n.unresponsive() != null;
      case "irreversible" -> n.irreversible();
      case "rebalance" -> n.rebalance() != null;
      default -> false;
    };
  }

  /**
   * 종류별 필수: task 는 outcome, decision 은 default. task 의 role 은 필수가 아니다(WP-2230 — role·assign 이 없으면
   * 활성 구성원 전체가 후보). 다만 assign: direct(한 명 직접 지정)와 role 을 함께 쓰면 누가 후보인지 두 가지로 읽히므로 ERROR 다.
   */
  private void checkRequired(int i, String k, WorkflowModel.Node n) {
    Kind kind = kinds[i];
    if (kind.task()) {
      if (n.assignDirect() && n.roleKey() != null) {
        error(
            "ASSIGN_DIRECT_WITH_ROLE",
            () -> "assign: direct(직접 지정)와 role 은 함께 쓸 수 없습니다. 둘 중 하나만 남겨 주세요.",
            path("nodes", k, "assign"),
            k);
      }
      if (n.outcomes().isEmpty()) {
        noExitReported[i] = true;
        error(
            "TASK_OUTCOME_MISSING",
            () -> "결과(outcomes)가 하나도 없습니다. 다음으로 갈 길을 적어 주세요.",
            path("nodes", k, "outcomes"),
            k);
      }
    } else if (kind == Kind.DECISION && n.defaultTo() == null) {
      noExitReported[i] = true;
      error(
          "DECISION_DEFAULT_MISSING",
          () -> "맞는 조건이 없을 때 갈 곳(default)이 없습니다.",
          path("nodes", k, "default"),
          k);
    }
  }

  /** 역할 키가 roles 에 있는지(없으면 REF_ROLE_UNKNOWN). 쓰인 역할로 기록한다. ask 줄임이 같은 자리를 여러 번 가리키면 하나만 낸다. */
  private void refRole(String role, List<String> path, String nodeKey) {
    usedRoles.add(role);
    if (model.roles().containsKey(role)) {
      return;
    }
    SourceMap.Pos pos = at(path);
    // 위치를 알면 같은 줄·열·역할을 하나로, 모르면(전부 1행 1열) 노드까지 같아야 같은 문제로 본다.
    String dedupe =
        pos.line() + ":" + pos.column() + ":" + role + (src.has(path) ? "" : ":" + nodeKey);
    if (seenRoleRefs.add(dedupe)) {
      error("REF_ROLE_UNKNOWN", () -> "역할 " + q(role) + " 이(가) roles 에 없습니다.", path, nodeKey);
    }
  }

  /**
   * assignTo 의 역할 참조와, 도착 task 역할과 구성원이 겹치는지. keep 은 실행 검증 몫이고, 생략은 늘 도착 역할에서 정해지므로(지금 담당 → 이전 담당 →
   * 역할 구성원, WP-2183) 겹침 검사 대상이 아니다.
   */
  private void checkAssign(String assignTo, String to, List<String> path, String nodeKey) {
    if (assignTo == null || "keep".equals(assignTo)) {
      return;
    }
    refRole(assignTo, path, nodeKey);
    noteEmptyMove(assignTo, to, nodeKey);
    checkOverlap(assignTo, to, path, nodeKey);
  }

  /**
   * 지정이 한 건도 없는 역할로 담당을 바꾸거나 시작하는 이동을 적어 둔다(도착 종류와 무관) — 맞거나 맡을 사람이 없어 그 흐름은 시작·이동할 수 없다. 왜 task
   * 도착도 적나: 도착이 지정 없음 task(활성 전체)면 겹침 검사가 건너뛰어 아무 문제도 나지 않는데, 실행은 그 이동을 늘 거절하거나 decision 을 지나면 활성
   * 전체로 넘어간다(빈 역할이 전체로 열림). 역할 도착이어도 겹침 ERROR 대신 지정 없음 하나로 말한다.
   */
  private void noteEmptyMove(String role, String to, String nodeKey) {
    Integer idx = to == null ? null : index.get(to);
    WorkflowModel.Role def = model.roles().get(role);
    if (assignment == null || idx == null || def == null || kinds[idx].untyped()) {
      return;
    }
    if (assignedRows(role).isEmpty() && !emptyMoveRoles.containsKey(role)) {
      emptyMoveRoles.put(role, nodeKey);
    }
  }

  /**
   * 담당으로 바꿀 역할과 도착 task 노드의 후보(역할 또는 직접 지정)가 한 명도 겹치지 않으면 ASSIGNEE_OUTSIDE_TARGET_ROLE. 후보는 실행과 같은
   * 지정표 ∩ 활성 구성원으로 본다(WP-2230). 지정표가 없는 검증, 지정 없음 노드(활성 전체 — 늘 겹친다), 후보가 빈 도착(지정 없음·활성 없음 경고가 말한다)은
   * 건너뛴다.
   */
  private void checkOverlap(String assignRole, String to, List<String> path, String nodeKey) {
    Integer idx = to == null ? null : index.get(to);
    if (runMembers == null || idx == null || !kinds[idx].task()) {
      return;
    }
    WorkflowModel.Node target = nodes.get(idx);
    String targetRole = target.roleKey();
    if ((targetRole == null && !target.assignDirect())
        || !model.roles().containsKey(assignRole)
        || (targetRole != null && !model.roles().containsKey(targetRole))
        || runMembers.nodeIds(target).isEmpty()
        // 보내는 역할에 지금 사람이 없으면(지정 없음·활성 없음) 그 경고들이 말한다 — 나간 사람 때문에 오해를 부르는 겹침 ERROR 로 게시를 막지 않는다.
        || runMembers.ids(assignRole).isEmpty()
        || !disjoint(assignRole, target)) {
      return;
    }
    error(
        "ASSIGNEE_OUTSIDE_TARGET_ROLE",
        () ->
            "역할 "
                + roleLabel(assignRole)
                + "의 구성원 중 도착 노드 "
                + nodeLabel(target)
                + (targetRole == null
                    ? "의 직접 지정 담당(assign: direct)"
                    : "의 담당 역할 " + roleLabel(targetRole))
                + "에 속한 사람이 없어 이 이동은 항상 거절됩니다.",
        path,
        nodeKey);
  }

  /**
   * 역할 구성원과 도착 노드 후보가 하나도 겹치지 않는지(한쪽이 비면 겹치지 않는 것이다 — 지정 없음이 말하는 때는 호출하는 쪽이 먼저 건너뛴다). 역할·노드 쌍마다 한
   * 번만 계산한다.
   */
  private boolean disjoint(String role, WorkflowModel.Node target) {
    return overlapMemo.computeIfAbsent(
        role + "\u0000" + target.key(),
        key -> {
          Set<Long> ids = runMembers.idSet(role);
          ids.retainAll(runMembers.nodeIds(target));
          return ids.isEmpty();
        });
  }

  /** 역할 키에 지정된 사용자 id(활성 여부와 무관한 지정표 행, 없으면 빈 집합). */
  private Set<Long> assignedRows(String role) {
    return assignment.assignments().roles().getOrDefault(role, Set.of());
  }

  /**
   * decision 조건의 context({@code <노드>.<출력>})가 있는 출력을 가리키는지, 비교 종류·값이 그 출력과 맞을 수 있는지({@link
   * #checkCompare}). 없는 출력은 실행 때 조용히 default 로 빠져 사람 확인을 건너뛸 수 있으므로 ERROR 다. 노드 키에는 점이 없고 출력 이름에는
   * 있을 수 있어 첫 점에서 나눈다. 조건마다 맵 조회 두 번이라 비용은 조건 수에 비례한다.
   */
  private void checkContext(String k, String at, WorkflowModel.Condition condition) {
    List<String> where = path("nodes", k, "conditions", at, "when", "context");
    String ref = condition.contextKey();
    int dot = ref == null ? -1 : ref.indexOf('.');
    if (dot <= 0 || dot == ref.length() - 1) {
      error(
          "REF_CONTEXT_UNKNOWN",
          () -> "조건에서 읽을 값 " + q(ref) + " 을(를) 읽을 수 없습니다. <노드>.<출력> 꼴로 적어 주세요(YAML 키: context).",
          where,
          k);
      return;
    }
    String from = ref.substring(0, dot);
    Integer idx = index.get(from);
    if (idx == null) {
      error(
          "REF_CONTEXT_UNKNOWN", () -> "조건에서 읽을 값에 적은 노드 " + q(from) + " 이(가) 흐름에 없습니다.", where, k);
      return;
    }
    String output = ref.substring(dot + 1);
    WorkflowModel.OutputSpec spec = nodes.get(idx).outputs().get(output);
    if (spec == null) {
      error(
          "REF_CONTEXT_UNKNOWN",
          () -> "조건에서 읽을 값에 적은 출력 " + q(output) + " 이(가) 노드 " + q(from) + " 의 출력 목록에 없습니다.",
          where,
          k);
    } else {
      checkCompare(k, at, nodes.get(idx), output, spec, condition);
    }
  }

  /**
   * 찾은 출력과 조건의 비교 종류·값이 맞는지(WP-2181). 유형에 없는 비교는 오류다 — 실행에서 늘 맞지 않아 조용히 「그 밖이면」으로 빠지기 때문이다. 단 URL 의
   * 같으면은 화면에 없는 비교일 뿐 옛 YAML 에 있을 수 있어 경고로 둔다. 비교가 맞으면 값을 본다: 수 비교는 수, 비어 있으면은 true/false, 들어 있으면은
   * 글이어야 하고(오류), 같으면은 옛 형 경고와 선택 항목 밖 값 경고를 낸다. 문구는 영어 키 대신 노드·출력 표시 이름과 화면 비교 이름으로 쓴다.
   */
  private void checkCompare(
      String k,
      String at,
      WorkflowModel.Node from,
      String output,
      WorkflowModel.OutputSpec spec,
      WorkflowModel.Condition condition) {
    // 검사기는 op 없는 context 조건을 옛 꼴(같으면)로 본다 — 실행(WorkflowRouting.compare)은 모르는 op 를 읽은 null 을 「맞지
    // 않음」으로 본다.
    WorkflowModel.CompareOp op =
        condition.op() == null ? WorkflowModel.CompareOp.EQUALS : condition.op();
    OpRule rule = spec.type() == null ? null : OP_RULES.get(spec.type());
    if (rule == null) {
      return;
    }
    List<String> where = path("nodes", k, "conditions", at, "when", op.yamlKey());
    String subject = outputLabel(from, output, spec);
    Object value = condition.equalsValue();
    if (!rule.ops().contains(op)) {
      String opName = opName(op);
      String head =
          subject + KoreanParticles.topic(outputName(output, spec)) + " " + typeName(spec.type());
      if ("url".equals(spec.type()) && op == WorkflowModel.CompareOp.EQUALS) {
        warning(
            "CONTEXT_OP_MISMATCH",
            () ->
                head
                    + " 「"
                    + opName
                    + "」"
                    + KoreanParticles.direction(opName)
                    + " 견주는 것은 화면에서 고를 수 없는 비교입니다. "
                    + rule.choices()
                    + " 중에서 고르세요.",
            where,
            k);
      } else {
        error(
            "CONTEXT_OP_MISMATCH",
            () ->
                head
                    + " 「"
                    + opName
                    + "」"
                    + KoreanParticles.direction(opName)
                    + " 견줄 수 없습니다. "
                    + rule.choices()
                    + " 중에서 고르세요.",
            where,
            k);
      }
      return;
    }
    String blankHint = blankValueHint(op, spec.type());
    if (blankHint != null && value instanceof String s && s.isBlank()) {
      // 새 조건을 막 만들었거나 비교만 바꾼 중간 상태(값 '')가 게시에서 막히지 않게 오류가 아닌 경고로 둔다(Ruling 5·WP-2181 리뷰).
      // 수로 읽히지 않는 비지 않은 글·들어 있으면의 빈 글은 아래에서 그대로 오류다.
      String opName = opName(op);
      warning(
          "CONTEXT_VALUE_INVALID",
          () -> "「" + opName + "」에 적은 값이 비어 있어 " + subject + " 조건은 맞을 수 없습니다." + blankHint,
          where,
          k);
      return;
    }
    boolean valueOk =
        switch (op) {
          case GTE, LTE, GT, LT -> value instanceof Number;
          case EMPTY -> value instanceof Boolean;
          // 빈 글(공백뿐 포함)은 실행에서 빈 값이라 늘 맞지 않는다 — 비어 있으면을 쓰라고 알린다
          case CONTAINS -> value instanceof String s && !s.isBlank();
          case EQUALS -> true;
        };
    if (!valueOk) {
      String opName = opName(op);
      String how =
          op == WorkflowModel.CompareOp.EMPTY
              ? "true 또는 false 로"
              : op == WorkflowModel.CompareOp.CONTAINS ? "비어 있지 않은 글로" : "따옴표 없는 수로";
      error(
          "CONTEXT_VALUE_INVALID",
          () ->
              subject
                  + KoreanParticles.topic(outputName(output, spec))
                  + " 「"
                  + opName
                  + "」"
                  + KoreanParticles.direction(opName)
                  + " 견줄 때 값을 "
                  + how
                  + " 적어 주세요.",
          where,
          k);
    } else if (op == WorkflowModel.CompareOp.EQUALS) {
      checkEquals(k, at, condition, spec, subject);
    }
  }

  /**
   * 빈 글 값(공백뿐 포함)을 경고로 둘 비교면 문구 끝에 붙일 안내, 아니면 null — 빈 값 경고(CONTEXT_VALUE_INVALID)를 한 곳에서 가른다. 실행에서
   * 빈 값은 늘 맞지 않지만 새 조건의 중간 상태라 경고다: 수 비교는 수를 적게, 텍스트의 같으면은 「비어 있으면」을, 선택의 같으면은 항목을 고르게 한다. 들어 있으면의
   * 빈 글은 null — 오류로 둔다(값 검사). 그 밖의 유형의 같으면도 null(형 검사로 간다).
   */
  private static String blankValueHint(WorkflowModel.CompareOp op, String type) {
    return switch (op) {
      case GTE, LTE, GT, LT -> " 견줄 수를 적어 주세요.";
      case EQUALS ->
          switch (type) {
            case "choice" -> " 선택 항목 중 하나를 고르세요.";
            case "string" -> " 값이 비었는지 보려면 「비어 있으면」을 고르세요.";
            default -> null;
          };
      case CONTAINS, EMPTY -> null;
    };
  }

  /**
   * 같으면 비교의 값(빈 글은 checkCompare 가 먼저 경고했다): 형이 출력과 맞을 수 없으면 옛 경고(CONTEXT_TYPE_MISMATCH), 선택 출력이면 선택
   * 항목 안의 값인지(CONTEXT_CHOICE_UNKNOWN).
   */
  private void checkEquals(
      String k,
      String at,
      WorkflowModel.Condition condition,
      WorkflowModel.OutputSpec spec,
      String subject) {
    if (!canEqual(spec.type(), condition.equalsValue())) {
      warning(
          "CONTEXT_TYPE_MISMATCH",
          () ->
              "「같으면」에 적은 값이 "
                  + subject
                  + " 유형("
                  + typeLabel(spec.type())
                  + ")에 맞지 않아 이 조건은 맞을 수 없습니다. "
                  + equalsHint(spec.type()),
          path("nodes", k, "conditions", at, "when", "equals"),
          k);
    } else if ("choice".equals(spec.type())
        && condition.equalsValue() instanceof String chosen
        && (spec.options() == null || !spec.options().contains(chosen))) {
      String listed = spec.options() == null ? "" : String.join(", ", spec.options());
      warning(
          "CONTEXT_CHOICE_UNKNOWN",
          () ->
              "「"
                  + ParseSession.clip(chosen)
                  + "」"
                  + KoreanParticles.topic(chosen)
                  + " "
                  + subject
                  + " 선택 항목에 없어 이 조건은 맞을 수 없습니다."
                  + (listed.isEmpty() ? "" : " 선택 항목(" + ParseSession.clip(listed) + ") 중에서 고르세요."),
          path("nodes", k, "conditions", at, "when", "equals"),
          k);
    }
  }

  /** 문구에 쓸 「노드 이름」의 「출력 이름」 — 이름이 없으면 키로 대신한다. */
  private static String outputLabel(
      WorkflowModel.Node from, String output, WorkflowModel.OutputSpec spec) {
    return "「" + nodeName(from) + "」의 「" + ParseSession.clip(outputName(output, spec)) + "」";
  }

  /** 노드 표시 이름(name 이 비었으면 key). */
  private static String nodeName(WorkflowModel.Node n) {
    return ParseSession.clip(n.name() != null && !n.name().isBlank() ? n.name() : n.key());
  }

  /** 출력 표시 이름(name 이 비었으면 key) — 조사 고르기에도 쓴다. */
  private static String outputName(String output, WorkflowModel.OutputSpec spec) {
    return WorkflowDisplayNames.output(output, spec.name());
  }

  /** 출력 유형의 화면 이름과 이음 말(「텍스트라」·「URL이라」) — 화면 유형 이름과 같다. */
  private static String typeName(String type) {
    return switch (type) {
      case "string" -> "텍스트라";
      case "url" -> "URL이라";
      case "number" -> "숫자라";
      case "boolean" -> "체크박스라";
      case "choice" -> "선택이라";
      default -> type;
    };
  }

  /** 출력 유형의 화면 이름(텍스트·숫자·체크박스·URL·선택) — 모르는 유형은 적힌 그대로. */
  private static String typeLabel(String type) {
    return switch (type) {
      case "string" -> "텍스트";
      case "url" -> "URL";
      case "number" -> "숫자";
      case "boolean" -> "체크박스";
      case "choice" -> "선택";
      default -> type;
    };
  }

  /** 비교 종류의 화면 이름(이슈 표의 말). */
  private static String opName(WorkflowModel.CompareOp op) {
    return switch (op) {
      case EQUALS -> "같으면";
      case CONTAINS -> "들어 있으면";
      case GTE -> "이상";
      case LTE -> "이하";
      case GT -> "초과";
      case LT -> "미만";
      case EMPTY -> "비어 있으면";
    };
  }

  /**
   * 노드 출력의 선택 항목 검사(WP-2181): 선택(choice)이면 항목이 1~50개이고 빈 글·중복이 없어야 하고, 선택이 아니면 항목을 적을 수 없다. 모두 오류다
   * — 선택 항목이 없으면 AI 가 낼 수 있는 값이 없고, 선택이 아닌 출력의 항목은 아무 데도 쓰이지 않아 잘못 적은 것이기 때문이다.
   */
  private void checkOutputs(String k, WorkflowModel.Node n) {
    for (Map.Entry<String, WorkflowModel.OutputSpec> e : n.outputs().entrySet()) {
      String output = e.getKey();
      WorkflowModel.OutputSpec spec = e.getValue();
      List<String> options = spec.options();
      boolean choice = "choice".equals(spec.type());
      String problem = null;
      if (!choice) {
        if (options != null) {
          problem = "선택이 아니라 선택 항목을 적을 수 없습니다. 유형을 선택으로 바꾸거나 선택 항목을 지워 주세요.";
        }
      } else if (options == null || options.isEmpty()) {
        problem = "선택이라 선택 항목이 하나 이상 있어야 합니다.";
      } else if (options.size() > MAX_CHOICE_OPTIONS) {
        problem = "선택 항목을 " + MAX_CHOICE_OPTIONS + "개까지 둘 수 있습니다.";
      } else if (options.stream().anyMatch(o -> o == null || o.isBlank())) {
        problem = "선택 항목에 빈 항목이 있습니다. 지우거나 이름을 적어 주세요.";
      } else if (new HashSet<>(options).size() != options.size()) {
        problem = "선택 항목에 같은 항목이 두 번 이상 있습니다. 하나만 남겨 주세요.";
      }
      if (problem != null) {
        String text =
            outputLabel(n, output, spec)
                + KoreanParticles.topic(outputName(output, spec))
                + " "
                + problem;
        error(
            "OUTPUT_CHOICE_OPTIONS",
            () -> text,
            path("nodes", k, "outputs", output, options == null ? "type" : "options"),
            k);
      }
    }
  }

  /** equals 값이 이 형의 출력과 같을 수 있는지. 형이나 값을 모르면 같을 수 있다고 본다(url 의 모양은 보지 않는다). */
  private static boolean canEqual(String outputType, Object value) {
    if (outputType == null || value == null) {
      return true;
    }
    return switch (outputType) {
      case "string", "url", "choice" -> value instanceof String;
      case "number" -> value instanceof Number;
      case "boolean" -> value instanceof Boolean;
      default -> true;
    };
  }

  /** 출력 형에 맞게 equals 를 적는 법(따옴표 하나로 형이 갈리므로 적는 꼴까지 말한다). */
  private static String equalsHint(String outputType) {
    return switch (outputType) {
      case "number" -> "따옴표 없는 수로 적어 주세요.";
      case "boolean" -> "따옴표 없는 true 또는 false 로 적어 주세요.";
      default -> "글로 적어 주세요(수·true·false 처럼 보이는 글은 따옴표로 감쌉니다).";
    };
  }

  /**
   * returnTo 의 노드가 있어야 하고, human_task 라면 그 노드에 이 노드로 오는 ask 결과가 있어야 한다.
   *
   * <p>문구에는 영어 키(returnTo·ask) 없이 화면 이름으로 돌아갈 노드를 부른다(WP-2192).
   */
  private void checkReturnTo(int i, String k, WorkflowModel.Node n) {
    Integer idx = index.get(n.returnTo());
    if (idx == null) {
      error(
          "REF_NODE_UNKNOWN",
          () -> "돌아갈 노드 " + q(n.returnTo()) + " 이(가) 없습니다.",
          path("nodes", k, "returnTo"),
          k);
      return;
    }
    WorkflowModel.Outcome ask = nodes.get(idx).outcomes().get("ask");
    if (kinds[i] == Kind.HUMAN && (ask == null || !k.equals(ask.to()))) {
      error(
          "RETURN_TO_WITHOUT_ASK",
          () -> "돌아갈 노드 " + nodeLabel(nodes.get(idx)) + " 에 이 노드로 오는 질문 경로가 없습니다.",
          path("nodes", k, "returnTo"),
          k);
    }
  }

  /** 역할을 문구에서 부르는 말 — {@link #label} 규칙(WP-3682). */
  private String roleLabel(String roleKey) {
    return label(roleKey, roleName(roleKey), model.roles().keySet().stream().map(this::roleName));
  }

  /** 역할 말 뒤에 은/는까지 붙인 것 — 따옴표·괄호가 아니라 보이는 이름(없으면 키)의 끝 글자로 조사를 고른다. */
  private String roleTopic(String roleKey) {
    String name = roleName(roleKey);
    return roleLabel(roleKey) + KoreanParticles.topic(name == null ? roleKey : name);
  }

  /** 문구에 보일 역할 이름 — 역할이 없거나 이름이 비었으면 null. */
  private String roleName(String roleKey) {
    WorkflowModel.Role role = model.roles().get(roleKey);
    return role == null ? null : shownName(role.name());
  }

  /** 노드를 문구에서 부르는 말 — {@link #label} 규칙. */
  private String nodeLabel(WorkflowModel.Node node) {
    return label(
        node.key(), shownName(node.name()), nodes.stream().map(other -> shownName(other.name())));
  }

  /** 문구에 보일 이름(앞뒤 공백을 빼고 80자까지) — 비었으면 null. */
  private static String shownName(String name) {
    return name == null || name.isBlank() ? null : ParseSession.clip(name.strip());
  }

  /**
   * 역할·노드를 문구에서 부르는 말: 이름이 있으면 「이름」, 없으면 키를 따옴표로 감싼다. 보이는 이름이 같은 것이 둘 이상이면 어느 것인지 알 수 있게 키를 괄호로
   * 덧붙인다 — 화면에서 새로 더한 역할·노드는 기본 이름이 같아 흔하다(WP-3682).
   */
  private static String label(String key, String name, Stream<String> sameKindNames) {
    if (name == null) {
      return q(key);
    }
    String quoted = "「" + name + "」";
    return sameKindNames.filter(name::equals).count() > 1
        ? quoted + "(" + ParseSession.clip(key) + ")"
        : quoted;
  }

  /**
   * requires: local-repo 는 담당 역할에 내부 AI 가 있으면 경고(문구에는 영어 키 없이 AI 이름을 보인다), 다른 값은 모르는 능력 경고. 모르는 능력
   * 문구는 능력을 화면 이름 「저장소 사용」으로 말하고, YAML 에서 고칠 사람을 위해 적을 값(local-repo)을 한 번 함께 보인다.
   */
  private void checkRequires(String k, WorkflowModel.Node n) {
    for (int r = 0; r < n.requires().size(); r++) {
      String cap = n.requires().get(r);
      List<String> p = path("nodes", k, "requires", Integer.toString(r));
      if (cap == null) {
        continue;
      }
      if (!CAP_LOCAL_REPO.equals(cap)) {
        warning(
            "CAPABILITY_UNKNOWN",
            () ->
                "알 수 없는 능력 "
                    + q(cap)
                    + " 입니다. 지금 쓸 수 있는 능력은 「저장소 사용」("
                    + CAP_LOCAL_REPO
                    + ") 하나입니다. 오타가 아닌지 확인해 주세요.",
            p,
            k);
      } else {
        // 역할·직접 지정이 없는 노드(후보 = 활성 구성원 전체)도 검사한다 — internalAiNames 가 노드 후보를 해석한다.
        List<String> names = internalAiNames(n);
        if (!names.isEmpty()) {
          // 조사는 마지막 이름의 받침으로 고른다(「AI 개발자는」·「기획봇은」, 한글로 안 끝나면 「은(는)」)
          String joined = String.join(", ", names);
          warning(
              "CAPABILITY_MISSING",
              () -> joined + KoreanParticles.topic(joined) + " 저장소를 쓸 수 없습니다",
              p,
              k);
        }
      }
    }
  }

  /**
   * 노드 후보(역할 또는 직접 지정 — 지정표 ∩ 활성 구성원) 중 내부(INTERNAL) 런타임 AI 의 표시 이름 목록(역할·노드마다 한 번만 계산, 없으면 빈 목록).
   * 지정표가 없는 검증은 누가 맡는지 모르므로 빈 목록이다(WP-2230).
   */
  private List<String> internalAiNames(WorkflowModel.Node n) {
    if (runMembers == null) {
      return List.of();
    }
    String memoKey = n.roleKey() != null ? "role:" + n.roleKey() : "node:" + n.key();
    return internalAiMemo.computeIfAbsent(
        memoKey,
        key -> {
          List<String> names = new ArrayList<>();
          for (ActiveMember a : runMembers.nodeMembers(n)) {
            ProjectMembers.Member m = members.find(a.username()).orElse(null);
            if (m != null
                && "AGENT".equalsIgnoreCase(m.kind())
                && "INTERNAL".equalsIgnoreCase(m.agentRuntime())) {
              names.add(m.displayName());
            }
          }
          return names;
        });
  }

  /** agent_task 가 사람 질문 노드로 가는 ask 결과를 갖는지(없으면 막혔을 때 물을 길이 없다는 경고). */
  private void checkAskPath(String k, WorkflowModel.Node n) {
    WorkflowModel.Outcome ask = n.outcomes().get("ask");
    Integer idx = ask == null || ask.to() == null ? null : index.get(ask.to());
    if (idx == null || kinds[idx] != Kind.HUMAN) {
      warning(
          "ASK_PATH_MISSING",
          () ->
              "사람에게 물어볼 길이 없습니다. 사람 노드로 가는 질문 경로를 더하면 막혔을 때 질문할 수 있습니다(YAML: human_task 로 가는 ask 결과, 또는 ask 줄임).",
          path("nodes", k),
          k);
    }
  }

  // ───────────────────────── 선 참조 ─────────────────────────

  /** 모든 선의 도착 노드가 있는지, start 로 들어오는지. start 목록 조건이 시작 때 알 수 있는 것인지도 본다. */
  private void checkEdges() {
    for (Edge e : edges) {
      if (e.toIdx() < 0) {
        error(
            "REF_NODE_UNKNOWN",
            () ->
                e.to() == null ? "이동할 노드(to)가 비어 있습니다." : "이동할 노드 " + q(e.to()) + " 이(가) 흐름에 없습니다.",
            e.path(),
            e.nodeKey());
      } else if (kinds[e.toIdx()] == Kind.START) {
        error(
            "START_INCOMING",
            () -> "시작 노드로 들어오는 연결은 쓸 수 없습니다. 시작은 흐름의 처음에만 있습니다.",
            e.path(),
            e.nodeKey());
      }
    }
    List<WorkflowModel.Condition> start = model.start();
    for (int i = 0; i < start.size(); i++) {
      WorkflowModel.Condition condition = start.get(i);
      String role = condition.assigneeRole();
      if (role != null) {
        List<String> p = path("start", Integer.toString(i), "when", "assigneeRole");
        refRole(role, p, null);
        noteEmptyMove(role, condition.to(), null);
        checkOverlap(role, condition.to(), p, null);
      } else if (condition.issueType() != null) {
        // 유형 조건(WP-2182)은 시작 때 알 수 있는 값이라 문맥 오류 대상이 아니다. 어휘를 알면 유형 이름이 프로젝트에 있는지만 경고로 본다
        // — 오타면 그 줄은 영영 맞지 않지만, 유형을 나중에 만들 수도 있어 게시는 막지 않는다.
        String type = condition.issueType();
        if (vocab.known() && !vocab.hasType(type)) {
          warning(
              "START_ISSUE_TYPE_UNKNOWN",
              () -> unknownName(type, "유형"),
              path("start", Integer.toString(i), "when", "issueType"),
              null);
        }
      } else if (condition.issueLabel() != null) {
        checkStartLabel(condition, i);
      } else {
        // 실행을 시작할 때는 문맥이 비어 있다 — 같은 원인이라 참조·형 문제는 더 내지 않는다.
        error(
            "START_CONTEXT_UNAVAILABLE",
            () ->
                "시작 조건에는 앞 노드가 낸 값을 쓸 수 없습니다. 시작할 때는 아직 나온 값이 없으니 담당 역할로 적어 주세요(YAML: context 대신 assigneeRole).",
            path("start", Integer.toString(i), "when", "context"),
            null);
      }
    }
  }

  /**
   * 이름이 없거나 이전에 연결한 라벨 ID 와 다르면 YAML 의 라벨 위치에 오류를 단다. 단, 연결한 ID 의 라벨이 아직 있고 이름만 바뀌었으면(WP-2186 리뷰
   * 후속) 경고 START_ISSUE_LABEL_RENAMED 만 낸다 — 시작은 ID 로 맞추므로 계속 되고, 게시·켜기를 막을 까닭이 없다. ID 의 라벨이 지워졌으면
   * 그대로 오류다.
   */
  private void checkStartLabel(WorkflowModel.Condition condition, int index) {
    String label = condition.issueLabel();
    if (requireStartLabelIds && !vocab.hasLabel(label, condition.issueLabelId())) {
      String current = vocab.labelName(condition.issueLabelId());
      if (current != null) {
        warning(
            "START_ISSUE_LABEL_RENAMED",
            () -> renamedLabelMessage(label, condition.issueLabelId(), current),
            path("start", Integer.toString(index), "when", "issueLabel"),
            null);
        return;
      }
    }
    boolean named = vocab.hasLabel(label);
    boolean valid =
        requireStartLabelIds
            ? vocab.hasLabel(label, condition.issueLabelId())
            : !vocab.known() || named;
    if (valid) {
      return;
    }
    error(
        "START_ISSUE_LABEL_UNKNOWN",
        () -> startLabelProblem(label, named, condition.issueLabelId()),
        path("start", Integer.toString(index), "when", "issueLabel"),
        null);
  }

  /**
   * 이름이 바뀐 시작 라벨의 경고 문구. 시작 단계는 ID 로 맞춰 계속 된다. 라벨 추가·이슈 생성 트리거가 게시 때 이 시작 라벨의 ID 에 이어졌으면(WP-2225)
   * 함께 맞으므로 세지 않고, 그 밖의 트리거(ID 가 없는 옛 게시본, 같은 이름의 다른 라벨 ID 에 이어진 것)는 시작 라벨과 함께 맞지 않아 지금은 시작되지 않는다고
   * 알린다(WP-2186 리뷰 후속). 심각도는 어느 쪽이든 경고다 — 켜기를 막지 않는다.
   */
  private String renamedLabelMessage(String label, Long labelId, String current) {
    String head = "시작 단계 라벨 " + q(label.strip()) + " 의 이름이 " + q(current) + " 로 바뀌었습니다 — ";
    String kinds = triggersFilteringLabel(label, labelId);
    if (kinds.isEmpty()) {
      return head + "시작은 계속 되지만 YAML 을 지금 이름으로 고쳐 다시 게시해 주세요.";
    }
    return head + kinds + " 트리거는 이름으로 맞추므로 지금은 시작되지 않습니다 — YAML 의 라벨 이름을 지금 이름으로 고쳐 다시 게시해 주세요.";
  }

  /** 라벨로 거르는 트리거 종류와 그 화면 문구 — 문구에 보일 순서(라벨 추가 먼저)대로 둔다. */
  private static final List<Map.Entry<WorkflowModel.TriggerKind, String>> LABEL_FILTER_TRIGGERS =
      List.of(
          Map.entry(WorkflowModel.TriggerKind.LABEL_ADDED, "라벨 추가"),
          Map.entry(WorkflowModel.TriggerKind.ISSUE_CREATED, "이슈 생성"));

  /**
   * 이 라벨 이름을 거르는({@link WorkflowModel.Trigger#filtersLabel}) 라벨 추가·이슈 생성 트리거 중 시작 라벨 ID({@code
   * startLabelId})에 이어지지 않은 것의 종류를 화면 문구로 「·」 이어 돌려준다(예: 「라벨 추가·이슈 생성」), 없으면 빈 글. 시작 라벨 ID 에 이어진
   * 트리거는 시작 줄과 같은 라벨로 맞아 이름이 바뀌어도 시작되므로 뺀다. ID 가 없는 옛 게시본 트리거(이름으로 맞춤)와 같은 이름의 다른 라벨 ID 에 이어진 트리거는
   * 시작 줄의 라벨과 함께 맞지 않아 흐름을 시작시키지 못하므로 센다(WP-2225 리뷰). triggers 키가 없으면 기본(수동 시작·담당 지정)이라 라벨 거르기가 없다.
   */
  private String triggersFilteringLabel(String label, Long startLabelId) {
    List<WorkflowModel.Trigger> triggers = model.triggers() == null ? List.of() : model.triggers();
    return LABEL_FILTER_TRIGGERS.stream()
        .filter(
            e ->
                triggers.stream()
                    .anyMatch(
                        t ->
                            t.kind() == e.getKey()
                                && t.filtersLabel(label)
                                && !Objects.equals(t.labelId(), startLabelId)))
        .map(Map.Entry::getValue)
        .collect(Collectors.joining("·"));
  }

  /** 없는 이름, 새로 연결할 수 없는 이름, 기존 라벨이 사라진 경우를 구별해 안내한다. */
  private String startLabelProblem(String label, boolean named, Long id) {
    if (!named) {
      return unknownName(label, "라벨");
    }
    if (id == null && vocab.labelId(label) == null) {
      return "프로젝트에 " + q(label.strip()) + " 이름과 일치하는 라벨이 여럿입니다. 라벨 이름을 구분해 주세요.";
    }
    String missing = "프로젝트에서 처음 지정한 " + q(label.strip()) + " 라벨을 찾을 수 없습니다. ";
    if (checkingPublished && vocab.labelId(label) != null) {
      // 켜기(게시본 검사) — 같은 이름의 라벨이 하나 있으면 다시 게시할 때 그 라벨로 이어진다(WP-2186 리뷰 후속).
      return missing + "같은 이름의 라벨이 있으니 다시 게시하면 그 라벨로 이어집니다.";
    }
    return missing + "시작 조건의 라벨을 바꿔 주세요.";
  }

  // ───────────────────────── 트리거 ─────────────────────────

  /**
   * triggers 목록 검사(WP-2182): 비었으면 경고, 같은 트리거 중복 경고, 담당 역할이 roles 에 없으면 오류, 라벨 추가·상태 변경에 값이 없으면 오류.
   * 키가 없는 기본(null)은 검사할 것이 없다. 비교는 대소문자·앞뒤 공백을 무시한다.
   */
  private void checkTriggers() {
    List<WorkflowModel.Trigger> triggers = model.triggers();
    if (triggers == null) {
      return;
    }
    if (triggers.isEmpty()) {
      warning(
          "START_TRIGGERS_EMPTY", () -> "트리거가 없습니다 — 이 워크플로우는 시작되지 않습니다.", path("triggers"), null);
      return;
    }
    Set<String> seen = new HashSet<>();
    Set<ScheduleSlot> scheduleSlots = new HashSet<>();
    for (int i = 0; i < triggers.size(); i++) {
      WorkflowModel.Trigger t = triggers.get(i);
      String at = Integer.toString(i);
      if (t.kind() == null) {
        continue;
      }
      if (t.kind() == WorkflowModel.TriggerKind.SCHEDULE) {
        checkIgnoredFilters(t, at);
        checkSchedule(t.schedule(), at, scheduleSlots);
        continue;
      }
      if (t.schedule() != null) {
        error(
            "SCHEDULE_UNEXPECTED",
            () -> "일정 설정은 일정 트리거에만 쓸 수 있습니다.",
            path("triggers", at, "schedule"),
            null);
      }
      if (!seen.add(triggerSignature(t))) {
        warning(
            "START_TRIGGER_DUPLICATE", () -> "같은 트리거가 두 번 있습니다.", path("triggers", at, "on"), null);
      }
      checkIgnoredFilters(t, at);
      // 담당 역할 거르기는 담당 지정에서만 쓴다 — 다른 종류에 적힌 role 은 쓰지 않으므로 역할 사용으로 세지 않고 검사도 하지 않는다.
      if (t.role() != null && t.kind() == WorkflowModel.TriggerKind.ASSIGNED) {
        usedRoles.add(t.role());
        if (!model.roles().containsKey(t.role())) {
          error(
              "START_TRIGGER_ROLE_UNKNOWN",
              () -> "트리거의 담당 역할 " + q(t.role()) + " 가 roles 에 없습니다.",
              path("triggers", at, "role"),
              null);
        }
      }
      boolean missing =
          (t.kind() == WorkflowModel.TriggerKind.LABEL_ADDED && isBlank(t.label()))
              || (t.kind() == WorkflowModel.TriggerKind.STATUS_CHANGED && isBlank(t.status()));
      if (missing) {
        error(
            "START_TRIGGER_VALUE_REQUIRED",
            () -> "라벨 추가 트리거에는 라벨을, 상태 변경 트리거에는 상태를 골라 주세요.",
            path("triggers", at, "on"),
            null);
      }
      if (vocab.known()) {
        Set<String> keys = TRIGGER_FILTER_KEYS.get(t.kind());
        if (keys.contains("type")) {
          checkTriggerValue(t.type(), vocab.hasType(t.type()), "유형", path("triggers", at, "type"));
        }
        if (keys.contains("label")) {
          checkTriggerLabel(t, at);
        }
        if (keys.contains("status")) {
          checkTriggerValue(
              t.status(), vocab.hasStatus(t.status()), "상태", path("triggers", at, "status"));
        }
      }
    }
  }

  /**
   * 트리거 라벨 검사(WP-2225). 게시 때 이은 라벨 ID 의 라벨이 아직 있으면 이름이 바뀌었어도 트리거는 계속 맞으므로, 이름이 다를 때 경고
   * START_TRIGGER_LABEL_RENAMED 만 낸다(이름 없음 경고는 내지 않는다). ID 가 없거나 지워졌으면 이름으로 확인한다.
   */
  private void checkTriggerLabel(WorkflowModel.Trigger t, String at) {
    if (!t.usesLabelFilter()) {
      return;
    }
    List<String> where = path("triggers", at, "label");
    if (requireStartLabelIds && t.labelId() == null) {
      warnAmbiguousTriggerLabel(t, where);
    }
    if (requireStartLabelIds && t.labelId() != null) {
      String current = vocab.labelName(t.labelId());
      if (current != null) {
        // 이어진 라벨이 아직 있다 — 이름만 달라졌으면 경고하고, 이름 확인은 건너뛴다.
        if (!t.filtersLabel(current)) {
          String yamlName = t.label();
          warning(
              "START_TRIGGER_LABEL_RENAMED",
              () ->
                  "트리거 라벨 "
                      + q(yamlName.strip())
                      + " 의 이름이 "
                      + q(current)
                      + " 로 바뀌었습니다 — 트리거는 계속 맞지만 YAML 을 지금 이름으로 고쳐 다시 게시해 주세요.",
              where,
              null);
        }
        return;
      }
    }
    checkTriggerValue(t.label(), vocab.hasLabel(t.label()), "라벨", where);
  }

  /** 라벨 ID 를 못 이은 트리거의 이름이 여러 라벨과 맞으면 경고한다(WP-2225). 하나로 이을 수 없어 이름으로 맞추므로 기존 정의 게시는 막지 않는다. */
  private void warnAmbiguousTriggerLabel(WorkflowModel.Trigger t, List<String> where) {
    if (!vocab.hasLabel(t.label()) || vocab.labelId(t.label()) != null) {
      return;
    }
    String name = t.label().strip();
    warning(
        "START_TRIGGER_LABEL_AMBIGUOUS",
        () ->
            "프로젝트에 "
                + q(name)
                + " 이름과 일치하는 라벨이 여럿이라 트리거를 라벨 하나로 이을 수 없습니다 — 이름으로 맞추므로 그 라벨들 중 어느 것을 붙여도 시작되고, 이름이 바뀌면 맞지 않습니다. 라벨 이름을 구분해 주세요.",
        where,
        null);
  }

  /** 같은 정의에서 한 번만 처리할 수 있는 KST 요일·분 조합. */
  private record ScheduleSlot(DayOfWeek day, LocalTime time) {}

  /** 주기별 요일 규칙과 이슈 양식을 확인하고, 다른 일정과 같은 분에 실행되는지 검사한다. */
  private void checkSchedule(
      WorkflowModel.Schedule schedule, String at, Set<ScheduleSlot> registered) {
    if (schedule == null) {
      error(
          "SCHEDULE_REQUIRED",
          () -> "일정 트리거의 설정을 입력해 주세요.",
          path("triggers", at, "schedule"),
          null);
      return;
    }
    checkScheduledIssueTemplate(schedule.issueTemplate(), at);
    if (schedule.frequency() == null) {
      error(
          "SCHEDULE_FREQUENCY_REQUIRED",
          () -> "일정 반복을 매일 또는 매주로 정해 주세요.",
          path("triggers", at, "schedule", "frequency"),
          null);
      return;
    }
    LocalTime time = schedule.time();
    if (time == null || time.getSecond() != 0 || time.getNano() != 0) {
      error(
          "SCHEDULE_TIME_INVALID",
          () -> "일정 시각을 01:00 처럼 24시간 꼴로 입력해 주세요.",
          path("triggers", at, "schedule", "time"),
          null);
      return;
    }

    List<DayOfWeek> days = schedule.daysOfWeek();
    boolean weekly = schedule.frequency() == WorkflowModel.ScheduleFrequency.WEEKLY;
    List<String> daysPath = path("triggers", at, "schedule", "daysOfWeek");
    if (weekly && days.isEmpty()) {
      error("SCHEDULE_WEEKDAYS_REQUIRED", () -> "매주 일정은 요일을 하나 이상 골라 주세요.", daysPath, null);
      return;
    }
    if (!weekly && !days.isEmpty()) {
      error("SCHEDULE_WEEKDAYS_UNEXPECTED", () -> "매일 일정에는 요일을 고를 수 없습니다.", daysPath, null);
      return;
    }
    if (new HashSet<>(days).size() != days.size()) {
      error("SCHEDULE_WEEKDAYS_DUPLICATE", () -> "같은 요일을 두 번 고를 수 없습니다.", daysPath, null);
      return;
    }

    // 매일 일정은 같은 시각의 모든 요일을 선점하므로 해당 시각의 매주 일정과도 겹친다.
    List<ScheduleSlot> slots =
        (weekly ? days : List.of(DayOfWeek.values()))
            .stream().map(day -> new ScheduleSlot(day, time)).toList();
    if (slots.stream().anyMatch(registered::contains)) {
      error(
          "SCHEDULE_OVERLAP",
          () -> "같은 요일과 시각에 시작하는 일정이 이미 있습니다.",
          path("triggers", at, "schedule", "time"),
          null);
    }
    registered.addAll(slots);
  }

  /**
   * 만들 이슈 제목의 펼친 길이 상한 — 시스템 생성 제목 상한과 같은 이슈 제목 상한({@link IssueTextLimits#TITLE_MAX})이다. 값만 담은 상수
   * 클래스라 검증기가 DB·서비스를 보지 않는 도메인인 것은 그대로다.
   */
  public static final int SCHEDULE_TITLE_MAX = IssueTextLimits.TITLE_MAX;

  /** 필수 문자열이 공백만 있는지, 펼친 제목 길이, 선택한 부모가 이슈 키 꼴인지 확인한다. */
  private void checkScheduledIssueTemplate(
      WorkflowModel.ScheduledIssueTemplate template, String at) {
    if (template == null) {
      error(
          "SCHEDULE_ISSUE_TEMPLATE_REQUIRED",
          () -> "만들 이슈의 제목과 유형을 입력해 주세요.",
          path("triggers", at, "schedule", "issueTemplate"),
          null);
      return;
    }
    if (isBlank(template.title())) {
      error(
          "SCHEDULE_ISSUE_TITLE_REQUIRED",
          () -> "만들 이슈의 제목을 입력해 주세요.",
          path("triggers", at, "schedule", "issueTemplate", "title"),
          null);
    } else if (WorkflowModel.ScheduledIssueTemplate.maxExpandedLength(template.title())
        > SCHEDULE_TITLE_MAX) {
      // 「(날짜)」·「#번호」를 펼친 제목이 시스템 생성 상한을 넘으면 회차마다 이슈를 만들지 못한다(WP-2185) — 게시 전에 막는다.
      error(
          "SCHEDULE_ISSUE_TITLE_TOO_LONG",
          () -> "만들 이슈의 제목은 (날짜)·#번호를 펼친 뒤 " + SCHEDULE_TITLE_MAX + "자를 넘을 수 없습니다. 제목을 줄여 주세요.",
          path("triggers", at, "schedule", "issueTemplate", "title"),
          null);
    }
    if (isBlank(template.type())) {
      error(
          "SCHEDULE_ISSUE_TYPE_REQUIRED",
          () -> "만들 이슈의 유형을 골라 주세요.",
          path("triggers", at, "schedule", "issueTemplate", "type"),
          null);
    } else if (vocab.known() && !vocab.hasType(template.type())) {
      // 만들 이슈는 이 프로젝트 유형으로만 만들 수 있다(WP-2185) — 없는 유형이면 회차마다 건너뛰게 되므로 게시 전에 막는다.
      error(
          "SCHEDULE_ISSUE_TYPE_UNKNOWN",
          () -> "만들 이슈의 유형 " + q(template.type()) + " 이(가) 이 프로젝트에 없습니다.",
          path("triggers", at, "schedule", "issueTemplate", "type"),
          null);
    }
    if (template.parentIssueKey() != null
        && IssueKeys.parse(template.parentIssueKey().strip())
            .filter(key -> key.number() > 0)
            .isEmpty()) {
      error(
          "SCHEDULE_ISSUE_PARENT_KEY_INVALID",
          () -> "부모 이슈 키를 WP-10과 같은 형식으로 입력해 주세요.",
          path("triggers", at, "schedule", "issueTemplate", "parentIssueKey"),
          null);
    }
    if (template.assigneeUsername() != null && template.assigneeUsername().isBlank()) {
      error(
          "SCHEDULE_ISSUE_ASSIGNEE_INVALID",
          () -> "만들 이슈의 담당 사용자 이름을 입력해 주세요.",
          path("triggers", at, "schedule", "issueTemplate", "assigneeUsername"),
          null);
    } else if (template.assigneeUsername() != null
        && membersKnown
        && members.find(template.assigneeUsername().strip()).isEmpty()) {
      // 담당자는 이 프로젝트의 활성 구성원이어야 한다(WP-2185).
      error(
          "SCHEDULE_ISSUE_ASSIGNEE_NOT_MEMBER",
          () -> "만들 이슈의 담당 " + q(template.assigneeUsername()) + " 은(는) 이 프로젝트의 활성 구성원이 아닙니다.",
          path("triggers", at, "schedule", "issueTemplate", "assigneeUsername"),
          null);
    }
  }

  /** 트리거 종류별로 쓰는 거르기 키 — 그 밖의 키는 적혀 있어도 시작 판정이 보지 않는다. */
  private static final Map<WorkflowModel.TriggerKind, Set<String>> TRIGGER_FILTER_KEYS =
      Map.of(
          WorkflowModel.TriggerKind.MANUAL, Set.of(),
          WorkflowModel.TriggerKind.ASSIGNED, Set.of("role"),
          WorkflowModel.TriggerKind.ISSUE_CREATED, Set.of("type", "label"),
          WorkflowModel.TriggerKind.LABEL_ADDED, Set.of("label"),
          WorkflowModel.TriggerKind.STATUS_CHANGED, Set.of("status"),
          WorkflowModel.TriggerKind.SCHEDULE, Set.of());

  /**
   * 이 종류가 쓰지 않는 거르기 키가 적혀 있으면 경고(START_TRIGGER_FILTER_IGNORED) — 예: 라벨 추가 트리거의 role. 시작 판정이 보지 않는
   * 값이라 적은 사람이 거른다고 오해하지 않게 알린다. 게시는 막지 않는다.
   */
  private void checkIgnoredFilters(WorkflowModel.Trigger t, String at) {
    Set<String> keys = TRIGGER_FILTER_KEYS.get(t.kind());
    Map<String, String> written = new LinkedHashMap<>();
    written.put("role", t.role());
    written.put("type", t.type());
    written.put("label", t.label());
    written.put("status", t.status());
    written.forEach(
        (key, value) -> {
          if (value != null && !keys.contains(key)) {
            warning(
                "START_TRIGGER_FILTER_IGNORED",
                () -> "이 트리거 종류에는 '" + key + "' 거르기를 쓰지 않습니다.",
                path("triggers", at, key),
                null);
          }
        });
  }

  /**
   * 트리거 거르기 값 하나가 프로젝트에 없으면 경고(START_TRIGGER_VALUE_UNKNOWN). 비었으면(전체·필수 누락은 따로 말한다) 보지 않는다. 이름을 나중에
   * 만들 수도 있어 오류가 아니라 경고다.
   *
   * @param kindWord 문구의 이름 종류(유형·라벨·상태)
   */
  private void checkTriggerValue(String value, boolean known, String kindWord, List<String> p) {
    if (isBlank(value) || known) {
      return;
    }
    warning("START_TRIGGER_VALUE_UNKNOWN", () -> unknownName(value, kindWord), p, null);
  }

  /** 「프로젝트에 '<이름>' 유형이·라벨이·상태가 없습니다.」 — 종류 말은 셋뿐이라 받침에 맞는 조사를 고정으로 붙이고, 이름은 80자까지 되비춘다. */
  private static String unknownName(String name, String kindWord) {
    return "프로젝트에 "
        + q(name.strip())
        + " "
        + kindWord
        + ("상태".equals(kindWord) ? "가" : "이")
        + " 없습니다.";
  }

  /** 중복 판정용 열쇠 — 종류와 거르기 값을 대소문자·앞뒤 공백 없이 이은 글. */
  private static String triggerSignature(WorkflowModel.Trigger t) {
    return t.kind()
        + "|"
        + norm(t.role())
        + "|"
        + norm(t.type())
        + "|"
        + norm(t.label())
        + "|"
        + norm(t.status());
  }

  /** 앞뒤 공백을 없애고 소문자로(null 은 빈 글). */
  private static String norm(String s) {
    return s == null ? "" : s.strip().toLowerCase(java.util.Locale.ROOT);
  }

  private static boolean isBlank(String s) {
    return s == null || s.isBlank();
  }

  // ───────────────────────── 역할 ─────────────────────────

  /**
   * 역할 검사(WP-2230): members 사용 경고, 노드·시작 조건·담당 바꾸기가 쓰는 역할과 직접 지정 노드의 지정 없음·활성 없음, YAML 에 없는 키의 지정(옛
   * 키), 쓰이지 않는 역할. 지정 검사는 지정표를 받았을 때만 한다.
   */
  private void checkRoles() {
    Map<String, String> firstUser = new HashMap<>();
    for (int i = 0; i < keys.size(); i++) {
      String role = nodes.get(i).roleKey();
      if (role != null) {
        firstUser.putIfAbsent(role, keys.get(i));
      }
    }
    for (Map.Entry<String, WorkflowModel.Role> e : model.roles().entrySet()) {
      String roleKey = e.getKey();
      List<String> membersPath = path("roles", roleKey, "members");
      if (src.has(membersPath)) {
        // 모델은 members 를 읽지 않는다(사람은 담당 지정표에 있다). 적힌 줄이 아무 효과가 없다는 것을 알린다.
        warning("MEMBERS_DEPRECATED", () -> MEMBERS_DEPRECATED_MESSAGE, membersPath, null);
      }
      if (assignment != null) {
        checkRoleAssignment(roleKey, firstUser, emptyMoveRoles);
      }
      if (!usedRoles.contains(roleKey)) {
        warning(
            "ROLE_UNUSED",
            () -> "역할 " + roleTopic(roleKey) + " 어디에도 쓰이지 않습니다.",
            path("roles", roleKey),
            null);
      }
    }
    if (assignment != null) {
      checkNodeAssignments();
      checkOrphanAssignments();
    }
  }

  /**
   * 역할 하나의 지정 — 노드가 쓰거나 task 아닌 곳으로 넘기는 담당·시작 조건에 쓰는데 지정이 한 건도 없으면 ASSIGNMENT_MISSING(ERROR), 지정은
   * 있는데 지금 활성 구성원이 없으면 ASSIGNMENT_NO_ACTIVE(WARNING — 실행 때 그 역할은 막힌다).
   */
  private void checkRoleAssignment(
      String roleKey, Map<String, String> firstUser, Map<String, String> moveUser) {
    boolean byNode = firstUser.containsKey(roleKey);
    if (assignedRows(roleKey).isEmpty()) {
      if (byNode || moveUser.containsKey(roleKey)) {
        assignmentMissing(
            () ->
                "역할 "
                    + roleTopic(roleKey)
                    + (byNode ? " 노드가 쓰는데" : " 시작 조건이나 담당 바꾸기(assignTo)에 쓰는데")
                    + " 담당 지정이 한 명도 없습니다. 담당 지정에서 이 역할을 맡을 사람을 정해 주세요.",
            path("roles", roleKey),
            byNode ? firstUser.get(roleKey) : moveUser.get(roleKey));
      }
    } else if (runMembers.ids(roleKey).isEmpty() && usedRoles.contains(roleKey)) {
      warning(
          "ASSIGNMENT_NO_ACTIVE",
          () ->
              "역할 "
                  + roleLabel(roleKey)
                  + "에 지정된 사람이 모두 지금 활성 구성원이 아닙니다. 이 역할의 단계는 맡을 사람이 없어 막힙니다.",
          path("roles", roleKey),
          firstUser.get(roleKey));
    }
  }

  /**
   * 직접 지정(assign: direct) 노드마다 지정 없음·활성 없음. role 과 함께 쓴 노드는 ASSIGN_DIRECT_WITH_ROLE 가 말하므로 건너뛴다.
   */
  private void checkNodeAssignments() {
    for (int i = 0; i < keys.size(); i++) {
      WorkflowModel.Node n = nodes.get(i);
      String k = keys.get(i);
      if (!n.assignDirect() || n.roleKey() != null || !kinds[i].task()) {
        continue;
      }
      Set<Long> rows = assignment.assignments().nodes().getOrDefault(k, Set.of());
      if (rows.isEmpty()) {
        assignmentMissing(
            () -> nodeLabel(n) + " 노드는 직접 지정인데 지정된 사람이 없습니다. 담당 지정에서 맡을 사람을 정해 주세요.",
            path("nodes", k, "assign"),
            k);
      } else if (runMembers.nodeIds(n).isEmpty()) {
        warning(
            "ASSIGNMENT_NO_ACTIVE",
            () -> nodeLabel(n) + " 노드에 직접 지정된 사람이 지금 활성 구성원이 아닙니다. 이 단계는 맡을 사람이 없어 막힙니다.",
            path("nodes", k, "assign"),
            k);
      }
    }
  }

  /**
   * YAML 에 없는 키의 지정(ASSIGNMENT_ORPHAN, WARNING) — 키 이름을 바꾸거나 지운 뒤 남은 지정이다. 지정은 지우지 않고 남기므로(되돌릴 수
   * 있게) 옛 키를 알려 새 키로 옮기게 한다. 노드 지정은 그 노드가 없거나 더는 직접 지정이 아닐 때 옛 키다.
   */
  private void checkOrphanAssignments() {
    for (String key : assignment.assignments().roles().keySet()) {
      if (!model.roles().containsKey(key)) {
        warning(
            "ASSIGNMENT_ORPHAN",
            () ->
                "옛 키 " + q(key) + " 역할의 담당 지정이 남아 있지만 YAML 에 없는 역할입니다. 키 이름을 바꿨다면 새 키로 지정을 옮겨 주세요.",
            path("roles"),
            null);
      }
    }
    for (String key : assignment.assignments().nodes().keySet()) {
      WorkflowModel.Node n = model.nodes().get(key);
      if (n == null || !n.assignDirect()) {
        warning(
            "ASSIGNMENT_ORPHAN",
            () ->
                "옛 키 "
                    + q(key)
                    + " 노드의 직접 지정이 남아 있지만 YAML 에 그 직접 지정 노드가 없습니다. 키 이름을 바꿨다면 새 키로 지정을 옮겨 주세요.",
            n == null ? path("nodes") : path("nodes", key),
            n == null ? null : key);
      }
    }
  }

  /**
   * 지정 없음 — 검사·초안 저장·조회·게시가 같은 등급(ERROR)이어야 화면이 게시 가능으로 오인하지 않는다. 초안은 서비스가 오류가 있어도 저장하므로 지정 전에도 저장할
   * 수 있다(WP-2572).
   */
  private void assignmentMissing(Supplier<String> message, List<String> where, String nodeKey) {
    error("ASSIGNMENT_MISSING", message, where, nodeKey);
  }

  // ───────────────────────── 구조(그래프) ─────────────────────────

  /** start·end 개수, 도달·막다름·고리. */
  private void checkStructure() {
    List<Integer> starts = new ArrayList<>();
    List<Integer> ends = new ArrayList<>();
    for (int i = 0; i < kinds.length; i++) {
      if (kinds[i] == Kind.START) {
        starts.add(i);
      } else if (kinds[i] == Kind.END) {
        ends.add(i);
      }
    }
    if (starts.size() != 1) {
      int extra = starts.size() > 1 ? starts.get(1) : -1;
      error(
          "START_COUNT",
          () -> "시작 노드는 정확히 하나여야 합니다(지금 " + starts.size() + "개).",
          extra < 0 ? path("nodes") : path("nodes", keys.get(extra)),
          extra < 0 ? null : keys.get(extra));
    }
    if (model.start().isEmpty()) {
      for (int s : starts) {
        noExitReported[s] = true;
      }
      error(
          "START_CONDITIONS_EMPTY",
          () -> "시작 조건 목록이 비어 있습니다. 시작할 길을 하나 이상 적어 주세요.",
          path("start"),
          null);
    }
    if (ends.isEmpty()) {
      error("END_MISSING", () -> "종료 노드가 없습니다. 흐름이 끝나는 곳이 필요합니다.", path("nodes"), null);
    }

    WorkflowGraph g = buildGraph(starts);
    if (starts.size() == 1) {
      checkReachable(g, starts.get(0));
    }
    if (!ends.isEmpty()) {
      checkDeadEnds(g, ends, starts.size());
    }
    checkLoops(g);
  }

  /** 없는 노드로 가는 선은 빼고 그래프를 만든다. start 목록은 모든 start 노드에서 나가는 선으로 센다. */
  private WorkflowGraph buildGraph(List<Integer> starts) {
    WorkflowGraph g = new WorkflowGraph(keys.size());
    for (Edge e : edges) {
      if (e.toIdx() < 0) {
        continue;
      }
      if (e.from() < 0) {
        // start 노드가 정확히 하나일 때만 목록이 그 노드의 선이다(0·2개 이상은 START_COUNT 가 말하고 선 수가 폭증하지 않게 한다).
        for (int s : starts.size() == 1 ? starts : List.<Integer>of()) {
          g.edge(s, e.toIdx(), 0);
        }
        continue;
      }
      int flags = 0;
      if (e.kind() == EdgeKind.ON_ERROR) {
        flags |= WorkflowGraph.ON_ERROR;
      } else if (e.kind() == EdgeKind.OUTCOME
          && e.from() != e.toIdx() // 자기 자신으로의 returnTo 는 질문한 곳으로 돌아가는 게 아니라 고리다
          && nodes.get(e.from()).returnTo() != null
          && nodes.get(e.from()).returnTo().equals(e.to())) {
        flags |= WorkflowGraph.RETURN;
      }
      g.edge(e.from(), e.toIdx(), flags);
    }
    return g;
  }

  /** start 에서 (조건·default·결과·onError 로) 닿지 않는 노드. */
  private void checkReachable(WorkflowGraph g, int start) {
    boolean[] reach = g.reachableFrom(start, 0);
    for (int i = 0; i < reach.length; i++) {
      if (!reach[i]) {
        String k = keys.get(i);
        error("NODE_UNREACHABLE", () -> "시작에서 이 노드로 닿는 길이 없습니다.", path("nodes", k), k);
      }
    }
  }

  /** end 까지 (onError 를 뺀 길로) 못 가는 노드. 종류 문제가 난 노드와 길이 없다고 이미 말한 노드는 건너뛴다. */
  private void checkDeadEnds(WorkflowGraph g, List<Integer> ends, int startCount) {
    boolean[] targets = new boolean[keys.size()];
    for (int e : ends) {
      targets[e] = true;
    }
    boolean[] can = g.canReach(targets, WorkflowGraph.ON_ERROR);
    for (int i = 0; i < can.length; i++) {
      if (can[i]
          || kinds[i] == Kind.END
          || kinds[i].untyped()
          || (kinds[i] == Kind.START && startCount != 1)
          || (noExitReported[i] && written[i] == 0)) {
        continue;
      }
      String k = keys.get(i);
      error(
          "NODE_DEAD_END",
          () -> "이 노드에서 종료로 가는 길이 없습니다. 「조치 필요 시」(onError) 이동은 사람 조치라 세지 않습니다.",
          path("nodes", k),
          k);
    }
  }

  /** 자동 노드끼리 도는 고리(ERROR)와, maxVisits 없이 되돌아가는 고리(WARNING). */
  private void checkLoops(WorkflowGraph g) {
    boolean[] auto = new boolean[keys.size()];
    boolean[] unguarded = new boolean[keys.size()];
    for (int i = 0; i < auto.length; i++) {
      auto[i] = kinds[i].auto();
      unguarded[i] = nodes.get(i).maxVisits() == null;
    }
    for (int[] comp : g.cycles(auto, WorkflowGraph.ON_ERROR)) {
      String k = keys.get(comp[0]);
      error(
          "AUTO_LOOP",
          () -> "시작·분기 노드끼리만 도는 고리입니다. 사람이나 AI가 끼지 않으면 끝나지 않습니다.",
          path("nodes", k),
          k);
    }
    for (int[] comp : g.cycles(unguarded, WorkflowGraph.ON_ERROR | WorkflowGraph.RETURN)) {
      boolean allAuto = true;
      for (int v : comp) {
        allAuto &= auto[v];
      }
      if (allAuto) {
        continue;
      }
      String k = keys.get(comp[0]);
      warning(
          "LOOP_WITHOUT_MAX_VISITS",
          () -> "되돌아가는 고리에 「반복 알림」(maxVisits)을 정한 노드가 없어 끝없이 돌 수 있습니다. 고리 안 한 노드에 「반복 알림」을 정해 주세요.",
          path("nodes", k),
          k);
    }
  }
}
