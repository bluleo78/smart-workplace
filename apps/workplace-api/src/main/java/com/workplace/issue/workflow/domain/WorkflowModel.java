package com.workplace.issue.workflow.domain;

import java.time.DayOfWeek;
import java.time.Duration;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 파싱을 마친 워크플로우 정의 모델(YAML 의 줄임·use 가 이미 펼쳐진 꼴).
 *
 * <p>왜: 검증기·저장·실행 엔진이 YAML 을 다시 읽지 않고 같은 모델을 쓰게 한다. 규칙: 없는 목록·맵은 빈 값, 없는 단일 값은 null. nodes 와
 * outcomes 는 적힌 순서가 뜻이라 LinkedHashMap 이다.
 *
 * @param schema 스키마 식별자(genia/workflow@1)
 * @param name 정의 이름
 * @param roles 역할 키 → 역할
 * @param shared 공용 지시 이름 → 글
 * @param nodes 노드 키 → 노드(적힌 순서, ask 펼침은 원 노드 바로 뒤)
 * @param start 최상위 start 조건 목록
 * @param layout 노드 키 → 편집기 좌표
 * @param triggers 시작 트리거 목록 — null 이면 키 없음(기본: 수동 시작 + 담당 지정), 빈 목록이면 트리거 없음(WP-2182)
 * @param unresponsiveDefaults 최상위 defaults.unresponsive — 노드가 적지 않은 「담당 AI 반응 없음」 기준의 기본값. null 이면
 *     적지 않음(WP-2246)
 */
public record WorkflowModel(
    String schema,
    String name,
    Map<String, Role> roles,
    Map<String, String> shared,
    LinkedHashMap<String, Node> nodes,
    List<Condition> start,
    Map<String, Point> layout,
    List<Trigger> triggers,
    Unresponsive unresponsiveDefaults) {

  /**
   * 트리거 없이 만드는 옛 꼴(triggers=null, 키 없음). 트리거를 모르는 호출부·테스트용이며, 모델을 옮겨 만드는 main 코드는 정식 생성자로 triggers
   * 를 그대로 넘겨야 한다.
   */
  public WorkflowModel(
      String schema,
      String name,
      Map<String, Role> roles,
      Map<String, String> shared,
      LinkedHashMap<String, Node> nodes,
      List<Condition> start,
      Map<String, Point> layout) {
    this(schema, name, roles, shared, nodes, start, layout, null, null);
  }

  /**
   * 옛 8칸 생성자 — unresponsiveDefaults 는 null(적지 않음)이다. 왜: 이 칸을 모르는 호출부·시험이 그대로 모델을 만들게 한다(WP-2246).
   * 모델을 옮겨 만드는 main 코드는 정식 생성자로 이 칸을 그대로 넘겨야 한다.
   */
  public WorkflowModel(
      String schema,
      String name,
      Map<String, Role> roles,
      Map<String, String> shared,
      LinkedHashMap<String, Node> nodes,
      List<Condition> start,
      Map<String, Point> layout,
      List<Trigger> triggers) {
    this(schema, name, roles, shared, nodes, start, layout, triggers, null);
  }

  /** 빈 값 규칙을 지키도록 null 목록·맵을 비어 있는 값으로 바꾸고 순서를 보존해 복사한다. triggers 는 null(키 없음)을 그대로 둔다. */
  public WorkflowModel {
    roles = orderedCopy(roles);
    shared = orderedCopy(shared);
    nodes = nodes == null ? new LinkedHashMap<>() : new LinkedHashMap<>(nodes);
    start = start == null ? List.of() : List.copyOf(start);
    layout = orderedCopy(layout);
    triggers = triggers == null ? null : List.copyOf(triggers);
  }

  /**
   * 노드에 실제로 적용되는 「반응 없음」 기준(WP-2246) — 노드 값 → defaults 값 → 서버 기본(SERVER_DEFAULT) 순으로 칸마다 덮어쓴다. 노드가
   * off 면 off=true(기간 칸은 그대로 채움). agent_task 가 아니거나 노드가 null 이면 null(감시 대상 아님).
   *
   * <p>왜: 감시기가 노드마다 같은 규칙으로 기준을 읽게 하고, 정의에 적지 않은 옛 게시본도 서버 기본으로 감시한다.
   */
  public Unresponsive effectiveUnresponsive(Node node) {
    if (node == null || !NodeTypes.AGENT_TASK.equals(node.type())) {
      return null;
    }
    // off 는 노드 값만 본다 — 적지 않은 노드는 빈 기준(감시 켬)에서 시작해 칸마다 위로 채운다.
    Unresponsive own = node.unresponsive() == null ? Unresponsive.EMPTY : node.unresponsive();
    return own.orElse(unresponsiveDefaults).orElse(Unresponsive.SERVER_DEFAULT);
  }

  /**
   * 노드에 실제로 적용되는 재배정 대기 시간(WP-2778). agent_task 이고 rebalance 가 있으며 off 가 아니면 적은 after(없으면 기본 30분),
   * 그 밖(노드·rebalance 가 null, agent_task 아님, off)에는 null — 재배정하지 않는다.
   *
   * <p>왜: 재배정 감시기가 노드마다 같은 규칙으로 「꺼짐/기간」을 읽게 한다. defaults 는 두지 않는다(노드가 켜야만 동작).
   */
  public Duration rebalanceAfter(Node node) {
    if (node == null
        || !NodeTypes.AGENT_TASK.equals(node.type())
        || node.rebalance() == null
        || node.rebalance().off()) {
      return null;
    }
    Duration after = node.rebalance().after();
    return after != null ? after : Rebalance.DEFAULT_AFTER;
  }

  /**
   * 노드에 적용되는 돌아온 방문 재배정 대기 시간(WP-3028). agent_task 이고 rebalance 가 있으며 off 가 아니고 returnAfter 를 적었으면
   * 그 값, 그 밖에는 null — 돌아온 방문은 옮기지 않는다.
   */
  public Duration rebalanceReturnAfter(Node node) {
    if (node == null
        || !NodeTypes.AGENT_TASK.equals(node.type())
        || node.rebalance() == null
        || node.rebalance().off()) {
      return null;
    }
    return node.rebalance().returnAfter();
  }

  /**
   * 실제로 적용되는 트리거 목록. 키가 없으면(null) 기본인 수동 시작 + 담당 지정(역할 거르기 없음)이고, 빈 목록이면 트리거 없음이다.
   *
   * <p>왜: 트리거 도입 전에 게시된 정의는 키가 없는데 지금과 똑같이 수동·담당 지정으로 시작해야 한다.
   */
  public List<Trigger> effectiveTriggers() {
    if (triggers != null) {
      return triggers;
    }
    return List.of(
        new Trigger(TriggerKind.MANUAL, null, null, null, null),
        new Trigger(TriggerKind.ASSIGNED, null, null, null, null));
  }

  /** 적용되는 트리거 중 이 종류가 하나라도 있는지. */
  public boolean hasTrigger(TriggerKind kind) {
    return effectiveTriggers().stream().anyMatch(t -> t.kind() == kind);
  }

  /** 시작 라벨 조건이 있는지 — 이런 정의를 평가할 때만 이슈 라벨을 읽는다. */
  public boolean hasLabelStart() {
    return start.stream().anyMatch(c -> c.issueLabel() != null);
  }

  /**
   * 라벨로 거르는 정의인지 — 시작 라벨 조건이 있거나, 라벨을 쓰는 종류(라벨 추가·이슈 생성)의 트리거에 라벨이 있으면 참(WP-2225). 라벨을 쓰지 않는 종류는 세지
   * 않는다.
   */
  public boolean hasLabelFilter() {
    return hasLabelStart()
        || (triggers != null && triggers.stream().anyMatch(Trigger::usesLabelFilter));
  }

  /**
   * 시작 라벨을 프로젝트 라벨 ID 에 연결한다. 라벨이 있는 트리거(라벨 추가·이슈 생성)도 같은 규칙으로 잇는다(WP-2225) — 게시본에서 같은 종류·같은 이름의
   * 트리거 ID 가 아직 있으면 유지하고, 아니면 이름으로 하나뿐일 때만 찾는다. 같은 이름으로 남은 줄은, 게시본이 가리킨 ID 의 라벨이 프로젝트에 아직 있으면(이름이
   * 바뀌었어도) 늘 그 ID 를 유지한다 — 같은 이름의 라벨이 하나 더 생기거나 다른 라벨이 옛 이름을 가져가도 기존 연결이 조용히 바뀌지 않게 하려는 것이다(WP-2186
   * 리뷰 후속). 이름만 바뀌었으면 검사기가 START_ISSUE_LABEL_RENAMED 경고로 알린다. 옛 ID 의 라벨이 지워졌을 때만 현재 어휘에서 이름으로 다시
   * 찾는다.
   *
   * <p>왜: 지워진 옛 ID 를 그대로 쓰면 같은 이름으로 라벨을 새로 만들어도 초안이 영영 없는 ID 를 가리켜 저장·검사·게시가 막힌다(WP-2186 리뷰).
   */
  public WorkflowModel withStartLabelIds(ProjectVocabulary vocabulary, WorkflowModel published) {
    // 게시본의 (정규화 이름 → 라벨 ID). 같은 이름이 여럿이면 마지막 것이 이긴다(put) — 시작 조건·트리거 모두 같은 규칙.
    Map<String, Long> previous = new HashMap<>();
    if (published != null) {
      for (Condition c : published.start()) {
        if (c.issueLabel() != null) {
          previous.put(ProjectVocabulary.norm(c.issueLabel()), c.issueLabelId());
        }
      }
    }
    List<Condition> resolved =
        start.stream()
            .map(
                c ->
                    c.issueLabel() == null
                        ? c
                        : c.withIssueLabelId(
                            keepOrLookup(
                                previous.get(ProjectVocabulary.norm(c.issueLabel())),
                                c.issueLabel(),
                                vocabulary)))
            .toList();
    // 게시본 트리거의 (종류, 정규화 이름) → 라벨 ID. 라벨 거르기를 쓰는 종류만 담는다(WP-2225 리뷰) — 무시되는 라벨은 잇지 않는다.
    Map<String, Long> previousTrigger = new HashMap<>();
    if (published != null && published.triggers() != null) {
      for (Trigger t : published.triggers()) {
        if (t.usesLabelFilter()) {
          previousTrigger.put(triggerKey(t), t.labelId());
        }
      }
    }
    List<Trigger> resolvedTriggers =
        triggers == null
            ? null
            : triggers.stream()
                .map(
                    t ->
                        t.usesLabelFilter()
                            ? t.withLabelId(
                                keepOrLookup(
                                    previousTrigger.get(triggerKey(t)), t.label(), vocabulary))
                            : t)
                .toList();
    return new WorkflowModel(
        schema,
        name,
        roles,
        shared,
        nodes,
        resolved,
        layout,
        resolvedTriggers,
        unresponsiveDefaults);
  }

  /**
   * 게시본이 가리킨 라벨 ID 를 이을지 이름으로 다시 찾을지 정한다(WP-2225) — 시작 조건·트리거가 같은 규칙을 쓴다. 게시한 라벨이 프로젝트에 아직 있으면(이름이
   * 같든 바뀌었든) 옛 연결을 지키고, 없거나 지워졌으면 이름으로 하나뿐일 때만 찾는다(못 찾으면 null).
   */
  private static Long keepOrLookup(Long prevId, String label, ProjectVocabulary vocabulary) {
    return vocabulary.hasLabelId(prevId) ? prevId : vocabulary.labelId(label);
  }

  /** 트리거를 게시본과 맞대는 열쇠 — 종류와 정규화한 라벨 이름(WP-2225). */
  private static String triggerKey(Trigger t) {
    return t.kind().name() + ":" + ProjectVocabulary.norm(t.label());
  }

  /**
   * 역할. {@code memberUsernames} 는 호환을 위해 남긴 칸이며 파서는 항상 빈 목록을 넣는다 — 사람은 담당 지정
   * 표(workflow_assignment)에 있다(WP-2230). 옛 게시본 JSON 에서 읽은 값만 남아 있을 수 있다.
   */
  public record Role(String key, String name, List<String> memberUsernames) {
    /** 구성원 목록이 없으면 빈 목록으로 두고 바뀌지 않게 복사한다. */
    public Role {
      memberUsernames = memberUsernames == null ? List.of() : List.copyOf(memberUsernames);
    }
  }

  /** 노드(종류별로 쓰는 필드가 다르며 안 쓰는 것은 빈 값·null). */
  public record Node(
      String key,
      String type,
      String name,
      String roleKey,
      String instructions,
      List<String> use,
      List<String> requires,
      Map<String, OutputSpec> outputs,
      LinkedHashMap<String, Outcome> outcomes,
      List<Condition> conditions,
      String defaultTo,
      Integer maxVisits,
      Timeout timeout,
      Target onError,
      String returnTo,
      boolean assignDirect,
      Unresponsive unresponsive,
      boolean irreversible,
      Rebalance rebalance) {
    /**
     * 옛 18칸 생성자 — rebalance 는 null(적지 않음 = 재배정 안 함)이다. 왜: 새 칸을 모르는 호출부·시험이 같은 모양으로 노드를 만들게 해
     * JSON·게시본과 하위 호환을 지킨다(WP-2778). 노드를 옮겨 만드는 main 코드는 정식 생성자로 이 칸을 그대로 넘겨야 한다.
     */
    public Node(
        String key,
        String type,
        String name,
        String roleKey,
        String instructions,
        List<String> use,
        List<String> requires,
        Map<String, OutputSpec> outputs,
        LinkedHashMap<String, Outcome> outcomes,
        List<Condition> conditions,
        String defaultTo,
        Integer maxVisits,
        Timeout timeout,
        Target onError,
        String returnTo,
        boolean assignDirect,
        Unresponsive unresponsive,
        boolean irreversible) {
      this(
          key,
          type,
          name,
          roleKey,
          instructions,
          use,
          requires,
          outputs,
          outcomes,
          conditions,
          defaultTo,
          maxVisits,
          timeout,
          onError,
          returnTo,
          assignDirect,
          unresponsive,
          irreversible,
          null);
    }

    /**
     * 옛 16칸 생성자 — unresponsive 는 null(적지 않음)·irreversible 은 false 다. 왜: 새 칸을 모르는 호출부·시험이 같은 모양으로
     * 노드를 만들게 해 JSON·게시본과 하위 호환을 지킨다(WP-2246). 노드를 옮겨 만드는 main 코드는 정식 생성자로 두 칸을 그대로 넘겨야 한다.
     */
    public Node(
        String key,
        String type,
        String name,
        String roleKey,
        String instructions,
        List<String> use,
        List<String> requires,
        Map<String, OutputSpec> outputs,
        LinkedHashMap<String, Outcome> outcomes,
        List<Condition> conditions,
        String defaultTo,
        Integer maxVisits,
        Timeout timeout,
        Target onError,
        String returnTo,
        boolean assignDirect) {
      this(
          key,
          type,
          name,
          roleKey,
          instructions,
          use,
          requires,
          outputs,
          outcomes,
          conditions,
          defaultTo,
          maxVisits,
          timeout,
          onError,
          returnTo,
          assignDirect,
          null,
          false,
          null);
    }

    /**
     * 옛 15칸 생성자 — assignDirect 는 false(노드 지정 없음)다. 왜: 파서·빌더·시험이 새 칸을 모르고도 같은 모양으로 노드를 만들게 해
     * JSON·게시본과 하위 호환을 지킨다(WP-2230, YAML assign 키 읽기는 파서 몫).
     */
    public Node(
        String key,
        String type,
        String name,
        String roleKey,
        String instructions,
        List<String> use,
        List<String> requires,
        Map<String, OutputSpec> outputs,
        LinkedHashMap<String, Outcome> outcomes,
        List<Condition> conditions,
        String defaultTo,
        Integer maxVisits,
        Timeout timeout,
        Target onError,
        String returnTo) {
      this(
          key,
          type,
          name,
          roleKey,
          instructions,
          use,
          requires,
          outputs,
          outcomes,
          conditions,
          defaultTo,
          maxVisits,
          timeout,
          onError,
          returnTo,
          false);
    }

    /** 없는 목록·맵은 빈 값으로 두고 적힌 순서를 지켜 복사한다(소비자가 null 을 보지 않게). */
    public Node {
      use = use == null ? List.of() : List.copyOf(use);
      requires = requires == null ? List.of() : List.copyOf(requires);
      outputs = orderedCopy(outputs);
      outcomes = outcomes == null ? new LinkedHashMap<>() : new LinkedHashMap<>(outcomes);
      conditions = conditions == null ? List.of() : List.copyOf(conditions);
    }
  }

  /**
   * 결과 한 개의 이동: 도착 노드, 다음 담당(assignTo), 의견 필수 여부, 표시 이름(없으면 null — 화면은 key 로 대신한다).
   *
   * <p>assignTo 는 역할 키(그 역할 구성원 중에서) · {@code keep}(도착 노드의 이전 담당) · null(생략 — 지금 담당이 다음 역할에 있으면 그대로
   * → 같은 실행에서 도착 노드의 이전 담당 → 역할 구성원, 한 명이면 자동·여럿이면 고르기, WP-2183). 지금 담당은 이슈 담당 여부와 무관하게 노드 담당만
   * 본다(WP-2242). 세부 규칙은 {@code AssigneeResolution}.
   */
  public record Outcome(
      String key, String to, String assignTo, boolean requireComment, String name, String review) {

    /**
     * review 칸 없이 만드는 꼴 — 기존 호출부 호환. review 는 에이전트 노드 결과가 "검토 대기 보고"에서 보여 줄 한 줄 라벨이고(WP-2364), null
     * 이면 칸이 없다.
     */
    public Outcome(String key, String to, String assignTo, boolean requireComment, String name) {
      this(key, to, assignTo, requireComment, name, null);
    }
  }

  /**
   * decision·start 조건. 역할, 시작 전용 유형·라벨, 분기 출력값 비교 중 한 가지를 담는다. 비교 조건의 equalsValue 는 이미 저장된 JSON 키와
   * 맞추려고 그대로 둔다(비교 종류가 EMPTY 면 Boolean). issueLabelId 는 게시할 때만 채워 시작 라벨의 정체성을 보존한다.
   */
  public record Condition(
      String assigneeRole,
      String contextKey,
      CompareOp op,
      Object equalsValue,
      String to,
      String issueType,
      String issueLabel,
      Long issueLabelId) {

    /** 라벨 조건 없이 만드는 꼴 — 기존 유형 조건과 호환한다. */
    public Condition(
        String assigneeRole,
        String contextKey,
        CompareOp op,
        Object equalsValue,
        String to,
        String issueType) {
      this(assigneeRole, contextKey, op, equalsValue, to, issueType, null, null);
    }

    /** 유형·라벨 조건 없이 만드는 꼴 — 역할·context 조건용. */
    public Condition(
        String assigneeRole, String contextKey, CompareOp op, Object equalsValue, String to) {
      this(assigneeRole, contextKey, op, equalsValue, to, null);
    }

    /**
     * 라벨 ID 만 바꾼 사본 — 게시·검사 때 프로젝트 어휘로 시작 라벨을 연결한다({@link WorkflowModel#withStartLabelIds}). 왜:
     * 호출부가 다른 필드를 다시 나열하면 필드가 늘 때 빠뜨리기 쉽다.
     */
    public Condition withIssueLabelId(Long id) {
      return new Condition(
          assigneeRole, contextKey, op, equalsValue, to, issueType, issueLabel, id);
    }
  }

  /**
   * 시작 트리거 한 건(WP-2182). 종류별로 쓰는 거르기 값만 채워진다 — assigned 는 role(선택), issueCreated 는 type·label(선택),
   * labelAdded 는 label(필수), statusChanged 는 status(필수), schedule 은 예약 설정(필수)을 쓴다. 유형·라벨·상태는 프로젝트의
   * 이름이다.
   */
  public record Trigger(
      TriggerKind kind,
      String role,
      String type,
      String label,
      String status,
      Schedule schedule,
      Long labelId) {

    /** 라벨 ID 없이 만드는 꼴 — YAML 파서·옛 호출부용(labelId 는 게시 때만 채운다, WP-2225). */
    public Trigger(
        TriggerKind kind,
        String role,
        String type,
        String label,
        String status,
        Schedule schedule) {
      this(kind, role, type, label, status, schedule, null);
    }

    /** 예약 설정이 없는 기존 이벤트 트리거용. */
    public Trigger(TriggerKind kind, String role, String type, String label, String status) {
      this(kind, role, type, label, status, null, null);
    }

    /**
     * 라벨 거르기를 실제로 쓰는 트리거인지 — 라벨 추가·이슈 생성 종류이고 라벨이 있을 때만 참(WP-2225 리뷰). 다른 종류에 적힌 라벨은 무시되므로 ID 를 잇거나
     * 검사하지 않는다.
     */
    public boolean usesLabelFilter() {
      return label != null
          && (kind == TriggerKind.LABEL_ADDED || kind == TriggerKind.ISSUE_CREATED);
    }

    /** 라벨 ID 만 바꾼 사본 — 게시·검사 때 프로젝트 어휘로 트리거 라벨을 잇는다(WP-2225). */
    public Trigger withLabelId(Long id) {
      return new Trigger(kind, role, type, label, status, schedule, id);
    }

    /**
     * 이 트리거의 라벨 거르기가 그 라벨(ID·이름)에 맞는지(WP-2225). 게시로 라벨 ID 가 이어졌으면 ID 로 견줘 이름이 바뀌어도 같은 라벨을 따라가고, 아직
     * 안 이어졌으면(옛 게시본) 이름({@link #filtersLabel})으로 견준다. 라벨 거르기가 없으면 거짓.
     */
    public boolean matchesLabel(Long id, String name) {
      if (label == null) {
        return false;
      }
      return labelId != null ? labelId.equals(id) : filtersLabel(name);
    }

    /**
     * 이 트리거의 라벨 거르기가 그 라벨 이름에 맞는지 — 거르기가 있고 {@link ProjectVocabulary#norm} 열쇠(대소문자·앞뒤 공백 무시)가 같으면
     * 참. 라벨 추가·이슈 생성 트리거 고르기와 검사기의 이름 바뀜 경고가 같은 술어를 쓰게 한 곳에 둔다(WP-2186).
     */
    public boolean filtersLabel(String name) {
      return label != null
          && name != null
          && ProjectVocabulary.norm(label).equals(ProjectVocabulary.norm(name));
    }
  }

  /** 예약 시작 설정. 시각은 KST 현지 시각이고, 매주 일정만 ISO 요일 목록을 쓴다. overlap 은 이전 실행이 남았을 때의 동작(WP-3364). */
  public record Schedule(
      ScheduleFrequency frequency,
      LocalTime time,
      List<DayOfWeek> daysOfWeek,
      ScheduleOverlap overlap,
      ScheduledIssueTemplate issueTemplate) {

    /** 요일의 원문 순서를 복사하고, 선택이 없는 매일 일정은 빈 목록으로 둔다. 겹침 설정이 없으면 함께 시작이다(WP-3364). */
    public Schedule {
      daysOfWeek = daysOfWeek == null ? List.of() : List.copyOf(daysOfWeek);
      overlap = overlap == null ? ScheduleOverlap.ALLOW : overlap;
    }
  }

  /** YAML 과 게시 JSON 에서 같은 글로 쓰는 예약 주기. */
  public enum ScheduleFrequency {
    DAILY("daily"),
    WEEKLY("weekly");

    private final String key;

    ScheduleFrequency(String key) {
      this.key = key;
    }

    /** YAML 과 게시 JSON 에 저장하는 소문자 주기. */
    public String key() {
      return key;
    }

    /** 모르는 주기는 실행 가능한 값으로 읽지 않는다. */
    public static ScheduleFrequency fromKey(String key) {
      for (ScheduleFrequency f : values()) {
        if (f.key.equals(key)) {
          return f;
        }
      }
      return null;
    }
  }

  /** 일정 시각에 이전 실행이 남아 있을 때의 동작(WP-3364). YAML 과 게시 JSON 에서 같은 글로 쓴다. */
  public enum ScheduleOverlap {
    /** 함께 시작(기본). */
    ALLOW("allow"),
    /** 이번 회차를 건너뛴다. */
    SKIP("skip"),
    /** 남은 실행을 취소하고 시작한다. */
    REPLACE("replace");

    private final String key;

    ScheduleOverlap(String key) {
      this.key = key;
    }

    /** YAML 과 게시 JSON 에 저장하는 소문자 값. */
    public String key() {
      return key;
    }

    /** 키가 없거나 모르는 값이면 기본(함께 시작) — 실행을 취소·건너뛰는 쪽으로 읽지 않는다. */
    public static ScheduleOverlap fromKey(String key) {
      for (ScheduleOverlap o : values()) {
        if (o.key.equals(key)) {
          return o;
        }
      }
      return ALLOW;
    }
  }

  /** 만들 이슈 생성 양식. 유형 이름은 필수이고 부모 이슈 키와 담당자 username 은 선택이다. */
  public record ScheduledIssueTemplate(
      String title, String type, String parentIssueKey, String assigneeUsername) {

    /** 제목의 번호 자리 표시 — 회차가 #n 으로 바꾼다. */
    public static final String SEQ_PLACEHOLDER = "#번호";

    /** 제목의 날짜 자리 표시 — 회차가 (KST yyyy-MM-dd) 로 바꾼다. */
    public static final String DATE_PLACEHOLDER = "(날짜)";

    /**
     * 번호 자릿수 여유(WP-2185) — 게시 검사는 #번호가 이 자릿수(최대 999,999회)까지 늘어나도 상한을 넘지 않는지 본다. 그보다 커져 넘으면 그 회차는 실행
     * 시점 판정이 건너뛴다.
     */
    public static final int SEQ_DIGITS_MARGIN = 6;

    /** 날짜 자리 표시 하나가 늘리는 글자 수 — 「(날짜)」 4자 → 「(2026-11-30)」 12자. */
    static final int DATE_GROWTH = "(yyyy-MM-dd)".length() - DATE_PLACEHOLDER.length();

    /** 번호 자리 표시 하나가 늘리는 글자 수의 상한 — 「#번호」 3자 → 「#」 + 자릿수 여유. */
    static final int SEQ_GROWTH = 1 + SEQ_DIGITS_MARGIN - SEQ_PLACEHOLDER.length();

    /**
     * 제목 틀을 정규식으로 바꾼다(WP-2514) — 같은 틀로 만든 기존 제목에서 #번호 의 최댓값을 찾아 이어 세기 위한 것이다. 앞뒤 공백을 뺀 틀에서 첫 「#번호」는
     * 캡처 그룹 1(`#([0-9]{1,9})` — int 에 담기는 9자리까지만), 나머지는 `#[0-9]+`, 「(날짜)」는
     * `\([0-9]{4}-[0-9]{2}-[0-9]{2}\)` 로 바꾸고 그 밖의 글자는 정규식 메타문자 앞에만 \ 를 붙여 글자 그대로 맞게 한다(영숫자·한글에는 붙이지
     * 않는다 — PostgreSQL ARE 에서 뜻이 달라질 수 있어서). 숫자는 `\d` 대신 `[0-9]` 로 쓴다 — PostgreSQL 의 `\d` 는 로캘에 따라
     * ASCII 가 아닌 숫자도 맞춰 SQL 의 int 변환이 실패할 수 있다. 전체 일치(^…$). 「#번호」가 없거나 틀이 null/공백이면 이어 셀 번호가 없으므로
     * empty.
     */
    public static java.util.Optional<String> titlePattern(String template) {
      if (template == null) {
        return java.util.Optional.empty();
      }
      // 저장되는 이슈 제목과 같은 정규화(NFC·방향 제어 문자·줄바꿈·보이지 않는 가장자리 문자)를 거쳐야 제목과 맞는다
      String t = com.workplace.global.util.SingleLineTitles.normalize(template);
      if (!t.contains(SEQ_PLACEHOLDER)) {
        return java.util.Optional.empty();
      }
      StringBuilder sb = new StringBuilder("^");
      boolean seqCaptured = false;
      int i = 0;
      while (i < t.length()) {
        if (t.startsWith(SEQ_PLACEHOLDER, i)) {
          // 첫 번호 자리만 캡처한다 — 나머지는 숫자 모양만 맞춘다
          sb.append(seqCaptured ? "#[0-9]+" : "#([0-9]{1,9})");
          seqCaptured = true;
          i += SEQ_PLACEHOLDER.length();
        } else if (t.startsWith(DATE_PLACEHOLDER, i)) {
          sb.append("\\([0-9]{4}-[0-9]{2}-[0-9]{2}\\)");
          i += DATE_PLACEHOLDER.length();
        } else {
          char c = t.charAt(i);
          if (".[]{}()*+?^$|\\".indexOf(c) >= 0) {
            sb.append('\\');
          }
          sb.append(c);
          i++;
        }
      }
      return java.util.Optional.of(sb.append('$').toString());
    }

    /** 제목 틀을 회차에 맞게 펼친다 — 「#번호」는 #seq, 「(날짜)」는 (KST yyyy-MM-dd). */
    public static String expandTitle(String template, int seq, java.time.LocalDate date) {
      return template
          .replace(SEQ_PLACEHOLDER, "#" + seq)
          .replace(DATE_PLACEHOLDER, "(" + date + ")");
    }

    /**
     * 펼친 제목이 될 수 있는 최대 길이(WP-2185) — 앞뒤 공백을 뺀 틀 길이에 자리 표시마다 늘어나는 글자 수(날짜 8자, 번호는 자릿수 여유까지)를 더한다. 게시
     * 검사가 이 값이 시스템 생성 제목 상한을 넘으면 오류로 낸다.
     */
    public static int maxExpandedLength(String template) {
      if (template == null) {
        return 0;
      }
      String t = template.strip();
      return t.length()
          + occurrences(t, DATE_PLACEHOLDER) * DATE_GROWTH
          + occurrences(t, SEQ_PLACEHOLDER) * SEQ_GROWTH;
    }

    /** 겹치지 않게 센 등장 횟수 — String.replace 가 바꾸는 횟수와 같다. */
    private static int occurrences(String text, String token) {
      int count = 0;
      for (int i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + token.length())) {
        count++;
      }
      return count;
    }
  }

  /** 트리거 종류. YAML triggers 항목의 {@code on} 값 하나가 한 종류다. */
  public enum TriggerKind {
    MANUAL("manual"),
    ASSIGNED("assigned"),
    ISSUE_CREATED("issueCreated"),
    LABEL_ADDED("labelAdded"),
    STATUS_CHANGED("statusChanged"),
    SCHEDULE("schedule");

    private final String yamlKey;

    TriggerKind(String yamlKey) {
      this.yamlKey = yamlKey;
    }

    /** YAML on 에 적는 키. */
    public String yamlKey() {
      return yamlKey;
    }

    /** on 글을 종류로 — 모르는 글·null 이면 null. */
    public static TriggerKind fromYamlKey(String key) {
      for (TriggerKind k : values()) {
        if (k.yamlKey.equals(key)) {
          return k;
        }
      }
      return null;
    }
  }

  /**
   * context 조건의 비교 종류(WP-2181). YAML when 에 적는 비교 키 하나가 한 종류다 — 옛 조건은 equals 뿐이라 EQUALS 가 기본이다. 화면
   * 말: 같으면·들어 있으면·이상·이하·초과·미만·비어 있으면(URL 은 있으면·없으면).
   */
  public enum CompareOp {
    EQUALS("equals"),
    CONTAINS("contains"),
    GTE("gte"),
    LTE("lte"),
    GT("gt"),
    LT("lt"),
    EMPTY("empty");

    private final String yamlKey;

    CompareOp(String yamlKey) {
      this.yamlKey = yamlKey;
    }

    /** YAML when 에 적는 비교 키(equals·contains·gte·lte·gt·lt·empty). */
    public String yamlKey() {
      return yamlKey;
    }

    /** 비교 키 글을 비교 종류로 — 모르는 키·null 이면 null. */
    public static CompareOp fromYamlKey(String key) {
      for (CompareOp op : values()) {
        if (op.yamlKey.equals(key)) {
          return op;
        }
      }
      return null;
    }
  }

  /**
   * 노드가 내놓을 값의 명세. {@code name} 은 표시 이름(없으면 null). {@code options} 는 유형 「선택(choice)」의 선택 항목(적힌 순서)
   * — 적지 않았으면 null 이다(선택이 아닌데 적혔으면 검사기가 오류로 알린다).
   */
  public record OutputSpec(String type, boolean required, String name, List<String> options) {
    /** 선택 항목은 바깥에서 바꾸지 못하게 복사한다(null 항목도 그대로 담아 검사기가 알린다). */
    public OutputSpec {
      options = options == null ? null : Collections.unmodifiableList(new ArrayList<>(options));
    }
  }

  /**
   * 담당 AI 「반응 없음」 감시 기준(WP-2246). 각 기간은 null 이면 적지 않음(상위 기본값을 쓴다). {@code off} 는 이 노드의 감시를 끈다.
   *
   * @param pickup 진행 행이 없거나 제출만 된 채 이 시간이 지나면 「시작 안 함」
   * @param pickupBusy 담당 AI 가 다른 일로 바쁠 때의 pickup — 기존 정의 호환을 위해 받아 두지만 WP-2596 이후 판정에는 쓰지 않는다
   * @param silence 작업 중인데 이 시간 동안 소식이 없으면 「소식 없음」
   * @param off 감시 끔
   */
  public record Unresponsive(Duration pickup, Duration pickupBusy, Duration silence, boolean off) {
    /** 정의 어디에도 적지 않았을 때의 서버 기본 — 30분 · 3시간 · 60분, 감시 켬. */
    public static final Unresponsive SERVER_DEFAULT =
        new Unresponsive(
            Duration.ofMinutes(30), Duration.ofHours(3), Duration.ofMinutes(60), false);

    /** 아무 칸도 적지 않은 기준(감시 켬). */
    static final Unresponsive EMPTY = new Unresponsive(null, null, null, false);

    /**
     * 적지 않은(null) 기간 칸을 fallback 의 값으로 채운다. off 는 이 기준의 값을 그대로 둔다. 왜: 노드 → defaults → 서버 기본의 칸별
     * 덮어쓰기를 한 줄로 잇는다. fallback 이 null 이면 그대로.
     */
    Unresponsive orElse(Unresponsive fallback) {
      if (fallback == null) {
        return this;
      }
      return new Unresponsive(
          pickup != null ? pickup : fallback.pickup(),
          pickupBusy != null ? pickupBusy : fallback.pickupBusy(),
          silence != null ? silence : fallback.silence(),
          off);
    }
  }

  /**
   * 담당 AI 「재배정」 설정(WP-2778) — 담당이 이 시간 안에 일을 시작하지 못하면 같은 역할의 다른 AI 로 옮길 때의 기준. null(노드에 적지 않음)이면
   * 재배정 안 함이다. {@code {}} 처럼 기간을 생략하면 {@link #DEFAULT_AFTER} 를 쓴다. 기간은 ISO-8601 이다.
   *
   * @param after 재배정까지 기다리는 시간(null 이면 기본 30분)
   * @param off 재배정 끔({@code rebalance: off})
   * @param returnAfter 돌아온 방문(같은 노드에 다시 들어옴 등)을 다른 AI 로 옮기기까지 기다리는 시간(WP-3028, null 이면 돌아온 방문은 옮기지
   *     않음 — 기본값 없음)
   */
  public record Rebalance(Duration after, boolean off, Duration returnAfter) {
    /** 옛 2칸 생성자 — returnAfter 는 null(돌아온 방문은 옮기지 않음)이다. 왜: 새 칸을 모르는 호출부가 같은 모양으로 만들게 한다. */
    public Rebalance(Duration after, boolean off) {
      this(after, off, null);
    }

    /** 기간을 적지 않았을 때의 기본 — 30분. */
    public static final Duration DEFAULT_AFTER = Duration.ofMinutes(30);
  }

  /** 기한: 지나면 {@code then}(remind|escalate). */
  public record Timeout(Duration after, String then) {}

  /** onError 이동: 도착 노드와 다음 담당(assignTo — 결과의 assignTo 와 같은 뜻, 생략도 같은 규칙, WP-2183). */
  public record Target(String to, String assignTo) {}

  /** 편집기 좌표. */
  public record Point(double x, double y) {}

  /** 키 순서를 지킨 불변 사본(null 이면 빈 맵). */
  private static <V> Map<String, V> orderedCopy(Map<String, V> src) {
    return src == null ? Map.of() : Collections.unmodifiableMap(new LinkedHashMap<>(src));
  }
}
