package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.domain.IssueTypeNames;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.ParseResult;
import com.workplace.issue.workflow.domain.ProjectMembers;
import com.workplace.issue.workflow.domain.ProjectVocabulary;
import com.workplace.issue.workflow.domain.SourceMap;
import com.workplace.issue.workflow.domain.StartOverlap;
import com.workplace.issue.workflow.domain.WorkflowAssignments;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import com.workplace.issue.workflow.domain.WorkflowModelJson;
import com.workplace.issue.workflow.domain.WorkflowValidator;
import com.workplace.issue.workflow.domain.WorkflowYamlParser;
import com.workplace.issue.workflow.dto.AssignmentRename;
import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.dto.PublishResult;
import com.workplace.issue.workflow.dto.SaveDraftResult;
import com.workplace.issue.workflow.dto.SaveWorkflowDraftRequest;
import com.workplace.issue.workflow.dto.UpdateAssignmentsRequest;
import com.workplace.issue.workflow.dto.UpdateWorkflowRequest;
import com.workplace.issue.workflow.dto.ValidateWorkflowRequest;
import com.workplace.issue.workflow.dto.WorkflowActiveVersion;
import com.workplace.issue.workflow.dto.WorkflowActor;
import com.workplace.issue.workflow.dto.WorkflowAssignmentsView;
import com.workplace.issue.workflow.dto.WorkflowDetail;
import com.workplace.issue.workflow.dto.WorkflowProblem;
import com.workplace.issue.workflow.dto.WorkflowSummary;
import com.workplace.issue.workflow.dto.WorkflowValidationResult;
import com.workplace.issue.workflow.dto.WorkflowVersionDetail;
import com.workplace.issue.workflow.dto.WorkflowVersionSummary;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.repository.WorkflowAssignmentRepository;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.repository.WorkflowVersionRow;
import com.workplace.issue.workflow.repository.WorkflowVersionSummaryRow;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 워크플로우 정의의 초안 저장·검증·게시·되돌리기(WP-1984). 실행은 하지 않는다.
 *
 * <p>순서는 모든 경로가 같다: 읽을 수 있는지(못 보면 없는 것과 같은 404) → 쓰기 권한(OWNER, 테넌트 ADMIN 우회) → 행 잠금 → 내용
 * 검사(크기·이름·충돌). RLS 는 FK 삽입을 막지 않으므로 부모 id(프로젝트·워크플로우)는 이 확인을 지난 값만 저장소에 넘기고, 잠근 뒤에는 잠근 행의 값만 쓴다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class WorkflowDefinitionService {

  private static final String OWNER = "OWNER";

  private final WorkflowRepository workflowRepository;
  private final WorkflowRunRepository runRepository;
  private final WorkflowMemberLookup memberLookup;
  private final WorkflowAssignmentLookup assignmentLookup;
  private final WorkflowAssignmentRepository assignmentRepository;
  private final ProjectRepository projectRepository;
  private final ProjectAccessGuard accessGuard;
  private final UserRepository userRepository;
  private final WorkflowModelLoader modelLoader;
  private final WorkflowVocabularyLookup vocabularyLookup;
  private final IssueRepository issueRepository;

  /** 일정 만들 이슈 유형·상위 조합 검사용(WP-2185). */
  private final IssueTypeRepository typeRepository;

  /**
   * 프로젝트의 워크플로우 목록(요약). manualStart 는 활성 게시본 모델(캐시)에 수동 시작 트리거가 있는지다 — 실제 시작이 활성 버전으로 하므로 초안이 아니라
   * 게시본을 본다(WP-2182). assignedStart 도 같은 규칙으로 담당 지정 트리거를 본다. 모델은 RLS 로 보인 정의 행의 활성 버전 id 로만 꺼낸다(캐시
   * 규칙).
   */
  @Transactional(readOnly = true)
  public List<WorkflowSummary> list(long projectId, long callerId) {
    ProjectRow project = readableProject(projectId, callerId);
    return workflowRepository.findByProject(project.id()).stream()
        .map(
            r -> {
              // 게시 전이면 모델이 없어 둘 다 false
              WorkflowModel active =
                  r.activeVersionId() == null ? null : modelLoader.get(r.activeVersionId());
              return new WorkflowSummary(
                  r.id(),
                  r.name(),
                  r.enabled(),
                  r.activeVersionNo(),
                  r.draftChanged(),
                  active != null && active.hasTrigger(TriggerKind.MANUAL),
                  active != null && active.hasTrigger(TriggerKind.ASSIGNED));
            })
        .toList();
  }

  /** 한 건 — 초안의 문제는 구성원이 바뀔 수 있어 읽을 때마다 계산한다. */
  @Transactional(readOnly = true)
  public WorkflowDetail get(long workflowId, long callerId) {
    WorkflowRow workflow = readable(workflowId, callerId).workflow();
    // 지운 정의는 단건 조회에서 없는 것과 같다(버전·실행 이력 조회만 읽힌다).
    if (workflow.deletedAt() != null) {
      throw WorkflowException.notFound();
    }
    return detail(workflow);
  }

  /** 저장하지 않고 검증만 한다. 크기 초과·저장할 수 없는 글자도 예외가 아니라 문제로 돌려준다. */
  @Transactional(readOnly = true)
  public WorkflowValidationResult validate(ValidateWorkflowRequest req, long callerId) {
    ProjectRow project = readableProject(req.projectId(), callerId);
    Long activeVersionId = null;
    if (req.workflowId() != null) {
      WorkflowRow workflow = readable(req.workflowId(), callerId).workflow();
      if (workflow.deletedAt() != null || !Objects.equals(workflow.projectId(), project.id())) {
        throw WorkflowException.notFound();
      }
      activeVersionId = workflow.activeVersionId();
    }
    // 편집 중인 정의(id 있음)면 그 지정표로 지정 검사를 한다. id 없는 자유 YAML 은 지정 검사를 건너뛴다(WP-2230).
    return new WorkflowValidationResult(
        check(project.id(), req.yaml(), activeVersionId, req.workflowId()).problems());
  }

  /** 게시 버전 목록 — 게시자는 사용자 조회 한 번, 버전별 활성 실행 수는 집계 한 번으로 붙인다(WP-1985). */
  @Transactional(readOnly = true)
  public List<WorkflowVersionSummary> versions(long workflowId, long callerId) {
    WorkflowRow workflow = readable(workflowId, callerId).workflow();
    List<WorkflowVersionSummaryRow> rows = workflowRepository.findVersions(workflow.id());
    Map<Long, WorkflowActor> actors =
        actorsOf(
            rows.stream()
                .map(WorkflowVersionSummaryRow::createdBy)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet()));
    // 활성(RUNNING·WAITING·SUSPENDED) 실행만 센다 — 끝난 실행은 그 버전을 붙잡지 않는다. 삭제된 이슈의 실행도 빼 실행 목록과 맞춘다.
    Map<Long, Integer> activeRuns = runRepository.countActiveByVersion(workflow.id());
    return rows.stream()
        .map(
            r ->
                new WorkflowVersionSummary(
                    r.versionNo(),
                    r.createdAt(),
                    r.createdBy() == null ? null : actors.get(r.createdBy()),
                    activeRuns.getOrDefault(r.id(), 0)))
        .toList();
  }

  /** 게시 버전 한 건(원문과 저장된 모델 JSON 그대로). */
  @Transactional(readOnly = true)
  public WorkflowVersionDetail version(long workflowId, int versionNo, long callerId) {
    WorkflowRow workflow = readable(workflowId, callerId).workflow();
    WorkflowVersionRow v = versionIn(workflow.id(), versionNo);
    return new WorkflowVersionDetail(v.versionNo(), v.sourceYaml(), v.modelJson());
  }

  /** 만들기 — 초안은 오류가 있어도 저장하고, 꺼진 채 게시 버전 없이 시작한다. */
  public WorkflowDetail create(long projectId, CreateWorkflowRequest req, long actorId) {
    ProjectRow project = accessGuard.assertWithRole(projectById(projectId).key(), actorId, OWNER);
    assertTeamProject(project);
    assertSize(req.yaml());
    assertNameFree(project.id(), req.name(), null);
    long id;
    try {
      id = workflowRepository.insert(project.id(), req.name(), req.yaml(), actorId, nowMillis());
    } catch (DuplicateKeyException e) {
      // 사전 검사와 삽입 사이에 같은 이름이 끼어든 경합 — 이 호출의 유일 제약은 이름뿐이다.
      throw WorkflowException.nameTaken();
    }
    return detail(reload(id));
  }

  /** 초안 덮어쓰기 — 오류가 있어도 저장하고 문제를 함께 돌려준다. 같은 글이어도 시각은 바뀐다. */
  public SaveDraftResult saveDraft(long workflowId, SaveWorkflowDraftRequest req, long actorId) {
    WorkflowRow locked = lockForWrite(workflowId, actorId);
    assertSize(req.yaml());
    assertNotChanged(locked, req.expectedDraftUpdatedAt());
    // 키 옮기기는 초안을 쓰기 전에 같은 트랜잭션에서 한다 — 새 키에 지정이 있으면 예외로 초안 저장 전체가 취소된다(WP-2230).
    applyRenames(locked, req.renames());
    Instant savedAt = nextDraftTime(locked.draftUpdatedAt());
    workflowRepository.updateDraft(locked.id(), req.yaml(), actorId, savedAt);
    return new SaveDraftResult(
        savedAt,
        check(locked.projectId(), req.yaml(), locked.activeVersionId(), locked.id()).problems());
  }

  /** 요청의 키 옮기기를 차례로 적용한다. 같은 키로의 옮기기는 건너뛰고, 새 키에 지정이 있으면 409 로 거절한다. */
  private void applyRenames(WorkflowRow locked, List<AssignmentRename> renames) {
    List<AssignmentRename> effective =
        renames == null
            ? List.of()
            : renames.stream().filter(r -> !r.from().equals(r.to())).toList();
    if (effective.isEmpty()) {
      return;
    }
    long workflowId = locked.id();
    // 활성 게시본이 옛 키를 아직 쓰면 옛 키 지정은 그대로 남기고 새 키로 복사한다 — 게시 전에는 실행이 게시본의 옛 키를 읽으므로 옮기면 그 노드가 담당 없음으로
    // 막힌다(WP-2230 리뷰). 게시본이 안 쓰는 키(활성 버전 없음 포함)만 옮긴다.
    WorkflowModel active =
        locked.activeVersionId() == null ? null : modelLoader.get(locked.activeVersionId());
    Map<AssignmentRename, Boolean> keepOld = new LinkedHashMap<>();
    for (AssignmentRename r : effective) {
      keepOld.put(r, active != null && yamlKeyNames(active, r.kind()).containsKey(r.from()));
    }
    // 바꾼 뒤의 지정표를 미리 만들어 본다 — 켜져 게시된 정의는 담당이 달라져도 시작 조건이 겹치지 않아야 한다(WP-2230).
    if (locked.enabled() && active != null) {
      WorkflowAssignments after = assignmentLookup.assignmentsOf(workflowId);
      try {
        for (AssignmentRename r : effective) {
          after = after.renamed(r.kind(), r.from(), r.to(), keepOld.get(r));
        }
      } catch (IllegalStateException e) {
        throw WorkflowException.assignmentRenameConflict();
      }
      assertNoStartOverlap(locked, active, after);
    }
    for (AssignmentRename r : effective) {
      try {
        assignmentRepository.renameKey(workflowId, r.kind(), r.from(), r.to(), keepOld.get(r));
      } catch (IllegalStateException e) {
        throw WorkflowException.assignmentRenameConflict();
      }
    }
  }

  /** 담당 지정 요약 — 읽기 권한이면 된다(WP-2230). 지운 정의는 없는 것과 같다. */
  @Transactional(readOnly = true)
  public WorkflowAssignmentsView assignments(long workflowId, long callerId) {
    WorkflowRow workflow = readable(workflowId, callerId).workflow();
    if (workflow.deletedAt() != null) {
      throw WorkflowException.notFound();
    }
    return assignmentsView(workflow);
  }

  /**
   * 한 키의 담당을 통째로 바꾼다(멱등) — 편집 권한(초안 저장과 같음). 사용자는 프로젝트의 활성 실효 구성원이어야 하고, 키는 초안 YAML 에 있거나 이미 지정이 남은
   * 키여야 한다(안 쓰는 키도 지우거나 고칠 수 있게). 게시 없이 바로 효력이 있다 — 실행은 다음 이동 때 이 표를 읽는다.
   *
   * <p>통째 교체라, 화면을 연 뒤 다른 사람이 넣거나 뺀 담당이 말없이 덮일 수 있다(WP-3639). 그래서 {@code expectedUserIds}(화면이 본
   * 담당)를 보내면, 정의를 잠근 뒤 지금 담당이 그와도 요청 값과도 다를 때 409 로 거절한다. 요청 값과 같으면 덮어도 잃는 것이 없어 통과한다(응답을 잃고 다시 보낸
   * 요청).
   *
   * <p>남은 지정이 없는 키를 비우는 요청은 초안에 없는 키여도 그대로 성공한다 — 다른 사람이 먼저 비운 「쓰이지 않는 지정」을 또 비운 것이다.
   */
  public WorkflowAssignmentsView updateAssignments(
      long workflowId, UpdateAssignmentsRequest req, long actorId) {
    WorkflowRow locked = lockForWrite(workflowId, actorId);
    if (locked.deletedAt() != null) {
      throw WorkflowException.notFound();
    }
    WorkflowModel model = WorkflowYamlParser.parse(locked.draftYaml()).model();
    List<WorkflowAssignmentRepository.Row> rows = assignmentRepository.listAll(locked.id());
    assertAssignmentNotChanged(rows, req);
    boolean assigned =
        rows.stream().anyMatch(r -> r.kind().equals(req.kind()) && r.key().equals(req.key()));
    if (req.userIds().isEmpty() && !assigned) {
      return assignmentsView(locked, model, rows);
    }
    if (!assigned && !yamlKeyNames(model, req.kind()).containsKey(req.key())) {
      throw WorkflowException.assignmentInvalid("초안에 없는 키이고 남은 지정도 없어 지정할 수 없습니다.");
    }
    if (!activeIdsOf(locked.projectId()).containsAll(req.userIds())) {
      throw WorkflowException.assignmentInvalid("프로젝트의 활성 구성원이 아닌 사용자는 지정할 수 없습니다.");
    }
    // 켜져 게시된 정의의 지정을 바꾸면 다른 켜진 정의와 시작 조건이 겹칠 수 있다 — 바꾼 뒤의 표로 미리 보고 겹치면 쓰기 전에 거절한다.
    if (locked.enabled() && locked.activeVersionId() != null) {
      assertNoStartOverlap(
          locked,
          modelLoader.get(locked.activeVersionId()),
          assignmentLookup.assignmentsOf(locked.id()).with(req.kind(), req.key(), req.userIds()));
    }
    assignmentRepository.replace(locked.id(), req.kind(), req.key(), req.userIds());
    return assignmentsView(locked, model, assignmentRepository.listAll(locked.id()));
  }

  /**
   * 화면이 본 담당과 지금 담당이 다르면 거절한다(WP-3639). 「지금 담당」은 {@code assignmentsView} 가 화면에 주는 것과 같이 읽히는 사용자만 센다
   * — 프로젝트를 나간 사람은 들어가고, 읽을 수 없는 사용자는 화면이 보낼 수 없으므로 뺀다. 순서와 중복은 따지지 않는다.
   */
  private void assertAssignmentNotChanged(
      List<WorkflowAssignmentRepository.Row> rows, UpdateAssignmentsRequest req) {
    if (req.expectedUserIds() == null) {
      return;
    }
    Set<Long> assigned =
        rows.stream()
            .filter(r -> r.kind().equals(req.kind()) && r.key().equals(req.key()))
            .map(WorkflowAssignmentRepository.Row::userId)
            .collect(Collectors.toSet());
    Set<Long> current =
        userRepository.findAssigneeInfos(assigned, TenantContext.get()).stream()
            .map(AssigneeInfo::id)
            .collect(Collectors.toSet());
    if (!current.equals(Set.copyOf(req.expectedUserIds()))
        && !current.equals(Set.copyOf(req.userIds()))) {
      throw WorkflowException.assignmentConflict();
    }
  }

  /** 모델의 역할마다 지정표의 username 을 memberUsernames 로 채운 새 모델(옛 파드 호환용). 지정이 없는 역할은 빈 목록이다. */
  private WorkflowModel withRoleMembers(WorkflowModel model, WorkflowAssignments assignments) {
    Set<Long> ids = new LinkedHashSet<>();
    model.roles().keySet().forEach(k -> ids.addAll(assignments.roles().getOrDefault(k, Set.of())));
    if (ids.isEmpty()) {
      return model;
    }
    Map<Long, String> usernames = new HashMap<>();
    userRepository
        .findAssigneeInfos(ids, TenantContext.get())
        .forEach(u -> usernames.put(u.id(), u.username()));
    Map<String, WorkflowModel.Role> roles = new LinkedHashMap<>();
    model
        .roles()
        .forEach(
            (k, r) ->
                roles.put(
                    k,
                    new WorkflowModel.Role(
                        r.key(),
                        r.name(),
                        assignments.roles().getOrDefault(k, Set.of()).stream()
                            .map(usernames::get)
                            .filter(Objects::nonNull)
                            .toList())));
    return new WorkflowModel(
        model.schema(),
        model.name(),
        roles,
        model.shared(),
        model.nodes(),
        model.start(),
        model.layout(),
        model.triggers(),
        model.unresponsiveDefaults());
  }

  /** 프로젝트의 지금 활성 실효 구성원 id. */
  private Set<Long> activeIdsOf(long projectId) {
    return memberLookup.activeMembersOf(projectId).stream()
        .map(ActiveMember::id)
        .collect(Collectors.toSet());
  }

  /** 모델에서 assign: direct 인 노드 키(NODE 지정이 의미 있는 노드). */
  private static Set<String> assignDirectNodeKeys(WorkflowModel model) {
    return yamlKeyNames(model, "NODE").keySet();
  }

  /** 초안 모델에서 그 종류의 키 → 표시 이름(ROLE=역할, NODE=assign: direct 노드). 모델이 없으면(파싱 못 함) 빈 표. */
  private static Map<String, String> yamlKeyNames(WorkflowModel model, String kind) {
    Map<String, String> out = new LinkedHashMap<>();
    if (model == null) {
      return out;
    }
    if ("ROLE".equals(kind)) {
      model.roles().forEach((k, r) -> out.put(k, r.name()));
    } else {
      model
          .nodes()
          .forEach(
              (k, n) -> {
                if (n.assignDirect()) {
                  out.put(k, n.name());
                }
              });
    }
    return out;
  }

  /**
   * 담당 지정 요약을 만든다 — 초안 YAML 의 키(없는 지정은 빈 목록) 뒤에 지정만 남은 키(unused)를 붙이고 경고를 계산한다. 초안을 못 읽으면(파싱 오류) 어느
   * 키가 안 쓰이는지 알 수 없어 unused·경고를 내지 않는다.
   */
  private WorkflowAssignmentsView assignmentsView(WorkflowRow w) {
    return assignmentsView(
        w, WorkflowYamlParser.parse(w.draftYaml()).model(), assignmentRepository.listAll(w.id()));
  }

  /** 이미 읽은 초안 모델·지정 행으로 요약을 만든다(부른 쪽이 같은 값을 다시 읽지 않게). */
  private WorkflowAssignmentsView assignmentsView(
      WorkflowRow w, WorkflowModel model, List<WorkflowAssignmentRepository.Row> allRows) {
    boolean parsed = model != null;
    Map<String, Map<String, Set<Long>>> rows = new LinkedHashMap<>();
    rows.put("ROLE", new LinkedHashMap<>());
    rows.put("NODE", new LinkedHashMap<>());
    Set<Long> allUsers = new LinkedHashSet<>();
    for (var r : allRows) {
      rows.get(r.kind()).computeIfAbsent(r.key(), k -> new LinkedHashSet<>()).add(r.userId());
      allUsers.add(r.userId());
    }
    Set<Long> activeIds = activeIdsOf(w.projectId());
    Map<Long, AssigneeInfo> infos =
        userRepository.findAssigneeInfos(allUsers, TenantContext.get()).stream()
            .collect(Collectors.toMap(AssigneeInfo::id, u -> u));
    Map<String, String> roleNames = yamlKeyNames(model, "ROLE");
    Map<String, String> nodeNames = yamlKeyNames(model, "NODE");
    List<WorkflowAssignmentsView.Warning> warnings = new ArrayList<>();
    List<WorkflowAssignmentsView.Entry> roles =
        entries("ROLE", roleNames, rows.get("ROLE"), parsed, activeIds, infos, warnings);
    List<WorkflowAssignmentsView.Entry> nodes =
        entries("NODE", nodeNames, rows.get("NODE"), parsed, activeIds, infos, warnings);
    return new WorkflowAssignmentsView(roles, nodes, List.copyOf(warnings));
  }

  /** 한 종류의 항목과 경고 — YAML 키 먼저(지정 없음 경고), 지정만 남은 키는 뒤에(UNUSED, 새 키가 비었으면 RENAMED_KEY 도). */
  private static List<WorkflowAssignmentsView.Entry> entries(
      String kind,
      Map<String, String> yamlKeys,
      Map<String, Set<Long>> rows,
      boolean parsed,
      Set<Long> activeIds,
      Map<Long, AssigneeInfo> infos,
      List<WorkflowAssignmentsView.Warning> warnings) {
    String label = "ROLE".equals(kind) ? "역할" : "노드";
    List<WorkflowAssignmentsView.Entry> out = new ArrayList<>();
    List<String> emptyYamlKeys = new ArrayList<>();
    for (var e : yamlKeys.entrySet()) {
      List<WorkflowAssignmentsView.UserRef> users =
          users(rows.getOrDefault(e.getKey(), Set.of()), activeIds, infos);
      out.add(new WorkflowAssignmentsView.Entry(e.getKey(), e.getValue(), users, false));
      if (users.stream().noneMatch(WorkflowAssignmentsView.UserRef::active)) {
        warnings.add(
            new WorkflowAssignmentsView.Warning(
                "NO_ASSIGNEE", e.getKey(), label + " '" + e.getKey() + "' 에 활성 담당이 없습니다."));
      }
      if (!rows.containsKey(e.getKey())) {
        emptyYamlKeys.add(e.getKey());
      }
    }
    for (var e : rows.entrySet()) {
      if (yamlKeys.containsKey(e.getKey())) {
        continue;
      }
      out.add(
          new WorkflowAssignmentsView.Entry(
              e.getKey(), null, users(e.getValue(), activeIds, infos), parsed));
      if (!parsed) {
        continue;
      }
      warnings.add(
          new WorkflowAssignmentsView.Warning(
              "UNUSED", e.getKey(), label + " '" + e.getKey() + "' 는 초안에 없지만 담당 지정이 남아 있습니다."));
      if (!emptyYamlKeys.isEmpty()) {
        warnings.add(
            new WorkflowAssignmentsView.Warning(
                "RENAMED_KEY",
                e.getKey(),
                "옛 키 '"
                    + e.getKey()
                    + "' 에 지정이 남았고 새 키("
                    + String.join(", ", emptyYamlKeys)
                    + ")는 비었습니다. 키 이름을 바꾼 것이면 초안 저장 때 renames 로 지정을 옮기세요."));
      }
    }
    return out;
  }

  /** 사용자 id → 응답용 사용자(없는 사용자는 건너뛴다). */
  private static List<WorkflowAssignmentsView.UserRef> users(
      Set<Long> ids, Set<Long> activeIds, Map<Long, AssigneeInfo> infos) {
    List<WorkflowAssignmentsView.UserRef> out = new ArrayList<>();
    for (Long id : ids) {
      AssigneeInfo u = infos.get(id);
      if (u != null) {
        out.add(
            new WorkflowAssignmentsView.UserRef(
                u.id(), u.username(), u.name(), activeIds.contains(id)));
      }
    }
    return out;
  }

  /** 활성 버전 검사 없이 게시 — 옛 호출부용 위임. */
  public PublishResult publish(
      long workflowId, Instant expectedDraftUpdatedAt, boolean enable, long actorId) {
    return publish(workflowId, expectedDraftUpdatedAt, null, enable, actorId);
  }

  /**
   * 게시 — 잠근 초안을 검증해 ERROR 가 없으면 새 버전으로 쌓고 활성으로 바꾼다. 경고와 같은 내용의 재게시는 허용하고, 초안과 그 시각은 그대로 둔다. 원문은 적은
   * 그대로 두고, 모델은 사람을 담지 않는다(사람은 담당 지정표에 있다, WP-2230).
   *
   * <p>켜져 있거나 첫 게시의 enable 이면, 쓰기 전에 새 모델의 시작 조건이 켜진 다른 정의와 겹치는지 보고 겹치면 거절한다(버전을 쌓지 않는다). 통과하면 첫
   * 게시의 enable 은 같은 요청에서 켠다(WP-2119). enable 은 첫 게시(활성 버전 없음)에만 따른다 — 화면이 「첫 게시」로 본 사이 다른 관리자가 끈 채
   * 게시했으면 그 선택을 덮지 않는다.
   *
   * @param expectedDraftUpdatedAt 게시하려고 본 초안의 시각(null 이면 충돌 검사 생략)
   * @param expectedActiveVersionNo 본 활성 버전 번호(null 이면 검사 생략, 0 이면 활성 버전 없음, n 이면 버전 n) — 잠근 행의 값과
   *     다르면 409 로 거절해 더블 클릭·동시 게시로 같은 내용 버전이 둘 쌓이는 것을 막는다(WP-3071)
   * @param enable true 면 첫 게시와 함께 켠다(이미 게시 버전이 있으면 무시)
   */
  public PublishResult publish(
      long workflowId,
      Instant expectedDraftUpdatedAt,
      Integer expectedActiveVersionNo,
      boolean enable,
      long actorId) {
    WorkflowRow locked = lockForWrite(workflowId, actorId);
    assertNotChanged(locked, expectedDraftUpdatedAt);
    assertActiveVersion(locked, expectedActiveVersionNo);
    Checked checked =
        check(locked.projectId(), locked.draftYaml(), locked.activeVersionId(), locked.id());
    if (checked.hasError()) {
      throw WorkflowException.invalid(checked.problems());
    }
    WorkflowModel published = publishedModel(checked, locked.id());
    boolean enableNow = enable && locked.activeVersionId() == null && !locked.enabled();
    boolean willBeEnabled = enableNow || locked.enabled();
    if (willBeEnabled) {
      assertNoStartOverlap(locked, published, assignmentLookup.assignmentsOf(locked.id()));
    }
    // 번호 매김(max+1)은 위 행 잠금이 직렬화한다. 이곳의 유일 위반은 이름 중복이 아니므로 바꿔 읽지 않는다.
    WorkflowVersionRow version =
        insertActiveVersion(locked.id(), locked.draftYaml(), published, actorId);
    if (enableNow) {
      workflowRepository.updateEnabled(locked.id(), true);
    }
    // 옛 버전으로 도는(활성) 실행 수 — 실행은 시작한 버전에 고정이라 새 버전으로 옮겨 가지 않는다(WP-1985). 정의 행을 잠근 채 세므로
    // 같은 정의의 게시와는 겹치지 않는다. 방금 만든 버전에는 아직 실행이 없지만 뜻을 분명히 하려고 뺀다.
    int older =
        runRepository.countActiveByVersion(locked.id()).entrySet().stream()
            .filter(e -> e.getKey() != version.id())
            .mapToInt(Map.Entry::getValue)
            .sum();
    // 초안 저장의 keepOld 가 게시 전까지 남겨 둔 옛 키 지정을 정리한다(WP-2230 리뷰 후속). 옛 버전으로 도는 실행이 있으면 그 버전이 옛 키를 읽을 수
    // 있어
    // 지우지 않고, 그런 실행이 없는 다음 게시 때 지운다.
    if (older == 0) {
      assignmentRepository.deleteUnusedKeys(
          locked.id(), published.roles().keySet(), assignDirectNodeKeys(published));
    }
    return new PublishResult(version.versionNo(), older);
  }

  /**
   * 되돌리기 — 그 버전 원문을 초안에 쓰기만 한다(게시하지 않는다, 활성 그대로).
   *
   * @param expectedDraftUpdatedAt 덮으려고 본 초안의 시각(null 이면 충돌 검사 생략)
   */
  public WorkflowDetail restoreDraft(
      long workflowId, int versionNo, Instant expectedDraftUpdatedAt, long actorId) {
    WorkflowRow locked = lockForWrite(workflowId, actorId);
    // 초안은 기록이 없어 덮으면 되찾을 수 없다 — 내용(버전 찾기)보다 먼저, 잠근 행으로 충돌을 본다.
    assertNotChanged(locked, expectedDraftUpdatedAt);
    WorkflowVersionRow from = versionIn(locked.id(), versionNo);
    workflowRepository.updateDraft(
        locked.id(), from.sourceYaml(), actorId, nextDraftTime(locked.draftUpdatedAt()));
    return detail(reload(locked.id()));
  }

  /** 켜기·끄기와 이름 바꾸기 — 보낸 칸만. 끄기는 언제나 되고 켜기는 활성 버전이 있어야 한다. */
  public WorkflowDetail update(long workflowId, UpdateWorkflowRequest req, long actorId) {
    // WP-2638: 개인 프로젝트는 「끄기만 하는」 PATCH 만 통과시킨다 — 진행 중 실행 때문에 삭제가 409 인 남은 켜진 정의를 끌 수 있어야 한다.
    // 켜기·이름 바꾸기는 쓰기 전에 400 으로 거절한다.
    WorkflowRow locked = lockForDelete(workflowId, actorId);
    if (projectById(locked.projectId()).isPersonal() && !isDisableOnly(req, locked)) {
      throw WorkflowException.personalProject();
    }
    // 거절할 것은 어떤 칸이든 쓰기 전에 거절한다 — 켜기가 409 면 이름도 그대로다.
    if (Boolean.TRUE.equals(req.enabled()) && locked.activeVersionId() == null) {
      throw WorkflowException.notPublished();
    }
    // 꺼져 있던 것을 켤 때만 게시본의 라벨 참조와 시작 겹침을 본다 — 이미 켜진 것의 재저장·끄기는 막지 않는다.
    if (Boolean.TRUE.equals(req.enabled()) && !locked.enabled()) {
      WorkflowModel published = modelLoader.get(locked.activeVersionId());
      assertPublishedLabelIds(locked, published);
      assertNoStartOverlap(locked, published);
    }
    if (req.name() != null && !req.name().equals(locked.name())) {
      assertNameFree(locked.projectId(), req.name(), locked.id());
      try {
        workflowRepository.updateName(locked.id(), req.name());
      } catch (DuplicateKeyException e) {
        throw WorkflowException.nameTaken();
      }
    }
    if (req.enabled() != null && req.enabled() != locked.enabled()) {
      workflowRepository.updateEnabled(locked.id(), req.enabled());
    }
    return detail(reload(locked.id()));
  }

  /**
   * 워크플로우 숨김 삭제(WP-2180) — 정의 행을 FOR UPDATE 로 잠근 뒤 진행 중 실행이 있으면 409, 없으면 deleted_at 을 찍고 끈다. 실행 시작은
   * 같은 행을 FOR SHARE 로 잠그므로({@code WorkflowRepository.lockByIdForShare}) 둘은 직렬화된다: 삭제가 먼저면 시작은 커밋 뒤
   * 지운 행을 못 찾아 404, 시작이 먼저면 삭제는 그 실행을 세어 409 다. 그래서 삭제된 정의로 새 실행이 생기지 않는다.
   */
  public void delete(long workflowId, long actorId) {
    WorkflowRow locked = lockForDelete(workflowId, actorId);
    // 휴지통 이슈의 활성 실행도 센다(WP-2180 리뷰 후속) — 이슈를 되살리면 그 실행이 다시 돌므로 정의를 지우면 안 된다.
    if (runRepository.existsActiveRunForWorkflow(locked.id())) {
      // 휴지통 이슈의 실행뿐이면 실행 목록에 보이지 않으므로 다른 코드·안내로 알린다(화면의 「실행 보기」로는 풀 수 없다).
      throw runRepository.existsActiveRunOnLiveIssueForWorkflow(locked.id())
          ? WorkflowException.hasActiveRuns()
          : WorkflowException.hasActiveRunsOnTrashedIssues();
    }
    workflowRepository.markDeleted(locked.id(), Instant.now());
  }

  /**
   * 시작 조건 겹침 거절(WP-2119) — 프로젝트 켜기 잠금을 잡은 뒤(동시에 켜는 두 정의가 서로를 못 보는 경합을 막는다) 켜진 다른 정의의 활성 모델과 비교한다.
   * 구성원 표는 한 번만 읽어 모든 모델에 같이 쓴다. 쓰기 전에 부른다.
   */
  private void assertNoStartOverlap(WorkflowRow locked, WorkflowModel mine) {
    assertNoStartOverlap(locked, mine, assignmentLookup.assignmentsOf(locked.id()));
  }

  /**
   * 위와 같되 이 정의의 지정표를 받는다 — 지정을 바꾸기 전에 「바꾼 뒤의 표」로 겹침을 미리 본다(WP-2230). DB 를 쓰기 전에 부르므로 거절해도 지정 행은
   * 그대로다.
   */
  private void assertNoStartOverlap(
      WorkflowRow locked, WorkflowModel mine, WorkflowAssignments mineAssignments) {
    workflowRepository.acquireProjectEnableLock(locked.projectId());
    var enabled = workflowRepository.findOtherEnabledPublished(locked.projectId(), locked.id());
    // 다른 정의들의 지정표를 한 번에 읽는다(정의마다 읽지 않는다).
    Map<Long, WorkflowAssignments> othersAssignments =
        assignmentLookup.assignmentsOf(enabled.stream().map(o -> o.id()).toList());
    List<StartOverlap.Other> others =
        enabled.stream()
            .map(
                o ->
                    new StartOverlap.Other(
                        o.name(),
                        modelLoader.get(o.activeVersionId()),
                        othersAssignments.get(o.id())))
            .toList();
    if (others.isEmpty()) {
      return;
    }
    StartOverlap.find(
            mine, mineAssignments, others, memberLookup.activeMembersOf(locked.projectId()))
        .ifPresent(
            o -> {
              throw WorkflowException.startConditionOverlap(
                  o.otherName(), o.personName(), o.triggerText());
            });
  }

  // ───────────────────────── 접근 ─────────────────────────

  /** 읽을 수 있음이 확인된 워크플로우와 그 프로젝트. */
  private record Readable(WorkflowRow workflow, ProjectRow project) {}

  /** 경로의 projectId → 프로젝트(없으면 프로젝트 404). 가드가 key 기반이라 먼저 읽는다. */
  private ProjectRow projectById(long projectId) {
    return projectRepository.findById(projectId).orElseThrow(ProjectNotFoundException::hidden);
  }

  /** 읽을 수 있는 프로젝트(못 보면 없는 것과 같은 프로젝트 404). */
  private ProjectRow readableProject(long projectId, long callerId) {
    return accessGuard.assertReadable(projectById(projectId).key(), callerId);
  }

  /** 없음·못 봄·지운 프로젝트를 구별하지 않는 같은 404. */
  private Readable readable(long workflowId, long callerId) {
    WorkflowRow workflow =
        workflowRepository.findById(workflowId).orElseThrow(WorkflowException::notFound);
    ProjectRow project =
        projectRepository
            .findById(workflow.projectId())
            .filter(p -> accessGuard.canRead(p, callerId))
            .orElseThrow(WorkflowException::notFound);
    return new Readable(workflow, project);
  }

  /**
   * 개인 프로젝트면 거절한다(WP-2638) — 개인 프로젝트는 워크플로우를 지원하지 않는다. 읽기·삭제는 이 검사를 거치지 않는다(이미 있는 정의를 보고 치울 수는 있어야
   * 한다). 권한 확인(404·403) 뒤에 불러 권한 없는 사람에게는 기존 응답이 먼저 나가고 개인 여부가 새지 않는다.
   */
  private static void assertTeamProject(ProjectRow project) {
    if (project.isPersonal()) {
      throw WorkflowException.personalProject();
    }
  }

  /**
   * 읽기(404) → OWNER(403) → 개인 프로젝트 거절(400, WP-2638) → 잠금. 잠그기 전에 읽은 초안·활성·시각은 낡았을 수 있어 버리고 잠근 행만
   * 돌려준다.
   */
  private WorkflowRow lockForWrite(long workflowId, long actorId) {
    Readable seen = readable(workflowId, actorId);
    accessGuard.assertWithRole(seen.project().key(), actorId, OWNER);
    assertTeamProject(seen.project());
    return lock(seen);
  }

  /** 끄기만 하는 PATCH 인가(WP-2638) — enabled=false 이고 이름은 없거나 지금과 같다. */
  private static boolean isDisableOnly(UpdateWorkflowRequest req, WorkflowRow locked) {
    return Boolean.FALSE.equals(req.enabled())
        && (req.name() == null || req.name().equals(locked.name()));
  }

  /** 삭제용 — 쓰기와 같되 개인 프로젝트도 통과한다(이미 있는 정의는 치울 수 있어야 한다, WP-2638). */
  private WorkflowRow lockForDelete(long workflowId, long actorId) {
    Readable seen = readable(workflowId, actorId);
    accessGuard.assertWithRole(seen.project().key(), actorId, OWNER);
    return lock(seen);
  }

  /** 읽어 둔 정의 행을 잠가 다시 읽는다. */
  private WorkflowRow lock(Readable seen) {
    return workflowRepository
        .lockById(seen.workflow().id())
        .orElseThrow(WorkflowException::notFound);
  }

  // ───────────────────────── 규칙 ─────────────────────────

  /**
   * 켜려는 게시본의 라벨 ID 가 현재 프로젝트에 아직 있는지 원문 위치와 함께 검사한다. 이름만 바뀐 라벨은 경고(START_ISSUE_LABEL_RENAMED)라 켜기를
   * 막지 않는다 — 시작은 ID 로 맞춘다(WP-2186 리뷰 후속). 시작 줄의 라벨뿐 아니라 라벨 ID 를 이은 트리거 라벨(라벨 추가·이슈 생성)도 같이 검사해, 없는
   * 라벨이면 START_TRIGGER_LABEL_UNKNOWN 으로 막는다(WP-2225).
   */
  private void assertPublishedLabelIds(WorkflowRow locked, WorkflowModel published) {
    // 시작 라벨뿐 아니라 라벨 ID 를 이은 트리거 라벨도 본다(WP-2225).
    if (!published.hasLabelFilter()) {
      return;
    }
    ProjectVocabulary vocabulary = vocabularyLookup.of(locked.projectId());
    // 위치 없이 먼저 본다 — 대부분은 문제가 없어 버전 행 읽기·YAML 재파싱(오류 위치용)을 하지 않는다.
    if (publishedLabelErrors(published, SourceMap.empty(), vocabulary).isEmpty()) {
      return;
    }
    WorkflowVersionRow version =
        workflowRepository
            .findVersionById(locked.activeVersionId())
            .orElseThrow(WorkflowException::notFound);
    throw WorkflowException.invalid(
        publishedLabelErrors(
            published, WorkflowYamlParser.parse(version.sourceYaml()).source(), vocabulary));
  }

  /**
   * 게시본 라벨 ID 검사에서 켜기를 막는 문제(ERROR)만 — 이름만 바뀐 라벨의 경고(START_ISSUE_LABEL_RENAMED)는 켜기를 막지 않는다(WP-2186
   * 리뷰 후속). 위치 없는 빠른 판정과 위치를 채운 거절이 같은 거르기를 쓰게 한 곳에 둔다.
   */
  private static List<WorkflowProblem> publishedLabelErrors(
      WorkflowModel published, SourceMap source, ProjectVocabulary vocabulary) {
    return WorkflowValidator.validatePublishedLabelIds(published, source, vocabulary).stream()
        .filter(p -> WorkflowProblem.ERROR.equals(p.severity()))
        .toList();
  }

  /** 검증 결과(모델과 검증에 쓴 구성원 표는 파서 ERROR 가 있으면 null). */
  private record Checked(
      WorkflowModel model, ProjectMembers members, List<WorkflowProblem> problems) {

    /** 게시를 막는 문제가 하나라도 있는가. */
    boolean hasError() {
      return problems.stream().anyMatch(p -> WorkflowProblem.ERROR.equals(p.severity()));
    }
  }

  /**
   * 게시 검사({@link #check})를 통과하면 그 원문을 첫 게시 버전으로 쌓아 활성으로 둔다 — 통과하지 못하면(ERROR 가 있으면) 아무것도 쓰지 않고 false
   * 다. {@link #publish} 와 같은 검사·모델 만들기·버전 쌓기를 쓰지만 권한·행 잠금·초안 충돌·켜기·시작 조건 겹침·이벤트는 보지 않고 켜지 않는다 —
   * 프로젝트 복사(WP-2975)가 방금 만든 꺼진 정의를 게시본까지 옮길 때 쓴다. 활성 버전이 없는 새 정의 기준이다.
   *
   * @param workflowId 담당 지정표를 읽고 버전을 쌓을 정의 id(담당 지정을 먼저 옮겨 둔 뒤 부른다)
   * @param yaml 게시할 원문
   * @return 게시했으면 true
   */
  public boolean publishIfValid(long projectId, long workflowId, String yaml, long actorId) {
    Checked checked = check(projectId, yaml, null, workflowId);
    if (checked.hasError()) {
      return false;
    }
    insertActiveVersion(workflowId, yaml, publishedModel(checked, workflowId), actorId);
    return true;
  }

  /**
   * 검증된 모델을 게시본으로 만든다 — 사람은 YAML 이 아니라 담당 지정 표(workflow_assignment)에 있다. 다만 롤링 배포(expand) 동안 옛 파드는
   * 게시본 모델의 memberUsernames 를 읽으므로, 게시 시점의 지정표 username 을 거기에도 계속 적는다 — 새 코드는 이 칸을 읽지 않는다(WP-2230).
   */
  private WorkflowModel publishedModel(Checked checked, long workflowId) {
    return withRoleMembers(checked.model(), assignmentLookup.assignmentsOf(workflowId));
  }

  /** 새 버전을 쌓고 활성으로 바꾼다. 번호 매김(max+1)은 호출부의 행 잠금(게시)이나 새 정의(복사)가 직렬화한다. */
  private WorkflowVersionRow insertActiveVersion(
      long workflowId, String yaml, WorkflowModel published, long actorId) {
    WorkflowVersionRow version =
        workflowRepository.insertVersion(
            workflowId, yaml, WorkflowModelJson.write(published), actorId);
    workflowRepository.setActiveVersion(workflowId, version.id());
    return version;
  }

  /**
   * 저장·게시·GET·validate 가 함께 쓰는 검증: 파싱 → (모델이 있으면) 새로 읽은 구성원·프로젝트 어휘(유형·라벨·상태 이름, WP-2182)로 검증 → 두
   * 목록을 합친다. 이미 게시한 라벨 참조는 기존 ID 로 검증하며, 새 라벨 참조는 검증에 쓴 프로젝트 라벨 ID 를 게시본에 남긴다.
   */
  private Checked check(long projectId, String yaml, Long activeVersionId, Long workflowId) {
    ParseResult parsed = WorkflowYamlParser.parse(yaml);
    List<WorkflowProblem> problems = new ArrayList<>(parsed.problems());
    WorkflowModel model = parsed.model();
    ProjectMembers members = null;
    if (model != null) {
      WorkflowMemberLookup.Snapshot snapshot = memberLookup.snapshotOf(projectId);
      members = snapshot.members();
      // 담당 지정표(WP-2230) — 정의 id 가 있을 때만 지정 검사를 한다. 초안 저장은 지정 없음 오류가 있어도 된다(WP-2572).
      WorkflowValidator.AssignmentCheck assignment =
          workflowId == null
              ? null
              : new WorkflowValidator.AssignmentCheck(
                  assignmentLookup.assignmentsOf(workflowId), snapshot.active());
      ProjectVocabulary vocabulary =
          namesProjectVocabulary(model) ? vocabularyLookup.of(projectId) : ProjectVocabulary.EMPTY;
      if (model.hasLabelFilter()) {
        WorkflowModel published = activeVersionId == null ? null : modelLoader.get(activeVersionId);
        model = model.withStartLabelIds(vocabulary, published);
      }
      problems.addAll(
          WorkflowValidator.validateResolvedLabels(
              model, members, parsed.source(), vocabulary, assignment));
      problems.addAll(checkScheduleParents(projectId, parsed));
    }
    return new Checked(model, members, List.copyOf(problems));
  }

  /** 트리거 거르기나 시작 단계 유형·라벨 조건이 있을 때만 프로젝트 어휘를 읽는다. 그 밖에는 대조할 이름이 없어 저장·조회 때의 이름 조회를 생략한다. */
  private static boolean namesProjectVocabulary(WorkflowModel model) {
    boolean typedStart = model.start().stream().anyMatch(c -> c.issueType() != null);
    boolean filteredTrigger =
        model.triggers() != null
            && model.triggers().stream()
                .anyMatch(t -> t.type() != null || t.label() != null || t.status() != null);
    // 일정 트리거의 만들 이슈 유형도 프로젝트 유형 이름으로 검사한다(WP-2185).
    boolean scheduled =
        model.triggers() != null && model.triggers().stream().anyMatch(t -> t.schedule() != null);
    return typedStart || model.hasLabelStart() || filteredTrigger || scheduled;
  }

  /**
   * 일정 트리거의 만들 이슈 양식을 DB 와 맞춰 본다(WP-2185) — 검증기는 DB 를 보지 않으므로 여기서 본다.
   *
   * <ul>
   *   <li>상위 이슈 키가 이 프로젝트의 지금 있는 이슈인지. 키 꼴이 아닌 글은 검증기가 이미 오류로 냈으므로 건너뛴다. 다른 프로젝트 키도 오류다(만들 이슈는 정의의
   *       프로젝트에 만든다).
   *   <li>유형·상위 조합이 시스템 생성 규칙({@link IssueService#checkSystemCreate})을 지키는지 — 하위 태스크인데 상위 없음, 에픽인데
   *       상위 있음, 개인 프로젝트의 TASK 아닌 유형, 하위 태스크·완료 에픽 같은 상위 유형·상태 규칙. 게시는 통과했는데 회차마다 이슈를 만들지 못하는 조합을
   *       게시 전에 막는다.
   * </ul>
   *
   * <p>코드는 모두 SCHEDULE_ 로 시작해 웹 서랍이 그 트리거 줄에 붙인다.
   */
  private List<WorkflowProblem> checkScheduleParents(long projectId, ParseResult parsed) {
    List<WorkflowModel.Trigger> triggers = parsed.model().triggers();
    if (triggers == null || triggers.isEmpty()) {
      return List.of();
    }
    ProjectRow project = null;
    List<IssueTypeRow> types = null;
    List<WorkflowProblem> out = new ArrayList<>();
    for (int i = 0; i < triggers.size(); i++) {
      WorkflowModel.Schedule schedule = triggers.get(i).schedule();
      WorkflowModel.ScheduledIssueTemplate template =
          schedule == null ? null : schedule.issueTemplate();
      if (template == null) {
        continue;
      }
      if (project == null) {
        project = projectRepository.findById(projectId).orElse(null);
        if (project == null) {
          return out;
        }
        types = typeRepository.findByProject(projectId);
      }
      String at = "triggers." + i + ".schedule.issueTemplate.";
      String key = template.parentIssueKey();
      boolean keyWritten = key != null && !key.isBlank();
      Optional<IssueKeys.IssueKey> parsedKey =
          key == null ? Optional.empty() : IssueKeys.parse(key.strip()).filter(k -> k.number() > 0);
      if (keyWritten && parsedKey.isEmpty()) {
        // 키 꼴이 아니다 — 검증기가 이미 알렸고 상위를 알 수 없어 조합도 보지 않는다.
        continue;
      }
      IssueRow parent = null;
      if (parsedKey.isPresent()) {
        IssueKeys.IssueKey k = parsedKey.get();
        parent =
            k.projectKey().equalsIgnoreCase(project.key())
                ? issueRepository.findByProjectAndNumber(project.id(), k.number()).orElse(null)
                : null;
        if (parent == null) {
          out.add(
              problem(
                  parsed,
                  at + "parentIssueKey",
                  "SCHEDULE_ISSUE_PARENT_NOT_FOUND",
                  "만들 이슈의 부모 " + key.strip() + " 을(를) 이 프로젝트에서 찾을 수 없습니다."));
          continue;
        }
      }
      // 유형을 못 찾으면(검증기가 SCHEDULE_ISSUE_TYPE_UNKNOWN 으로 알림) 조합을 볼 수 없다.
      IssueTypeRow type = findTypeByName(types, template.type());
      if (type == null) {
        continue;
      }
      IssueTypeRow parentType =
          parent == null ? null : typeRepository.findById(parent.typeId()).orElse(null);
      if (parent != null && parentType == null) {
        continue;
      }
      Optional<IssueService.SystemCreateViolation> violation =
          IssueService.checkSystemCreate(project, type, parent, parentType, IssueStatuses.TODO);
      if (violation.isPresent()) {
        out.add(scheduleRuleProblem(parsed, at, violation.get(), key));
      }
    }
    return out;
  }

  /** 시스템 생성 규칙 위반을 갈래별 SCHEDULE_ 코드와 필드 위치로 바꾼다(WP-2185). */
  private static WorkflowProblem scheduleRuleProblem(
      ParseResult parsed, String at, IssueService.SystemCreateViolation v, String parentKey) {
    return switch (v.rule()) {
      case TYPE_NOT_ALLOWED ->
          problem(
              parsed,
              at + "type",
              "SCHEDULE_ISSUE_TYPE_NOT_ALLOWED",
              "개인 프로젝트에서는 만들 이슈의 유형을 태스크로만 둘 수 있습니다.");
      case PARENT_REQUIRED ->
          problem(
              parsed,
              at + "type",
              "SCHEDULE_ISSUE_PARENT_REQUIRED",
              "만들 이슈의 유형이 하위 태스크이면 부모를 정해야 합니다.");
      case PARENT_NOT_ALLOWED ->
          problem(
              parsed,
              at + "parentIssueKey",
              "SCHEDULE_ISSUE_PARENT_NOT_ALLOWED",
              // 단계 규칙(에픽은 이니셔티브만·이니셔티브는 상위 없음 등, WP-2510)의 까닭은 갈래마다 달라 예외 문구를 그대로 싣는다.
              "만들 이슈를 부모 " + parentKey.strip() + " 아래에 둘 수 없습니다: " + v.message());
      case PARENT_INVALID ->
          problem(
              parsed,
              at + "parentIssueKey",
              "SCHEDULE_ISSUE_PARENT_INVALID",
              "만들 이슈를 부모 " + parentKey.strip() + " 아래에 둘 수 없습니다: " + v.message());
    };
  }

  /** 원문 위치를 붙인 게시 차단 오류 하나. 위치가 원문에 없으면(적지 않은 키) 가장 가까운 상위 위치다. */
  private static WorkflowProblem problem(
      ParseResult parsed, String path, String code, String message) {
    SourceMap.Pos pos = parsed.source().at(path);
    return new WorkflowProblem(
        WorkflowProblem.ERROR, code, message, pos.line(), pos.column(), null);
  }

  /** 프로젝트 유형 중 이름(저장 이름 또는 시스템 유형의 화면 이름)이 같은 것 — 대소문자·앞뒤 공백 무시(일정 서비스와 같은 규칙). */
  private static IssueTypeRow findTypeByName(List<IssueTypeRow> types, String name) {
    if (name == null || name.isBlank()) {
      return null;
    }
    String wanted = name.strip().toLowerCase(java.util.Locale.ROOT);
    return types.stream()
        .filter(
            t ->
                IssueTypeNames.namesOf(t.name()).stream()
                    .anyMatch(n -> n.strip().toLowerCase(java.util.Locale.ROOT).equals(wanted)))
        .findFirst()
        .orElse(null);
  }

  /** 저장할 글의 크기 상한(파서와 같은 규칙). */
  private static void assertSize(String yaml) {
    if (WorkflowYamlParser.isTooLarge(yaml)) {
      throw WorkflowException.yamlTooLarge();
    }
  }

  /** 이름 사전 검사 — 경합은 유일 색인이 막는다. */
  private void assertNameFree(long projectId, String name, Long exceptId) {
    if (workflowRepository.existsByName(projectId, name, exceptId)) {
      throw WorkflowException.nameTaken();
    }
  }

  /** 잠근 행의 활성 버전 번호(활성 없음·지워짐은 0)가 본 번호와 다르면 게시 충돌로 거절한다(null 이면 생략). */
  private void assertActiveVersion(WorkflowRow locked, Integer expected) {
    if (expected == null) {
      return;
    }
    int current =
        locked.activeVersionId() == null
            ? 0
            : workflowRepository
                .findVersionById(locked.activeVersionId())
                .map(WorkflowVersionRow::versionNo)
                .orElse(0);
    if (current != expected) {
      throw WorkflowException.publishConflict();
    }
  }

  /** 초안 충돌 검사 — DB 는 마이크로초, 클라이언트는 밀리초라 밀리초로 비교한다. null 이면 생략. */
  private static void assertNotChanged(WorkflowRow locked, Instant expected) {
    if (expected != null && !millis(expected).equals(millis(locked.draftUpdatedAt()))) {
      throw WorkflowException.draftConflict();
    }
  }

  /** 다음 초안 시각 = max(지금, 이전 + 1ms) — 같은 밀리초에 두 번 저장되거나 시계가 뒤처져도 충돌 검사가 놓치지 않는다. */
  private static Instant nextDraftTime(Instant previous) {
    Instant now = nowMillis();
    Instant least = millis(previous).plusMillis(1);
    return now.isAfter(least) ? now : least;
  }

  /** 밀리초로 자른 지금. */
  private static Instant nowMillis() {
    return millis(Instant.now());
  }

  /** 초안 시각의 단위는 밀리초다. */
  private static Instant millis(Instant at) {
    return at.truncatedTo(ChronoUnit.MILLIS);
  }

  // ───────────────────────── 읽기·응답 ─────────────────────────

  /** 그 워크플로우 안에서만 번호로 찾는다. */
  private WorkflowVersionRow versionIn(long workflowId, int versionNo) {
    return workflowRepository
        .findVersion(workflowId, versionNo)
        .orElseThrow(WorkflowException::versionNotFound);
  }

  /** 같은 트랜잭션에서 방금 쓴 행을 다시 읽는다 — 응답은 저장된 값이어야 한다. */
  private WorkflowRow reload(long workflowId) {
    return workflowRepository.findById(workflowId).orElseThrow(WorkflowException::notFound);
  }

  /** Detail 응답을 만든다. */
  private WorkflowDetail detail(WorkflowRow w) {
    WorkflowActiveVersion active =
        Optional.ofNullable(w.activeVersionId())
            .flatMap(workflowRepository::findVersionSummaryById)
            .map(
                v ->
                    new WorkflowActiveVersion(
                        v.versionNo(),
                        v.createdAt(),
                        v.createdBy() == null
                            ? null
                            : actorsOf(Set.of(v.createdBy())).get(v.createdBy())))
            .orElse(null);
    return new WorkflowDetail(
        w.id(),
        w.projectId(),
        w.name(),
        w.enabled(),
        active,
        w.draftYaml(),
        w.draftUpdatedAt(),
        check(w.projectId(), w.draftYaml(), w.activeVersionId(), w.id()).problems(),
        assignmentsView(w));
  }

  /** 게시자 id → 요약. 조회 한 번이며 사용자 행이 없으면 표에 없다(응답은 null). */
  private Map<Long, WorkflowActor> actorsOf(Collection<Long> userIds) {
    return userRepository.findAssigneeInfos(userIds, TenantContext.get()).stream()
        .collect(
            Collectors.toMap(
                AssigneeInfo::id, u -> new WorkflowActor(u.id(), u.username(), u.name())));
  }
}
