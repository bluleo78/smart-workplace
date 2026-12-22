package com.workplace.project.service;

import com.workplace.component.dto.ComponentRow;
import com.workplace.component.repository.ComponentRepository;
import com.workplace.component.service.ComponentService;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.issue.dto.IssueFieldDefRow;
import com.workplace.issue.dto.IssueTemplateRow;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.dto.ProjectStatusRow;
import com.workplace.issue.repository.IssueFieldDefRepository;
import com.workplace.issue.repository.IssueTemplateRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.issue.workflow.repository.WorkflowAssignmentRepository;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowSummaryRow;
import com.workplace.issue.workflow.repository.WorkflowVersionRow;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import com.workplace.label.dto.LabelRow;
import com.workplace.label.dto.LabelSummary;
import com.workplace.label.repository.LabelRepository;
import com.workplace.project.dto.MemberResponse;
import com.workplace.project.dto.ProjectCopyItem;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.outbound.ProjectChangeNotifier;
import com.workplace.project.repository.ProjectMemberGroupRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.user.dto.AssigneeInfo;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 원본 프로젝트의 설정을 새 프로젝트로 복사한다(WP-2975). {@link ProjectService#create} 트랜잭션 안에서 시스템 유형 시드 뒤·생성 이벤트 앞에
 * 불린다 — 각 설정의 서비스(권한 검사)를 거치지 않고 저장소만 써서, 「아직 OWNER 확정 전」 문제 없이 한 트랜잭션으로 끝낸다. 실패하면 프로젝트도 만들어지지 않는다.
 * 멤버·부서만은 기존 멤버 추가와 같은 변경 알림(project-member·project-member-group created)을 낸다 — 같은 트랜잭션의 리스너(노트 공간
 * 멤버 맞추기 등)와 화면 갱신이 손으로 더한 멤버와 똑같이 돌게(WP-2975 리뷰 후속). 사람마다 내지 않고 한 번에 모아 낸다.
 *
 * <p>복사 순서는 MEMBERS → STATUSES → ISSUE_TYPES → LABELS → COMPONENTS → FIELDS → TEMPLATES →
 * WORKFLOWS. 뒤 설정이 앞 설정의 결과(라벨·유형 이름→새 id, 새 프로젝트의 실제 멤버)를 이름으로 맞춰야 해서 한 번의 복사 동안 {@link
 * CopyContext} 하나를 이어 쓴다.
 */
@Component
@RequiredArgsConstructor
public class ProjectSettingsCopier {

  private final ProjectMemberRepository memberRepository;
  private final ProjectMemberGroupRepository memberGroupRepository;
  private final ProjectStatusRepository statusRepository;
  private final IssueTypeRepository issueTypeRepository;
  private final LabelRepository labelRepository;
  private final ComponentRepository componentRepository;
  private final IssueFieldDefRepository fieldDefRepository;
  private final IssueTemplateRepository templateRepository;
  private final WorkflowRepository workflowRepository;
  private final WorkflowAssignmentRepository workflowAssignmentRepository;
  // 게시 때와 같은 검사·게시본 쌓기를 새 프로젝트에 대고 돌린다. WorkflowDefinitionService 는 ProjectService 를 쓰지 않아 순환이 없다.
  private final WorkflowDefinitionService workflowDefinitionService;
  // 구성 요소 기본 담당자 유효성 규칙(멤버·활성·사람)을 그대로 쓴다. ComponentService 는 ProjectService 를 쓰지 않아 순환이 없다.
  private final ComponentService componentService;
  // 멤버·부서 복사를 기존 멤버 추가 경로와 같은 변경 알림으로 알린다(리뷰 후속).
  private final ProjectChangeNotifier changeNotifier;

  /**
   * 한 번의 복사 동안 설정 단계들이 함께 쓰는 상태. 앞 단계가 채우고 뒤 단계(템플릿·워크플로우)가 읽는다.
   *
   * @param targetProjectId 새 프로젝트 id
   * @param source 원본 프로젝트
   * @param callerId 만든 사람(새 프로젝트 OWNER)
   * @param labelIdsByName 새 프로젝트 라벨 이름(원본 그대로의 이름) → 새 라벨 id. LABELS 를 끄면 비어 있다.
   * @param typeIdsByName 새 프로젝트 유형 이름 → 새 유형 id. 시작 때 시스템 유형으로 채우고 ISSUE_TYPES 가 사용자 정의 유형을 더한다.
   */
  record CopyContext(
      long targetProjectId,
      ProjectRow source,
      long callerId,
      Map<String, Long> labelIdsByName,
      Map<String, Long> typeIdsByName) {}

  /**
   * 고른 설정을 원본에서 새 프로젝트로 복사한다.
   *
   * @param target 방금 만든 새 프로젝트(멤버 변경 알림의 대상)
   * @param source 원본 프로젝트(권한 확인을 마친 행)
   * @param items 가져올 설정
   * @param callerId 만든 사람(새 프로젝트 OWNER)
   */
  public void copy(
      ProjectRow target, ProjectRow source, Set<ProjectCopyItem> items, long callerId) {
    CopyContext ctx = newContext(target.id(), source, callerId);
    // 순서가 곧 의존 순서다 — 멤버 → 상태 → 유형 → 라벨 → (구성 요소·필드·템플릿·워크플로우).
    if (items.contains(ProjectCopyItem.MEMBERS)) copyMembers(ctx, target);
    if (items.contains(ProjectCopyItem.STATUSES)) copyStatuses(ctx);
    if (items.contains(ProjectCopyItem.ISSUE_TYPES)) copyIssueTypes(ctx);
    if (items.contains(ProjectCopyItem.LABELS)) copyLabels(ctx);
    if (items.contains(ProjectCopyItem.COMPONENTS)) copyComponents(ctx);
    if (items.contains(ProjectCopyItem.FIELDS)) copyFields(ctx);
    if (items.contains(ProjectCopyItem.TEMPLATES)) copyTemplates(ctx);
    // 워크플로우는 라벨(시작 조건·트리거의 라벨 id)과 멤버(담당 지정)가 정해진 뒤라야 맞출 수 있어 맨 마지막이다.
    if (items.contains(ProjectCopyItem.WORKFLOWS)) copyWorkflows(ctx);
  }

  /** 새 프로젝트의 현재 모습(만든 사람 OWNER, 시스템 유형)으로 컨텍스트를 만든다. */
  private CopyContext newContext(long targetProjectId, ProjectRow source, long callerId) {
    Map<String, Long> typeIds = new HashMap<>();
    issueTypeRepository.findByProject(targetProjectId).forEach(t -> typeIds.put(t.name(), t.id()));
    return new CopyContext(targetProjectId, source, callerId, new HashMap<>(), typeIds);
  }

  /**
   * MEMBERS — 원본 직접 멤버를 역할(OWNER·MEMBER·VIEWER) 그대로, 그리고 멤버 부서를 그대로 새 프로젝트에 둔다. 만든 사람은 이미 OWNER 라
   * 건너뛰고, 비활성(전역 비활성·이 워크스페이스 정지 — {@link MemberResponse#active()} 가 둘을 합쳐 준다)인 사람은 건너뛴다. AI 멤버도
   * 사람과 똑같이 복사한다.
   *
   * <p>더한 사람·부서는 기존 멤버 추가({@link ProjectService#addMember}·{@link ProjectMemberGroupService#add})와
   * 같은 변경 알림으로 알린다 — 사람은 사용자 id 를 싣는 project-member, 부서는 부서 id 를 싣는 project-member-group 으로 나눠, 각각
   * 한 번에 모아 낸다(사람마다 내면 큰 원본에서 이벤트가 쏟아진다). 더한 것이 없으면 내지 않는다. 이 단계는 감사 기록을 남기지 않는다 — 기존 멤버 추가 경로도 감사
   * 기록이 없다.
   */
  private void copyMembers(CopyContext ctx, ProjectRow target) {
    List<Long> addedUsers = new ArrayList<>();
    for (MemberResponse m : memberRepository.findAllByProject(ctx.source().id())) {
      if (m.userId().equals(ctx.callerId()) || !m.active()) continue;
      memberRepository.insert(ctx.targetProjectId(), m.userId(), m.role());
      addedUsers.add(m.userId());
    }
    // 부서 행은 원본의 역할(MEMBER·보기 전용 VIEWER, WP-3225) 그대로 옮긴다. 인원 수 계산이 없는 가벼운 조회를 쓴다.
    List<Long> addedGroups = new ArrayList<>();
    for (var g : memberGroupRepository.findGroupRoles(ctx.source().id())) {
      memberGroupRepository.insert(ctx.targetProjectId(), g.groupId(), ctx.callerId(), g.role());
      addedGroups.add(g.groupId());
    }
    if (!addedUsers.isEmpty()) {
      changeNotifier.changed(
          ProjectChangeNotifier.RESOURCE_PROJECT_MEMBER,
          ResourceChangedEvent.OP_CREATED,
          target,
          addedUsers,
          ctx.callerId(),
          List.of());
    }
    if (!addedGroups.isEmpty()) {
      changeNotifier.changed(
          ProjectChangeNotifier.RESOURCE_PROJECT_MEMBER_GROUP,
          ResourceChangedEvent.OP_CREATED,
          target,
          addedGroups,
          ctx.callerId(),
          List.of());
    }
  }

  /**
   * STATUSES — 새 프로젝트 생성 트리거가 넣은 기본 4상태를 지우고 원본 상태를 이름·범주·순서·색 그대로 넣는다. 이름 유일 인덱스(대소문자·공백 무시) 때문에
   * 반드시 지운 뒤 넣는다. 새 프로젝트라 이슈가 없어 지워도 걸리는 참조가 없다. 지우는 기본 4상태는 DB 트리거 {@code
   * trg_project_seed_statuses} (V204·V206)가 프로젝트 생성 때 넣은 것이다.
   */
  private void copyStatuses(CopyContext ctx) {
    for (ProjectStatusRow s : statusRepository.findByProject(ctx.targetProjectId())) {
      statusRepository.delete(s.id());
    }
    for (ProjectStatusRow s : statusRepository.findByProject(ctx.source().id())) {
      statusRepository.insert(
          ctx.targetProjectId(), s.name(), s.category(), s.position(), s.color());
    }
  }

  /**
   * ISSUE_TYPES — 원본의 사용자 정의 유형(is_system=false)만 이름·색·아이콘·순서 그대로 더한다. 시스템 유형은 새 프로젝트 기본(시드) 그대로
   * 둔다. 새 유형 id 는 이름으로 컨텍스트에 남겨 템플릿이 유형을 맞출 때 쓴다.
   */
  private void copyIssueTypes(CopyContext ctx) {
    for (IssueTypeRow t : issueTypeRepository.findByProject(ctx.source().id())) {
      if (t.isSystem()) continue;
      IssueTypeRow created =
          issueTypeRepository.insert(
              ctx.targetProjectId(), t.name(), t.colorToken(), t.icon(), false, t.position());
      ctx.typeIdsByName().put(created.name(), created.id());
    }
  }

  /** LABELS — 이름·색을 그대로 옮기고 만든 사람을 작성자로 한다. 새 라벨 id 는 이름으로 컨텍스트에 남긴다(템플릿·워크플로우가 이름으로 맞춘다). */
  private void copyLabels(CopyContext ctx) {
    for (LabelRow l : labelRepository.findByProject(ctx.source().id())) {
      LabelRow created =
          labelRepository.insert(ctx.targetProjectId(), l.name(), l.colorToken(), ctx.callerId());
      ctx.labelIdsByName().put(created.name(), created.id());
    }
  }

  /**
   * COMPONENTS — 원본의 활성(보관되지 않은) 구성 요소를 이름·설명·기본 담당자 그대로 옮긴다. 보관된 것은 더 쓰지 않는 것이라 복사하지 않는다. 기본 담당자는
   * 새 프로젝트의 활성 사람(HUMAN) 멤버일 때만 남기고 아니면 비운다(AI 는 담당자로 들어가는 순간 작업이 시작돼 제외 — 구성 요소 서비스의 담당자 유효성과 같은
   * 규칙). 멤버는 직접 멤버뿐 아니라 부서로 들어온 사람까지 본다. 유효하지 않은 담당자를 남기면 설정 화면이 경고를 띄우므로 처음부터 비운다.
   */
  private void copyComponents(CopyContext ctx) {
    List<ComponentRow> live = new ArrayList<>();
    Set<Long> candidates = new HashSet<>();
    for (ComponentRow c : componentRepository.listByProject(ctx.source().id())) {
      if (c.archived()) continue;
      live.add(c);
      if (c.defaultAssigneeId() != null) candidates.add(c.defaultAssigneeId());
    }
    // 구성 요소 서비스와 같은 규칙(새 프로젝트 멤버 + 활성 + 사람)으로 걸러 한 번에 읽는다.
    Map<Long, AssigneeInfo> valid =
        componentService.validAssignees(ctx.targetProjectId(), candidates);
    for (ComponentRow c : live) {
      Long assigneeId =
          c.defaultAssigneeId() != null && valid.containsKey(c.defaultAssigneeId())
              ? c.defaultAssigneeId()
              : null;
      componentRepository.insert(
          ctx.targetProjectId(), c.name(), c.description(), assigneeId, ctx.callerId());
    }
  }

  /** FIELDS — 사용자 정의 필드 정의를 이름·유형·선택지(JSONB 그대로)·순서 그대로 옮긴다. 값은 이슈에 달려 있으므로 복사 대상이 아니다. */
  private void copyFields(CopyContext ctx) {
    for (IssueFieldDefRow f : fieldDefRepository.findByProject(ctx.source().id())) {
      fieldDefRepository.insert(
          ctx.targetProjectId(), f.name(), f.type(), f.options(), f.position());
    }
  }

  /**
   * TEMPLATES — 이슈 템플릿을 이름·본문·기본 우선순위·기본 여부·순서 그대로 옮기고 만든 사람을 작성자로 한다. 유형은 원본 유형 이름으로 새 프로젝트의 유형에
   * 맞추고, 맞는 유형이 없으면(ISSUE_TYPES 를 꺼서 사용자 정의 유형이 없는 경우) 그 템플릿은 건너뛴다. 기본 라벨은 이름으로 새 프로젝트 라벨에 맞춰 일치하는
   * 것만 단다 — LABELS 를 꺼서 라벨이 없으면 라벨 없는 템플릿이 된다. 원본 템플릿을 같은 순서로 넣으므로 유형별 기본 템플릿 유일 규칙은 원본과 같게 지켜진다.
   */
  private void copyTemplates(CopyContext ctx) {
    List<IssueTemplateRow> templates = templateRepository.findByProject(ctx.source().id(), null);
    // 원본 유형 id → 이름, 원본 라벨 id → 이름 (새 프로젝트 쪽 id 로 옮기려고 이름 다리를 놓는다).
    Map<Long, String> sourceTypeNames = new HashMap<>();
    issueTypeRepository
        .findByProject(ctx.source().id())
        .forEach(t -> sourceTypeNames.put(t.id(), t.name()));
    Map<Long, List<LabelSummary>> labelsByTemplate =
        templateRepository.labelsOf(templates.stream().map(IssueTemplateRow::id).toList());
    for (IssueTemplateRow t : templates) {
      Long newTypeId = ctx.typeIdsByName().get(sourceTypeNames.get(t.typeId()));
      if (newTypeId == null) continue;
      IssueTemplateRow created =
          templateRepository.insert(
              ctx.targetProjectId(),
              newTypeId,
              t.name(),
              t.body(),
              t.defaultPriority(),
              t.isDefault(),
              t.position(),
              ctx.callerId());
      List<Long> labelIds = new ArrayList<>();
      for (var l : labelsByTemplate.getOrDefault(t.id(), List.of())) {
        Long newLabelId = ctx.labelIdsByName().get(l.name());
        if (newLabelId != null) labelIds.add(newLabelId);
      }
      templateRepository.replaceLabels(created.id(), labelIds);
    }
  }

  /**
   * WORKFLOWS — 원본에서 지우지 않았고 게시본(활성 버전)이 있는 정의를 새 프로젝트에 <b>꺼진 채</b> 옮긴다. 게시 없는 초안과 지운 정의는 옮기지 않는다.
   * 켜진 채 복사하면 새 프로젝트에서 멤버·라벨이 갖춰지기 전에 이슈를 자동으로 돌릴 수 있어 사용자가 직접 켜게 한다.
   *
   * <ul>
   *   <li>새 정의의 초안은 원본 활성 버전의 원문(YAML)이다. 원본 초안이 게시본과 달라도 게시된 쪽을 옮긴다(돌고 있던 흐름이 기준).
   *   <li>담당 지정(ROLE·NODE)은 새 프로젝트의 활성 실제 멤버(직접 + 부서)인 사람만 옮긴다. 멤버를 가져오지 않았으면 대개 비어, 사용자가 새로 지정한다.
   *   <li>옮긴 정의를 새 프로젝트(방금 복사한 상태·유형·라벨·멤버)에서 게시 검사에 돌린다({@link
   *       WorkflowDefinitionService#publishIfValid}). <b>통과하면</b> 같은 원문으로 첫 게시 버전을 쌓아 활성으로 둔다 —
   *       사용자는 바로 켜기만 하면 된다. 모델 JSON 의 라벨 id 는 검사가 새 프로젝트 어휘(방금 복사한 라벨)로 이름을 다시 찾아 맞춘다.
   *   <li><b>통과하지 못하면</b>(복사하지 않은 유형·멤버를 참조하거나 원본 프로젝트의 상위 이슈 키를 쓰는 일정 등) 게시하지 않고 초안으로만 둔다 — 버전·활성
   *       버전 없이 꺼진 채. 검사를 건너뛰고 게시본으로 두면 문제가 보고되지 않은 채 켜질 수 있어서, 소유자가 편집기에서 오류를 보고 고쳐 게시하게 한다.
   *   <li>실행·일정·회차는 옮기지 않는다 — 이슈에 달린 이력이다.
   * </ul>
   */
  private void copyWorkflows(CopyContext ctx) {
    Set<Long> memberIds = new HashSet<>();
    for (MemberResponse m : memberRepository.findEffectiveByProject(ctx.targetProjectId())) {
      if (m.active()) memberIds.add(m.userId());
    }
    Instant now = Instant.now().truncatedTo(ChronoUnit.MILLIS);
    for (WorkflowSummaryRow w : workflowRepository.findByProject(ctx.source().id())) {
      if (w.activeVersionId() == null) continue;
      WorkflowVersionRow active =
          workflowRepository
              .findVersionById(w.activeVersionId())
              .orElseThrow(
                  () ->
                      new IllegalStateException(
                          "워크플로우 " + w.id() + " 의 활성 버전이 없다: " + w.activeVersionId()));
      long newId =
          workflowRepository.insert(
              ctx.targetProjectId(), w.name(), active.sourceYaml(), ctx.callerId(), now);
      // 검사가 담당 지정표를 읽으므로 검사 전에 옮겨 둔다(초안으로 남아도 지정은 따라온다).
      copyWorkflowAssignments(w.id(), newId, memberIds);
      // 통과하면 게시 때와 같은 방식(새 프로젝트 라벨 id 로 맞춘 모델)으로 첫 게시 버전을 쌓아 활성으로 둔다. 통과하지 못하면 초안으로만 남는다.
      workflowDefinitionService.publishIfValid(
          ctx.targetProjectId(), newId, active.sourceYaml(), ctx.callerId());
    }
  }

  /** 원본 정의의 담당 지정을 (종류, 키) 별로 묶어, 새 프로젝트 멤버인 사람만 새 정의에 둔다. */
  private void copyWorkflowAssignments(long sourceId, long newId, Set<Long> memberIds) {
    Map<List<String>, List<Long>> byKey = new LinkedHashMap<>();
    for (WorkflowAssignmentRepository.Row r : workflowAssignmentRepository.listAll(sourceId)) {
      if (!memberIds.contains(r.userId())) continue;
      byKey.computeIfAbsent(List.of(r.kind(), r.key()), k -> new ArrayList<>()).add(r.userId());
    }
    byKey.forEach(
        (kindAndKey, userIds) ->
            workflowAssignmentRepository.replace(
                newId, kindAndKey.get(0), kindAndKey.get(1), userIds));
  }
}
