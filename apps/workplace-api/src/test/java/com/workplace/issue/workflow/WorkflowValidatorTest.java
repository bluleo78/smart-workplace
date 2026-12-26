package com.workplace.issue.workflow;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.ParseResult;
import com.workplace.issue.workflow.domain.ProjectMembers;
import com.workplace.issue.workflow.domain.ProjectVocabulary;
import com.workplace.issue.workflow.domain.SourceMap;
import com.workplace.issue.workflow.domain.WorkflowAssignments;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModelJson;
import com.workplace.issue.workflow.domain.WorkflowValidator;
import com.workplace.issue.workflow.domain.WorkflowYamlParser;
import com.workplace.issue.workflow.dto.WorkflowProblem;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.yaml.snakeyaml.Yaml;

/** 워크플로우 정적 검증기의 규칙·위치·상한을 DB 없이 확인한다(WP-1984). YAML 은 파서를 거쳐 줄이 진짜 줄이다. */
class WorkflowValidatorTest {

  private static final String ROLES_OWNER = "roles:\n  owner: { members: [owner@example.com] }\n";
  private static final String START_NODE = "  start: { type: start }\n";
  private static final String END_NODE = "  end: { type: end }\n";
  private static final String WORK =
      "  work: { type: human_task, role: owner, outcomes: { done: { to: end, name: 완료 } } }\n";
  private static final String START_TO_WORK =
      "start:\n  - { when: { assigneeRole: owner }, to: work }\n";

  private static String wf(String roles, String nodes, String start) {
    return "schema: genia/workflow@1\nname: t\n" + roles + "nodes:\n" + nodes + start;
  }

  /** 모델만으로 검증하는 시험의 구성원 표 — 모델 역할은 이제 사람을 담지 않으므로(WP-2230) 빈 표다. 지정표 없이 부르는 검증은 지정 검사를 건너뛴다. */
  private static ProjectMembers everyone(WorkflowModel m) {
    return ProjectMembers.of(List.of());
  }

  /** 시험 username → 고정 사용자 id(처음 본 순서). 대소문자가 다르면 다른 사람이다. */
  private static final Map<String, Long> IDS = new ConcurrentHashMap<>();

  private static final AtomicLong NEXT_ID = new AtomicLong(1);

  private static long idOf(String username) {
    return IDS.computeIfAbsent(username, u -> NEXT_ID.getAndIncrement());
  }

  /** 시험 문서의 roles.<키>.members(옛 문법 — 모델은 읽지 않는다)를 역할 키 → username 목록으로 읽는다. */
  private static Map<String, List<String>> listedMembers(String yaml) {
    Map<String, List<String>> out = new LinkedHashMap<>();
    if (new Yaml().load(yaml) instanceof Map<?, ?> top
        && top.get("roles") instanceof Map<?, ?> roles) {
      roles.forEach(
          (k, v) -> {
            if (v instanceof Map<?, ?> role && role.get("members") instanceof List<?> names) {
              out.put(String.valueOf(k), names.stream().map(String::valueOf).toList());
            }
          });
    }
    return out;
  }

  /**
   * 시험 문서의 members 를 담당 지정표로 옮긴다(WP-2230) — 옛 시험 문서를 그대로 두고 지정을 같은 뜻으로 채운다. members 가 빈 목록인 역할은 지정
   * 없음이다(표에 키가 없다).
   */
  private static WorkflowAssignments assignmentsFrom(String yaml) {
    Map<String, Set<Long>> roles = new LinkedHashMap<>();
    listedMembers(yaml)
        .forEach(
            (k, names) -> {
              if (!names.isEmpty()) {
                Set<Long> ids = new LinkedHashSet<>();
                names.forEach(n -> ids.add(idOf(n)));
                roles.put(k, ids);
              }
            });
    return new WorkflowAssignments(roles, Map.of());
  }

  /** 구성원을 지정 검사의 활성 구성원(id·username)으로. */
  private static List<ActiveMember> activeOf(List<ProjectMembers.Member> people) {
    return people.stream().map(p -> new ActiveMember(idOf(p.username()), p.username())).toList();
  }

  /** 문서에 적힌 모든 username 을 활성 사람 구성원으로 두고 검증한다. */
  private static List<WorkflowProblem> validate(String yaml) {
    return withoutDeprecated(validateAll(yaml));
  }

  /** {@link #validate(String)} 와 같되 MEMBERS_DEPRECATED 도 남긴다(건수 상한 시험용). */
  private static List<WorkflowProblem> validateAll(String yaml) {
    List<ProjectMembers.Member> people = new ArrayList<>();
    listedMembers(yaml).values().stream()
        .flatMap(List::stream)
        .distinct()
        .forEach(u -> people.add(new ProjectMembers.Member(u, "USER", null)));
    return validateRaw(yaml, people, assignmentsFrom(yaml));
  }

  /** 주어진 구성원만 활성으로 두고(문서 members 는 지정표로) 검증한다. */
  private static List<WorkflowProblem> validate(String yaml, List<ProjectMembers.Member> people) {
    return withoutDeprecated(validateRaw(yaml, people, assignmentsFrom(yaml)));
  }

  /** 지정표·활성 구성원을 직접 주어 검증한다(경고 거르기 없음). */
  private static List<WorkflowProblem> validateRaw(
      String yaml, List<ProjectMembers.Member> people, WorkflowAssignments assignments) {
    // 시험 문서 대부분은 사람 노드 결과에 name 을 적지 않으므로(WP-2345) OUTCOME_NAME_MISSING 은 기본으로 뺀다.
    // 그 경고를 보는 시험은 validateStrict 를 쓴다.
    return validateRawStrict(yaml, people, assignments).stream()
        .filter(p -> !p.code().equals("OUTCOME_NAME_MISSING"))
        .toList();
  }

  /** 모델을 직접 검증하되 OUTCOME_NAME_MISSING 은 거른다(위 validateRaw 와 같은 이유). */
  private static List<WorkflowProblem> lenient(WorkflowModel m, ProjectMembers members) {
    return dropNameWarnings(WorkflowValidator.validate(m, members));
  }

  private static List<WorkflowProblem> lenient(
      WorkflowModel m, ProjectMembers members, SourceMap source) {
    return dropNameWarnings(WorkflowValidator.validate(m, members, source));
  }

  private static List<WorkflowProblem> lenient(
      WorkflowModel m, ProjectMembers members, SourceMap source, ProjectVocabulary vocab) {
    return dropNameWarnings(WorkflowValidator.validate(m, members, source, vocab));
  }

  private static List<WorkflowProblem> lenientLabels(
      WorkflowModel m, ProjectMembers members, SourceMap source, ProjectVocabulary vocab) {
    return dropNameWarnings(WorkflowValidator.validateResolvedLabels(m, members, source, vocab));
  }

  private static List<WorkflowProblem> dropNameWarnings(List<WorkflowProblem> ps) {
    return ps.stream().filter(p -> !p.code().equals("OUTCOME_NAME_MISSING")).toList();
  }

  /** OUTCOME_NAME_MISSING 을 거르지 않는 검증 — 문서의 members 를 활성 구성원으로 둔다. */
  private static List<WorkflowProblem> validateStrict(String yaml) {
    List<ProjectMembers.Member> people = new ArrayList<>();
    listedMembers(yaml).values().stream()
        .flatMap(List::stream)
        .distinct()
        .forEach(u -> people.add(new ProjectMembers.Member(u, "USER", null)));
    return withoutDeprecated(validateRawStrict(yaml, people, assignmentsFrom(yaml)));
  }

  private static List<WorkflowProblem> validateRawStrict(
      String yaml, List<ProjectMembers.Member> people, WorkflowAssignments assignments) {
    ParseResult r = WorkflowYamlParser.parse(yaml);
    assertThat(r.model()).as("파서 문제: %s", r.problems()).isNotNull();
    return WorkflowValidator.validate(
        r.model(),
        ProjectMembers.of(people),
        r.source(),
        ProjectVocabulary.EMPTY,
        new WorkflowValidator.AssignmentCheck(assignments, activeOf(people)));
  }

  /**
   * 옛 시험 문서는 members 를 지정표로 옮겨 쓰므로 그 줄마다 나는 MEMBERS_DEPRECATED 경고는 뺀다 — 그 경고 자체는 따로 시험한다 ({@code
   * membersDeprecated_warns}).
   */
  private static List<WorkflowProblem> withoutDeprecated(List<WorkflowProblem> ps) {
    return ps.stream().filter(p -> !p.code().equals("MEMBERS_DEPRECATED")).toList();
  }

  private static List<WorkflowProblem> with(List<WorkflowProblem> ps, String code) {
    return ps.stream().filter(p -> p.code().equals(code)).toList();
  }

  private static int lineOf(String yaml, String marker) {
    String[] lines = yaml.split("\r?\n", -1);
    for (int i = 0; i < lines.length; i++) {
      if (lines[i].contains(marker)) {
        return i + 1;
      }
    }
    throw new AssertionError("표시를 찾지 못했다: " + marker);
  }

  /** code 문제가 정확히 이 줄에 하나 있고 심각도·nodeKey 가 맞는지 단언하고 돌려준다. */
  private static WorkflowProblem expect(
      List<WorkflowProblem> ps, String code, String severity, String nodeKey, int line) {
    List<WorkflowProblem> hits =
        ps.stream().filter(p -> p.code().equals(code) && p.line() == line).toList();
    assertThat(hits).as("%s @%d in %s", code, line, ps).hasSize(1);
    assertThat(hits.get(0).severity()).isEqualTo(severity);
    assertThat(hits.get(0).nodeKey()).isEqualTo(nodeKey);
    assertThat(hits.get(0).column()).isGreaterThanOrEqualTo(1);
    return hits.get(0);
  }

  private static WorkflowModel.Node hand(
      String key, String type, String role, Map<String, WorkflowModel.Outcome> outcomes) {
    return new WorkflowModel.Node(
        key,
        type,
        null,
        role,
        null,
        List.of(),
        List.of(),
        Map.of(),
        new LinkedHashMap<>(outcomes),
        List.of(),
        null,
        null,
        null,
        null,
        null);
  }

  private static String spec() throws IOException {
    return Files.readString(
        Path.of("src/test/resources/workflow/spec-example.yaml"), StandardCharsets.UTF_8);
  }

  @Test
  @DisplayName("사람 노드 결과에 이름이 없거나 공백뿐이면 OUTCOME_NAME_MISSING 경고, 게시는 막지 않는다")
  void humanOutcomeNameMissing_warns() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n"
                + "    type: human_task\n"
                + "    role: owner\n"
                + "    outcomes:\n"
                + "      approve: { to: end }\n"
                + "      named: { to: end, name: 승인 }\n"
                + "      blank: { to: end, name: '   ' }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validateStrict(yaml);

    assertThat(with(ps, "OUTCOME_NAME_MISSING")).hasSize(2);
    WorkflowProblem p =
        expect(ps, "OUTCOME_NAME_MISSING", "WARNING", "work", lineOf(yaml, "approve:"));
    assertThat(p.message()).contains("approve");
    // 위치는 nodes.work.outcomes.approve 키 줄·열(들여쓴 6칸 뒤 = 7열)을 가리킨다.
    assertThat(p.column()).isEqualTo(7);
    expect(ps, "OUTCOME_NAME_MISSING", "WARNING", "work", lineOf(yaml, "blank:"));
    assertThat(ps).noneMatch(x -> x.severity().equals("ERROR"));
  }

  @Test
  @DisplayName("점이 든 결과 key·80자 넘는 긴 key 도 예외 없이 그 줄에 경고한다")
  void outcomeNameMissing_dottedAndLongKeys() {
    String longKey = "k".repeat(100);
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n"
                + "    type: human_task\n"
                + "    role: owner\n"
                + "    outcomes:\n"
                + "      a.b: { to: end }\n"
                + "      "
                + longKey
                + ": { to: end }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validateStrict(yaml);

    assertThat(with(ps, "OUTCOME_NAME_MISSING")).hasSize(2);
    expect(ps, "OUTCOME_NAME_MISSING", "WARNING", "work", lineOf(yaml, "a.b:"));
    expect(ps, "OUTCOME_NAME_MISSING", "WARNING", "work", lineOf(yaml, longKey + ":"));
  }

  @Test
  @DisplayName("ask·answered 예약 결과와 에이전트 노드 결과는 이름이 없어도 경고하지 않는다")
  void outcomeNameMissing_reservedAndAgentExempt() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n"
                + "    type: human_task\n"
                + "    role: owner\n"
                + "    outcomes:\n"
                + "      ask: { to: end }\n"
                + "      answered: { to: end }\n"
                + "      _recover: { to: end }\n"
                + "  agent:\n"
                + "    type: agent_task\n"
                + "    outcomes:\n"
                + "      done: { to: end }\n"
                + END_NODE,
            START_TO_WORK);

    assertThat(with(validateStrict(yaml), "OUTCOME_NAME_MISSING")).isEmpty();
  }

  @Test
  @DisplayName("가장 작은 유효 정의는 문제가 없다")
  void minimalDocument_hasNoProblems() {
    assertThat(validate(wf(ROLES_OWNER, START_NODE + WORK + END_NODE, START_TO_WORK))).isEmpty();
  }

  @Test
  @DisplayName("없는 노드를 가리키는 to·default·onError.to·returnTo·start 는 REF_NODE_UNKNOWN")
  void unknownTarget() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  route:\n    type: decision\n    conditions:\n"
                + "      - { when: { assigneeRole: owner }, to: ghost1 }\n"
                + "    default: ghost2\n"
                + "  work:\n    type: human_task\n    role: owner\n    returnTo: ghost4\n"
                + "    onError: { to: ghost3 }\n    outcomes:\n      done: { to: end }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: ghost0 }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "REF_NODE_UNKNOWN")).hasSize(5);
    expect(ps, "REF_NODE_UNKNOWN", "ERROR", null, lineOf(yaml, "to: ghost0"));
    expect(ps, "REF_NODE_UNKNOWN", "ERROR", "route", lineOf(yaml, "to: ghost1"));
    expect(ps, "REF_NODE_UNKNOWN", "ERROR", "route", lineOf(yaml, "default: ghost2"));
    expect(ps, "REF_NODE_UNKNOWN", "ERROR", "work", lineOf(yaml, "to: ghost3"));
    assertThat(
            expect(ps, "REF_NODE_UNKNOWN", "ERROR", "work", lineOf(yaml, "returnTo: ghost4"))
                .message())
        .isEqualTo("돌아갈 노드 'ghost4' 이(가) 없습니다.");
    assertThat(with(ps, "RETURN_TO_WITHOUT_ASK")).isEmpty();
    assertThat(ps).extracting(WorkflowProblem::line).isSortedAccordingTo(Comparator.naturalOrder());
  }

  @Test
  @DisplayName("없는 역할을 가리키는 role·assignTo·assigneeRole 은 REF_ROLE_UNKNOWN, keep 은 제외")
  void unknownRole() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  route:\n    type: decision\n    conditions:\n"
                + "      - { when: { assigneeRole: ghost_d }, to: work }\n"
                + "    default: work\n"
                + "  work:\n    type: human_task\n    role: ghost_r\n"
                + "    onError:\n      to: end\n      assignTo: ghost_b\n"
                + "    outcomes:\n"
                + "      a:\n        to: end\n        assignTo: ghost_a\n"
                + "      k:\n        to: end\n        assignTo: keep\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: ghost_c }, to: route }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "REF_ROLE_UNKNOWN")).hasSize(5);
    expect(ps, "REF_ROLE_UNKNOWN", "ERROR", null, lineOf(yaml, "assigneeRole: ghost_c"));
    expect(ps, "REF_ROLE_UNKNOWN", "ERROR", "route", lineOf(yaml, "assigneeRole: ghost_d"));
    expect(ps, "REF_ROLE_UNKNOWN", "ERROR", "work", lineOf(yaml, "role: ghost_r"));
    expect(ps, "REF_ROLE_UNKNOWN", "ERROR", "work", lineOf(yaml, "assignTo: ghost_b"));
    expect(ps, "REF_ROLE_UNKNOWN", "ERROR", "work", lineOf(yaml, "assignTo: ghost_a"));
  }

  @Test
  @DisplayName("없는 shared 를 쓰면 REF_SHARED_UNKNOWN")
  void unknownShared() {
    String yaml =
        wf(
            ROLES_OWNER + "shared:\n  base: hello\n",
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    use: [base, missing]\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "REF_SHARED_UNKNOWN")).hasSize(1);
    expect(ps, "REF_SHARED_UNKNOWN", "ERROR", "work", lineOf(yaml, "use: [base, missing]"));
  }

  @Test
  @DisplayName("shared 이름에 점이 있어도 그 use 항목에 정확히 건다")
  void sharedKeyWithDot_locatesTheItem() {
    String yaml =
        wf(
            ROLES_OWNER + "shared:\n  x.y: hello\n",
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    use:\n"
                + "      - x.y\n      - x.z\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "REF_SHARED_UNKNOWN")).hasSize(1);
    expect(ps, "REF_SHARED_UNKNOWN", "ERROR", "work", lineOf(yaml, "- x.z"));
  }

  @Test
  @DisplayName("역할에 지정된 사람이 모두 활성 구성원이 아니면 그 역할 줄에 ASSIGNMENT_NO_ACTIVE 경고(WP-2230)")
  void roleAssignmentNoActive() {
    // 옛 시험(ROLE_MEMBER_NOT_IN_PROJECT)은 YAML members 를 프로젝트 구성원과 맞췄다. 이제 사람은 지정표에 있어, 지정된 사람이 지금
    // 활성이
    // 아닌 것을 역할 단위 경고로 본다.
    String yaml =
        wf(
            "roles:\n  owner:\n    members:\n      - ghost@example.com\n",
            START_NODE + WORK + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml, List.of());

    assertThat(with(ps, "ASSIGNMENT_NO_ACTIVE")).hasSize(1);
    expect(ps, "ASSIGNMENT_NO_ACTIVE", "WARNING", "work", lineOf(yaml, "  owner:"));
    assertThat(with(ps, "ASSIGNMENT_MISSING")).isEmpty();
  }

  @Test
  @DisplayName("start 노드가 0개나 2개면 START_COUNT 이고 도달 검사는 건너뛴다")
  void zeroOrTwoStarts() {
    String zero = wf(ROLES_OWNER, WORK + END_NODE, START_TO_WORK);
    List<WorkflowProblem> psZero = validate(zero);
    expect(psZero, "START_COUNT", "ERROR", null, lineOf(zero, "nodes:"));
    assertThat(with(psZero, "NODE_UNREACHABLE")).isEmpty();

    String two =
        wf(
            ROLES_OWNER,
            START_NODE + "  start2: { type: start }\n" + WORK + END_NODE,
            START_TO_WORK);
    List<WorkflowProblem> psTwo = validate(two);
    expect(psTwo, "START_COUNT", "ERROR", "start2", lineOf(two, "start2:"));
    assertThat(with(psTwo, "NODE_UNREACHABLE")).isEmpty();
  }

  @Test
  @DisplayName("최상위 start 목록이 비면 START_CONDITIONS_EMPTY, start 노드의 막다름은 따로 내지 않는다")
  void emptyStartList() {
    String yaml = wf(ROLES_OWNER, START_NODE + WORK + END_NODE, "start: []\n");

    List<WorkflowProblem> ps = validate(yaml);

    expect(ps, "START_CONDITIONS_EMPTY", "ERROR", null, lineOf(yaml, "start: []"));
    assertThat(with(ps, "NODE_DEAD_END"))
        .extracting(WorkflowProblem::nodeKey)
        .doesNotContain("start");
  }

  @Test
  @DisplayName("start 로 들어오는 연결은 START_INCOMING")
  void edgeIntoStart() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    outcomes:\n"
                + "      done: { to: end }\n      back: { to: start }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "START_INCOMING")).hasSize(1);
    expect(ps, "START_INCOMING", "ERROR", "work", lineOf(yaml, "back: { to: start }"));
  }

  @Test
  @DisplayName("end 가 없으면 END_MISSING 이고 막다름 검사는 건너뛴다")
  void noEnd() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work: { type: human_task, role: owner, outcomes: { again: { to: work } } }\n",
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    expect(ps, "END_MISSING", "ERROR", null, lineOf(yaml, "nodes:"));
    assertThat(with(ps, "NODE_DEAD_END")).isEmpty();
  }

  @Test
  @DisplayName("start 에서 닿지 않는 노드는 NODE_UNREACHABLE, onError 로만 닿는 노드는 닿는 것으로 센다")
  void unreachableNode() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    onError: { to: rescue }\n"
                + "    outcomes: { done: { to: end } }\n"
                + "  rescue: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
                + "  orphan: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "NODE_UNREACHABLE")).hasSize(1);
    expect(ps, "NODE_UNREACHABLE", "ERROR", "orphan", lineOf(yaml, "orphan:"));
  }

  @Test
  @DisplayName("end 까지 못 가는 노드는 NODE_DEAD_END, onError 로만 끝에 가는 것은 세지 않는다")
  void deadEndNode() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    outcomes:\n"
                + "      done: { to: end }\n      a: { to: stuck }\n      b: { to: fixer }\n"
                + "  stuck: { type: human_task, role: owner, outcomes: { again: { to: stuck } } }\n"
                + "  fixer:\n    type: human_task\n    role: owner\n    onError: { to: end }\n"
                + "    outcomes: { again: { to: fixer } }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "NODE_DEAD_END")).hasSize(2);
    expect(ps, "NODE_DEAD_END", "ERROR", "stuck", lineOf(yaml, "stuck: {"));
    expect(ps, "NODE_DEAD_END", "ERROR", "fixer", lineOf(yaml, "fixer:"));
  }

  @Test
  @DisplayName("default 없는 decision 은 DECISION_DEFAULT_MISSING")
  void decisionWithoutDefault() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  route:\n    type: decision\n    conditions:\n"
                + "      - { when: { assigneeRole: owner }, to: work }\n"
                + WORK
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: route }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "DECISION_DEFAULT_MISSING")).hasSize(1);
    expect(ps, "DECISION_DEFAULT_MISSING", "ERROR", "route", lineOf(yaml, "route:"));
  }

  @Test
  @DisplayName("decision 끼리만 도는 고리는 AUTO_LOOP 하나이고 maxVisits 경고를 더하지 않는다")
  void autoOnlyLoop() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  loop_a:\n    type: decision\n    conditions:\n"
                + "      - { when: { assigneeRole: owner }, to: loop_b }\n    default: loop_b\n"
                + "  loop_b:\n    type: decision\n    conditions:\n"
                + "      - { when: { assigneeRole: owner }, to: loop_a }\n    default: loop_a\n"
                + WORK
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: loop_a }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "AUTO_LOOP")).hasSize(1);
    expect(ps, "AUTO_LOOP", "ERROR", "loop_a", lineOf(yaml, "loop_a:"));
    assertThat(with(ps, "LOOP_WITHOUT_MAX_VISITS")).isEmpty();
  }

  @Test
  @DisplayName(
      "agent·human task 에 outcome 이 없으면 TASK_OUTCOME_MISSING, role 이 없는 것은 문제가 아니다(WP-2230)")
  void taskWithoutOutcomeOrRole() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  bare_agent: { type: agent_task }\n"
                + "  bare_human: { type: human_task }\n"
                + WORK
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    // TASK_ROLE_MISSING 은 지웠다 — role 도 assign 도 없는 task 는 활성 구성원 전체가 후보다.
    assertThat(with(ps, "TASK_ROLE_MISSING")).isEmpty();
    expect(ps, "TASK_OUTCOME_MISSING", "ERROR", "bare_agent", lineOf(yaml, "bare_agent:"));
    expect(ps, "TASK_OUTCOME_MISSING", "ERROR", "bare_human", lineOf(yaml, "bare_human:"));
    assertThat(with(ps, "NODE_DEAD_END"))
        .extracting(WorkflowProblem::nodeKey)
        .doesNotContain("bare_agent", "bare_human");
  }

  @Test
  @DisplayName("returnTo 가 가리킨 노드에 이 노드로 오는 ask 결과가 없으면 RETURN_TO_WITHOUT_ASK")
  void returnToWithoutAsk() {
    String answer =
        "  answer:\n    type: human_task\n    role: owner\n    returnTo: work\n"
            + "    outcomes: { done: { to: end } }\n";
    String bad = wf(ROLES_OWNER, START_NODE + WORK + answer + END_NODE, START_TO_WORK);

    List<WorkflowProblem> ps = validate(bad);

    assertThat(with(ps, "RETURN_TO_WITHOUT_ASK")).hasSize(1);
    expect(ps, "RETURN_TO_WITHOUT_ASK", "ERROR", "answer", lineOf(bad, "returnTo: work"));
    assertThat(with(ps, "RETURN_TO_WITHOUT_ASK").get(0).message())
        .isEqualTo("돌아갈 노드 'work' 에 이 노드로 오는 질문 경로가 없습니다.");

    String work =
        "  work:\n    type: agent_task\n    role: owner\n    outcomes:\n"
            + "      done: { to: end }\n      ask: { to: answer }\n";
    String good = wf(ROLES_OWNER, START_NODE + work + answer + END_NODE, START_TO_WORK);
    assertThat(with(validate(good), "RETURN_TO_WITHOUT_ASK")).isEmpty();
  }

  @Test
  @DisplayName("돌아갈 노드에 name 이 있으면 문구가 영어 키 없이 그 이름으로 부른다")
  void returnToWithoutAsk_namedTarget_usesNodeName() {
    String message = returnToWithoutAskMessage("기획");

    assertThat(message).isEqualTo("돌아갈 노드 「기획」 에 이 노드로 오는 질문 경로가 없습니다.");
    assertThat(message).doesNotContain("returnTo", "ask");
  }

  @Test
  @DisplayName("돌아갈 노드의 name 이 공백뿐이면 키로 부른다")
  void returnToWithoutAsk_blankName_fallsBackToKey() {
    assertThat(returnToWithoutAskMessage("\"   \""))
        .isEqualTo("돌아갈 노드 'work' 에 이 노드로 오는 질문 경로가 없습니다.");
  }

  /** 돌아갈 노드 work 의 name 만 바꿔(ask 결과 없음) RETURN_TO_WITHOUT_ASK 문구를 돌려준다. */
  private static String returnToWithoutAskMessage(String workName) {
    String work =
        "  work: { type: human_task, name: "
            + workName
            + ", role: owner, outcomes: { done: { to: end, name: 완료 } } }\n";
    String answer =
        "  answer:\n    type: human_task\n    role: owner\n    returnTo: work\n"
            + "    outcomes: { done: { to: end } }\n";
    String yaml = wf(ROLES_OWNER, START_NODE + work + answer + END_NODE, START_TO_WORK);
    return with(validate(yaml), "RETURN_TO_WITHOUT_ASK").get(0).message();
  }

  @Test
  @DisplayName("wait·fork·join 은 NODE_TYPE_RESERVED(아직 지원하지 않음)이고 그 노드에는 종류 문제만 낸다")
  void reservedTypeWait_isError() {
    for (String type : List.of("wait", "fork", "join")) {
      String yaml =
          wf(
              ROLES_OWNER,
              START_NODE
                  + "  pause: { type: "
                  + type
                  + ", role: owner, outcomes: { again: { to: pause } } }\n"
                  + WORK
                  + END_NODE,
              START_TO_WORK);

      List<WorkflowProblem> ps = validate(yaml);

      WorkflowProblem p =
          expect(ps, "NODE_TYPE_RESERVED", "ERROR", "pause", lineOf(yaml, "pause:"));
      assertThat(p.message()).contains("아직 지원하지 않음");
      assertThat(with(ps, "NODE_FIELD_NOT_ALLOWED")).isEmpty();
      assertThat(with(ps, "NODE_DEAD_END")).isEmpty();
    }
  }

  @Test
  @DisplayName("모르는 종류와 type 이 없는 노드는 NODE_TYPE_UNKNOWN")
  void unknownType() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE + "  odd: { type: teleport, role: owner }\n" + WORK + END_NODE,
            START_TO_WORK);
    List<WorkflowProblem> ps = validate(yaml);
    assertThat(with(ps, "NODE_TYPE_UNKNOWN")).hasSize(1);
    expect(ps, "NODE_TYPE_UNKNOWN", "ERROR", "odd", lineOf(yaml, "odd:"));
    assertThat(with(ps, "NODE_FIELD_NOT_ALLOWED")).isEmpty();

    // type 이 아예 없는 노드는 파서가 막으므로 손으로 만든 모델로 확인한다(널 안전).
    LinkedHashMap<String, WorkflowModel.Node> nodes = new LinkedHashMap<>();
    nodes.put("blank", hand("blank", null, null, Map.of()));
    WorkflowModel m =
        new WorkflowModel("genia/workflow@1", "t", Map.of(), Map.of(), nodes, List.of(), Map.of());
    List<WorkflowProblem> manual = lenient(m, ProjectMembers.of(List.of()));
    assertThat(with(manual, "NODE_TYPE_UNKNOWN")).hasSize(1);
    assertThat(with(manual, "NODE_TYPE_UNKNOWN").get(0).nodeKey()).isEqualTo("blank");
  }

  @Test
  @DisplayName("종류에 없는 필드는 NODE_FIELD_NOT_ALLOWED(ask 포함)")
  void fieldNotAllowedForType() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
                + "  agt:\n    type: agent_task\n    role: owner\n    returnTo: work\n"
                + "    outcomes: { done: { to: end } }\n"
                + "  hum:\n    type: human_task\n    role: owner\n    ask: { role: owner }\n"
                + "    outcomes: { done: { to: end } }\n"
                + "  end:\n    type: end\n    role: owner\n",
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "NODE_FIELD_NOT_ALLOWED")).hasSize(3);
    expect(ps, "NODE_FIELD_NOT_ALLOWED", "ERROR", "agt", lineOf(yaml, "returnTo: work"));
    expect(ps, "NODE_FIELD_NOT_ALLOWED", "ERROR", "hum", lineOf(yaml, "ask: { role: owner }"));
    expect(ps, "NODE_FIELD_NOT_ALLOWED", "ERROR", "end", lineOf(yaml, "  end:") + 2);
  }

  @Test
  @DisplayName("노드 role 인 역할에 지정이 없으면 역할마다 ASSIGNMENT_MISSING 하나(첫 노드, ERROR)")
  void usedRoleWithoutMembers() {
    String yaml =
        wf(
            ROLES_OWNER + "  idle: { members: [] }\n",
            START_NODE
                + "  work: { type: human_task, role: owner, outcomes: { a: { to: w1 }, b: { to: w2 } } }\n"
                + "  w1: { type: human_task, role: idle, outcomes: { done: { to: end } } }\n"
                + "  w2: { type: human_task, role: idle, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "ASSIGNMENT_MISSING")).hasSize(1);
    expect(ps, "ASSIGNMENT_MISSING", "ERROR", "w1", lineOf(yaml, "idle:"));
  }

  @Test
  @DisplayName("outcome·onError 의 assignTo 역할과 도착 task 역할이 겹치지 않으면 ASSIGNEE_OUTSIDE_TARGET_ROLE")
  void assignToOutsideTargetRole() {
    String yaml =
        wf(
            ROLES_OWNER + "  dev: { members: [dev@example.com] }\n",
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    outcomes:\n"
                + "      done: { to: end }\n"
                + "      hand:\n        to: dev_task\n        assignTo: owner\n"
                + "  dev_task:\n    type: human_task\n    role: dev\n"
                + "    onError:\n      to: work\n      assignTo: dev\n"
                + "    outcomes:\n      done: { to: end }\n      back: { to: work, assignTo: keep }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "ASSIGNEE_OUTSIDE_TARGET_ROLE")).hasSize(2);
    expect(ps, "ASSIGNEE_OUTSIDE_TARGET_ROLE", "ERROR", "work", lineOf(yaml, "assignTo: owner"));
    expect(ps, "ASSIGNEE_OUTSIDE_TARGET_ROLE", "ERROR", "dev_task", lineOf(yaml, "assignTo: dev"));
  }

  @Test
  @DisplayName("start 의 assigneeRole 과 도착 task 역할이 겹치지 않으면 ASSIGNEE_OUTSIDE_TARGET_ROLE")
  void startRoleOutsideTargetRole() {
    String yaml =
        wf(
            ROLES_OWNER + "  dev: { members: [dev@example.com] }\n",
            START_NODE
                + "  dev_task: { type: human_task, role: dev, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: dev_task }\n"
                + "  - { when: { assigneeRole: dev }, to: dev_task }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "ASSIGNEE_OUTSIDE_TARGET_ROLE")).hasSize(1);
    expect(ps, "ASSIGNEE_OUTSIDE_TARGET_ROLE", "ERROR", null, lineOf(yaml, "assigneeRole: owner"));
  }

  @Test
  @DisplayName("어디서도 쓰이지 않는 역할은 ROLE_UNUSED 경고")
  void unusedRole() {
    String yaml =
        wf(
            ROLES_OWNER + "  spare: { members: [spare@example.com] }\n",
            START_NODE + WORK + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "ROLE_UNUSED")).hasSize(1);
    expect(ps, "ROLE_UNUSED", "WARNING", null, lineOf(yaml, "spare:"));
  }

  @Test
  @DisplayName("maxVisits 없는 되돌아가는 고리는 LOOP_WITHOUT_MAX_VISITS 경고(고리마다 하나, 첫 노드)")
  void backEdgeWithoutMaxVisits() {
    String ping =
        "  ping:\n    type: human_task\n    role: owner\n    outcomes:\n"
            + "      next: { to: pong }\n      done: { to: end }\n";
    String pong =
        "  pong:\n    type: human_task\n    role: owner\n    outcomes:\n      back: { to: ping }\n";
    String start = "start:\n  - { when: { assigneeRole: owner }, to: ping }\n";

    String yaml = wf(ROLES_OWNER, START_NODE + ping + pong + END_NODE, start);
    List<WorkflowProblem> ps = validate(yaml);
    assertThat(with(ps, "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
    expect(ps, "LOOP_WITHOUT_MAX_VISITS", "WARNING", "ping", lineOf(yaml, "ping:"));

    String guarded =
        wf(ROLES_OWNER, START_NODE + ping + pong + "    maxVisits: 2\n" + END_NODE, start);
    assertThat(with(validate(guarded), "LOOP_WITHOUT_MAX_VISITS")).isEmpty();

    String self =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  ping:\n    type: human_task\n    role: owner\n    outcomes:\n"
                + "      again: { to: ping }\n      done: { to: end }\n"
                + END_NODE,
            start);
    assertThat(with(validate(self), "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
  }

  @Test
  @DisplayName("human_task 로 가는 ask 결과가 없는 agent_task 는 ASK_PATH_MISSING 경고")
  void agentNodeWithoutAsk() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work: { type: agent_task, role: owner, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);
    List<WorkflowProblem> ps = validate(yaml);
    assertThat(with(ps, "ASK_PATH_MISSING")).hasSize(1);
    expect(ps, "ASK_PATH_MISSING", "WARNING", "work", lineOf(yaml, "work:"));

    String asked =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: agent_task\n    role: owner\n    ask: { role: owner }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(with(validate(asked), "ASK_PATH_MISSING")).isEmpty();
  }

  @Test
  @DisplayName("local-repo 가 필요한데 담당 역할에 내부 AI 가 있으면 CAPABILITY_MISSING 경고")
  void requiresCapabilityMissing() {
    String yaml =
        wf(
            "roles:\n  bot: { members: [bot@example.com] }\n",
            START_NODE
                + "  coder:\n    type: agent_task\n    role: bot\n    requires:\n      - local-repo\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: bot }, to: coder }\n");

    List<WorkflowProblem> internal =
        validate(
            yaml, (List.of(new ProjectMembers.Member("bot@example.com", "AGENT", "INTERNAL"))));
    assertThat(with(internal, "CAPABILITY_MISSING")).hasSize(1);
    expect(internal, "CAPABILITY_MISSING", "WARNING", "coder", lineOf(yaml, "- local-repo"));
    assertThat(with(internal, "CAPABILITY_MISSING").get(0).message())
        .isEqualTo("bot@example.com은(는) 저장소를 쓸 수 없습니다")
        .doesNotContain("local-repo");

    List<WorkflowProblem> named =
        validate(
            yaml,
            (List.of(
                new ProjectMembers.Member("bot@example.com", "AGENT", "INTERNAL", "AI 기획자03"))));
    assertThat(with(named, "CAPABILITY_MISSING").get(0).message())
        .isEqualTo("AI 기획자03은(는) 저장소를 쓸 수 없습니다");

    String two = yaml.replace("members: [bot@example.com]", "members: [a@x.com, b@x.com]");
    List<WorkflowProblem> both =
        validate(
            two,
            (List.of(
                new ProjectMembers.Member("a@x.com", "AGENT", "INTERNAL", "A"),
                new ProjectMembers.Member("b@x.com", "AGENT", "INTERNAL", "B"))));
    assertThat(with(both, "CAPABILITY_MISSING")).hasSize(1);
    assertThat(with(both, "CAPABILITY_MISSING").get(0).message())
        .isEqualTo("A, B은(는) 저장소를 쓸 수 없습니다");

    // 한글 이름은 마지막 글자 받침으로 은/는 을 고른다(WP-2179)
    List<WorkflowProblem> noFinal =
        validate(
            yaml,
            (List.of(new ProjectMembers.Member("bot@example.com", "AGENT", "INTERNAL", "코디"))));
    assertThat(with(noFinal, "CAPABILITY_MISSING").get(0).message()).isEqualTo("코디는 저장소를 쓸 수 없습니다");
    List<WorkflowProblem> withFinal =
        validate(
            yaml,
            (List.of(new ProjectMembers.Member("bot@example.com", "AGENT", "INTERNAL", "기획봇"))));
    assertThat(with(withFinal, "CAPABILITY_MISSING").get(0).message())
        .isEqualTo("기획봇은 저장소를 쓸 수 없습니다");

    List<WorkflowProblem> external =
        validate(
            yaml, (List.of(new ProjectMembers.Member("bot@example.com", "AGENT", "EXTERNAL"))));
    assertThat(with(external, "CAPABILITY_MISSING")).isEmpty();
  }

  @Test
  @DisplayName("역할·직접 지정이 없는 task(후보 = 활성 구성원 전체)도 내부 AI 가 있으면 CAPABILITY_MISSING 경고")
  void requiresCapabilityMissing_unassignedNode() {
    String yaml =
        wf(
            "roles:\n  other: { name: 기타 }\n",
            START_NODE
                + "  coder:\n    type: agent_task\n    requires:\n      - local-repo\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: other }, to: coder }\n");

    List<WorkflowProblem> internal =
        validate(
            yaml, List.of(new ProjectMembers.Member("bot@example.com", "AGENT", "INTERNAL", "코디")));

    assertThat(with(internal, "CAPABILITY_MISSING")).hasSize(1);
    assertThat(with(internal, "CAPABILITY_MISSING").get(0).message())
        .isEqualTo("코디는 저장소를 쓸 수 없습니다");
  }

  @Test
  @DisplayName("local-repo 밖의 requires 는 CAPABILITY_UNKNOWN 경고")
  void unknownCapability() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: agent_task\n    role: owner\n    requires: [local-repo, gpu]\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "CAPABILITY_UNKNOWN")).hasSize(1);
    expect(
        ps, "CAPABILITY_UNKNOWN", "WARNING", "work", lineOf(yaml, "requires: [local-repo, gpu]"));
    // 문구는 능력을 「저장소 사용」으로 말하고 적을 값(local-repo)을 알려 준다(WP-2179 리뷰)
    assertThat(with(ps, "CAPABILITY_UNKNOWN").get(0).message())
        .contains("'gpu'", "「저장소 사용」", "local-repo");
  }

  private static List<String> warningKeys(List<WorkflowProblem> ps) {
    return ps.stream()
        .map(p -> p.severity() + ":" + p.code() + ":" + p.nodeKey())
        .sorted()
        .toList();
  }

  private static final List<String> SPEC_WARNINGS =
      List.of(
          "WARNING:ASK_PATH_MISSING:plan",
          "WARNING:ASK_PATH_MISSING:review",
          "WARNING:ASK_PATH_MISSING:triage",
          "WARNING:LOOP_WITHOUT_MAX_VISITS:plan");

  @Test
  @DisplayName("상위 설계 예시는 ERROR 0, 경고는 ask 경로 triage·plan·review 와 plan 고리 하나뿐")
  void specExample_onlyExpectedWarnings() throws IOException {
    // 예시 정의의 사람 결과는 모두 이름이 있어 OUTCOME_NAME_MISSING 이 없어야 하므로 거르지 않는 검증을 쓴다.
    List<WorkflowProblem> ps = validateStrict(spec());

    assertThat(ps).noneMatch(p -> p.severity().equals("ERROR"));
    assertThat(warningKeys(ps)).containsExactlyElementsOf(SPEC_WARNINGS);
  }

  @Test
  @DisplayName("ask 줄임으로 쓴 예시도 같은 경고를 낸다")
  void specExampleWithShorthand_sameWarnings() throws IOException {
    String spec = spec();
    String[] lines = spec.split("\n", -1);
    List<String> out = new ArrayList<>();
    boolean skipping = false;
    for (String line : lines) {
      if (line.startsWith("  dev_ask:")) {
        skipping = true;
      } else if (skipping && line.startsWith("  review:")) {
        skipping = false;
      }
      if (skipping || line.contains("ask:       { to: dev_ask")) {
        continue;
      }
      out.add(line);
      if (line.startsWith("    onError: { to: triage")) {
        out.add("    ask: { role: owner }");
      }
    }
    String yaml = String.join("\n", out);
    assertThat(yaml).contains("ask: { role: owner }").doesNotContain("dev_ask:");

    List<WorkflowProblem> ps = validateStrict(yaml);

    assertThat(ps).noneMatch(p -> p.severity().equals("ERROR"));
    assertThat(warningKeys(ps)).containsExactlyElementsOf(SPEC_WARNINGS);
  }

  @Test
  @DisplayName("고리 경고 수는 노드 정의 순서와 무관하다")
  void loopWarning_independentOfNodeOrder() {
    String ping =
        "  ping:\n    type: human_task\n    role: owner\n    outcomes:\n"
            + "      next: { to: pong }\n      done: { to: end }\n";
    String pong =
        "  pong:\n    type: human_task\n    role: owner\n    outcomes:\n      back: { to: ping }\n";
    String start = "start:\n  - { when: { assigneeRole: owner }, to: ping }\n";

    List<WorkflowProblem> forward =
        validate(wf(ROLES_OWNER, START_NODE + ping + pong + END_NODE, start));
    List<WorkflowProblem> reversed =
        validate(wf(ROLES_OWNER, END_NODE + pong + ping + START_NODE, start));

    assertThat(with(forward, "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
    assertThat(with(reversed, "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
    assertThat(with(reversed, "LOOP_WITHOUT_MAX_VISITS").get(0).nodeKey()).isEqualTo("pong");
  }

  @Test
  @DisplayName("구성원 조회표는 username 대소문자를 가리지 않는다(일정 이슈 담당·내부 AI 판정)")
  void memberUsername_caseInsensitive() {
    // 옛 시험의 YAML members 대소문자 해석 부분은 지웠다 — 역할 사람은 지정표의 사용자 id 라 이름 해석이 없다(WP-2230).
    ProjectMembers pm =
        ProjectMembers.of(List.of(new ProjectMembers.Member("Owner@Example.com", "USER", null)));
    assertThat(pm.find("OWNER@example.COM")).isPresent();
    assertThat(pm.find("other@example.com")).isEmpty();
  }

  @Test
  @DisplayName("returnTo 로 질문 노드에서 돌아오는 선은 되돌림 고리로 세지 않는다")
  void returnPathVisit_notALoop() {
    String dev =
        "  dev:\n    type: agent_task\n    role: owner\n    outcomes:\n"
            + "      done: { to: end }\n      ask: { to: dev_ask }\n";
    String start = "start:\n  - { when: { assigneeRole: owner }, to: dev }\n";
    String returning =
        "  dev_ask:\n    type: human_task\n    role: owner\n    returnTo: dev\n"
            + "    outcomes:\n      answered: { to: dev }\n";
    String plain =
        "  dev_ask:\n    type: human_task\n    role: owner\n    outcomes:\n"
            + "      answered: { to: dev }\n";

    List<WorkflowProblem> ps =
        validate(wf(ROLES_OWNER, START_NODE + dev + returning + END_NODE, start));
    assertThat(with(ps, "LOOP_WITHOUT_MAX_VISITS")).isEmpty();

    List<WorkflowProblem> noReturn =
        validate(wf(ROLES_OWNER, START_NODE + dev + plain + END_NODE, start));
    assertThat(with(noReturn, "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
  }

  @Test
  @DisplayName("ask 줄임이 없는 역할을 가리키면 같은 줄·같은 역할은 문제 하나, 위치표가 비면 노드별로 따로")
  void askShorthandUnknownRole_reportedOnce() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  dev:\n    type: agent_task\n    role: owner\n    ask: { role: ghost }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: dev }\n");

    List<WorkflowProblem> ps = validate(yaml);
    assertThat(with(ps, "REF_ROLE_UNKNOWN")).hasSize(1);
    expect(ps, "REF_ROLE_UNKNOWN", "ERROR", "dev", lineOf(yaml, "ask: { role: ghost }"));

    ParseResult r = WorkflowYamlParser.parse(yaml);
    List<WorkflowProblem> blind = lenient(r.model(), everyone(r.model()), SourceMap.empty());
    assertThat(with(blind, "REF_ROLE_UNKNOWN"))
        .extracting(WorkflowProblem::nodeKey)
        .containsExactlyInAnyOrder("dev", "dev_ask");
  }

  @Test
  @DisplayName("경고가 100건을 넘어도 ERROR 는 남고, 같은 심각도는 100건에서 멈춘다")
  void problemCaps_keepErrorsAmongManyWarnings() {
    StringBuilder roles = new StringBuilder(ROLES_OWNER);
    for (int i = 0; i < 150; i++) {
      roles
          .append("  spare")
          .append(i)
          .append(": { members: [s")
          .append(i)
          .append("@example.com] }\n");
    }
    String yaml =
        wf(
            roles.toString() + "shared:\n  base: hello\n",
            START_NODE
                + "  work: { type: human_task, role: owner, use: [missing], outcomes: { done: { to: end, name: 완료 } } }\n"
                + END_NODE,
            START_TO_WORK);

    // 건수 상한은 MEMBERS_DEPRECATED 까지 센 그대로 본다.
    List<WorkflowProblem> ps = validateAll(yaml);

    assertThat(ps.stream().filter(p -> p.severity().equals("ERROR"))).hasSize(1);
    assertThat(ps.stream().filter(p -> p.severity().equals("WARNING"))).hasSize(100);

    StringBuilder uses = new StringBuilder();
    for (int i = 0; i < 130; i++) {
      uses.append("m").append(i).append(i < 129 ? ", " : "");
    }
    String many =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work: { type: human_task, role: owner, use: ["
                + uses
                + "], outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(validate(many).stream().filter(p -> p.severity().equals("ERROR"))).hasSize(100);
  }

  @Test
  @DisplayName("문구에 되비추는 글은 80자, 문구는 500자, nodeKey 는 100자 안이다")
  void echoedTextIsBounded() {
    String longName = "g".repeat(400);
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work: { type: human_task, role: owner, outcomes: { done: { to: "
                + longName
                + " } } }\n"
                + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    WorkflowProblem p = with(ps, "REF_NODE_UNKNOWN").get(0);
    assertThat(p.message().length()).isLessThanOrEqualTo(500);
    assertThat(p.message()).doesNotContain("g".repeat(81)).contains("…");

    LinkedHashMap<String, WorkflowModel.Node> nodes = new LinkedHashMap<>();
    String longKey = "k".repeat(300);
    nodes.put(longKey, hand(longKey, "wait", null, Map.of()));
    WorkflowModel m =
        new WorkflowModel("genia/workflow@1", "t", Map.of(), Map.of(), nodes, List.of(), Map.of());
    WorkflowProblem reserved =
        with(lenient(m, ProjectMembers.of(List.of())), "NODE_TYPE_RESERVED").get(0);
    assertThat(reserved.nodeKey().length()).isLessThanOrEqualTo(100);
    assertThat(reserved.message().length()).isLessThanOrEqualTo(500);
  }

  @Test
  @DisplayName("노드 수만 개의 긴 사슬도 스택 없이 끝나고 고리 경고 하나를 낸다")
  void longChain_completesWithoutStackOverflow() {
    int count = 20_000;
    LinkedHashMap<String, WorkflowModel.Node> nodes = new LinkedHashMap<>();
    nodes.put("start", hand("start", "start", null, Map.of()));
    for (int i = 0; i < count; i++) {
      String next = i == count - 1 ? "end" : "n" + (i + 1);
      Map<String, WorkflowModel.Outcome> outcomes = new LinkedHashMap<>();
      outcomes.put("next", new WorkflowModel.Outcome("next", next, null, false, "다음"));
      if (i == count - 1) {
        outcomes.put("again", new WorkflowModel.Outcome("again", "n0", null, false, "다시"));
      }
      nodes.put("n" + i, hand("n" + i, "human_task", "owner", outcomes));
    }
    nodes.put("end", hand("end", "end", null, Map.of()));
    WorkflowModel m =
        new WorkflowModel(
            "genia/workflow@1",
            "t",
            Map.of("owner", new WorkflowModel.Role("owner", null, List.of("owner@example.com"))),
            Map.of(),
            nodes,
            List.of(new WorkflowModel.Condition("owner", null, null, null, "n0")),
            Map.of());

    List<WorkflowProblem> ps = lenient(m, everyone(m));

    assertThat(ps).noneMatch(p -> p.severity().equals("ERROR"));
    assertThat(with(ps, "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
    assertThat(with(ps, "LOOP_WITHOUT_MAX_VISITS").get(0).nodeKey()).isEqualTo("n0");
  }

  @Test
  @DisplayName("start 노드가 둘이면 start 목록은 선으로 넣지 않는다: 목록 때문의 AUTO_LOOP·막다름이 없다")
  void twoStarts_listIsNotAGraphEdge() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE + "  start2: { type: start }\n" + WORK + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: start }\n"
                + "  - { when: { assigneeRole: owner }, to: work }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "START_COUNT")).hasSize(1);
    assertThat(with(ps, "START_INCOMING")).hasSize(1);
    assertThat(with(ps, "AUTO_LOOP")).isEmpty();
    assertThat(with(ps, "NODE_DEAD_END")).isEmpty();
  }

  /** 담당 역할이 비어 있는 이동 문서(assignTo 가 가리키는 nobody 는 어느 노드의 role 도 아니다). */
  private static String emptyAssignRoleDoc(String workExtra, String startList) {
    return wf(
        ROLES_OWNER + "  nobody: { members: [] }\n",
        START_NODE
            + "  w:\n    type: human_task\n    role: owner\n"
            + workExtra
            + "  w2: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
            + END_NODE,
        startList);
  }

  @Test
  @DisplayName("지정 없는 역할로 보내는 이동은 겹침 ERROR 대신 ASSIGNMENT_MISSING(outcome·onError·start, 게시 ERROR)")
  void emptyAssignRole_isRejectedMove() {
    // 옛 시험은 ASSIGNEE_OUTSIDE_TARGET_ROLE 을 봤다. 이제 보내는 역할에 지정이 없으면 지정 없음 하나로 말한다(WP-2230 리뷰).
    String toW = "start:\n  - { when: { assigneeRole: owner }, to: w }\n";

    String outcome =
        emptyAssignRoleDoc(
            "    outcomes:\n      next:\n        to: w2\n        assignTo: nobody\n", toW);
    List<WorkflowProblem> byOutcome = validate(outcome);
    expect(byOutcome, "ASSIGNMENT_MISSING", "ERROR", "w", lineOf(outcome, "  nobody:"));
    assertThat(with(byOutcome, "ASSIGNEE_OUTSIDE_TARGET_ROLE")).isEmpty();

    String onError =
        emptyAssignRoleDoc(
            "    onError:\n      to: w2\n      assignTo: nobody\n"
                + "    outcomes: { done: { to: end } }\n",
            toW);
    expect(validate(onError), "ASSIGNMENT_MISSING", "ERROR", "w", lineOf(onError, "  nobody:"));

    String start =
        emptyAssignRoleDoc(
            "    outcomes: { done: { to: end } }\n",
            "start:\n  - { when: { assigneeRole: nobody }, to: w }\n");
    expect(validate(start), "ASSIGNMENT_MISSING", "ERROR", null, lineOf(start, "  nobody:"));
  }

  @Test
  @DisplayName(
      "보내는 역할에 지정이 없고 어느 노드의 role 이기도 하면 ASSIGNMENT_MISSING 이 말하므로 겹침은 따로 내지 않는다(노드 순서 무관)")
  void emptyAssignRoleUsedAsNodeRole_leftToRoleEmpty() {
    String yaml =
        wf(
            ROLES_OWNER + "  nobody: { members: [] }\n",
            START_NODE
                + "  w:\n    type: human_task\n    role: owner\n    outcomes:\n"
                + "      next: { to: w2, assignTo: nobody }\n"
                + "  w2: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
                + "  late: { type: human_task, role: nobody, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK.replace("to: work", "to: w"));

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "ASSIGNMENT_MISSING")).hasSize(1);
    assertThat(with(ps, "ASSIGNEE_OUTSIDE_TARGET_ROLE")).isEmpty();
  }

  @Test
  @DisplayName("경고가 100건을 넘은 뒤 구조 검사에서 나오는 ERROR 도 남는다")
  void problemCaps_keepErrorFoundAfterWarnings() {
    StringBuilder roles = new StringBuilder(ROLES_OWNER);
    for (int i = 0; i < 150; i++) {
      roles
          .append("  spare")
          .append(i)
          .append(": { members: [s")
          .append(i)
          .append("@example.com] }\n");
    }
    String yaml =
        wf(
            roles.toString(),
            START_NODE
                + WORK
                + "  orphan: { type: human_task, role: owner, outcomes: { done: { to: end, name: 완료 } } }\n"
                + END_NODE,
            START_TO_WORK);

    // 건수 상한은 MEMBERS_DEPRECATED 까지 센 그대로 본다.
    List<WorkflowProblem> ps = validateAll(yaml);

    assertThat(ps.stream().filter(p -> p.severity().equals("WARNING"))).hasSize(100);
    assertThat(with(ps, "NODE_UNREACHABLE")).hasSize(1);
  }

  @Test
  @DisplayName("returnTo 노드의 ask 결과가 다른 노드로 가면 RETURN_TO_WITHOUT_ASK")
  void returnToWithAskPointingElsewhere() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  x:\n    type: agent_task\n    role: owner\n    outcomes:\n"
                + "      done: { to: end }\n      ask: { to: other }\n"
                + "  other: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
                + "  h:\n    type: human_task\n    role: owner\n    returnTo: x\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: x }\n");

    List<WorkflowProblem> ps = validate(yaml);

    expect(ps, "RETURN_TO_WITHOUT_ASK", "ERROR", "h", lineOf(yaml, "returnTo: x"));
  }

  @Test
  @DisplayName("decision 이 조건만으로, 또는 default 만으로 자기에게 돌아오는 고리도 AUTO_LOOP")
  void autoLoop_throughConditionOnlyOrDefaultOnly() {
    String start = "start:\n  - { when: { assigneeRole: owner }, to: d }\n";
    String viaCondition =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  d:\n    type: decision\n    conditions:\n"
                + "      - { when: { assigneeRole: owner }, to: d }\n    default: end\n"
                + END_NODE,
            start);
    assertThat(with(validate(viaCondition), "AUTO_LOOP")).hasSize(1);

    String viaDefault =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  d:\n    type: decision\n    conditions:\n"
                + "      - { when: { assigneeRole: owner }, to: end }\n    default: d\n"
                + END_NODE,
            start);
    assertThat(with(validate(viaDefault), "AUTO_LOOP")).hasSize(1);
  }

  @Test
  @DisplayName("returnTo 노드의 다른 결과가 만드는 고리는 경고를 잃지 않는다(returnTo 로 가는 선만 뺀다)")
  void returnTo_onlyRemovesTheEdgeToReturnTarget() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  dev:\n    type: agent_task\n    role: owner\n    outcomes:\n"
                + "      done: { to: end }\n      ask: { to: q }\n"
                + "  q:\n    type: human_task\n    role: owner\n    returnTo: dev\n    outcomes:\n"
                + "      answered: { to: dev }\n      again: { to: q }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: dev }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
    assertThat(with(ps, "LOOP_WITHOUT_MAX_VISITS").get(0).nodeKey()).isEqualTo("q");
  }

  @Test
  @DisplayName("사람(USER)은 런타임 값이 INTERNAL 이어도 CAPABILITY_MISSING 을 내지 않는다")
  void requiresCapability_ignoresHumanWithInternalRuntime() {
    String yaml =
        wf(
            "roles:\n  bot: { members: [bot@example.com] }\n",
            START_NODE
                + "  coder:\n    type: agent_task\n    role: bot\n    requires: [local-repo]\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: bot }, to: coder }\n");

    List<WorkflowProblem> ps =
        validate(yaml, (List.of(new ProjectMembers.Member("bot@example.com", "USER", "INTERNAL"))));

    assertThat(with(ps, "CAPABILITY_MISSING")).isEmpty();
  }

  // ───────────────────────── 조건의 context ─────────────────────────

  /** 출력 다섯 개를 가진 plan 뒤의 decision 이 {@code context}·{@code equals} 조건 하나를 보는 정의(다른 문제는 없다). */
  private static String contextDoc(String context, String equals) {
    return wf(
        ROLES_OWNER,
        START_NODE
            + "  plan:\n    type: human_task\n    role: owner\n    outputs:\n"
            + "      doc: { type: url }\n      memo: { type: string }\n"
            + "      count: { type: number }\n      ok: { type: boolean }\n"
            + "      report.final.url: { type: string }\n"
            + "    outcomes: { done: { to: route } }\n"
            + "  route:\n    type: decision\n    conditions:\n"
            + "      - when:\n          context: "
            + context
            + "\n          equals: "
            + equals
            + "\n        to: end\n    default: end\n"
            + END_NODE,
        "start:\n  - { when: { assigneeRole: owner }, to: plan }\n");
  }

  @Test
  @DisplayName("있는 노드의 있는 출력을 가리키는 context 는 문제가 없다(출력 이름의 점 포함)")
  void contextRef_known() {
    assertThat(validate(contextDoc("plan.memo", "x"))).isEmpty();
    assertThat(validate(contextDoc("plan.report.final.url", "x"))).isEmpty();
  }

  @Test
  @DisplayName("없는 노드·없는 출력·점 없음·한쪽이 빈 context 는 그 context 자리에 REF_CONTEXT_UNKNOWN 하나뿐")
  void contextRef_unknown() {
    for (String ref :
        List.of(
            "ghost.doc", // 없는 노드
            "Plan.doc", // 노드 키는 대소문자를 가린다
            "plan.nope", // 없는 출력
            "plan.Doc", // 출력 이름도 대소문자를 가린다
            "route.doc", // 출력이 없는 노드
            "plan.doc.extra", // 첫 점에서만 나눈다
            "plan.report", // 점 든 출력 이름의 앞부분
            "plan.report.final", // 마지막 점에서 나누지 않는다
            "plan", // 점 없음
            "\"\"",
            ".doc", // 노드가 빔
            "plan.", // 출력이 빔
            ".")) {
      // equals 의 형이 무엇이든 못 찾은 참조에는 형 경고를 더하지 않는다.
      String yaml = contextDoc(ref, "5");

      List<WorkflowProblem> ps = validate(yaml);

      assertThat(ps)
          .as("context %s", ref)
          .extracting(WorkflowProblem::code)
          .containsExactly("REF_CONTEXT_UNKNOWN");
      WorkflowProblem p =
          expect(ps, "REF_CONTEXT_UNKNOWN", "ERROR", "route", lineOf(yaml, "context: "));
      assertThat(p.column()).isEqualTo("          ".length() + 1);
      assertThat(p.message()).containsPattern("[가-힣]");
    }
  }

  @Test
  @DisplayName("context 문제는 한 줄에 쓴 조건에서도 그 번째 조건의 키 자리(UTF-16 열)에 건다")
  void contextRef_locatesTheCondition() {
    String good = "      - { when: { context: plan.ok, equals: true }, to: end }\n";
    String typo = "      - { to: end, when: { equals: \"😀\", context: plan.no } }\n";
    String mismatch = "      - { when: { context: plan.ok, equals: 7 }, to: end }\n";
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  plan:\n    type: human_task\n    role: owner\n"
                + "    outputs: { ok: { type: boolean } }\n"
                + "    outcomes: { done: { to: route } }\n"
                + "  route:\n    type: decision\n    conditions:\n"
                + good
                + typo
                + mismatch
                + "    default: end\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: plan }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps).hasSize(2);
    WorkflowProblem unknown =
        expect(ps, "REF_CONTEXT_UNKNOWN", "ERROR", "route", lineOf(yaml, "context: plan.no "));
    assertThat(unknown.column()).isEqualTo(typo.indexOf("context:") + 1);
    WorkflowProblem wrongType =
        expect(ps, "CONTEXT_TYPE_MISMATCH", "WARNING", "route", lineOf(yaml, "equals: 7"));
    assertThat(wrongType.column()).isEqualTo(mismatch.indexOf("equals:") + 1);
  }

  @Test
  @DisplayName("equals 의 형이 출력 형과 맞으면 경고하지 않는다")
  void contextType_matches() {
    for (List<String> c :
        List.of(
            List.of("memo", "\"5\""),
            List.of("memo", "\"true\""),
            List.of("memo", "yes"),
            List.of("memo", "1e400"), // 넘치는 수는 글로 읽힌다
            // 빈 글 「""」은 형은 맞지만 빈 값 경고(CONTEXT_VALUE_INVALID)를 낸다 — equalsBlankValueWarns 가 본다
            List.of("count", "5"),
            List.of("count", "-0"),
            List.of("count", "1.5"),
            List.of("count", "1e3"),
            List.of("ok", "true"),
            List.of("ok", "false"))) {
      assertThat(validate(contextDoc("plan." + c.get(0), c.get(1)))).as("%s", c).isEmpty();
    }
  }

  @Test
  @DisplayName("equals 의 형이 출력 형과 맞을 수 없으면 equals 자리에 CONTEXT_TYPE_MISMATCH 경고")
  void contextType_mismatch() {
    for (List<String> c :
        List.of(
            List.of("report.final.url", "1.5"),
            List.of("memo", "5"),
            List.of("memo", "1.5"),
            List.of("memo", "false"),
            List.of("count", "\"5\""),
            List.of("count", "\"1.5\""),
            List.of("count", "1e400"),
            List.of("count", "yes"),
            List.of("count", "true"),
            List.of("ok", "\"true\""),
            List.of("ok", "yes"),
            List.of("ok", "1.5"),
            List.of("ok", "1"))) {
      String yaml = contextDoc("plan." + c.get(0), c.get(1));

      List<WorkflowProblem> ps = validate(yaml);

      assertThat(ps)
          .as("%s", c)
          .extracting(WorkflowProblem::code)
          .containsExactly("CONTEXT_TYPE_MISMATCH");
      WorkflowProblem p =
          expect(ps, "CONTEXT_TYPE_MISMATCH", "WARNING", "route", lineOf(yaml, "equals: "));
      assertThat(p.column()).isEqualTo("          ".length() + 1);
    }
  }

  @Test
  @DisplayName("출력 형을 모르면 형 경고를 내지 않는다")
  void contextType_unknownOutputType() {
    for (String type : new String[] {null, "date"}) {
      LinkedHashMap<String, WorkflowModel.Node> nodes = new LinkedHashMap<>();
      nodes.put(
          "plan",
          new WorkflowModel.Node(
              "plan",
              "human_task",
              null,
              null,
              null,
              List.of(),
              List.of(),
              Map.of("v", new WorkflowModel.OutputSpec(type, false, null, null)),
              new LinkedHashMap<>(),
              List.of(),
              null,
              null,
              null,
              null,
              null));
      nodes.put(
          "route",
          new WorkflowModel.Node(
              "route",
              "decision",
              null,
              null,
              null,
              List.of(),
              List.of(),
              Map.of(),
              new LinkedHashMap<>(),
              List.of(
                  new WorkflowModel.Condition(
                      null, "plan.v", WorkflowModel.CompareOp.EQUALS, true, "plan")),
              "plan",
              null,
              null,
              null,
              null));
      WorkflowModel m =
          new WorkflowModel(
              "genia/workflow@1", "t", Map.of(), Map.of(), nodes, List.of(), Map.of());

      List<WorkflowProblem> ps = lenient(m, ProjectMembers.of(List.of()));

      assertThat(with(ps, "CONTEXT_TYPE_MISMATCH")).as("%s", type).isEmpty();
      assertThat(with(ps, "REF_CONTEXT_UNKNOWN")).as("%s", type).isEmpty();
    }
  }

  // ───────────────────────── 비교 종류·출력 「선택」(WP-2181) ─────────────────────────

  /** 이름이 「분류」인 plan 의 출력 out 하나와, 그것을 compare(「비교 키: 값」)로 보는 분기 조건 하나뿐인 정의. */
  private static String opDoc(String output, String compare) {
    return wf(
        ROLES_OWNER,
        START_NODE
            + "  plan:\n    type: human_task\n    name: 분류\n    role: owner\n    outputs:\n"
            + "      out: "
            + output
            + "\n    outcomes: { done: { to: route } }\n"
            + "  route:\n    type: decision\n    conditions:\n"
            + "      - when:\n          context: plan.out\n          "
            + compare
            + "\n        to: end\n    default: end\n"
            + END_NODE,
        "start:\n  - { when: { assigneeRole: owner }, to: plan }\n");
  }

  /** 파싱한 모델에서 route 노드의 조건만 바꾼 모델(스키마가 막는 값을 검증기에 직접 넣어 보려고). */
  private static WorkflowModel withRouteCondition(WorkflowModel m, WorkflowModel.Condition c) {
    LinkedHashMap<String, WorkflowModel.Node> nodes = new LinkedHashMap<>(m.nodes());
    WorkflowModel.Node r = nodes.get("route");
    nodes.put(
        "route",
        new WorkflowModel.Node(
            r.key(),
            r.type(),
            r.name(),
            r.roleKey(),
            r.instructions(),
            r.use(),
            r.requires(),
            r.outputs(),
            r.outcomes(),
            List.of(c),
            r.defaultTo(),
            r.maxVisits(),
            r.timeout(),
            r.onError(),
            r.returnTo()));
    return new WorkflowModel(
        m.schema(), m.name(), m.roles(), m.shared(), nodes, m.start(), m.layout(), m.triggers());
  }

  @Test
  @DisplayName("글 출력에 이상 비교는 그 비교 키 자리에 CONTEXT_OP_MISMATCH 오류 — 문구는 노드·출력 이름과 화면 말로")
  void opNotAllowedForType() {
    String yaml = opDoc("{ type: string, name: 영역 }", "gte: 3");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps).extracting(WorkflowProblem::code).containsExactly("CONTEXT_OP_MISMATCH");
    WorkflowProblem p = expect(ps, "CONTEXT_OP_MISMATCH", "ERROR", "route", lineOf(yaml, "gte: 3"));
    assertThat(p.column()).isEqualTo("          ".length() + 1);
    assertThat(p.message())
        .contains("「분류」의 「영역」")
        .contains("텍스트")
        .contains("「이상」")
        .contains("같으면·들어 있으면·비어 있으면")
        .doesNotContain("gte")
        .doesNotContain("string");
  }

  @Test
  @DisplayName("출력 유형별로 고를 수 있는 비교만 문제가 없고, 그 밖은 CONTEXT_OP_MISMATCH 오류(url 의 같으면만 경고)")
  void opAllowedTable() {
    Map<String, String> outputs = new LinkedHashMap<>();
    outputs.put("string", "{ type: string }");
    outputs.put("url", "{ type: url }");
    outputs.put("number", "{ type: number }");
    outputs.put("boolean", "{ type: boolean }");
    outputs.put("choice", "{ type: choice, options: [큼, 작음] }");
    Map<String, String> compares = new LinkedHashMap<>();
    compares.put("equals", "equals: 큼");
    compares.put("contains", "contains: 큼");
    compares.put("gte", "gte: 3");
    compares.put("lte", "lte: 3");
    compares.put("gt", "gt: 3");
    compares.put("lt", "lt: 3");
    compares.put("empty", "empty: true");
    Map<String, List<String>> allowed =
        Map.of(
            "string", List.of("equals", "contains", "empty"),
            "url", List.of("empty"),
            "number", List.of("equals", "gte", "lte", "gt", "lt"),
            "boolean", List.of("equals"),
            "choice", List.of("equals"));
    Map<String, String> equalsValue =
        Map.of(
            "string",
            "equals: 큼",
            "url",
            "equals: x",
            "number",
            "equals: 3",
            "boolean",
            "equals: true",
            "choice",
            "equals: 큼");

    for (var out : outputs.entrySet()) {
      for (var cmp : compares.entrySet()) {
        String compare =
            cmp.getKey().equals("equals") ? equalsValue.get(out.getKey()) : cmp.getValue();
        String yaml = opDoc(out.getValue(), compare);
        String label = out.getKey() + " · " + compare;

        List<WorkflowProblem> ps = validate(yaml);

        if (allowed.get(out.getKey()).contains(cmp.getKey())) {
          assertThat(ps).as(label).isEmpty();
        } else {
          assertThat(ps)
              .as(label)
              .extracting(WorkflowProblem::code)
              .containsExactly("CONTEXT_OP_MISMATCH");
          String severity =
              out.getKey().equals("url") && cmp.getKey().equals("equals") ? "WARNING" : "ERROR";
          WorkflowProblem p =
              expect(ps, "CONTEXT_OP_MISMATCH", severity, "route", lineOf(yaml, compare));
          assertThat(p.message()).as(label).doesNotContain(cmp.getKey() + ":");
        }
      }
    }
  }

  @Test
  @DisplayName("옛 url 의 equals 조건은 형과 상관없이 CONTEXT_OP_MISMATCH 경고 하나(게시는 된다)")
  void urlEquals_isOnlyAWarning() {
    for (String value : List.of("\"https://example.com\"", "주소가 아닌 글", "5", "true")) {
      String yaml = contextDoc("plan.doc", value);

      List<WorkflowProblem> ps = validate(yaml);

      assertThat(ps)
          .as(value)
          .extracting(WorkflowProblem::code)
          .containsExactly("CONTEXT_OP_MISMATCH");
      WorkflowProblem p =
          expect(ps, "CONTEXT_OP_MISMATCH", "WARNING", "route", lineOf(yaml, "equals: "));
      assertThat(p.message()).contains("URL").contains("있으면·없으면").doesNotContain("equals");
    }
  }

  @Test
  @DisplayName("수 비교(이상·이하·초과·미만)의 값이 수가 아니면 CONTEXT_VALUE_INVALID 오류")
  void numericCompareNeedsNumber() {
    assertThat(validate(opDoc("{ type: number, name: 예상 시간 }", "gte: 8"))).isEmpty();

    for (String key : List.of("gte", "lte", "gt", "lt")) {
      for (String value : List.of("\"8\"", "여덟")) {
        String compare = key + ": " + value;
        String yaml = opDoc("{ type: number, name: 예상 시간 }", compare);

        List<WorkflowProblem> ps = validate(yaml);

        assertThat(ps)
            .as(compare)
            .extracting(WorkflowProblem::code)
            .containsExactly("CONTEXT_VALUE_INVALID");
        WorkflowProblem p =
            expect(ps, "CONTEXT_VALUE_INVALID", "ERROR", "route", lineOf(yaml, compare));
        assertThat(p.column()).isEqualTo("          ".length() + 1);
        assertThat(p.message())
            .as(compare)
            .contains("「분류」의 「예상 시간」")
            .contains("따옴표 없는 수")
            .doesNotContain(key + ":");
      }
    }
  }

  @Test
  @DisplayName(
      "수 비교의 값이 빈 글·공백뿐이면 CONTEXT_VALUE_INVALID 경고(게시는 된다) — 같으면→이상으로 바꾼 중간 상태(WP-2181 리뷰)")
  void numericCompareBlankValueWarns() {
    for (String key : List.of("gte", "lte", "gt", "lt")) {
      for (String value : List.of("''", "\"  \"")) {
        String compare = key + ": " + value;
        String yaml = opDoc("{ type: number, name: 예상 시간 }", compare);

        List<WorkflowProblem> ps = validate(yaml);

        assertThat(ps)
            .as(compare)
            .extracting(WorkflowProblem::code)
            .containsExactly("CONTEXT_VALUE_INVALID");
        WorkflowProblem p =
            expect(ps, "CONTEXT_VALUE_INVALID", "WARNING", "route", lineOf(yaml, compare));
        assertThat(p.message())
            .as(compare)
            .contains("「분류」의 「예상 시간」")
            .contains("비어 있어")
            .doesNotContain(key + ":");
      }
    }
  }

  @Test
  @DisplayName("비어 있으면의 값이 true·false 가 아니거나 들어 있으면의 값이 글이 아니면 CONTEXT_VALUE_INVALID 오류")
  void emptyAndContainsNeedTheirValueType() {
    ParseResult r = WorkflowYamlParser.parse(opDoc("{ type: string, name: 메모 }", "empty: true"));
    for (WorkflowModel.Condition c :
        List.of(
            new WorkflowModel.Condition(
                null, "plan.out", WorkflowModel.CompareOp.EMPTY, "yes", "end"),
            new WorkflowModel.Condition(
                null, "plan.out", WorkflowModel.CompareOp.EMPTY, null, "end"),
            new WorkflowModel.Condition(
                null, "plan.out", WorkflowModel.CompareOp.CONTAINS, 5L, "end"))) {
      WorkflowModel m = withRouteCondition(r.model(), c);

      List<WorkflowProblem> ps = withoutDeprecated(lenient(m, everyone(m), r.source()));

      assertThat(ps)
          .as("%s", c)
          .extracting(WorkflowProblem::code)
          .containsExactly("CONTEXT_VALUE_INVALID");
    }
  }

  @Test
  @DisplayName("들어 있으면의 값이 빈 글·공백뿐이면 CONTEXT_VALUE_INVALID 오류 — 노드·출력 이름과 화면 말로 알린다")
  void containsBlankValueInvalid() {
    for (String compare : List.of("contains: \"\"", "contains: \"  \"")) {
      String yaml = opDoc("{ type: string, name: 메모 }", compare);

      List<WorkflowProblem> ps = validate(yaml);

      assertThat(ps)
          .as(compare)
          .extracting(WorkflowProblem::code)
          .containsExactly("CONTEXT_VALUE_INVALID");
      assertThat(ps.get(0).message())
          .contains("「분류」의 「메모」")
          .contains("「들어 있으면」")
          .contains("비어 있지 않은 글")
          .doesNotContain("contains");
    }
    assertThat(validate(opDoc("{ type: string, name: 메모 }", "contains: 결제"))).isEmpty();
  }

  @Test
  @DisplayName("텍스트·선택 출력의 같으면 값이 빈 글·공백뿐이면 CONTEXT_VALUE_INVALID 경고(Ruling 5) — 비어 있으면을 안내한다")
  void equalsBlankValueWarns() {
    for (String compare : List.of("equals: \"\"", "equals: \"  \"")) {
      String text = opDoc("{ type: string, name: 메모 }", compare);
      List<WorkflowProblem> ps = validate(text);
      assertThat(ps)
          .as(compare)
          .extracting(WorkflowProblem::code)
          .containsExactly("CONTEXT_VALUE_INVALID");
      WorkflowProblem p =
          expect(ps, "CONTEXT_VALUE_INVALID", "WARNING", "route", lineOf(text, compare));
      assertThat(p.message()).contains("「분류」의 「메모」").contains("「비어 있으면」").doesNotContain("equals");

      String choice = opDoc("{ type: choice, name: 규모, options: [큼, 작음] }", compare);
      List<WorkflowProblem> cs = validate(choice);
      // 빈 값은 항목 밖 경고 대신 빈 값 경고 하나만 낸다
      assertThat(cs)
          .as(compare)
          .extracting(WorkflowProblem::code)
          .containsExactly("CONTEXT_VALUE_INVALID");
      assertThat(
              expect(cs, "CONTEXT_VALUE_INVALID", "WARNING", "route", lineOf(choice, compare))
                  .message())
          .contains("「분류」의 「규모」")
          .contains("선택 항목");
    }
  }

  @Test
  @DisplayName("선택 출력의 같으면 값이 선택 항목에 없으면 CONTEXT_CHOICE_UNKNOWN 경고")
  void choiceValueNotInOptions() {
    String output = "{ type: choice, name: 규모, options: [큼, 작음] }";
    assertThat(validate(opDoc(output, "equals: 작음"))).isEmpty();
    String yaml = opDoc(output, "equals: 중간");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps).extracting(WorkflowProblem::code).containsExactly("CONTEXT_CHOICE_UNKNOWN");
    WorkflowProblem p =
        expect(ps, "CONTEXT_CHOICE_UNKNOWN", "WARNING", "route", lineOf(yaml, "equals: 중간"));
    assertThat(p.message()).contains("「중간」").contains("「분류」의 「규모」").contains("큼, 작음");
  }

  @Test
  @DisplayName("선택 출력의 같으면 값이 글이 아니면 옛 형 경고(CONTEXT_TYPE_MISMATCH)")
  void choiceValueNotText() {
    String yaml = opDoc("{ type: choice, options: [큼] }", "equals: 5");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps).extracting(WorkflowProblem::code).containsExactly("CONTEXT_TYPE_MISMATCH");
    // 화면 문구에는 영어 키(choice·equals) 대신 화면 말을 쓴다
    assertThat(ps.get(0).message())
        .contains("「같으면」")
        .contains("선택")
        .doesNotContain("choice")
        .doesNotContain("equals");
  }

  @Test
  @DisplayName(
      "선택 항목이 없거나 비었거나 겹치거나 빈 글이거나 50개를 넘는 선택 출력, 선택이 아닌데 선택 항목 — OUTPUT_CHOICE_OPTIONS 오류")
  void choiceWithoutOptions() {
    String many =
        "["
            + String.join(
                ", ",
                java.util.stream.IntStream.rangeClosed(1, 51).mapToObj(i -> "항목" + i).toList())
            + "]";
    for (String output :
        List.of(
            "{ type: choice, name: 규모 }",
            "{ type: choice, name: 규모, options: [] }",
            "{ type: choice, name: 규모, options: [큼, 큼] }",
            "{ type: choice, name: 규모, options: [큼, \" \"] }",
            "{ type: choice, name: 규모, options: " + many + " }",
            "{ type: string, name: 규모, options: [큼] }")) {
      String yaml = opDoc(output, "empty: true");

      List<WorkflowProblem> ps = validate(yaml);

      List<WorkflowProblem> hits = with(ps, "OUTPUT_CHOICE_OPTIONS");
      assertThat(hits).as(output).hasSize(1);
      WorkflowProblem p =
          expect(ps, "OUTPUT_CHOICE_OPTIONS", "ERROR", "plan", lineOf(yaml, "out: "));
      assertThat(p.message())
          .as(output)
          .contains("「분류」의 「규모」")
          .doesNotContain("options")
          .doesNotContain("choice");
    }
  }

  @Test
  @DisplayName("옛 equals 조건이 든 정의는 오류가 없다")
  void legacyEqualsStillValid() {
    // 옛 게시 예시(ai-dev-flow)에 쓰이던 decision 의 `when: { context, equals: true }` 형태만 담은 고정 예시(WP-2649).
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  plan:\n    type: human_task\n    role: owner\n"
                + "    outputs: { needsConfirm: { type: boolean } }\n"
                + "    outcomes: { done: { to: plan_gate } }\n"
                + "  plan_gate:\n    type: decision\n"
                + "    conditions:\n"
                + "      - when:\n          context: plan.needsConfirm\n          equals: true\n"
                + "        to: end\n"
                + "    default: end\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: plan }\n");
    assertThat(yaml).contains("equals: true");

    List<WorkflowProblem> ps = validate(yaml);

    // 담당 지정은 YAML 밖(workflow_assignment)이라 이 순수 검증에는 없다 — 이 시험은 옛 equals 조건만 본다(WP-2230).
    assertThat(ps)
        .noneMatch(p -> p.severity().equals("ERROR") && !p.code().equals("ASSIGNMENT_MISSING"));
    assertThat(ps)
        .extracting(WorkflowProblem::code)
        .doesNotContain("CONTEXT_OP_MISMATCH", "CONTEXT_VALUE_INVALID", "CONTEXT_TYPE_MISMATCH");
  }

  @Test
  @DisplayName("최상위 start 목록의 context 조건은 START_CONTEXT_UNAVAILABLE 하나씩이고 참조·형은 더 보지 않는다")
  void startContext_unavailable() {
    String unknown = "  - { when: { context: ghost.value, equals: 1 }, to: work }\n";
    String known = "  - { when: { context: work.flag, equals: 2 }, to: work }\n";
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n"
                + "    outputs: { flag: { type: boolean } }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK + unknown + known);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps)
        .extracting(WorkflowProblem::code)
        .containsExactly("START_CONTEXT_UNAVAILABLE", "START_CONTEXT_UNAVAILABLE");
    for (String line : List.of(unknown, known)) {
      WorkflowProblem p =
          expect(
              ps,
              "START_CONTEXT_UNAVAILABLE",
              "ERROR",
              null,
              lineOf(yaml, line.substring(0, line.length() - 1)));
      assertThat(p.column()).isEqualTo(line.indexOf("context:") + 1);
    }
  }

  @Test
  @DisplayName("start 노드 수와 상관없이, context 조건뿐인 start 목록은 게시되지 않는다")
  void startContext_onlyContextConditions() {
    String start = "start:\n  - { when: { context: work.flag, equals: true }, to: work }\n";
    for (String starts : List.of(START_NODE, "")) {
      List<WorkflowProblem> ps = validate(wf(ROLES_OWNER, starts + WORK + END_NODE, start));

      assertThat(with(ps, "START_CONTEXT_UNAVAILABLE")).hasSize(1);
      assertThat(with(ps, "REF_CONTEXT_UNKNOWN")).isEmpty();
      assertThat(with(ps, "START_CONDITIONS_EMPTY")).isEmpty();
    }
  }

  @Test
  @DisplayName("context 문구는 긴 입력을 잘라 되비추고 문제 수는 100건에서 멈춘다")
  void contextProblems_boundedEcho() {
    String longText = "가".repeat(2_000);
    for (String ref : List.of(longText, longText + ".doc", "plan." + longText)) {
      List<WorkflowProblem> ps = validate(contextDoc(ref, "x"));

      assertThat(with(ps, "REF_CONTEXT_UNKNOWN")).hasSize(1);
      assertThat(with(ps, "REF_CONTEXT_UNKNOWN").get(0).message())
          .contains("…")
          .doesNotContain("가".repeat(81))
          .hasSizeLessThanOrEqualTo(500);
    }

    String many = "      - { when: { context: ghost.value, equals: 1 }, to: end }\n".repeat(150);
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  route:\n    type: decision\n    conditions:\n"
                + many
                + "    default: end\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: route }\n");
    assertThat(with(validate(yaml), "REF_CONTEXT_UNKNOWN")).hasSize(100);
  }

  // ───────────────────────── 구성원 해석 ─────────────────────────

  /** 사람 구성원 한 명(사람도 실행 방식은 INTERNAL 이다). */
  private static ProjectMembers.Member person(String username) {
    return new ProjectMembers.Member(username, "HUMAN", "INTERNAL");
  }

  /** 역할 a 의 노드가 담당을 a 로 둔 채 역할 b 의 노드로 넘기는 정의(members 는 YAML 목록의 안쪽 글). */
  private static String handOver(String a, String b) {
    return wf(
        "roles:\n  a: { members: [" + a + "] }\n  b: { members: [" + b + "] }\n",
        START_NODE
            + "  work:\n    type: human_task\n    role: a\n    outcomes:\n"
            + "      hand: { to: target, assignTo: a }\n"
            + "  target: { type: human_task, role: b, outcomes: { done: { to: end } } }\n"
            + END_NODE,
        "start:\n  - { when: { assigneeRole: a }, to: work }\n");
  }

  @Test
  @DisplayName("구성원은 정확히 같은 username 이 먼저이고, 없으면 대소문자 무시로 하나일 때만 찾는다")
  void memberFind_exactFirstThenUniqueIgnoreCase() {
    ProjectMembers.Member upper = new ProjectMembers.Member("Kim", "AGENT", "EXTERNAL");
    ProjectMembers.Member lower = person("kim");
    for (List<ProjectMembers.Member> order :
        List.of(List.of(upper, lower), List.of(lower, upper))) {
      ProjectMembers pm = ProjectMembers.of(order);
      assertThat(pm.find("Kim")).contains(upper);
      assertThat(pm.find("kim")).contains(lower);
      assertThat(pm.find("KIM")).as("둘 이상이면 고르지 않는다").isEmpty();
    }

    // 같은 사람이 두 번 실린 것(직접 + 부서)은 모호한 것이 아니다.
    ProjectMembers one = ProjectMembers.of(List.of(upper, upper));
    assertThat(one.find("kIM")).contains(upper);
    assertThat(one.find("kin")).isEmpty();
  }

  @Test
  @DisplayName("역할 겹침은 지정표의 사용자 id 로 본다 — 대소문자만 다른 두 사람은 겹치지 않는다(WP-2230)")
  void roleOverlap_byResolvedMember() {
    String yaml = handOver("Kim", "kim");

    List<WorkflowProblem> twins = validate(yaml, List.of(person("Kim"), person("kim")));
    assertThat(twins)
        .extracting(WorkflowProblem::code)
        .containsExactly("ASSIGNEE_OUTSIDE_TARGET_ROLE");
    expect(
        twins,
        "ASSIGNEE_OUTSIDE_TARGET_ROLE",
        "ERROR",
        "work",
        lineOf(yaml, "hand: { to: target, assignTo: a }"));

    assertThat(validate(handOver("Kim", "Kim"), List.of(person("Kim"))))
        .as("두 역할에 같은 사람이 지정됐다")
        .isEmpty();
  }

  // YAML members 이름 해석 시험(ROLE_MEMBER_AMBIGUOUS·ROLE_MEMBER_DUPLICATE·ROLE_MEMBER_NOT_IN_PROJECT,
  // 해석 못 한 이름의
  // 소문자 겹침) 다섯 건은 지웠다 — 역할 사람은 YAML 이 아니라 담당 지정표(사용자 id)에 있어 이름 해석 자체가 없어졌다(WP-2230). 지정된 사람이
  // 활성이 아닌 경우는 ASSIGNMENT_NO_ACTIVE 시험이 본다.

  @Test
  @DisplayName("내부 AI 판정은 지정된 사용자로 한다(WP-2230)")
  void internalAi_byResolvedMember() {
    ProjectMembers.Member ai = new ProjectMembers.Member("Bot", "AGENT", "INTERNAL");
    ProjectMembers.Member human = person("bot");
    for (List<ProjectMembers.Member> order : List.of(List.of(ai, human), List.of(human, ai))) {
      for (String typed : List.of("Bot", "bot")) {
        String yaml =
            wf(
                "roles:\n  owner: { members: [" + typed + "] }\n",
                START_NODE
                    + "  work:\n    type: agent_task\n    role: owner\n    requires: [local-repo]\n"
                    + "    outcomes: { done: { to: end } }\n"
                    + END_NODE,
                START_TO_WORK);

        assertThat(with(validate(yaml, order), "CAPABILITY_MISSING"))
            .as("%s %s", order, typed)
            .hasSize(typed.equals("Bot") ? 1 : 0);
      }
    }
  }

  // 게시 모델의 구성원 username 저장(withStoredUsernames) 시험 두 건은 삭제했다 — 사람은 YAML 이 아니라 담당 지정 표로
  // 옮겨졌다(WP-2230).

  @Test
  @DisplayName("지정 없는 역할이 시작 조건이거나 task 아닌 곳으로 넘기는 담당이면 ASSIGNMENT_MISSING(그 흐름은 시작·이동할 수 없다)")
  void emptyRole_towardNonTask() {
    String roles = ROLES_OWNER + "  nobody: { members: [] }\n";
    String route = "  route: { type: decision, default: work }\n";

    String start =
        wf(
            roles,
            START_NODE + route + WORK + END_NODE,
            "start:\n  - { when: { assigneeRole: nobody }, to: route }\n");
    expect(validate(start), "ASSIGNMENT_MISSING", "ERROR", null, lineOf(start, "  nobody:"));

    String outcome =
        wf(
            roles,
            START_NODE
                + "  work: { type: human_task, role: owner, outcomes: { done: { to: end, assignTo: nobody } } }\n"
                + END_NODE,
            START_TO_WORK);
    expect(validate(outcome), "ASSIGNMENT_MISSING", "ERROR", "work", lineOf(outcome, "  nobody:"));

    String onError =
        wf(
            roles,
            START_NODE
                + "  work:\n    type: agent_task\n    role: owner\n"
                + "    onError: { to: end, assignTo: nobody }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    expect(validate(onError), "ASSIGNMENT_MISSING", "ERROR", "work", lineOf(onError, "  nobody:"));
  }

  // ───────────────────────── 담당 지정(WP-2230) ─────────────────────────

  /** 직접 지정 노드 하나를 가진 문서(role 없음, owner 는 시작 조건만). */
  private static final String DIRECT_DOC =
      wf(
          "roles:\n  owner: { name: 주인 }\n",
          START_NODE
              + "  pick:\n    type: human_task\n    assign: direct\n"
              + "    outcomes: { done: { to: end } }\n"
              + END_NODE,
          "start:\n  - { when: { assigneeRole: owner }, to: pick }\n");

  private static WorkflowAssignments assigned(
      Map<String, Set<Long>> roles, Map<String, Set<Long>> nodes) {
    return new WorkflowAssignments(roles, nodes);
  }

  @Test
  @DisplayName(
      "지정 없는 역할로 지정 없음 task(활성 전체)에 넘기는 assignTo·시작 조건은 ASSIGNMENT_MISSING(게시 ERROR) — 빈 역할이 전체로 열리지 않게")
  void emptyRoleTowardAnyoneTask_isMissing() {
    String roles = ROLES_OWNER + "  nobody: { members: [] }\n";
    String anyone = "  anyone: { type: human_task, outcomes: { done: { to: end, name: 완료 } } }\n";

    String outcome =
        wf(
            roles,
            START_NODE
                + "  work: { type: human_task, role: owner, outcomes: { done: { to: anyone, assignTo: nobody } } }\n"
                + anyone
                + END_NODE,
            START_TO_WORK);
    expect(validate(outcome), "ASSIGNMENT_MISSING", "ERROR", "work", lineOf(outcome, "  nobody:"));

    String start =
        wf(
            roles,
            START_NODE + WORK + anyone + END_NODE,
            START_TO_WORK + "  - { when: { assigneeRole: nobody }, to: anyone }\n");
    expect(validate(start), "ASSIGNMENT_MISSING", "ERROR", null, lineOf(start, "  nobody:"));
  }

  @Test
  @DisplayName(
      "assignTo 역할에 지정이 없거나 활성 구성원이 없으면 겹침 ERROR 대신 ASSIGNMENT_MISSING·ASSIGNMENT_NO_ACTIVE 가 말한다")
  void assignRoleWithoutPeople_reportedAsAssignment() {
    String yaml =
        wf(
            ROLES_OWNER + "  dev: { members: [dev@example.com] }\n",
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    outcomes:\n"
                + "      hand: { to: work2, assignTo: dev }\n"
                + "  work2: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);

    // dev 에 지정된 사람이 나갔다(활성은 owner 뿐) — 나간 사람 때문에 「항상 거절되는 이동」 ERROR 로 게시가 막히지 않는다.
    List<WorkflowProblem> left = validate(yaml, List.of(person("owner@example.com")));
    assertThat(with(left, "ASSIGNEE_OUTSIDE_TARGET_ROLE")).isEmpty();
    expect(left, "ASSIGNMENT_NO_ACTIVE", "WARNING", null, lineOf(yaml, "  dev:"));
    assertThat(left).noneMatch(p -> p.severity().equals("ERROR"));

    // dev 에 지정이 한 건도 없다 — 지정 없음이 게시를 막는다.
    List<WorkflowProblem> none =
        validateRaw(
            yaml,
            List.of(person("owner@example.com")),
            new WorkflowAssignments(Map.of("owner", Set.of(idOf("owner@example.com"))), Map.of()));
    assertThat(with(none, "ASSIGNEE_OUTSIDE_TARGET_ROLE")).isEmpty();
    expect(none, "ASSIGNMENT_MISSING", "ERROR", "work", lineOf(yaml, "  dev:"));
  }

  @Test
  @DisplayName("role 도 assign 도 없는 task 는 ERROR 가 없다(활성 구성원 전체가 후보)")
  void taskWithoutRole_isValid() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  anyone: { type: human_task, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: anyone }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps).noneMatch(p -> p.severity().equals("ERROR"));
    assertThat(with(ps, "TASK_ROLE_MISSING")).isEmpty();
  }

  @Test
  @DisplayName(
      "assign: direct 와 role 을 함께 쓰면 assign 줄에 ASSIGN_DIRECT_WITH_ROLE(ERROR) — 지정표 없이도 본다")
  void assignDirectWithRole_isError() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    assign: direct\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);

    expect(
        validate(yaml), "ASSIGN_DIRECT_WITH_ROLE", "ERROR", "work", lineOf(yaml, "assign: direct"));

    ParseResult r = WorkflowYamlParser.parse(yaml);
    assertThat(with(lenient(r.model(), null, r.source()), "ASSIGN_DIRECT_WITH_ROLE")).hasSize(1);
  }

  @Test
  @DisplayName("직접 지정 노드에 지정이 없으면 ASSIGNMENT_MISSING — ERROR")
  void directNodeWithoutAssignment_missing() {
    List<ProjectMembers.Member> people = List.of(person("kim"));
    WorkflowAssignments owner = assigned(Map.of("owner", Set.of(idOf("kim"))), Map.of());

    List<WorkflowProblem> ps = validateRaw(DIRECT_DOC, people, owner);
    expect(ps, "ASSIGNMENT_MISSING", "ERROR", "pick", lineOf(DIRECT_DOC, "assign: direct"));

    WorkflowAssignments both =
        assigned(Map.of("owner", Set.of(idOf("kim"))), Map.of("pick", Set.of(idOf("kim"))));
    assertThat(validateRaw(DIRECT_DOC, people, both)).isEmpty();
  }

  @Test
  @DisplayName("노드가 쓰는 역할에 지정이 없으면 ASSIGNMENT_MISSING ERROR")
  void roleWithoutAssignment_isError() {
    String yaml =
        wf("roles:\n  owner: { name: 주인 }\n", START_NODE + WORK + END_NODE, START_TO_WORK);

    List<WorkflowProblem> ps = validateRaw(yaml, List.of(), WorkflowAssignments.empty());
    expect(ps, "ASSIGNMENT_MISSING", "ERROR", "work", lineOf(yaml, "  owner:"));
  }

  @Test
  @DisplayName("지정은 있으나 활성 구성원이 없으면 ASSIGNMENT_NO_ACTIVE 경고(역할·직접 지정 노드)")
  void assignmentWithoutActive_warns() {
    WorkflowAssignments gone =
        assigned(Map.of("owner", Set.of(idOf("left"))), Map.of("pick", Set.of(idOf("left"))));

    List<WorkflowProblem> ps = validateRaw(DIRECT_DOC, List.of(person("kim")), gone);

    assertThat(with(ps, "ASSIGNMENT_NO_ACTIVE")).hasSize(2);
    expect(ps, "ASSIGNMENT_NO_ACTIVE", "WARNING", "pick", lineOf(DIRECT_DOC, "assign: direct"));
    expect(ps, "ASSIGNMENT_NO_ACTIVE", "WARNING", null, lineOf(DIRECT_DOC, "  owner:"));
    assertThat(ps).noneMatch(p -> p.severity().equals("ERROR"));
  }

  @Test
  @DisplayName("YAML 에 없는 키의 지정은 ASSIGNMENT_ORPHAN 경고(옛 역할 키·옛 직접 지정 노드 키)")
  void orphanAssignment_warns() {
    long kim = idOf("kim");
    WorkflowAssignments stale =
        assigned(
            Map.of("owner", Set.of(kim), "oldRole", Set.of(kim)),
            Map.of("pick", Set.of(kim), "oldNode", Set.of(kim)));

    List<WorkflowProblem> ps = validateRaw(DIRECT_DOC, List.of(person("kim")), stale);

    assertThat(with(ps, "ASSIGNMENT_ORPHAN")).hasSize(2);
    assertThat(with(ps, "ASSIGNMENT_ORPHAN"))
        .allMatch(p -> p.severity().equals("WARNING"))
        .anyMatch(p -> p.message().contains("oldRole") && p.message().contains("옛 키"))
        .anyMatch(p -> p.message().contains("oldNode") && p.message().contains("새 키"));
    expect(ps, "ASSIGNMENT_ORPHAN", "WARNING", null, lineOf(DIRECT_DOC, "roles:"));
  }

  @Test
  @DisplayName("roles.<키>.members 를 쓰면 그 줄에 MEMBERS_DEPRECATED 경고 — 지정표 없이도 본다")
  void membersDeprecated_warns() {
    String yaml =
        wf("roles:\n  owner:\n    members: [kim]\n", START_NODE + WORK + END_NODE, START_TO_WORK);

    List<WorkflowProblem> ps = validateAll(yaml);
    WorkflowProblem p = expect(ps, "MEMBERS_DEPRECATED", "WARNING", null, lineOf(yaml, "members:"));
    assertThat(p.message()).isEqualTo("members 는 더 쓰지 않습니다 — 담당 지정으로 옮겨졌습니다");

    ParseResult r = WorkflowYamlParser.parse(yaml);
    assertThat(with(lenient(r.model(), null, r.source()), "MEMBERS_DEPRECATED")).hasSize(1);
  }

  @Test
  @DisplayName("지정표 없이(워크플로우 id 없는 자유 YAML) 검증하면 지정 검사를 건너뛴다")
  void withoutAssignments_skipsAssignmentChecks() {
    String yaml =
        wf("roles:\n  owner: { name: 주인 }\n", START_NODE + WORK + END_NODE, START_TO_WORK);
    ParseResult r = WorkflowYamlParser.parse(yaml);

    List<WorkflowProblem> ps = lenient(r.model(), null, r.source());

    assertThat(ps)
        .extracting(WorkflowProblem::code)
        .doesNotContain("ASSIGNMENT_MISSING", "ASSIGNMENT_NO_ACTIVE", "ASSIGNMENT_ORPHAN");
    assertThat(ps).isEmpty();
  }

  @Test
  @DisplayName("자기 자신으로의 returnTo 는 복귀 선이 아니라 되돌림 고리로 경고한다")
  void selfReturnTo_isALoop() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work: { type: human_task, role: owner, returnTo: work,"
                + " outcomes: { done: { to: end }, ask: { to: work } } }\n"
                + END_NODE,
            START_TO_WORK);

    assertThat(with(validate(yaml), "LOOP_WITHOUT_MAX_VISITS")).hasSize(1);
  }

  @Test
  @DisplayName(
      "WP-2193: 질문 경로 없음·없는 노드·context 문구는 괄호 밖에 영어 키(human_task·ask·nodes·context·outputs)를 쓰지 않는다")
  void messagesAvoidEnglishKeys() {
    List<WorkflowProblem> all = new java.util.ArrayList<>();
    // 질문 경로 없음(ASK_PATH_MISSING)
    all.addAll(
        validate(
            wf(
                ROLES_OWNER,
                START_NODE
                    + "  work: { type: agent_task, role: owner, outcomes: { done: { to: end } } }\n"
                    + END_NODE,
                START_TO_WORK)));
    // 없는 노드로 이동(REF_NODE_UNKNOWN)
    all.addAll(
        validate(
            wf(
                ROLES_OWNER,
                START_NODE
                    + "  work:\n    type: human_task\n    role: owner\n    outcomes:\n      done: { to: ghost }\n"
                    + END_NODE,
                START_TO_WORK)));
    // decision 조건 context 문구 셋(읽을 수 없음·없는 노드·없는 출력)
    for (String ref : List.of("plan", "ghost.doc", "plan.nope")) {
      List<WorkflowProblem> found = validate(contextDoc(ref, "5"));
      // 입력마다 REF_CONTEXT_UNKNOWN 이 실제로 나와야 세 문구가 모두 검사된다.
      assertThat(found).extracting(WorkflowProblem::code).contains("REF_CONTEXT_UNKNOWN");
      all.addAll(found);
    }
    // start 조건의 context(START_CONTEXT_UNAVAILABLE)
    all.addAll(
        validate(
            wf(
                ROLES_OWNER,
                START_NODE + WORK + END_NODE,
                START_TO_WORK + "  - { when: { context: work.flag, equals: 2 }, to: work }\n")));

    List<String> codes =
        List.of(
            "ASK_PATH_MISSING",
            "REF_NODE_UNKNOWN",
            "REF_CONTEXT_UNKNOWN",
            "START_CONTEXT_UNAVAILABLE");
    assertThat(all).extracting(WorkflowProblem::code).containsAll(codes);
    for (WorkflowProblem p : all) {
      if (!codes.contains(p.code())) {
        continue;
      }
      // 끝의 「(YAML: …)」 안내만 허용 — 다른 괄호 안까지 지우면 영어 키를 놓친다.
      String outside = p.message().replaceAll("\\(YAML[^)]*\\)\\.?\\s*$", "");
      assertThat(outside)
          .as("%s: %s", p.code(), p.message())
          .doesNotContain("human_task", "'ask'", "nodes", "context", "outputs", "assigneeRole");
    }
  }

  /** 트리거 목록을 넣은 최소 정의(start 는 work 로). */
  private static String withTriggers(String triggers) {
    return wf(ROLES_OWNER + triggers, START_NODE + WORK + END_NODE, START_TO_WORK);
  }

  @Test
  @DisplayName("주간 일정 요일은 한 개 이상이고 중복되면 오류다")
  void schedule_weeklyRequiresDistinctDays() {
    String weekly =
        """
        triggers:
          - on: schedule
            schedule:
              frequency: weekly
              time: '08:05'
              %s
              issueTemplate: { title: 점검, type: 태스크 }
        """;
    for (String days : List.of("", "daysOfWeek: []")) {
      assertThat(with(validate(withTriggers(weekly.formatted(days))), "SCHEDULE_WEEKDAYS_REQUIRED"))
          .singleElement()
          .satisfies(problem -> assertThat(problem.severity()).isEqualTo("ERROR"));
    }
    assertThat(
            with(
                validate(withTriggers(weekly.formatted("daysOfWeek: [MONDAY, MONDAY]"))),
                "SCHEDULE_WEEKDAYS_DUPLICATE"))
        .hasSize(1);
    assertThat(validate(withTriggers(weekly.formatted("daysOfWeek: [MONDAY, FRIDAY]")))).isEmpty();
  }

  @Test
  @DisplayName("매일 일정에 요일을 적거나 일정 종류인데 설정을 생략하면 오류다")
  void schedule_rejectsUnexpectedDaysAndMissingSchedule() {
    assertThat(
            with(
                validate(
                    withTriggers(
                        """
        triggers:
          - on: schedule
            schedule:
              frequency: daily
              time: '08:05'
              daysOfWeek: [MONDAY]
              issueTemplate: { title: 점검, type: 태스크 }
        """)),
                "SCHEDULE_WEEKDAYS_UNEXPECTED"))
        .hasSize(1);
    assertThat(
            with(validate(withTriggers("triggers:\n  - { on: schedule }\n")), "SCHEDULE_REQUIRED"))
        .hasSize(1);
  }

  @Test
  @DisplayName("한 정의에서 같은 분에 시작할 수 있는 일정은 하나다")
  void schedule_rejectsOverlappingOccurrences() {
    String weekly =
        """
        triggers:
          - on: schedule
            schedule:
              frequency: weekly
              time: '08:05'
              daysOfWeek: [MONDAY]
              issueTemplate: { title: 월요일 점검, type: 태스크 }
          - on: schedule
            schedule:
              frequency: weekly
              time: '08:05'
              daysOfWeek: [%s]
              issueTemplate: { title: 별도 점검, type: 태스크 }
        """;
    assertThat(validate(withTriggers(weekly.formatted("TUESDAY")))).isEmpty();
    assertThat(with(validate(withTriggers(weekly.formatted("MONDAY"))), "SCHEDULE_OVERLAP"))
        .singleElement()
        .satisfies(problem -> assertThat(problem.severity()).isEqualTo("ERROR"));
  }

  @Test
  @DisplayName("triggers 키가 없는 기본과 유형 시작 조건은 문제가 없다")
  void triggers_defaultAndIssueTypeStart_noProblems() {
    assertThat(validate(withTriggers(""))).isEmpty();
    String typed =
        wf(
            ROLES_OWNER,
            START_NODE + WORK + END_NODE,
            "start:\n  - { when: { issueType: 버그 }, to: work }\n");
    assertThat(validate(typed)).isEmpty();
  }

  @Test
  @DisplayName("triggers: [] 는 START_TRIGGERS_EMPTY 경고")
  void triggersEmpty_warns() {
    String yaml = withTriggers("triggers: []\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps).extracting(WorkflowProblem::code).containsExactly("START_TRIGGERS_EMPTY");
    assertThat(ps.get(0).severity()).isEqualTo("WARNING");
    assertThat(ps.get(0).message()).isEqualTo("트리거가 없습니다 — 이 워크플로우는 시작되지 않습니다.");
  }

  @Test
  @DisplayName("같은 트리거(대소문자·공백 무시)가 두 번이면 START_TRIGGER_DUPLICATE 경고")
  void triggerDuplicate_warns() {
    String yaml =
        withTriggers(
            "triggers:\n  - { on: labelAdded, label: AI }\n  - { on: labelAdded, label: ' ai ' }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps).extracting(WorkflowProblem::code).containsExactly("START_TRIGGER_DUPLICATE");
    assertThat(ps.get(0).severity()).isEqualTo("WARNING");
    assertThat(ps.get(0).message()).isEqualTo("같은 트리거가 두 번 있습니다.");
  }

  @Test
  @DisplayName("종류가 쓰지 않는 거르기 키는 START_TRIGGER_FILTER_IGNORED 경고 — 담당 지정 밖의 role 은 역할 사용으로 세지 않는다")
  void triggerFilterIgnored_warns() {
    // spare 는 라벨 추가 트리거의 role 에만 적혀 있다 — 쓰지 않는 값이라 ROLE_UNUSED 가 그대로 나오고 ROLE_UNKNOWN 검사도 하지 않는다.
    String yaml =
        wf(
            ROLES_OWNER
                + "  spare: { members: [spare@example.com] }\n"
                + "triggers:\n"
                + "  - { on: labelAdded, label: AI, role: spare }\n"
                + "  - { on: manual, type: 버그 }\n"
                + "  - { on: statusChanged, status: 진행 중, label: AI, role: ghost }\n"
                + "  - { on: issueCreated, type: 버그, label: AI }\n"
                + "  - { on: assigned, role: owner }\n",
            START_NODE + WORK + END_NODE,
            START_TO_WORK);

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(with(ps, "START_TRIGGER_FILTER_IGNORED"))
        .extracting(WorkflowProblem::message)
        .containsExactlyInAnyOrder(
            "이 트리거 종류에는 'role' 거르기를 쓰지 않습니다.",
            "이 트리거 종류에는 'type' 거르기를 쓰지 않습니다.",
            "이 트리거 종류에는 'role' 거르기를 쓰지 않습니다.",
            "이 트리거 종류에는 'label' 거르기를 쓰지 않습니다.");
    assertThat(with(ps, "START_TRIGGER_FILTER_IGNORED"))
        .allSatisfy(p -> assertThat(p.severity()).isEqualTo("WARNING"));
    assertThat(with(ps, "START_TRIGGER_ROLE_UNKNOWN")).isEmpty();
    assertThat(with(ps, "ROLE_UNUSED")).hasSize(1);
    expect(ps, "ROLE_UNUSED", "WARNING", null, lineOf(yaml, "spare:"));
  }

  @Test
  @DisplayName("트리거의 담당 역할이 roles 에 없으면 START_TRIGGER_ROLE_UNKNOWN 오류")
  void triggerRoleUnknown_errors() {
    List<WorkflowProblem> ps =
        validate(withTriggers("triggers:\n  - { on: assigned, role: ghost }\n"));

    assertThat(ps).extracting(WorkflowProblem::code).containsExactly("START_TRIGGER_ROLE_UNKNOWN");
    assertThat(ps.get(0).severity()).isEqualTo("ERROR");
    assertThat(ps.get(0).message()).isEqualTo("트리거의 담당 역할 'ghost' 가 roles 에 없습니다.");
  }

  @Test
  @DisplayName("라벨 추가에 라벨이, 상태 변경에 상태가 없으면 START_TRIGGER_VALUE_REQUIRED 오류")
  void triggerValueRequired_errors() {
    List<WorkflowProblem> a = validate(withTriggers("triggers:\n  - { on: labelAdded }\n"));
    List<WorkflowProblem> b = validate(withTriggers("triggers:\n  - { on: statusChanged }\n"));

    assertThat(a).extracting(WorkflowProblem::code).containsExactly("START_TRIGGER_VALUE_REQUIRED");
    assertThat(b).extracting(WorkflowProblem::code).containsExactly("START_TRIGGER_VALUE_REQUIRED");
    assertThat(a.get(0).severity()).isEqualTo("ERROR");
    assertThat(a.get(0).message()).isEqualTo("라벨 추가 트리거에는 라벨을, 상태 변경 트리거에는 상태를 골라 주세요.");
  }

  @Test
  @DisplayName("시작 라벨이 프로젝트에 없으면 라벨 키 위치에 오류를 낸다")
  void startLabel_unknown_errorsAtLabelKey() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE + WORK + END_NODE,
            "start:\n  - when:\n      issueType: '  AI Queue  '\n    to: work\n");
    WorkflowModel model = readLabelStart(yaml);
    SourceMap source = WorkflowYamlParser.parse(yaml.replace("issueType", "issueLabel")).source();
    ProjectVocabulary vocab = ProjectVocabulary.of(Set.of("TASK"), Map.of(), Set.of());

    List<WorkflowProblem> problems =
        withoutDeprecated(lenient(model, everyone(model), source, vocab));

    assertThat(problems)
        .extracting(WorkflowProblem::code)
        .containsExactly("START_ISSUE_LABEL_UNKNOWN");
    WorkflowProblem problem =
        expect(problems, "START_ISSUE_LABEL_UNKNOWN", "ERROR", null, lineOf(yaml, "AI Queue"));
    assertThat(problem.column()).isEqualTo(7);
    assertThat(problem.message()).contains("라벨", "AI Queue");
  }

  @Test
  @DisplayName("프로젝트 시작 라벨 이름은 대소문자와 앞뒤 공백을 무시해 찾는다")
  void startLabel_known_ignoresCaseAndWhitespace() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE + WORK + END_NODE,
            "start:\n  - { when: { issueType: '  aI QUEUE  ' }, to: work }\n");
    WorkflowModel model = readLabelStart(yaml);
    ProjectVocabulary vocab =
        ProjectVocabulary.of(Set.of(), Map.of("ai queue", List.of(1L)), Set.of());

    assertThat(lenient(model, everyone(model), SourceMap.empty(), vocab)).isEmpty();
  }

  @Test
  @DisplayName("게시한 라벨 ID 가 남아 있고 이름만 바뀌면 START_ISSUE_LABEL_RENAMED 경고만 낸다(WP-2186 리뷰 후속)")
  void startLabel_renamed_warnsWithCurrentName() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE + WORK + END_NODE,
            "start:\n  - { when: { issueType: ' Queue ' }, to: work }\n");
    WorkflowModel published =
        readLabelStart(yaml)
            .withStartLabelIds(
                ProjectVocabulary.of(Set.of("TASK"), Map.of("Queue", List.of(5L)), Set.of()), null);
    ProjectVocabulary renamed =
        ProjectVocabulary.of(Set.of("TASK"), Map.of(" Moved ", List.of(5L)), Set.of());
    WorkflowModel draft = readLabelStart(yaml).withStartLabelIds(renamed, published);

    assertThat(draft.start().get(0).issueLabelId()).isEqualTo(5L);
    List<WorkflowProblem> problems =
        lenientLabels(draft, everyone(draft), SourceMap.empty(), renamed);
    assertThat(problems)
        .extracting(WorkflowProblem::code)
        .containsExactly("START_ISSUE_LABEL_RENAMED");
    assertThat(problems.get(0).severity()).isEqualTo("WARNING");
    assertThat(problems.get(0).message())
        .isEqualTo(
            "시작 단계 라벨 'Queue' 의 이름이 'Moved' 로 바뀌었습니다 — 시작은 계속 되지만 YAML 을 지금 이름으로 고쳐 다시 게시해 주세요.");
    // 켜기 검사(게시본 그대로)도 경고뿐이라 켜기를 막지 않는다.
    assertThat(WorkflowValidator.validatePublishedLabelIds(published, SourceMap.empty(), renamed))
        .extracting(WorkflowProblem::severity)
        .containsExactly("WARNING");
  }

  @Test
  @DisplayName("이름이 바뀐 시작 라벨을 라벨 추가·이슈 생성 트리거가 옛 이름으로 거르면 지금은 시작되지 않는다고 경고한다(심각도는 경고)")
  void startLabel_renamed_withLabelTriggers_warnsNotStarting() {
    String yaml =
        wf(
                ROLES_OWNER,
                START_NODE + WORK + END_NODE,
                "start:\n  - { when: { issueType: Queue }, to: work }\n")
            + "triggers:\n  - { on: labelAdded, label: ' queue ' }\n";
    WorkflowModel published =
        readLabelStart(yaml)
            .withStartLabelIds(
                ProjectVocabulary.of(Set.of("TASK"), Map.of("Queue", List.of(5L)), Set.of()), null);
    ProjectVocabulary renamed =
        ProjectVocabulary.of(Set.of("TASK"), Map.of("Moved", List.of(5L)), Set.of());

    // 트리거가 라벨 ID 를 이었으면(재게시 경로, WP-2225) 이름이 바뀌어도 계속 맞으므로 시작 줄 문구만 나온다.
    List<WorkflowProblem> linked =
        WorkflowValidator.validatePublishedLabelIds(published, SourceMap.empty(), renamed);
    assertThat(linked)
        .extracting(WorkflowProblem::code)
        .containsExactly("START_ISSUE_LABEL_RENAMED");
    assertThat(linked.get(0).message())
        .isEqualTo(
            "시작 단계 라벨 'Queue' 의 이름이 'Moved' 로 바뀌었습니다 — 시작은 계속 되지만 YAML 을 지금 이름으로 고쳐 다시 게시해 주세요.");

    // 라벨 ID 가 없는 옛 게시본 트리거는 이름으로 맞추므로 지금 문구를 그대로 낸다.
    List<WorkflowProblem> problems =
        WorkflowValidator.validatePublishedLabelIds(
            withoutTriggerLabelIds(published), SourceMap.empty(), renamed);
    assertThat(problems)
        .extracting(WorkflowProblem::code)
        .containsExactly("START_ISSUE_LABEL_RENAMED");
    assertThat(problems.get(0).severity()).isEqualTo("WARNING");
    assertThat(problems.get(0).message())
        .isEqualTo(
            "시작 단계 라벨 'Queue' 의 이름이 'Moved' 로 바뀌었습니다 — 라벨 추가 트리거는 이름으로 맞추므로 지금은 시작되지 않습니다 — YAML 의 라벨 이름을 지금 이름으로 고쳐 다시 게시해 주세요.");

    WorkflowModel both =
        readLabelStart(yaml + "  - { on: issueCreated, label: Queue }\n")
            .withStartLabelIds(
                ProjectVocabulary.of(Set.of("TASK"), Map.of("Queue", List.of(5L)), Set.of()), null);
    assertThat(
            WorkflowValidator.validatePublishedLabelIds(
                    withoutTriggerLabelIds(both), SourceMap.empty(), renamed)
                .get(0)
                .message())
        .contains("라벨 추가·이슈 생성 트리거는 이름으로 맞추므로 지금은 시작되지 않습니다");
  }

  @Test
  @DisplayName("켜기(게시본 검사)에서 지워진 시작 라벨과 같은 이름의 라벨이 있으면 다시 게시하라고 안내한다")
  void startLabel_deleted_publishedCheck_suggestsRepublish() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE + WORK + END_NODE,
            "start:\n  - { when: { issueType: Queue }, to: work }\n");
    WorkflowModel published =
        readLabelStart(yaml)
            .withStartLabelIds(
                ProjectVocabulary.of(Set.of("TASK"), Map.of("Queue", List.of(5L)), Set.of()), null);
    ProjectVocabulary recreated =
        ProjectVocabulary.of(Set.of("TASK"), Map.of("Queue", List.of(9L)), Set.of());

    List<WorkflowProblem> problems =
        WorkflowValidator.validatePublishedLabelIds(published, SourceMap.empty(), recreated);
    assertThat(problems)
        .extracting(WorkflowProblem::code)
        .containsExactly("START_ISSUE_LABEL_UNKNOWN");
    assertThat(problems.get(0).message())
        .isEqualTo("프로젝트에서 처음 지정한 'Queue' 라벨을 찾을 수 없습니다. 같은 이름의 라벨이 있으니 다시 게시하면 그 라벨로 이어집니다.");
  }

  @Test
  @DisplayName("게시한 라벨 ID 의 라벨이 지워졌으면 지금처럼 START_ISSUE_LABEL_UNKNOWN 오류다")
  void startLabel_deleted_stillErrors() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE + WORK + END_NODE,
            "start:\n  - { when: { issueType: Queue }, to: work }\n");
    WorkflowModel published =
        readLabelStart(yaml)
            .withStartLabelIds(
                ProjectVocabulary.of(Set.of("TASK"), Map.of("Queue", List.of(5L)), Set.of()), null);
    ProjectVocabulary deleted =
        ProjectVocabulary.of(Set.of("TASK"), Map.of("Other", List.of(6L)), Set.of());
    WorkflowModel draft = readLabelStart(yaml).withStartLabelIds(deleted, published);

    assertThat(draft.start().get(0).issueLabelId()).isNull();
    assertThat(lenientLabels(draft, everyone(draft), SourceMap.empty(), deleted))
        .extracting(WorkflowProblem::code, WorkflowProblem::severity)
        .containsExactly(org.assertj.core.groups.Tuple.tuple("START_ISSUE_LABEL_UNKNOWN", "ERROR"));
    assertThat(WorkflowValidator.validatePublishedLabelIds(published, SourceMap.empty(), deleted))
        .extracting(WorkflowProblem::code, WorkflowProblem::severity)
        .containsExactly(org.assertj.core.groups.Tuple.tuple("START_ISSUE_LABEL_UNKNOWN", "ERROR"));
  }

  @Test
  @DisplayName("시작 라벨과 다른 라벨 ID 로 이어진 같은 이름 트리거는 흐름을 시작시키지 못하므로 이름 바뀜 문구에 센다(WP-2225 리뷰 후속)")
  void startLabel_renamed_triggerLinkedToOtherLabel_counted() {
    String yaml =
        wf(
                ROLES_OWNER,
                START_NODE + WORK + END_NODE,
                "start:\n  - { when: { issueType: Queue }, to: work }\n")
            + "triggers:\n  - { on: labelAdded, label: Queue }\n";
    // 시작 라벨 Queue(5)는 Moved 로 이름이 바뀌고, 트리거는 같은 이름의 다른 라벨 Queue(9)에 ID 로 이어진 꼴.
    WorkflowModel published =
        withTriggerLabelIds(
            readLabelStart(yaml)
                .withStartLabelIds(
                    ProjectVocabulary.of(Set.of("TASK"), Map.of("Queue", List.of(5L)), Set.of()),
                    null),
            9L);
    ProjectVocabulary renamed =
        ProjectVocabulary.of(
            Set.of("TASK"), Map.of("Moved", List.of(5L), "Queue", List.of(9L)), Set.of());

    List<WorkflowProblem> problems =
        WorkflowValidator.validatePublishedLabelIds(published, SourceMap.empty(), renamed);
    assertThat(problems)
        .extracting(WorkflowProblem::code)
        .containsExactly("START_ISSUE_LABEL_RENAMED");
    // 트리거는 Queue(9)에만, 시작 줄은 Moved(5)에만 맞아 어느 라벨을 붙여도 흐름이 시작되지 않는다.
    assertThat(problems.get(0).message())
        .isEqualTo(
            "시작 단계 라벨 'Queue' 의 이름이 'Moved' 로 바뀌었습니다 — 라벨 추가 트리거는 이름으로 맞추므로 지금은 시작되지 않습니다 — YAML 의 라벨 이름을 지금 이름으로 고쳐 다시 게시해 주세요.");
  }

  /** 모든 트리거의 라벨 ID 를 주어진 값으로 바꾼 꼴(null 이면 ID 없는 옛 게시본). */
  private static WorkflowModel withTriggerLabelIds(WorkflowModel m, Long labelId) {
    return new WorkflowModel(
        m.schema(),
        m.name(),
        m.roles(),
        m.shared(),
        m.nodes(),
        m.start(),
        m.layout(),
        m.triggers().stream().map(t -> t.withLabelId(labelId)).toList());
  }

  /** 트리거의 라벨 ID 를 뗀 모델 — 라벨 ID 를 잇기 전의 옛 게시본 꼴(WP-2225). */
  private static WorkflowModel withoutTriggerLabelIds(WorkflowModel m) {
    return withTriggerLabelIds(m, null);
  }

  /** 시작 라벨은 'Other', 트리거는 labelAdded Queue 인 정의를 게시한 꼴(Queue=5, Other=7)로 만든다. */
  private static WorkflowModel publishedQueueTrigger() {
    String yaml =
        wf(
                ROLES_OWNER,
                START_NODE + WORK + END_NODE,
                "start:\n  - { when: { issueType: Other }, to: work }\n")
            + "triggers:\n  - { on: labelAdded, label: Queue }\n";
    return readLabelStart(yaml)
        .withStartLabelIds(
            ProjectVocabulary.of(
                Set.of("TASK"), Map.of("Queue", List.of(5L), "Other", List.of(7L)), Set.of()),
            null);
  }

  @Test
  @DisplayName("트리거 라벨 이름이 바뀌면 START_TRIGGER_LABEL_RENAMED 경고만 낸다(WP-2225)")
  void triggerLabel_renamed_warns() {
    WorkflowModel draft = publishedQueueTrigger();
    assertThat(draft.triggers().get(0).labelId()).isEqualTo(5L);
    ProjectVocabulary renamed =
        ProjectVocabulary.of(
            Set.of("TASK"), Map.of("Moved", List.of(5L), "Other", List.of(7L)), Set.of());

    List<WorkflowProblem> problems =
        lenientLabels(draft, everyone(draft), SourceMap.empty(), renamed);

    assertThat(problems)
        .extracting(WorkflowProblem::code, WorkflowProblem::severity)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple("START_TRIGGER_LABEL_RENAMED", "WARNING"));
    assertThat(problems.get(0).message())
        .isEqualTo(
            "트리거 라벨 'Queue' 의 이름이 'Moved' 로 바뀌었습니다 — 트리거는 계속 맞지만 YAML 을 지금 이름으로 고쳐 다시 게시해 주세요.");
  }

  @Test
  @DisplayName("이름이 여러 라벨과 맞는 트리거 라벨은 START_TRIGGER_LABEL_AMBIGUOUS 경고를 낸다(WP-2225 리뷰)")
  void triggerLabel_ambiguous_warns() {
    String yaml =
        wf(
                ROLES_OWNER,
                START_NODE + WORK + END_NODE,
                "start:\n  - { when: { issueType: Other }, to: work }\n")
            + "triggers:\n  - { on: labelAdded, label: Queue }\n";
    ProjectVocabulary dup =
        ProjectVocabulary.of(
            Set.of("TASK"), Map.of("Queue", List.of(5L, 6L), "Other", List.of(7L)), Set.of());
    WorkflowModel draft = readLabelStart(yaml).withStartLabelIds(dup, null);
    assertThat(draft.triggers().get(0).labelId()).isNull();

    List<WorkflowProblem> problems = lenientLabels(draft, everyone(draft), SourceMap.empty(), dup);

    assertThat(problems)
        .extracting(WorkflowProblem::code, WorkflowProblem::severity)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple("START_TRIGGER_LABEL_AMBIGUOUS", "WARNING"));
    assertThat(problems.get(0).message())
        .isEqualTo(
            "프로젝트에 'Queue' 이름과 일치하는 라벨이 여럿이라 트리거를 라벨 하나로 이을 수 없습니다 — 이름으로 맞추므로 그 라벨들 중 어느 것을 붙여도 시작되고, 이름이 바뀌면 맞지 않습니다. 라벨 이름을 구분해 주세요.");
  }

  @Test
  @DisplayName("상태 변경 트리거에 적힌(무시되는) 라벨이 지워져도 켜기를 막지 않는다(WP-2225 리뷰)")
  void ignoredTriggerLabel_deleted_noError() {
    WorkflowModel base = publishedQueueTrigger();
    WorkflowModel.Trigger t = base.triggers().get(0);
    WorkflowModel.Trigger status =
        new WorkflowModel.Trigger(
            WorkflowModel.TriggerKind.STATUS_CHANGED, null, null, "Queue", "Done", null, 5L);
    WorkflowModel m =
        new WorkflowModel(
            base.schema(),
            base.name(),
            base.roles(),
            base.shared(),
            base.nodes(),
            base.start(),
            base.layout(),
            java.util.List.of(status));
    ProjectVocabulary gone =
        ProjectVocabulary.of(Set.of("TASK"), Map.of("Other", List.of(7L)), Set.of());

    assertThat(t.usesLabelFilter()).isTrue();
    assertThat(WorkflowValidator.validatePublishedLabelIds(m, SourceMap.empty(), gone)).isEmpty();
  }

  @Test
  @DisplayName("트리거 라벨 이름이 그대로면 문제가 없다(WP-2225)")
  void triggerLabel_unchanged_noProblem() {
    WorkflowModel draft = publishedQueueTrigger();
    ProjectVocabulary same =
        ProjectVocabulary.of(
            Set.of("TASK"), Map.of("Queue", List.of(5L), "Other", List.of(7L)), Set.of());

    assertThat(lenientLabels(draft, everyone(draft), SourceMap.empty(), same)).isEmpty();
  }

  @Test
  @DisplayName(
      "게시한 트리거 라벨이 지워졌으면 켜기 검사가 START_TRIGGER_LABEL_UNKNOWN 오류를 내고, ID 없는 옛 트리거는 보지 않는다(WP-2225)")
  void publishedTriggerLabel_deleted_errors() {
    WorkflowModel published = publishedQueueTrigger();
    ProjectVocabulary recreated =
        ProjectVocabulary.of(
            Set.of("TASK"), Map.of("Queue", List.of(9L), "Other", List.of(7L)), Set.of());

    List<WorkflowProblem> problems =
        WorkflowValidator.validatePublishedLabelIds(published, SourceMap.empty(), recreated);
    assertThat(problems)
        .extracting(WorkflowProblem::code, WorkflowProblem::severity)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple("START_TRIGGER_LABEL_UNKNOWN", "ERROR"));
    assertThat(problems.get(0).message())
        .isEqualTo("프로젝트에서 처음 지정한 'Queue' 트리거 라벨을 찾을 수 없습니다. 같은 이름의 라벨이 있으니 다시 게시해 이어 주세요.");

    assertThat(
            WorkflowValidator.validatePublishedLabelIds(
                withoutTriggerLabelIds(published), SourceMap.empty(), recreated))
        .isEmpty();
  }

  /** YAML 스키마에 의존하지 않고 저장 형식에서 같은 시작 모델을 만든다. */
  private static WorkflowModel readLabelStart(String yaml) {
    WorkflowModel base = WorkflowYamlParser.parse(yaml).model();
    assertThat(base).isNotNull();
    return WorkflowModelJson.read(WorkflowModelJson.write(base).replace("issueType", "issueLabel"));
  }

  @Test
  @DisplayName("분기 노드 조건에 issueType 을 쓰면 CONDITION_ISSUE_TYPE_START_ONLY 오류")
  void issueTypeInDecision_errors() {
    String yaml =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  route:\n    type: decision\n    conditions:\n"
                + "      - { when: { issueType: 버그 }, to: work }\n    default: work\n"
                + WORK
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: route }\n");

    List<WorkflowProblem> ps = validate(yaml);

    assertThat(ps)
        .extracting(WorkflowProblem::code)
        .containsExactly("CONDITION_ISSUE_TYPE_START_ONLY");
    assertThat(ps.get(0).severity()).isEqualTo("ERROR");
    assertThat(ps.get(0).message()).isEqualTo("유형 조건은 시작 단계에서만 쓸 수 있습니다.");
  }

  @Test
  @DisplayName(
      "human_task 의 unresponsive 는 UNRESPONSIVE_NOT_AGENT_TASK, 5분 미만은 UNRESPONSIVE_TOO_SHORT, decision 의 irreversible 은 IRREVERSIBLE_NOT_TASK(WP-2246)")
  void unresponsiveAndIrreversibleRules() {
    String human =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    unresponsive: { pickup: PT10M }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(with(validate(human), "UNRESPONSIVE_NOT_AGENT_TASK")).hasSize(1);
    assertThat(with(validate(human), "NODE_FIELD_NOT_ALLOWED")).isEmpty();

    String shortAgent =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: agent_task\n    role: owner\n    unresponsive: { pickup: PT4M }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(with(validate(shortAgent), "UNRESPONSIVE_TOO_SHORT")).hasSize(1);
    assertThat(with(validate(shortAgent), "UNRESPONSIVE_NOT_AGENT_TASK")).isEmpty();

    String decision =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  d:\n    type: decision\n    irreversible: true\n    default: end\n"
                + END_NODE,
            "start:\n  - { when: { assigneeRole: owner }, to: d }\n");
    assertThat(with(validate(decision), "IRREVERSIBLE_NOT_TASK")).hasSize(1);

    String ok =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: agent_task\n    role: owner\n    irreversible: true\n"
                + "    unresponsive: { pickup: PT5M, silence: PT2H }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(validate(ok))
        .extracting(WorkflowProblem::code)
        .doesNotContain(
            "UNRESPONSIVE_TOO_SHORT", "UNRESPONSIVE_NOT_AGENT_TASK", "IRREVERSIBLE_NOT_TASK");
  }

  @Test
  @DisplayName(
      "rebalance 는 agent_task 에만(REBALANCE_NOT_AGENT_TASK), after 는 5분 이상(REBALANCE_TOO_SHORT)이다(WP-2778)")
  void rebalanceRules() {
    String human =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    rebalance: { after: PT10M }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(with(validate(human), "REBALANCE_NOT_AGENT_TASK")).hasSize(1);
    assertThat(with(validate(human), "NODE_FIELD_NOT_ALLOWED")).isEmpty();

    // 끄는 표기(off)도 agent_task 밖에서는 쓸 수 없다 — 사람 노드에 적힌 off 는 뜻 없는 설정이라 알린다.
    String humanOff =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: human_task\n    role: owner\n    rebalance: off\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(with(validate(humanOff), "REBALANCE_NOT_AGENT_TASK")).hasSize(1);

    String shortAgent =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work:\n    type: agent_task\n    role: owner\n    rebalance: { after: PT1M }\n"
                + "    outcomes: { done: { to: end } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(with(validate(shortAgent), "REBALANCE_TOO_SHORT")).hasSize(1);
    assertThat(with(validate(shortAgent), "REBALANCE_NOT_AGENT_TASK")).isEmpty();

    for (String ok : java.util.List.of("{ after: PT5M }", "{}", "off")) {
      String doc =
          wf(
              ROLES_OWNER,
              START_NODE
                  + "  work:\n    type: agent_task\n    role: owner\n    rebalance: "
                  + ok
                  + "\n    outcomes: { done: { to: end } }\n"
                  + END_NODE,
              START_TO_WORK);
      assertThat(validate(doc))
          .extracting(WorkflowProblem::code)
          .doesNotContain("REBALANCE_TOO_SHORT", "REBALANCE_NOT_AGENT_TASK");
    }
  }

  @Test
  @DisplayName("rebalance.returnAfter 는 5분 이상이어야 한다(REBALANCE_TOO_SHORT, WP-3028)")
  void rebalanceReturnAfterRules() {
    for (String value : java.util.List.of("PT4M", "PT5M")) {
      String doc =
          wf(
              ROLES_OWNER,
              START_NODE
                  + "  work:\n    type: agent_task\n    role: owner\n    rebalance: { returnAfter: "
                  + value
                  + " }\n    outcomes: { done: { to: end } }\n"
                  + END_NODE,
              START_TO_WORK);
      List<WorkflowProblem> shorts = with(validate(doc), "REBALANCE_TOO_SHORT");
      if (value.equals("PT4M")) {
        assertThat(shorts).hasSize(1);
        assertThat(shorts.get(0).message()).contains("rebalance.returnAfter");
        assertThat(shorts.get(0).nodeKey()).isEqualTo("work");
      } else {
        assertThat(shorts).isEmpty();
      }
    }
  }

  @Test
  @DisplayName("review 는 에이전트 노드 결과에만 쓸 수 있고 1~40자여야 한다(WP-2364)")
  void outcomeReview_rules() {
    String human =
        wf(
            ROLES_OWNER,
            START_NODE
                + "  work: { type: human_task, role: owner, outcomes: { done: { to: end, name: 완료, review: 머지됨 } } }\n"
                + END_NODE,
            START_TO_WORK);
    List<WorkflowProblem> ps = validate(human);
    expect(ps, "OUTCOME_REVIEW_NOT_ALLOWED", "ERROR", "work", lineOf(human, "work:"));
    assertThat(
            ps.stream()
                .filter(p -> p.code().equals("OUTCOME_REVIEW_NOT_ALLOWED"))
                .findFirst()
                .get()
                .message())
        .isEqualTo("review 는 AI 작업(agent_task) 노드의 결과에만 쓸 수 있습니다.");

    String agent = agent("머지됨");
    assertThat(with(validate(agent), "OUTCOME_REVIEW_NOT_ALLOWED")).isEmpty();
    assertThat(with(validate(agent), "OUTCOME_REVIEW_LENGTH")).isEmpty();
    assertThat(with(validate(agent("x".repeat(40))), "OUTCOME_REVIEW_LENGTH")).isEmpty();
    // 스키마(yaml 경로)가 먼저 거르므로, 길이 검사는 저장본 JSON 을 고쳐 읽은 모델로 확인한다.
    assertThat(with(validateReviewJson("x".repeat(41)), "OUTCOME_REVIEW_LENGTH")).hasSize(1);
    assertThat(with(validateReviewJson(""), "OUTCOME_REVIEW_LENGTH")).hasSize(1);
  }

  @Test
  @DisplayName("review 40자는 UTF-16 길이가 아니라 코드 포인트로 센다 — 이모지 40개는 통과, 41개는 거절(WP-2364 리뷰 후속)")
  void outcomeReview_lengthCountsCodePoints() {
    assertThat(with(validateReviewJson("😀".repeat(40)), "OUTCOME_REVIEW_LENGTH")).isEmpty();
    assertThat(with(validateReviewJson("😀".repeat(41)), "OUTCOME_REVIEW_LENGTH")).hasSize(1);
  }

  private static List<WorkflowProblem> validateReviewJson(String review) {
    WorkflowModel base = WorkflowYamlParser.parse(agent("머지됨")).model();
    WorkflowModel m =
        WorkflowModelJson.read(
            WorkflowModelJson.write(base)
                .replace("\"review\":\"머지됨\"", "\"review\":\"" + review + "\""));
    return WorkflowValidator.validate(m, ProjectMembers.of(List.of()));
  }

  private static String agent(String review) {
    return wf(
        ROLES_OWNER,
        START_NODE
            + "  work: { type: agent_task, outcomes: { done: { to: end, review: "
            + review
            + " } } }\n"
            + END_NODE,
        START_TO_WORK);
  }

  // ───────────────────────── 문구는 화면 이름으로 말한다(WP-3682) ─────────────────────────

  private static final String TYPE_CHOICES =
      "시작(start)·종료(end)·분기(decision)·AI 작업(agent_task)·사람 차례(human_task)";

  /** code 문제가 하나뿐임을 확인하고 그 문구를 돌려준다. */
  private static String messageOf(List<WorkflowProblem> ps, String code) {
    assertThat(with(ps, code)).as("%s in %s", code, ps).hasSize(1);
    return with(ps, code).get(0).message();
  }

  @Test
  @DisplayName("시작·종료 구조 문구는 화면 노드 이름으로 말한다")
  void messages_structureUsesScreenNames() {
    assertThat(messageOf(validate(wf(ROLES_OWNER, WORK + END_NODE, START_TO_WORK)), "START_COUNT"))
        .isEqualTo("시작 노드는 정확히 하나여야 합니다(지금 0개).");
    assertThat(
            messageOf(
                validate(
                    wf(
                        ROLES_OWNER,
                        START_NODE + "  start2: { type: start }\n" + WORK + END_NODE,
                        START_TO_WORK)),
                "START_COUNT"))
        .isEqualTo("시작 노드는 정확히 하나여야 합니다(지금 2개).");
    assertThat(
            messageOf(
                validate(wf(ROLES_OWNER, START_NODE + WORK + END_NODE, "start: []\n")),
                "START_CONDITIONS_EMPTY"))
        .isEqualTo("시작 조건 목록이 비어 있습니다. 시작할 길을 하나 이상 적어 주세요.");

    List<WorkflowProblem> noEnd =
        validate(
            wf(
                ROLES_OWNER,
                START_NODE
                    + "  work: { type: human_task, role: owner, outcomes: { done: { to: start } } }\n",
                START_TO_WORK));
    assertThat(messageOf(noEnd, "END_MISSING")).isEqualTo("종료 노드가 없습니다. 흐름이 끝나는 곳이 필요합니다.");
    assertThat(messageOf(noEnd, "START_INCOMING"))
        .isEqualTo("시작 노드로 들어오는 연결은 쓸 수 없습니다. 시작은 흐름의 처음에만 있습니다.");

    assertThat(
            messageOf(
                validate(
                    wf(
                        ROLES_OWNER,
                        START_NODE
                            + WORK
                            + "  lone: { type: human_task, role: owner, outcomes: { done: { to: end } } }\n"
                            + END_NODE,
                        START_TO_WORK)),
                "NODE_UNREACHABLE"))
        .isEqualTo("시작에서 이 노드로 닿는 길이 없습니다.");

    List<WorkflowProblem> deadEnd =
        validate(
            wf(
                ROLES_OWNER,
                START_NODE
                    + "  work: { type: human_task, role: owner, outcomes: { done: { to: end }, stuck: { to: trap } } }\n"
                    + "  trap: { type: human_task, role: owner, outcomes: { again: { to: trap } } }\n"
                    + END_NODE,
                START_TO_WORK));
    assertThat(messageOf(deadEnd, "NODE_DEAD_END"))
        .isEqualTo("이 노드에서 종료로 가는 길이 없습니다. 「조치 필요 시」(onError) 이동은 사람 조치라 세지 않습니다.");
    assertThat(messageOf(deadEnd, "LOOP_WITHOUT_MAX_VISITS"))
        .isEqualTo(
            "되돌아가는 고리에 「반복 알림」(maxVisits)을 정한 노드가 없어 끝없이 돌 수 있습니다. 고리 안 한 노드에 「반복 알림」을 정해 주세요.");

    assertThat(
            messageOf(
                validate(
                    wf(
                        ROLES_OWNER,
                        START_NODE
                            + "  a: { type: decision, default: b }\n"
                            + "  b: { type: decision, default: a }\n"
                            + END_NODE,
                        "start:\n  - { when: { assigneeRole: owner }, to: a }\n")),
                "AUTO_LOOP"))
        .isEqualTo("시작·분기 노드끼리만 도는 고리입니다. 사람이나 AI가 끼지 않으면 끝나지 않습니다.");
  }

  /** 노드 하나만 바꿔 끼운 정의(그 노드 키는 work). */
  private static List<WorkflowProblem> validateWork(String node) {
    return validate(
        wf(ROLES_OWNER, START_NODE + "  work: " + node + "\n" + END_NODE, START_TO_WORK));
  }

  @Test
  @DisplayName("노드 종류·필드 문구는 종류를 화면 이름으로 말한다")
  void messages_nodeTypeUsesScreenNames() {
    // type 이 아예 없는 노드는 파서가 막으므로 손으로 만든 모델로 확인한다.
    LinkedHashMap<String, WorkflowModel.Node> nodes = new LinkedHashMap<>();
    nodes.put("blank", hand("blank", null, null, Map.of()));
    WorkflowModel untyped =
        new WorkflowModel("genia/workflow@1", "t", Map.of(), Map.of(), nodes, List.of(), Map.of());
    assertThat(messageOf(lenient(untyped, ProjectMembers.of(List.of())), "NODE_TYPE_UNKNOWN"))
        .isEqualTo("노드 종류(type)가 없습니다. " + TYPE_CHOICES + " 중에서 골라 주세요.");
    assertThat(messageOf(validateWork("{ type: foo }"), "NODE_TYPE_UNKNOWN"))
        .isEqualTo("노드 종류 'foo' 을(를) 알 수 없습니다. " + TYPE_CHOICES + " 중에서 골라 주세요.");
    assertThat(messageOf(validateWork("{ type: wait }"), "NODE_TYPE_RESERVED"))
        .isEqualTo("노드 종류 'wait' 은(는) 아직 지원하지 않음 — 지금은 쓸 수 없습니다. " + TYPE_CHOICES + " 중에서 골라 주세요.");

    assertThat(
            messageOf(
                validate(
                    wf(
                        ROLES_OWNER,
                        START_NODE + WORK + "  end: { type: end, role: owner }\n",
                        START_TO_WORK)),
                "NODE_FIELD_NOT_ALLOWED"))
        .isEqualTo("종료 노드에는 'role' 를 쓸 수 없습니다. 이 필드를 지워 주세요.");

    // 모르는 종류는 종류 문제만 낸다 — unresponsive 검사까지 가지 않는다.
    assertThat(
            with(
                validateWork("{ type: foo, unresponsive: { pickup: PT10M } }"),
                "UNRESPONSIVE_NOT_AGENT_TASK"))
        .isEmpty();

    String human = "{ type: human_task, role: owner, outcomes: { done: { to: end } }, ";
    assertThat(
            messageOf(
                validateWork(human + "unresponsive: { pickup: PT10M } }"),
                "UNRESPONSIVE_NOT_AGENT_TASK"))
        .isEqualTo("사람 차례 노드에는 'unresponsive' 를 쓸 수 없습니다. AI 작업(agent_task) 노드에만 적을 수 있습니다.");
    assertThat(
            messageOf(
                validateWork(human + "rebalance: { after: PT10M } }"), "REBALANCE_NOT_AGENT_TASK"))
        .isEqualTo("사람 차례 노드에는 'rebalance' 를 쓸 수 없습니다. AI 작업(agent_task) 노드에만 적을 수 있습니다.");
    assertThat(
            messageOf(
                validateWork("{ type: decision, irreversible: true, default: end }"),
                "IRREVERSIBLE_NOT_TASK"))
        .isEqualTo("분기 노드에는 'irreversible' 을 쓸 수 없습니다. AI 작업·사람 차례 노드에만 적을 수 있습니다.");
  }

  @Test
  @DisplayName("역할 문구는 역할 이름으로 말하고, 이름이 없으면 키를 따옴표로 보인다")
  void messages_unusedRoleUsesRoleName() {
    Map<String, String> expected =
        Map.of(
            "{ name: 검토자 }", "역할 「검토자」는 어디에도 쓰이지 않습니다.",
            "{ name: 팀장 }", "역할 「팀장」은 어디에도 쓰이지 않습니다.",
            "{ name: QA }", "역할 「QA」은(는) 어디에도 쓰이지 않습니다.",
            "{}", "역할 'role_1'은(는) 어디에도 쓰이지 않습니다.");
    expected.forEach(
        (role, message) ->
            assertThat(
                    messageOf(
                        validate(
                            wf(
                                ROLES_OWNER + "  role_1: " + role + "\n",
                                START_NODE + WORK + END_NODE,
                                START_TO_WORK)),
                        "ROLE_UNUSED"))
                .isEqualTo(message));

    String longName =
        messageOf(
            validate(
                wf(
                    ROLES_OWNER + "  role_1: { name: " + "가".repeat(100) + " }\n",
                    START_NODE + WORK + END_NODE,
                    START_TO_WORK)),
            "ROLE_UNUSED");
    assertThat(longName).contains("…」").hasSizeLessThanOrEqualTo(500);
  }

  @Test
  @DisplayName("이름이 같은 역할은 키를 괄호로 덧붙여 구별한다")
  void messages_sameRoleNameAddsKey() {
    // 한쪽 이름의 앞뒤 공백은 화면에 안 보이므로 같은 이름으로 센다.
    assertThat(
            with(
                validate(
                    wf(
                        ROLES_OWNER
                            + "  role_1: { name: 새 역할 }\n"
                            + "  role_2: { name: ' 새 역할 ' }\n",
                        START_NODE + WORK + END_NODE,
                        START_TO_WORK)),
                "ROLE_UNUSED"))
        .extracting(WorkflowProblem::message)
        .containsExactly("역할 「새 역할」(role_1)은 어디에도 쓰이지 않습니다.", "역할 「새 역할」(role_2)은 어디에도 쓰이지 않습니다.");
  }

  @Test
  @DisplayName("80자에서 잘려 같아 보이는 역할 이름도 키로 구별하고, 조사는 보이는 글자로 고른다")
  void messages_clippedRoleNamesAddKey() {
    String head = "가".repeat(80);
    assertThat(
            with(
                validate(
                    wf(
                        ROLES_OWNER
                            + "  role_1: { name: "
                            + head
                            + "팀장 }\n  role_2: { name: "
                            + head
                            + "검토자 }\n",
                        START_NODE + WORK + END_NODE,
                        START_TO_WORK)),
                "ROLE_UNUSED"))
        .extracting(WorkflowProblem::message)
        .containsExactly(
            "역할 「" + head + "…」(role_1)은(는) 어디에도 쓰이지 않습니다.",
            "역할 「" + head + "…」(role_2)은(는) 어디에도 쓰이지 않습니다.");
  }

  @Test
  @DisplayName("이름이 같은 도착 노드는 키를 괄호로 덧붙여 구별한다")
  void messages_sameNodeNameAddsKey() {
    // 화면에서 더한 노드는 기본 이름이 같다 — 이 문제의 위치는 보내는 노드라 문구가 도착 노드를 가려 줘야 한다.
    String yaml =
        wf(
            ROLES_OWNER + "  dev: { members: [dev@example.com] }\n",
            START_NODE
                + "  work:\n    type: human_task\n    name: 새 사람 차례\n    role: owner\n    outcomes:\n"
                + "      done: { to: end }\n      hand: { to: next, assignTo: owner }\n"
                + "  next: { type: human_task, name: 새 사람 차례, role: dev, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(messageOf(validate(yaml), "ASSIGNEE_OUTSIDE_TARGET_ROLE"))
        .isEqualTo(
            "역할 'owner'의 구성원 중 도착 노드 「새 사람 차례」(next)의 담당 역할 'dev'에 속한 사람이 없어 이 이동은 항상 거절됩니다.");
  }

  @Test
  @DisplayName("지정 없음·활성 없음 문구는 역할 이름으로 말한다")
  void messages_assignmentUsesRoleName() {
    String roles = ROLES_OWNER + "  role_1: { name: 검토자 }\n";
    String tail = " 담당 지정이 한 명도 없습니다. 담당 지정에서 이 역할을 맡을 사람을 정해 주세요.";
    assertThat(
            messageOf(
                validate(
                    wf(
                        roles,
                        START_NODE
                            + "  work: { type: human_task, role: role_1, outcomes: { done: { to: end } } }\n"
                            + END_NODE,
                        START_TO_WORK)),
                "ASSIGNMENT_MISSING"))
        .isEqualTo("역할 「검토자」는 노드가 쓰는데" + tail);
    assertThat(
            messageOf(
                validate(
                    wf(
                        roles,
                        START_NODE + WORK + END_NODE,
                        "start:\n  - { when: { assigneeRole: role_1 }, to: work }\n")),
                "ASSIGNMENT_MISSING"))
        .isEqualTo("역할 「검토자」는 시작 조건이나 담당 바꾸기(assignTo)에 쓰는데" + tail);
    assertThat(
            messageOf(
                validate(
                    wf(
                        "roles:\n  owner: { name: 검토자, members: [ghost@example.com] }\n",
                        START_NODE + WORK + END_NODE,
                        START_TO_WORK),
                    List.of()),
                "ASSIGNMENT_NO_ACTIVE"))
        .isEqualTo("역할 「검토자」에 지정된 사람이 모두 지금 활성 구성원이 아닙니다. 이 역할의 단계는 맡을 사람이 없어 막힙니다.");
  }

  @Test
  @DisplayName("겹침 문구는 역할 이름과 도착 노드 이름으로 말한다")
  void messages_assigneeOutsideUsesNames() {
    String roles =
        "roles:\n"
            + "  owner: { name: 개발자, members: [dev@example.com] }\n"
            + "  rev: { name: 검토자, members: [rev@example.com] }\n";
    String work =
        "  work: { type: human_task, role: owner, outcomes: { done: { to: check, assignTo: owner } } }\n";
    String byRole =
        wf(
            roles,
            START_NODE
                + work
                + "  check: { type: human_task, name: 검토, role: rev, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);
    assertThat(messageOf(validate(byRole), "ASSIGNEE_OUTSIDE_TARGET_ROLE"))
        .isEqualTo("역할 「개발자」의 구성원 중 도착 노드 「검토」의 담당 역할 「검토자」에 속한 사람이 없어 이 이동은 항상 거절됩니다.");

    String direct =
        wf(
            roles,
            START_NODE
                + work
                + "  check: { type: human_task, name: 검토, assign: direct, outcomes: { done: { to: end } } }\n"
                + END_NODE,
            START_TO_WORK);
    List<ProjectMembers.Member> people =
        List.of(
            new ProjectMembers.Member("dev@example.com", "USER", null),
            new ProjectMembers.Member("rev@example.com", "USER", null));
    WorkflowAssignments assigned =
        new WorkflowAssignments(
            assignmentsFrom(direct).roles(), Map.of("check", Set.of(idOf("rev@example.com"))));
    assertThat(messageOf(validateRaw(direct, people, assigned), "ASSIGNEE_OUTSIDE_TARGET_ROLE"))
        .isEqualTo(
            "역할 「개발자」의 구성원 중 도착 노드 「검토」의 직접 지정 담당(assign: direct)에 속한 사람이 없어 이 이동은 항상 거절됩니다.");
  }
}
