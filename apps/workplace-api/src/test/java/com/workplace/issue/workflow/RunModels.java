package com.workplace.issue.workflow;

import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.WorkflowAssignments;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowModel.Outcome;
import com.workplace.issue.workflow.domain.WorkflowModel.OutputSpec;
import com.workplace.issue.workflow.domain.WorkflowModel.Role;
import com.workplace.issue.workflow.domain.WorkflowYamlParser;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 실행 판정 테스트(MoveRules·WorkflowRouting·AssigneeResolution)가 함께 쓰는 정의·구성원·상태 만들기(WP-1985).
 *
 * <p>왜: 예시 정의(spec-example.yaml)에는 decision 이 없어 decision·연쇄·역할 교집합 경우는 모델을 직접 만들어야 한다. 노드 생성자는 필드가
 * 많아 테스트마다 쓰면 읽기 어렵다.
 */
final class RunModels {

  /**
   * 옛 정의의 역할 memberUsernames 를 지금 활성 구성원 username(정확히 같은 것)으로 지정표로 바꾼다 — 기존 도메인 시험이 지정표 기준 해석에서도 같은
   * 뜻을 갖게 한다(WP-2230).
   */
  static WorkflowAssignments assignmentsFrom(WorkflowModel model, List<ActiveMember> active) {
    Map<String, Set<Long>> roles = new LinkedHashMap<>();
    model
        .roles()
        .forEach(
            (key, role) -> {
              Set<Long> ids = new LinkedHashSet<>();
              for (ActiveMember m : active) {
                if (role.memberUsernames().contains(m.username())) {
                  ids.add(m.id());
                }
              }
              roles.put(key, ids);
            });
    return new WorkflowAssignments(roles, Map.of());
  }

  /** 모델의 memberUsernames 로 만든 지정표로 푼 역할 구성원 표. */
  static RunRoleMembers members(WorkflowModel model, List<ActiveMember> active) {
    return RunRoleMembers.of(model, active, assignmentsFrom(model, active));
  }

  /** 예시 정의 구성원의 id — 역할 순서대로. */
  static final long LEAD = 1L;

  static final long PLANNER = 2L;
  static final long DEV1 = 3L;
  static final long DEV2 = 4L;
  static final long OWNER = 5L;

  private RunModels() {}

  /** 예시 정의(spec-example.yaml)를 파서로 읽은 모델. */
  static WorkflowModel spec() {
    try {
      String yaml =
          Files.readString(
              Path.of("src/test/resources/workflow/spec-example.yaml"), StandardCharsets.UTF_8);
      return withYamlMembers(WorkflowYamlParser.parse(yaml).model(), yaml);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /**
   * 파서는 YAML members 를 모델에 담지 않으므로(WP-2230), 도메인 시험이 쓰는 예시 모델에는 YAML 의 members 를 memberUsernames 로
   * 다시 채운다 — 시험 입력(assignmentsFrom)으로만 쓰이는 값이다.
   */
  @SuppressWarnings("unchecked")
  static WorkflowModel withYamlMembers(WorkflowModel parsed, String yaml) {
    Map<String, Object> top = new org.yaml.snakeyaml.Yaml().load(yaml);
    Map<String, Object> rawRoles = (Map<String, Object>) top.get("roles");
    Map<String, Role> roles = new LinkedHashMap<>();
    parsed
        .roles()
        .forEach(
            (key, role) -> {
              Object members = ((Map<String, Object>) rawRoles.get(key)).get("members");
              roles.put(
                  key,
                  new Role(
                      role.key(),
                      role.name(),
                      members == null ? List.of() : (List<String>) members));
            });
    return new WorkflowModel(
        parsed.schema(),
        parsed.name(),
        roles,
        parsed.shared(),
        parsed.nodes(),
        parsed.start(),
        parsed.layout(),
        parsed.triggers());
  }

  /** 예시 정의의 구성원이 모두 지금 활성인 표. */
  static RunRoleMembers specMembers(WorkflowModel model) {
    return members(
        model,
        List.of(
            new ActiveMember(LEAD, "teamleader@iacloud.kr"),
            new ActiveMember(PLANNER, "planner@iacloud.kr"),
            new ActiveMember(DEV1, "dev1@example.com"),
            new ActiveMember(DEV2, "dev2@example.com"),
            new ActiveMember(OWNER, "owner@example.com")));
  }

  /** 노드 하나의 outputs 만 바꾼 모델 사본. */
  static WorkflowModel withOutputs(
      WorkflowModel model, String nodeKey, Map<String, OutputSpec> outputs) {
    LinkedHashMap<String, Node> nodes = new LinkedHashMap<>(model.nodes());
    Node n = nodes.get(nodeKey);
    nodes.put(
        nodeKey,
        new Node(
            n.key(),
            n.type(),
            n.name(),
            n.roleKey(),
            n.instructions(),
            n.use(),
            n.requires(),
            outputs,
            n.outcomes(),
            n.conditions(),
            n.defaultTo(),
            n.maxVisits(),
            n.timeout(),
            n.onError(),
            n.returnTo()));
    return new WorkflowModel(
        model.schema(),
        model.name(),
        model.roles(),
        model.shared(),
        nodes,
        model.start(),
        null,
        model.triggers());
  }

  /** 역할. */
  static Role role(String key, String... usernames) {
    return new Role(key, key, List.of(usernames));
  }

  /** 결과 이동. */
  static Outcome out(String key, String to, String assignTo) {
    return new Outcome(key, to, assignTo, false, null);
  }

  /** assigneeRole 조건. */
  static Condition byRole(String role, String to) {
    return new Condition(role, null, null, null, to);
  }

  /** context 조건. */
  static Condition byContext(String context, Object equalsValue, String to) {
    return new Condition(null, context, WorkflowModel.CompareOp.EQUALS, equalsValue, to);
  }

  /** start 노드. */
  static Node start(String key) {
    return node(key, "start", null, List.of(), List.of(), null);
  }

  /** end 노드. */
  static Node end(String key) {
    return node(key, "end", null, List.of(), List.of(), null);
  }

  /** agent_task 노드. */
  static Node task(String key, String role, Outcome... outcomes) {
    return node(key, "agent_task", role, List.of(outcomes), List.of(), null);
  }

  /** 노드 지정(assignDirect) agent_task 노드 — 후보는 그 노드의 지정표다(WP-2230). */
  static Node taskDirect(String key, Outcome... outcomes) {
    Node n = node(key, "agent_task", null, List.of(outcomes), List.of(), null);
    return new Node(
        n.key(),
        n.type(),
        n.name(),
        n.roleKey(),
        n.instructions(),
        n.use(),
        n.requires(),
        n.outputs(),
        n.outcomes(),
        n.conditions(),
        n.defaultTo(),
        n.maxVisits(),
        n.timeout(),
        n.onError(),
        n.returnTo(),
        true);
  }

  /** decision 노드. */
  static Node decision(String key, String defaultTo, Condition... conditions) {
    return node(key, "decision", null, List.of(), List.of(conditions), defaultTo);
  }

  private static Node node(
      String key,
      String type,
      String role,
      List<Outcome> outcomes,
      List<Condition> conditions,
      String defaultTo) {
    LinkedHashMap<String, Outcome> map = new LinkedHashMap<>();
    outcomes.forEach(o -> map.put(o.key(), o));
    return new Node(
        key,
        type,
        key,
        role,
        null,
        List.of(),
        List.of(),
        Map.of(),
        map,
        conditions,
        defaultTo,
        null,
        null,
        null,
        null);
  }

  /** 역할·start 조건·노드로 모델을 만든다(노드는 적은 순서). */
  static WorkflowModel model(List<Role> roles, List<Condition> start, Node... nodes) {
    Map<String, Role> roleMap = new LinkedHashMap<>();
    roles.forEach(r -> roleMap.put(r.key(), r));
    LinkedHashMap<String, Node> nodeMap = new LinkedHashMap<>();
    for (Node n : nodes) {
      nodeMap.put(n.key(), n);
    }
    return new WorkflowModel("genia/workflow@1", "t", roleMap, Map.of(), nodeMap, start, null);
  }

  /** 지금 상태 — 활성(RUNNING)·노드 ACTIVE 기본값. */
  static RunState state(
      WorkflowModel model,
      String currentNode,
      int revision,
      List<Long> nodeAssignees,
      Set<Long> issueAssignees,
      Map<String, List<Long>> lastAssigneesByNode,
      Map<String, Object> context) {
    return new RunState(
        model,
        RunState.RUNNING,
        revision,
        false,
        currentNode,
        RunState.NODE_ACTIVE,
        nodeAssignees,
        issueAssignees,
        lastAssigneesByNode,
        context);
  }

  /** 순서를 지킨 집합. */
  static Set<Long> ids(Long... ids) {
    return new LinkedHashSet<>(List.of(ids));
  }

  /** 순서를 지킨 가변 목록. */
  static List<Long> list(Long... ids) {
    return new ArrayList<>(List.of(ids));
  }
}
