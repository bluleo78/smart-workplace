package com.workplace.issue.service;

import com.workplace.component.dto.ComponentRow;
import com.workplace.component.dto.ComponentSummary;
import com.workplace.component.repository.ComponentRepository;
import com.workplace.component.service.ComponentService;
import com.workplace.cycle.dto.CycleRow;
import com.workplace.cycle.dto.CycleStatus;
import com.workplace.cycle.exception.CompletedCycleNotAssignableException;
import com.workplace.cycle.exception.InvalidCycleForProjectException;
import com.workplace.cycle.repository.CycleRepository;
import com.workplace.drive.service.DriveLinkService;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.dto.UserSummary;
import com.workplace.global.security.PermissionChecker;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.SingleLineTitles;
import com.workplace.issue.domain.ChildLevel;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.AgentWorkView;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueAiContext;
import com.workplace.issue.dto.IssueCardRef;
import com.workplace.issue.dto.IssueDetailResponse;
import com.workplace.issue.dto.IssueFieldEntry;
import com.workplace.issue.dto.IssuePriorities;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueScheduleSource;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.dto.IssueTextLimits;
import com.workplace.issue.dto.IssueTimeRollup;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.dto.IssueTypeSummary;
import com.workplace.issue.dto.ParentRef;
import com.workplace.issue.dto.ParentTarget;
import com.workplace.issue.dto.ProjectStatusRow;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.exception.EpicHasIncompleteChildrenException;
import com.workplace.issue.exception.InvalidAssigneeForProjectException;
import com.workplace.issue.exception.InvalidIssueDateRangeException;
import com.workplace.issue.exception.InvalidParentException;
import com.workplace.issue.exception.InvalidStatusForProjectException;
import com.workplace.issue.exception.InvalidTypeForProjectException;
import com.workplace.issue.exception.IssueConflictException;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.exception.IssueTextWriteRequiresVersionException;
import com.workplace.issue.exception.ParentCannotBeSubtaskException;
import com.workplace.issue.exception.ParentNotAllowedException;
import com.workplace.issue.exception.RequestedStatusNotFoundException;
import com.workplace.issue.exception.SubtaskConversionRequiredException;
import com.workplace.issue.exception.SubtaskParentCannotBeEpicException;
import com.workplace.issue.exception.SubtaskParentRequiredException;
import com.workplace.issue.outbound.IssueAssigneesReplacedEvent;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.outbound.IssueDomainEvents.IssueAssignedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCreatedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssuePriorityChangedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.repository.IssueAiSummaryRepository;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueAttachmentRepository;
import com.workplace.issue.repository.IssueCommentRepository;
import com.workplace.issue.repository.IssueComponentRepository;
import com.workplace.issue.repository.IssueCycleRepository;
import com.workplace.issue.repository.IssueDependencyRepository;
import com.workplace.issue.repository.IssueFieldValueRepository;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.repository.IssueLabelRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.issue.repository.IssueWorklogRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.issue.workflow.repository.WorkflowScheduleRepository;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.label.exception.InvalidLabelForProjectException;
import com.workplace.label.repository.LabelRepository;
import com.workplace.label.service.LabelService;
import com.workplace.milestone.service.MilestoneService;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.PersonalAssigneeGuard;
import com.workplace.project.service.ProjectAccessGuard;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import com.workplace.version.repository.VersionRepository;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 이슈 라이프사이클 서비스. 멤버십 가드 + 시퀀스 발급 + 히스토리 기록을 조합한다. */
@Service
@Transactional
@RequiredArgsConstructor
public class IssueService {

  private final IssueRepository issueRepository;
  private final IssueBodyImageService bodyImageService;
  private final IssueCommentRepository commentRepository;
  private final IssueCommentReactionService commentReactionService;
  private final IssueCommentMentionService commentMentionService;
  private final IssueHistoryRepository historyRepository;
  private final IssueLabelRepository issueLabelRepository;
  private final IssueAttachmentRepository issueAttachmentRepository;

  /** WP-422: 생성 요청의 스테이징 첨부를 같은 트랜잭션에서 묶는다. */
  private final IssueAttachmentService issueAttachmentService;

  private final IssueAssigneeRepository assigneeRepository;
  private final PersonalAssigneeGuard personalAssigneeGuard;
  private final IssueTypeRepository typeRepository;
  private final IssueDependencyRepository dependencyRepository;
  private final IssueFieldValueRepository fieldValueRepository;
  private final ProjectIssueSequenceRepository sequenceRepository;
  private final ProjectMemberRepository memberRepository;
  private final ProjectAccessGuard accessGuard;
  private final IssueHistoryRecorder historyRecorder;
  private final com.workplace.watcher.service.WatcherAutoEnroller watcherAutoEnroller;
  private final ApplicationEventPublisher publisher;
  private final UserRepository userRepository;
  private final DriveLinkService driveLinkService;
  private final PermissionChecker permissionChecker;
  private final MilestoneService milestoneService;
  private final IssueChangeNotifier changeNotifier;
  // WP-377: 상세 요약에 진행 중 AI 작업을 싣는다.
  private final AgentWorkService agentWorkService;
  // 상세 응답의 정리 권한 플래그(WP-2690) — 정리 API 와 같은 판정을 쓴다.
  private final AgentWorkCancelService agentWorkCancelService;
  // 닫힘·삭제 때 활성 워크플로우 실행을 취소한다(WP-1986).
  private final WorkflowAgentWorkBridge workflowBridge;

  /** WP-2120 생성 때 자동 시작될 담당인지 판정(시작과 같은 pick). */
  private final com.workplace.issue.workflow.service.WorkflowAutoStartService autoStartService;

  /** WP-2182 생성 때 커밋 뒤 이슈 생성 트리거로 시작될 이슈인지 판정(트리거 시작과 같은 고르기) — 깨우기 억제용. */
  private final com.workplace.issue.workflow.service.WorkflowTriggerService triggerService;

  /** WP-356: 생성 시 라벨·사이클 소속 검증과 연결. */
  private final LabelRepository labelRepository;

  /** WP-394: 이름 라벨 확보(없으면 같은 트랜잭션에서 생성). */
  private final LabelService labelService;

  private final CycleRepository cycleRepository;
  private final IssueCycleRepository issueCycleRepository;

  /** AI 즉시 컨텍스트: 저장 요약 조회. */
  private final IssueAiSummaryRepository aiSummaryRepository;

  /** AI 즉시 컨텍스트: 블로커 결정적 계산기 (새 쿼리 0). */
  private final IssueBlockerCalculator blockerCalculator;

  /** WP-807: 프로젝트 상태 해석(상태 id 검증·범주 기본 상태). */
  private final ProjectStatusRepository projectStatusRepository;

  /** 이슈 사이 관계(WP-887) — 상세의 관계 목록과 관계 이력 가림. */
  private final IssueRelationService relationService;

  /** 외부 링크(WP-887) — 상세의 외부 링크 목록. */
  private final IssueExternalLinkService externalLinkService;

  /** 작업 기록(WP-2306) — 상세의 쓴 시간(기록 합). */
  private final IssueWorklogRepository worklogRepository;

  /** 구성요소(WP-933) — 생성 시 소속·보관 검증, 응답의 구성요소 요약. */
  private final ComponentRepository componentRepository;

  /** 구성요소(WP-933) — 자동 지정 담당자 유효성(멤버·활성·사람) 판정. */
  private final ComponentService componentService;

  /** 구성요소(WP-933) — 생성 시 이슈 ↔ 구성요소 연결. */
  private final IssueComponentRepository issueComponentRepository;

  private final VersionRepository versionRepository;

  /** WP-1038 다른 프로젝트 에픽 부모 — 부모 프로젝트 해석(키·id), 연쇄 재오픈·실시간 알림의 에픽 프로젝트. */
  private final ProjectRepository projectRepository;

  /** WP-1038 조회자가 읽을 수 없는 프로젝트의 부모 요약 가림. */
  private final ParentRefReader parentRefReader;

  /** WP-1038 에픽 삭제 때 하위를 지우지 않고 뗀다. */
  private final EpicChildDetacher epicChildDetacher;

  /** WP-2185 워크플로우 일정이 만든 이슈의 출처(정의 id·이름 사본) — 상세 응답에 싣는다. */
  private final WorkflowScheduleRepository scheduleRepository;

  /** 해석된 프로젝트 상태(WP-807) — 이슈에 쓸 상태 id·범주·이름·색(WP-870, 생성 응답을 재조회 없이 채운다). */
  record ResolvedStatus(long id, String category, String name, String color) {

    static ResolvedStatus of(ProjectStatusRow row) {
      return new ResolvedStatus(row.id(), row.category(), row.name(), row.color());
    }
  }

  /**
   * 요청의 상태 지정을 프로젝트 상태 하나로 해석한다(WP-807). statusId 가 범주보다 우선한다 — 다른 프로젝트 상태이거나 없으면 400(없으면
   * STATUS_NOT_FOUND 코드). 확인을 지난 뒤 상태 삭제가 커밋돼 쓰기가 FK 로 실패하는 경합만 공용 처리기가 409 STATUS_DELETED 로
   * 바꾼다(WP-936). 범주만 오면 이슈가 이미 그 범주일 때 지금 상태를 유지하고(시스템 전이 「진행 중으로」가 「검토 중」을 되돌리지 않게), 아니면 범주 기본
   * 상태(가장 앞)로 간다. 둘 다 없으면 지금 상태(새 이슈면 할 일 기본 상태).
   *
   * @param requested statusId 로 읽은 상태 행({@link #lookupStatus}) — statusId 가 null 이면 빈 값
   * @param before 수정 전 이슈(생성이면 null)
   */
  private ResolvedStatus resolveStatus(
      ProjectRow project,
      Long statusId,
      Optional<ProjectStatusRow> requested,
      String category,
      IssueRow before) {
    if (statusId != null) {
      // 상태가 아예 없으면(요청 전에 삭제됨 — 웹 목록이 낡음) 코드를 실은 400 으로 알려 웹이 상태 목록을 다시 받게 한다(WP-936).
      // 다른 프로젝트의 상태는 예전처럼 코드 없는 400.
      ProjectStatusRow row = requested.orElseThrow(RequestedStatusNotFoundException::new);
      if (!row.projectId().equals(project.id())) throw new InvalidStatusForProjectException();
      return ResolvedStatus.of(row);
    }
    String target =
        category != null ? category : (before != null ? before.status() : IssueStatuses.TODO);
    if (before != null && target.equals(before.status())) {
      return new ResolvedStatus(
          before.statusId(), before.status(), before.statusName(), before.statusColor());
    }
    return projectStatusRepository
        .findDefault(project.id(), target)
        .map(ResolvedStatus::of)
        .orElseThrow(() -> new IllegalStateException("프로젝트에 " + target + " 범주 상태가 없음"));
  }

  /** 요청의 상태 id 를 한 번만 읽는다 — 수정 경로는 잠금 순서 판정과 상태 해석이 같은 행을 쓴다. statusId 가 null 이면 빈 값. */
  private Optional<ProjectStatusRow> lookupStatus(Long statusId) {
    return statusId != null ? projectStatusRepository.findById(statusId) : Optional.empty();
  }

  /**
   * 상태 이름을 해석한 수정 요청과 그 요청의 statusId 행(WP-870) — 이름으로 찾은 상태는 이미 읽은 행을 그대로 실어 다시 읽지 않는다.
   *
   * @param status 요청 statusId 의 상태 행 — statusId 가 null 이면 빈 값
   */
  private record RequestedStatus(UpdateIssueRequest req, Optional<ProjectStatusRow> status) {}

  /** 이름 해석이 행을 주지 않은 요청 — statusId 가 있으면 그 행을 한 번 읽어 함께 싣는다. */
  private RequestedStatus withLookedUpStatus(UpdateIssueRequest req) {
    return new RequestedStatus(req, lookupStatus(req.statusId()));
  }

  /**
   * 신규 이슈 생성. priority 기본값(MID)을 서비스에서 보정. assigneeIds 가 비어있지 않으면 issue_assignee 매핑까지 동시 INSERT.
   * typeId 미지정 시 프로젝트의 TASK 시스템 유형으로 fallback. SUBTASK 면 parentNumber 필수 + 부모 검증, 비SUBTASK 면
   * parentNumber 지정 불가 (Phase 4a).
   */
  public IssueResponse create(Long callerId, String projectKey, CreateIssueRequest req) {
    // WP-1945 사이클 → 구성요소 순으로 공유 잠금한다. 잠금 순서를 사이클 → 이슈 행으로 한 가지로 두어 사이클 완료(사이클 → 이슈)와 같은 방향을 지킨다.
    CreateIssuePlan planned = planCreate(callerId, projectKey, req);
    lockCyclesForShare(planned, false);
    CreateIssuePlan plan = lockComponentsForShare(planned, false);
    var project = plan.project();
    IssueRow parent = lockParentForShare(plan);
    if (parent != null) {
      // 잠근 뒤의 최신 부모로 「완료 에픽에는 미완료 하위 불가」를 다시 본다(WP-771) — 에픽 완료가 먼저 잠금을 쥐고 있었으면 planCreate 는 완료 전
      // 상태를 보고 통과해, 완료 에픽 아래 미완료 하위가 남았다.
      // 최종 리뷰: 완료 규칙뿐 아니라 단계 규칙 전체를 잠근 부모 행·유형으로 다시 본다 — 동시 유형 변경(이니셔티브→에픽)로 에픽 아래 에픽이 남지 않게.
      var lockedParentType = typeRepository.findById(parent.typeId()).orElseThrow();
      var childType = typeRepository.findById(plan.typeId()).orElseThrow();
      // 리뷰 후속(PR #2354): 잠그는 사이 부모의 다른 팀 프로젝트가 지워졌으면 500 이 아니라 부모를 못 찾은 400 으로 답한다(tryResolveParent
      // 와 같은 문구).
      var parentProject =
          parent.projectId().equals(project.id())
              ? project
              : projectRepository
                  .findById(parent.projectId())
                  .orElseThrow(() -> new InvalidParentException("부모로 지정한 이슈를 찾을 수 없습니다"));
      ParentViolation violation =
          checkParentRules(
              project,
              ChildLevel.of(childType.name()),
              plan.status().category(),
              parent,
              lockedParentType,
              parentProject,
              true);
      if (violation != null) throw violation.toException();
    }

    // WP-933 구성요소 담당자 자동 지정 — 담당자를 고르지 않았을 때만. 일반 담당자와 같은 목록으로 finishCreate 에 넘겨 매핑·워처·이벤트·
    // 알림·AI 작업 경로를 그대로 탄다. planCreate 는 읽기 전용 사전검증과 공유해 멤버 행을 잠글 수 없으므로 여기서 정한다. 가져오기는 create 를
    // 거치지 않아 자동 지정이 없다.
    AutoAssignment auto = plan.assigneeIds().isEmpty() ? pickComponentAssignee(plan) : null;
    List<Long> assigneeIds = auto == null ? plan.assigneeIds() : List.of(auto.assignee().id());
    List<AssigneeInfo> assignees = auto == null ? plan.assignees() : List.of(auto.assignee());

    // WP-1634 본문의 스테이징 파일 자리표시(![설명](file:N))를 실제 주소로 바꾼다 — 생성 권한(planCreate)을 지난 뒤, 저장 전에. 이미지는 본문
    // 이미지로 넘겨받아 아래 syncIssueImages 가 연결하고, 이미지가 아닌 파일은 이슈 행이 생긴 뒤 첨부로 붙인다. 어느 번호든 못 쓰면 예외로 이슈도
    // 생기지 않는다. 자리표시가 없으면 쿼리 없이 요청 그대로다.
    IssueBodyImageService.ResolvedBody resolvedBody =
        bodyImageService.resolveStagedPlaceholders(project, callerId, req.body());
    CreateIssueRequest saved = req.withBody(resolvedBody.body());

    int number = sequenceRepository.allocateNext(project.id());
    IssueRow row = insertFromPlan(plan, number, saved, callerId, null);
    linkLabelsAndCycles(callerId, row.id(), plan);
    if (auto != null) {
      // 지금은 생성 때 담당자 이력을 남기지 않지만, 자동 지정은 사람이 고른 게 아니라 이유를 남긴다(설계 §4.3).
      historyRecorder.recordComponentDefaultAssigned(
          callerId,
          row.id(),
          auto.assignee().toSummary(),
          auto.component().id(),
          auto.component().name());
    }
    // WP-199 본문 이미지 연결 — 생성 권한(planCreate)을 통과한 뒤라 별도 가드 없이 같은 트랜잭션에서 연결한다.
    // 이미지 참조가 없는 본문(대부분)은 syncIssueImages 가 쿼리 없이 돌아간다.
    bodyImageService.syncIssueImages(project, row.id(), callerId, null, saved.body());
    // WP-422 스테이징 첨부 — 같은 트랜잭션에서 묶는다(실패하면 이슈도 롤백). 작업 쓰기 알림(updated)은 내지 않고 아래 finishCreate 의
    // 생성 알림(created)만 나가므로, 수행 도구(MCP) 경유 생성이 첨부 때문에 담당 AI 작업을 시작하지 않는다.
    // WP-1634 본문 자리표시의 이미지가 아닌 파일도 함께 붙인다. WP-1755 본문 자리표시에 쓴 번호는 종류와 상관없이 본문 처리로 끝나 fileIds 에서
    // 뺀다 — 이미지가 첨부로 다시 클레임되면 이미 묶인 파일이라 400.
    List<Long> stagedFileIds = mergeFileIds(req.fileIds(), resolvedBody);
    if (!stagedFileIds.isEmpty()) {
      issueAttachmentService.attachStaged(project, row.id(), callerId, stagedFileIds);
    }
    // WP-1038 다른 프로젝트 에픽 아래에 만들었으면 그 에픽 프로젝트도 갱신한다(에픽 하위 수·진행률).
    notifyParentProject(project, parent, callerId);
    return finishCreate(callerId, project, row, number, assigneeIds, assignees, plan.components());
  }

  /**
   * 시스템이 만드는 이슈(WP-2185 워크플로우 일정 트리거) — 사람 호출자가 없는 좁은 생성 경계. 보고자·담당 지정자·이벤트 행위자를 비워(null) 「시스템」이 만든
   * 것으로 남긴다(사람으로 가장하지 않는다 — 사람 결정 2026-11-30). 권한 확인은 없다: 부르는 쪽(일정 서비스)이 켜지고 게시된 정의의 일정으로만 부른다.
   *
   * <p>검증은 일반 생성과 같은 규칙을 쓴다 — 유형은 이 프로젝트의 것, 에픽은 상위를 둘 수 없고 하위 태스크는 상위가 있어야 하며, 상위 규칙({@link
   * #checkParentRules})과 담당 규칙(구성원·활성, {@link AssigneePolicy})도 같다. 상위는 같은 프로젝트 이슈만 받는다(일정 양식은 프로젝트
   * 안 참조만 쓴다). 상태는 할 일 기본 상태, 우선순위는 기본값이다.
   *
   * <p>후속은 일반 생성의 {@code finishCreate} 에서 시작 관련 동기 이벤트만 뺀 것이다: 담당 매핑·워처·생성 이벤트·갱신 알림·배정 이벤트(AI 깨우기
   * 꺼짐)를 낸다. 담당 지정 자동 시작({@link IssueAssigneesReplacedEvent})과 「시작 전」 AI 작업은 내지 않는다 — 부르는 쪽이 같은
   * 트랜잭션에서 그 일정의 게시 버전을 직접 시작하고, AI 는 노드 진입이 깨운다.
   *
   * @param title 치환을 마친 제목(정리·길이 검사는 여기서)
   * @param typeId 이 프로젝트의 이슈 유형 id
   * @param parentIssueId 같은 프로젝트의 상위 이슈 id(없으면 null)
   * @param assigneeId 담당자 사용자 id(없으면 null)
   * @return 만든 이슈 행
   */
  public IssueRow createBySystem(
      ProjectRow project, String title, long typeId, Long parentIssueId, Long assigneeId) {
    if (systemTitleTooLong(title)) {
      throw new IllegalArgumentException("이슈 제목이 " + IssueTextLimits.TITLE_MAX + "자를 넘습니다");
    }
    String normalized = normalizeTitle(title);
    IssueTypeRow typeRow =
        typeRepository
            .findById(typeId)
            .filter(t -> t.projectId().equals(project.id()))
            .orElseThrow(InvalidTypeForProjectException::new);
    boolean isEpic = "EPIC".equals(typeRow.name());
    ResolvedStatus status = resolveStatus(project, null, Optional.empty(), null, null);

    // 상위 — 공유 잠금으로 읽어 상위 삭제와 차례를 세운다(일반 생성의 lockParentForShare 와 같은 이유, WP-759).
    IssueRow parent = null;
    IssueTypeRow parentType = null;
    if (parentIssueId != null) {
      // 에픽·이니셔티브의 상위 규칙(WP-2510)도 아래 checkSystemCreate 가 본다 — 같은 프로젝트 상위만 찾는다.
      parent =
          issueRepository
              .findActiveByIdForShare(parentIssueId)
              .filter(p -> p.projectId().equals(project.id()))
              .orElseThrow(() -> new InvalidParentException("부모로 지정한 이슈를 찾을 수 없습니다"));
      parentType =
          typeRepository
              .findById(parent.typeId())
              .orElseThrow(() -> new InvalidParentException("부모로 지정한 이슈의 유형을 확인할 수 없습니다"));
    }
    // 유형·상위 규칙은 일정 서비스의 사전 판정·게시 검사와 같은 한 곳(checkSystemCreate)에서 본다.
    Optional<SystemCreateViolation> violation =
        checkSystemCreate(project, typeRow, parent, parentType, status.category());
    if (violation.isPresent()) throw violation.get().error();

    // 담당 — 구성원 행을 공유 잠금한 채 구성원·활성을 본다(동시 구성원 제거와 겹쳐 비구성원 담당이 남지 않게, WP-775).
    List<Long> assigneeIds = assigneeId == null ? List.of() : List.of(assigneeId);
    List<AssigneeInfo> assignees = List.of();
    if (!assigneeIds.isEmpty()) {
      memberRepository.lockMemberUserIds(project.id(), assigneeIds);
      AssigneePolicy.requireMembers(project, assigneeIds, memberRepository);
      AssigneePolicy.requireNotViewer(project, assigneeIds, memberRepository);
      assignees = userRepository.findAssigneeInfos(assigneeIds, TenantContext.get());
      AssigneePolicy.requireActive(assignees);
      // 개인 작업의 AI 담당은 주인의 개인 비서·공용 비서만(WP-2639).
      personalAssigneeGuard.requireAllowed(project, assignees);
    }

    CreateIssuePlan plan =
        new CreateIssuePlan(
            project,
            assigneeIds,
            assignees,
            typeRow.id(),
            parent == null ? null : parent.id(),
            List.of(),
            null,
            null,
            List.of(),
            List.of(),
            status,
            List.of(),
            isEpic);
    int number = sequenceRepository.allocateNext(project.id());
    IssueRow row =
        insertFromPlan(
            plan,
            number,
            new CreateIssueRequest(
                normalized,
                null,
                null,
                null,
                assigneeIds,
                typeRow.id(),
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null),
            null,
            null);

    // 담당 매핑·워처 — 지정자·행위자는 시스템(null).
    for (Long uid : assigneeIds) {
      assigneeRepository.add(row.id(), uid, null);
      watcherAutoEnroller.enroll(project, row.id(), uid, null);
    }
    List<UserSummary> assigneeSummaries = assignees.stream().map(AssigneeInfo::toSummary).toList();
    String issueKey = project.key() + "-" + number;
    Instant occurredAt = Instant.now();
    publisher.publishEvent(
        new IssueCreatedEvent(
            row.id(),
            project.key(),
            issueKey,
            row.title(),
            row.status(),
            row.priority(),
            null,
            assigneeSummaries,
            occurredAt,
            // 일정이 만든 이슈는 같은 트랜잭션에서 실행을 시작하므로 미룬 깨우기가 없다(WP-2182 의 wakeDeferred).
            false));
    changeNotifier.created(project, number, row.id(), null);
    if (!assigneeSummaries.isEmpty()) {
      // 배정 알림은 보내되 AI 실행(wakeAgent)은 끈다 — 같은 트랜잭션에서 시작하는 실행의 노드 진입이 AI 를 깨운다.
      publisher.publishEvent(
          new IssueAssignedEvent(
              row.id(),
              project.key(),
              issueKey,
              row.title(),
              null,
              assigneeSummaries,
              assigneeSummaries,
              List.of(),
              occurredAt,
              false));
    }
    return row;
  }

  /**
   * 시스템 생성 제목이 길이 상한을 넘는가(WP-2185) — {@link #createBySystem} 과 같은 정리(한 줄·앞뒤 공백 제거) 뒤 길이로 본다. 일정
   * 서비스가 이슈 번호를 쓰기 전에 미리 판정해 회차를 SKIPPED 로 남길 수 있게 공개한다.
   */
  public static boolean systemTitleTooLong(String title) {
    String normalized = title == null ? "" : SingleLineTitles.normalize(title);
    return normalized.length() > IssueTextLimits.TITLE_MAX;
  }

  /**
   * 요청의 첨부 fileIds 에서 본문 자리표시에 쓴 번호를 빼고(WP-1755, 종류 무관 — 본문 처리로 이미 끝났다), 자리표시의 이미지가 아닌 파일(WP-1634)을
   * 이어 붙인다. 요청 목록은 보낸 그대로(중복 포함) 두고 자리표시 번호만 뺀다 — 자리표시 유무와 상관없이 [7,7] 같은 중복은 클레임이 똑같이 형태 오류(400)로
   * 거절하게 하려는 것이다. 본문에서 온 첨부 번호는 이미 목록에 없는 것만 덧붙인다.
   */
  private static List<Long> mergeFileIds(
      List<Long> requested, IssueBodyImageService.ResolvedBody resolved) {
    if (resolved.placeholderFileIds().isEmpty()) return requested == null ? List.of() : requested;
    var merged = new ArrayList<Long>();
    if (requested != null) {
      for (Long id : requested) {
        if (!resolved.placeholderFileIds().contains(id)) merged.add(id);
      }
    }
    // 이미 목록에 있는지는 집합으로 본다(목록 contains 반복을 피한다).
    var present = new HashSet<Long>(merged);
    for (Long id : resolved.attachmentFileIds()) {
      if (present.add(id)) merged.add(id);
    }
    return List.copyOf(merged);
  }

  /** 구성요소 자동 지정 결과 — 붙일 담당자와, 그 담당자를 준 구성요소(이력의 이유). */
  private record AutoAssignment(AssigneeInfo assignee, ComponentRow component) {}

  /**
   * 고른 구성요소를 목록 순서로 보아 처음으로 유효한 담당자(멤버·활성·사람)를 가진 구성요소의 담당자 — 없으면 null. 보관된 구성요소는 planCreate 가 이미
   * 거절했지만, 쓰지 않는다는 규칙을 여기서도 지킨다. 멤버 행을 공유 잠금한 채 판정해, 동시에 들어온 멤버 제거와 겹쳐 비멤버 담당자가 남지 않게 한다(일반 담당자 지정의
   * WP-775 와 같은 규칙).
   */
  private AutoAssignment pickComponentAssignee(CreateIssuePlan plan) {
    var project = plan.project();
    // 후보(보관 안 된 구성요소의 기본 담당자)를 목록 순서로 모아, 멤버 잠금·유효 판정·담당자 정보 조회를 한 번씩만 한다.
    List<ComponentRow> candidates =
        plan.components().stream()
            .filter(c -> !c.archived() && c.defaultAssigneeId() != null)
            .toList();
    if (candidates.isEmpty()) return null;
    List<Long> userIds =
        candidates.stream().map(ComponentRow::defaultAssigneeId).distinct().toList();
    memberRepository.lockMemberUserIds(project.id(), userIds);
    Map<Long, AssigneeInfo> valid = componentService.validAssignees(project, userIds);
    for (ComponentRow c : candidates) {
      AssigneeInfo info = valid.get(c.defaultAssigneeId());
      if (info != null) return new AutoAssignment(info, c);
    }
    return null;
  }

  /**
   * 고른 구성요소 행을 공유 잠금한 채 다시 읽어 계획을 갱신한다 — planCreate 는 읽기 전용 사전검증과 공유해 잠그지 못하므로, 보관·삭제와 겹쳐 「보관된
   * 구성요소가 새로 붙거나」 「지워진 구성요소의 외래키 위반이 일반 409 로 나가는」 일이 없게 쓰는 쪽(일반 생성·가져오기)이 따로 부른다. 잠그고 읽은 최신 행으로 보관
   * 여부·기본 담당자도 다시 보게 된다. 잠금 순서는 사이클 → 구성요소 행 → 부모 이슈다(create 가 lockCyclesForShare →
   * lockComponentsForShare → lockParentForShare 순 — 사이클 완료(사이클 → 이슈 행)와 같은 방향이라 교착이 없다. 구성요소 보관·삭제는
   * 구성요소 행만 잡아 고리가 생기지 않는다).
   *
   * @param importing 가져오기면 보관된 구성요소도 허용(지난 기록)
   */
  CreateIssuePlan lockComponentsForShare(CreateIssuePlan plan, boolean importing) {
    if (plan.components().isEmpty()) return plan;
    List<Long> ids = plan.components().stream().map(ComponentRow::id).toList();
    List<ComponentRow> locked = componentRepository.findByIds(plan.project().id(), ids, true);
    ComponentService.requireAttachable(locked, ids.size(), importing);
    return plan.withComponents(locked);
  }

  /**
   * 붙일 사이클 행을 id 오름차순으로 공유 잠금한 채 다시 읽어 소속·완료 여부를 판정한다(WP-1945) — planCreate 는 읽기 전용 사전검증과 공유해 잠그지
   * 못하므로, 사이클 완료(작은 id → 큰 id 순 FOR UPDATE)와 겹치면 요청 순서대로 INSERT 하다 교착(40P01)이 나거나 완료 커밋 전의 「진행 중」을
   * 보고 통과해 완료된 사이클에 붙었다. 잠금 순서는 사이클 → 이슈 행이다(완료도 사이클을 잡은 뒤 이슈 행을 잡는다). cycleIds 는 이미 중복 없다.
   *
   * @param importing 가져오기면 완료된 사이클도 허용(원본 그대로) — 소속만 다시 보고 잠금만 잡는다
   */
  void lockCyclesForShare(CreateIssuePlan plan, boolean importing) {
    if (plan.cycleIds().isEmpty()) return;
    List<CycleRow> locked =
        IssueCycleService.lockInProject(cycleRepository, plan.project().id(), plan.cycleIds());
    if (!importing && locked.stream().anyMatch(c -> CycleStatus.COMPLETED.equals(c.status()))) {
      throw new CompletedCycleNotAssignableException();
    }
  }

  /**
   * 부모가 지금도 살아 있는지 공유 잠금으로 다시 읽는다(WP-759) — 사전검증과 공유하는 planCreate 는 읽기 전용이라 잠글 수 없다. 에픽 삭제와 겹치면 삭제
   * 커밋을 기다렸다가 거절해, 지워진 에픽 아래에 새 이슈가 남지 않게 한다. 일반 생성·가져오기가 함께 쓴다.
   *
   * @return 잠근 부모 행(부모 없는 이슈면 null) — 일반 생성은 이것으로 완료 에픽 규칙을 다시 본다
   */
  IssueRow lockParentForShare(CreateIssuePlan plan) {
    if (plan.parentIssueId() == null) return null;
    // WP-1038 다른 프로젝트 에픽이면 그 프로젝트 행을 먼저 공유 잠금한다 — 프로젝트 삭제(행 쓰기 잠금 → 하위 떼기)와 차례를 세워, 지워진 프로젝트 에픽
    // 아래에 새 이슈가 남지 않게 한다. 잠금 순서는 삭제와 같이 프로젝트 → 이슈다.
    issueRepository
        .findById(plan.parentIssueId())
        .filter(p -> !p.projectId().equals(plan.project().id()))
        .ifPresent(
            p ->
                projectRepository
                    .findByIdForShare(p.projectId())
                    .orElseThrow(() -> new InvalidParentException("부모로 지정한 이슈를 찾을 수 없습니다")));
    return issueRepository
        .findActiveByIdForShare(plan.parentIssueId())
        .orElseThrow(() -> new InvalidParentException("부모로 지정한 이슈를 찾을 수 없습니다"));
  }

  /**
   * 검증을 마친 계획(plan)과 요청으로 이슈 행을 INSERT 한다 — 일반 생성·가져오기가 같은 열 매핑(제목 정리·우선순위 기본값·처음 상태)을 쓰게 한 곳에 둔다.
   * 보고자는 일반 생성이면 호출자, 가져오기면 원래 보고자다. marks 는 가져오기 표시(원 시각·원본 키, 일반 생성은 null).
   */
  IssueRow insertFromPlan(
      CreateIssuePlan plan,
      int number,
      CreateIssueRequest req,
      Long reporterId,
      IssueRepository.ImportMarks marks) {
    IssueRow row =
        issueRepository.insert(
            plan.project().id(),
            number,
            normalizeTitle(req.title()),
            req.body(),
            req.priority() != null ? req.priority() : IssuePriorities.DEFAULT,
            req.dueDate(),
            reporterId,
            plan.typeId(),
            plan.parentIssueId(),
            req.startDate(),
            plan.milestoneId(),
            plan.status().category(),
            plan.status().id(),
            plan.status().name(),
            plan.status().color(),
            plan.milestoneName(),
            marks);
    // WP-1017 에픽이면 프로젝트에서 가장 덜 쓰인 색을 붙인다. 일반 생성은 번호 할당(allocateNext)이 프로젝트 시퀀스 행을 커밋까지 잠가 같은
    // 프로젝트의 생성이 줄을 서므로, 동시에 만든 두 에픽이 같은 「덜 쓰인 색」을 읽지 않는다. 가져오기도 이 경로를 탄다(원본 에픽 색은 옮기지 않는다).
    return plan.epic() ? assignEpicColor(row, null) : row;
  }

  /**
   * 이슈에 자동 에픽 색을 정해 저장하고 그 색을 실은 사본을 돌려준다(WP-1017). excludeIssueId 는 사용 수에서 뺄 이슈(유형 변경으로 에픽이 되는 이슈
   * 자신) — 새 이슈는 아직 색이 없어 null 이어도 같다.
   */
  private IssueRow assignEpicColor(IssueRow row, Long excludeIssueId) {
    String color =
        EpicColors.pickLeastUsed(issueRepository.countEpicColors(row.projectId(), excludeIssueId));
    issueRepository.updateEpicColor(row.id(), color);
    return row.withEpicColor(color);
  }

  /**
   * WP-356 라벨·사이클 연결 — 검증(planCreate)을 통과한 id 만 같은 트랜잭션에서 붙인다. 새 이슈라 diff·이력 없이 추가만 한다. WP-394 이름
   * 라벨은 여기서 없는 것을 만들어 id 로 합친다 — 이슈 생성과 한 트랜잭션이라 뒤에서 실패하면 라벨도 롤백된다. 일반 생성·가져오기가 함께 쓴다.
   */
  void linkLabelsAndCycles(Long callerId, long issueId, CreateIssuePlan plan) {
    for (Long labelId :
        labelService.mergeWithNames(plan.project(), callerId, plan.labelIds(), plan.labelNames())) {
      issueLabelRepository.add(issueId, labelId);
    }
    for (Long cycleId : plan.cycleIds()) {
      issueCycleRepository.add(issueId, cycleId);
    }
    // WP-933 구성요소 — 라벨처럼 새 이슈라 이력 없이 추가만 한다.
    for (ComponentRow c : plan.components()) {
      issueComponentRepository.add(issueId, c.id());
    }
  }

  /**
   * 이슈 생성 사전검증(dry-run) 진입점 (#842). 쓰기(시퀀스 발급·INSERT) 직전까지의 모든 검증을 수행하되 아무것도 쓰지 않는다 — 확인 카드가 승인 전에
   * 실패를 드러내기 위함. {@link #create} 와 동일한 {@link #planCreate} 를 호출하므로 술어가 두 벌이 되지 않는다.
   *
   * @throws ProjectAccessDeniedException 프로젝트 접근 불가(또는 ProjectNotFoundException)
   * @throws InvalidAssigneeForProjectException 담당자가 프로젝트 멤버가 아님
   * @throws InvalidTypeForProjectException typeId 가 없거나 다른 프로젝트 소속
   * @throws InvalidParentException 부모 이슈/유형 없음, 에픽의 상위가 이니셔티브가 아님, 이니셔티브에 상위 지정 등(WP-2510)
   * @throws ParentCannotBeSubtaskException SUBTASK 의 부모가 SUBTASK
   * @throws SubtaskParentCannotBeEpicException SUBTASK 의 부모가 EPIC
   * @throws ParentNotAllowedException 일반 이슈의 부모가 EPIC 이 아님
   * @throws SubtaskParentRequiredException SUBTASK 인데 parentNumber 누락
   * @throws InvalidIssueDateRangeException 시작일 > 마감일
   * @throws InvalidLabelForProjectException 라벨이 없거나 다른 프로젝트 소속(WP-356)
   * @throws InvalidCycleForProjectException 사이클이 없거나 다른 프로젝트 소속(WP-356)
   */
  @Transactional(readOnly = true)
  public void validateCreatable(Long callerId, String projectKey, CreateIssueRequest req) {
    CreateIssuePlan plan = planCreate(callerId, projectKey, req);
    // WP-1386 새로 만들어질 이름 라벨 검증(권한 403 → 쉼표 400) — 실제 생성에서는 linkLabelsAndCycles 의 ensureByNames 가 같은
    // 해석·검증을
    // 하므로 planCreate 에 두지 않고 사전검증에서만 부른다(같은 이름을 한 요청에서 두 번 조회하지 않게). 두 경로 모두 planCreate 의 다른 검증 뒤에
    // 본다.
    labelService.assertNewNamesAllowed(callerId, plan.project().id(), plan.labelNames());
  }

  /**
   * 이슈 생성 검증 + 해석 결과 묶음. 검증 도중 계산되는 값(프로젝트 행·담당자·typeId·부모 id)을 담아 실행 경로가 같은 계산을 다시 하지 않도록 한다 —
   * 사전검증과 실행이 술어를 공유하게 만드는 핵심 (#842).
   */
  record CreateIssuePlan(
      ProjectRow project,
      List<Long> assigneeIds,
      List<AssigneeInfo> assignees,
      Long typeId,
      Long parentIssueId,
      List<Long> labelIds,
      Long milestoneId,
      // 검증하며 읽은 마일스톤 이름(WP-870) — INSERT 뒤 재조회 없이 응답에 싣는다. 마일스톤이 없으면 null.
      String milestoneName,
      List<Long> cycleIds,
      List<String> labelNames,
      // WP-807 처음 상태 — statusId 우선, 범주만 오면 그 범주 기본 상태.
      ResolvedStatus status,
      // WP-933 고른 구성요소(목록 순서) — 연결과 담당자 자동 지정이 쓴다. 없으면 빈 목록.
      List<ComponentRow> components,
      // WP-1017 만드는 이슈가 에픽인지 — INSERT 때 에픽 색을 정한다(유형을 다시 읽지 않게 검증하며 본 값을 싣는다).
      boolean epic) {
    /** 구성요소만 바꾼 사본 — 잠그고 다시 읽은 행으로 갈아 끼울 때 쓴다. */
    CreateIssuePlan withComponents(List<ComponentRow> newComponents) {
      return new CreateIssuePlan(
          project,
          assigneeIds,
          assignees,
          typeId,
          parentIssueId,
          labelIds,
          milestoneId,
          milestoneName,
          cycleIds,
          labelNames,
          status,
          newComponents,
          epic);
    }
  }

  /**
   * 생성 검증 방식 — NORMAL 은 일반 생성·사전검증, IMPORT 는 이슈 가져오기(WP-883). IMPORT 는 원본을 그대로 옮기는 데 방해되는 두 규칙만
   * 건너뛴다 — 완료 사이클에 넣기 거절과 완료 에픽 아래 미완료 하위 거절. 다른 트래커에서는 둘 다 흔한 상태라 막으면 이관한 이슈가 원본과 달라진다. 나머지 검증(소속·
   * 유형·부모 모양·날짜 등)은 같다.
   */
  enum CreateMode {
    NORMAL,
    IMPORT
  }

  /** 생성 술어 본체 — 쓰기 없이 검증만 수행하고 실행에 필요한 해석값을 반환한다. 예외 종류·순서는 기존 create 와 동일. */
  CreateIssuePlan planCreate(Long callerId, String projectKey, CreateIssueRequest req) {
    return planCreate(callerId, projectKey, req, CreateMode.NORMAL);
  }

  /**
   * {@link #planCreate(Long, String, CreateIssueRequest)} 와 같은 검증이되, mode 가 IMPORT 면 {@link
   * CreateMode} 의 두 규칙을 건너뛴다.
   */
  CreateIssuePlan planCreate(
      Long callerId, String projectKey, CreateIssueRequest req, CreateMode mode) {
    boolean importing = mode == CreateMode.IMPORT;
    // OPEN 프로젝트는 테넌트 전원이 이슈를 생성할 수 있다(assertIssueCreatable). TEAM/PERSONAL 은 멤버만.
    var project = accessGuard.assertIssueCreatable(projectKey, callerId);
    boolean memberOrAdmin = accessGuard.isMemberOrAdmin(project, callerId);

    // 0) OPEN 프로젝트 비멤버의 멤버 전용 값(WP-477) — 상태·우선순위·시작일·마감일·담당자·유형·부모는 수정 경로에서 멤버 전용이라, 생성이 그 변경의
    //    우회로가 되면 안 된다. 접수 분류(유형·우선순위·일정·담당)는 처리팀 몫이다. 기본값(상태 할 일·우선순위 MID·유형 TASK)·빈 담당자는
    //    지정하지 않은 것과 같아 받아 준다. 다른 검증보다 먼저 막아, 비멤버는 담당자·부모의 존재 여부도 알 수 없다.
    if (!memberOrAdmin && specifiesMemberOnlyFields(project, req)) {
      throw new ProjectAccessDeniedException("상태·우선순위·일정·담당자·유형·부모는 프로젝트 멤버만 지정할 수 있습니다");
    }

    // 0-1) 처음 상태(WP-807) — 다른 프로젝트·없는 상태 id 는 400. 부모 검증(완료 에픽 아래 미완료 하위 금지)이 해석된 범주를 쓴다.
    ResolvedStatus status =
        resolveStatus(project, req.statusId(), lookupStatus(req.statusId()), req.status(), null);

    // 1) 담당자 검증 — 개인·팀 공통으로 프로젝트 멤버만 담당 가능 (정책 통일 #418)
    List<Long> assigneeIds = req.assigneeIds() == null ? List.of() : req.assigneeIds();
    List<AssigneeInfo> assignees = List.of();
    if (!assigneeIds.isEmpty()) {
      AssigneePolicy.requireMembers(project, assigneeIds, memberRepository);
      AssigneePolicy.requireNotViewer(project, assigneeIds, memberRepository);
      // 담당자는 이 워크스페이스에서 활성이어야 한다(전역 비활성·WP-417 정지 거부) — 담당자 교체와 같은 규칙(AssigneePolicy). 읽은 정보는
      // 실행 후속부(작업 생성·이벤트 요약)가 그대로 재사용한다.
      assignees = userRepository.findAssigneeInfos(assigneeIds, TenantContext.get());
      AssigneePolicy.requireActive(assignees);
      // 개인 작업의 AI 담당은 주인의 개인 비서·공용 비서만(WP-2639).
      personalAssigneeGuard.requireAllowed(project, assignees);
    }

    // 2) typeId 결정 — 지정 시 같은 프로젝트 검증, 아니면 TASK fallback. typeRow 는 이후 SUBTASK 분기 판정에 재사용.
    //    개인 프로젝트는 TASK 단일 유형만 허용(#226) — req.typeId() 와 무관하게 항상 TASK 로 강제하여
    //    잘못된/비TASK typeId 가 들어와도 견고하게 TASK 로 귀결시킨다.
    com.workplace.issue.dto.IssueTypeRow typeRow;
    if ("PERSONAL".equals(project.type())) {
      typeRow =
          typeRepository
              .findByProjectAndName(project.id(), "TASK")
              .orElseThrow(() -> new IllegalStateException("프로젝트에 TASK 유형이 없음"));
    } else if (req.typeId() != null) {
      typeRow =
          typeRepository.findById(req.typeId()).orElseThrow(InvalidTypeForProjectException::new);
      if (!typeRow.projectId().equals(project.id())) {
        throw new InvalidTypeForProjectException();
      }
    } else {
      typeRow =
          typeRepository
              .findByProjectAndName(project.id(), "TASK")
              .orElseThrow(() -> new IllegalStateException("프로젝트에 TASK 유형이 없음"));
    }
    Long typeId = typeRow.id();

    // 3) parent 검증 — SUBTASK 는 비-EPIC 비-SUBTASK 부모 필수, 일반 이슈는 EPIC 부모만 선택 가능,
    //    EPIC 은 부모를 가질 수 없음(최상위 컨테이너). (Phase 4a + EPIC 계층 확장)
    //    WP-1038 parentKey 로 다른 프로젝트 에픽을 부모로 둘 수 있다 — 규칙은 resolveParent 한 곳.
    Long parentIssueId = null;
    ChildLevel childLevel = ChildLevel.of(typeRow.name());
    boolean isEpic = childLevel == ChildLevel.EPIC;
    ParentTarget parentTarget = ParentTarget.of(req.parentNumber(), req.parentKey(), project.key());
    if (parentTarget != null) {
      // 에픽은 이니셔티브만, 이니셔티브는 상위 없음(WP-2510) — 단계별 규칙은 resolveParent → checkParentRules 한 곳.
      // 생성은 사전검증과 공유해 잠그지 않는다 — 실행 경로가 lockParentForShare 로 다시 읽는다.
      parentIssueId =
          resolveParent(
                  callerId, project, null, childLevel, parentTarget, status.category(), !importing)
              .row()
              .id();
    } else if (childLevel == ChildLevel.SUBTASK) {
      throw new SubtaskParentRequiredException();
    }

    // 4) 시작일 검증 — 시작일이 마감일보다 늦을 수 없다(타임라인 간트뷰 정합성).
    if (req.startDate() != null
        && req.dueDate() != null
        && req.startDate().isAfter(req.dueDate())) {
      throw new InvalidIssueDateRangeException(req.startDate(), req.dueDate());
    }

    // 5) 라벨·마일스톤·사이클(WP-356) — 수정 경로와 같은 규칙: 멤버(또는 ADMIN)만 지정할 수 있고 모두 같은 프로젝트 소속이어야 한다.
    //    OPEN 프로젝트의 비멤버도 이슈는 만들 수 있지만, 생성이 라벨·마일스톤·사이클 변경(멤버 전용)의 우회로가 되면 안 된다.
    //    사이클은 집합 교체(IssueCycleService.replace)처럼 완료 사이클도 허용한다.
    List<Long> labelIds = distinct(req.labelIds());
    List<Long> cycleIds = distinct(req.cycleIds());
    // WP-933 구성요소도 같은 멤버 전용 값 — 비구성원이 넘기면 자동 지정의 우회로가 되므로 라벨과 함께 막는다.
    List<Long> componentIds = distinct(req.componentIds());
    // WP-394 이름 라벨 — 여기선 모양만 검증(쓰기 없음, 사전검증과 공유). 없는 라벨 생성은 create 실행 때.
    List<String> labelNames = LabelService.normalizeNames(req.labelNames());
    if ((!labelIds.isEmpty()
            || !labelNames.isEmpty()
            || !cycleIds.isEmpty()
            || !componentIds.isEmpty()
            || req.milestoneId() != null)
        && !memberOrAdmin) {
      throw new ProjectAccessDeniedException("라벨·마일스톤·사이클·구성요소는 프로젝트 멤버만 지정할 수 있습니다");
    }
    if (!labelIds.isEmpty()) {
      var labels = labelRepository.findByIds(labelIds);
      if (labels.size() != labelIds.size()
          || labels.stream().anyMatch(l -> !l.projectId().equals(project.id()))) {
        throw new InvalidLabelForProjectException();
      }
    }
    var milestone =
        req.milestoneId() == null
            ? null
            : milestoneService.loadInProject(req.milestoneId(), project.id());
    if (!cycleIds.isEmpty()) {
      var cycles = cycleRepository.findByIds(cycleIds);
      if (cycles.size() != cycleIds.size()
          || cycles.stream().anyMatch(c -> !c.projectId().equals(project.id()))) {
        throw new InvalidCycleForProjectException();
      }
      // 완료 사이클에는 새 이슈를 넣지 않는다 — 사이클 피커(replace)·보드 드래그(move)와 같은 규칙(WP-659). 가져오기는 원본 그대로 넣는다.
      if (!importing && cycles.stream().anyMatch(c -> CycleStatus.COMPLETED.equals(c.status()))) {
        throw new CompletedCycleNotAssignableException();
      }
    }

    // WP-933 구성요소 — 모두 이 프로젝트 소속이어야 하고(400), 보관된 것은 새로 붙일 수 없다. 가져오기는 지난 기록이라 보관된 것도 허용한다.
    List<ComponentRow> components =
        componentRepository.findByIds(project.id(), componentIds, false);
    ComponentService.requireAttachable(components, componentIds.size(), importing);

    return new CreateIssuePlan(
        project,
        assigneeIds,
        assignees,
        typeId,
        parentIssueId,
        labelIds,
        milestone == null ? null : milestone.id(),
        milestone == null ? null : milestone.name(),
        cycleIds,
        labelNames,
        status,
        components,
        isEpic);
  }

  /**
   * 요청이 기본값이 아닌 멤버 전용 값(우선순위≠MID·상태≠TODO(상태 id≠할 일 기본 상태)·날짜·담당자·유형≠TASK·부모)을 지정했는지 — WP-477 비멤버 생성
   * 검사.
   */
  private boolean specifiesMemberOnlyFields(ProjectRow project, CreateIssueRequest req) {
    if (req.priority() != null && !IssuePriorities.DEFAULT.equals(req.priority())) return true;
    // 처음 상태(WP-464)도 상태 변경처럼 멤버 전용 — 할 일은 기본값과 같다.
    if (req.status() != null && !IssueStatuses.TODO.equals(req.status())) return true;
    // 상태 id(WP-807)도 할 일 기본 상태가 아니면 멤버 전용 — 범주 TODO 의 다른 상태도 상태 지정이다.
    if (req.statusId() != null
        && !projectStatusRepository
            .findDefault(project.id(), IssueStatuses.TODO)
            .map(d -> d.id().equals(req.statusId()))
            .orElse(false)) {
      return true;
    }
    if (req.startDate() != null
        || req.dueDate() != null
        || req.parentNumber() != null
        || (req.parentKey() != null && !req.parentKey().isBlank())) {
      return true;
    }
    if (req.assigneeIds() != null && !req.assigneeIds().isEmpty()) return true;
    return req.typeId() != null
        && typeRepository
            .findById(req.typeId())
            .map(t -> !t.projectId().equals(project.id()) || !"TASK".equals(t.name()))
            .orElse(true);
  }

  /** null·중복을 걸러 순서를 지킨 목록으로 — 같은 id 를 두 번 주면 소속 검증의 개수 비교가 어긋나므로. */
  private static List<Long> distinct(List<Long> ids) {
    return ids == null ? List.of() : List.copyOf(new LinkedHashSet<>(ids));
  }

  /** 생성 실행 후속부 — 담당자 매핑·워처 등록·도메인 이벤트 발행. 검증은 planCreate 가 이미 끝냈다. */
  private IssueResponse finishCreate(
      Long callerId,
      ProjectRow project,
      IssueRow row,
      int number,
      List<Long> assigneeIds,
      List<AssigneeInfo> assignees,
      List<ComponentRow> components) {
    // 3) issue_assignee 매핑 INSERT
    for (Long uid : assigneeIds) {
      assigneeRepository.add(row.id(), uid, callerId);
    }
    // 담당자 사용자 정보(planCreate 가 한 번 읽음)를 시작 전 작업 판별과 이벤트용 요약에 함께 쓴다.
    // 외부 실행 AI 구성원이 담당자로 들어오면 "시작 전" 작업을 만든다(WP-377). 종료 상태로 만든 이슈에는 만들지 않는다.
    // WP-2120 replace 경로(IssueAssigneeService.writeDiff)와 같은 규칙 — 담당이 시작 조건에 맞아 아래 동기 이벤트가 워크플로우를
    // 시작할
    // 이슈면 「시작 전」 작업을 열지 않고 IssueAssignedEvent 의 깨우기도 끈다. AI 를 깨우는 것은 노드 진입이고, 여기서 둘 다 하면 같은 AI 가
    // 시작 전 행·깨우기를 중복으로 받는다. 억제 판정은 실제 시작과 같은 pick 이라 「깨우기는 껐는데 시작은 안 되는」 틈이 없다. 시작될 수 없는
    // 이슈는 지금처럼 연다.
    boolean autoStarts =
        !assigneeIds.isEmpty()
            && autoStartService
                .pick(project.id(), row.id(), assigneeIds, Set.copyOf(assigneeIds))
                .isPresent();
    // WP-2182 담당 지정이 아니라 이슈 생성 트리거가(커밋 뒤) 시작할 이슈도 같은 이유로 깨우기를 미룬다 — 미루지 않으면 AI 가 생성 때 한 번, 노드
    // 진입 때 또 한 번 깨워진다. 판정은 트리거 시작과 같은 고르기이고, 유형·라벨·담당은 이미 이 트랜잭션에 저장돼 있다. 시작은 여전히 커밋 뒤라
    // 응답·배정 이벤트의 담당을 다시 읽는 것(autoStarts)과는 따로 둔다.
    boolean deferWake =
        autoStarts || (!assigneeIds.isEmpty() && triggerService.startsOnCreate(row));
    if (!deferWake) {
      agentWorkService.submitForAssignees(row.id(), row.status(), assignees);
    }

    // 4) watcher 자동 등록: reporter + 각 assignee (caller 와 다를 때만)
    watcherAutoEnroller.enroll(project, row.id(), callerId, callerId);
    for (Long uid : assigneeIds) {
      if (!uid.equals(callerId)) watcherAutoEnroller.enroll(project, row.id(), uid, callerId);
    }

    // 5) 도메인 이벤트 발행 (AFTER_COMMIT 리스너들이 처리)
    //    - IssueCreatedEvent 는 항상 발행 (assignee 가 비어있어도)
    //    - assignee 가 있으면 initial 상태로 IssueAssignedEvent 도 함께 발행 (added=all, removed=[])
    //    - WP-253: ai-agent 디스패처는 IssueAssignedEvent 만 발사한다(AI 실행 1회). 그래서 담당자가 있는 생성에서
    //      assigned 발행을 빼면 AGENT 담당 이슈가 AI 에 전달되지 않는다 — 이 불변식을 유지할 것.
    var actor =
        userRepository
            .findById(callerId)
            .map(u -> new UserSummary(u.id(), u.username(), u.name(), u.kind()))
            .orElse(null);
    List<UserSummary> assigneeSummaries = assignees.stream().map(AssigneeInfo::toSummary).toList();
    String issueKey = project.key() + "-" + number;
    Instant occurredAt = Instant.now();
    publisher.publishEvent(
        new IssueCreatedEvent(
            row.id(),
            project.key(),
            issueKey,
            row.title(),
            row.status(),
            row.priority(),
            actor,
            assigneeSummaries,
            occurredAt,
            // WP-2182 리뷰 후속 — 이슈 생성 트리거를 보고 깨우기를 미뤘는지 사건에 실어, 커밋 뒤 실행을 만들지 못하면 트리거 처리가 고르기를 다시
            // 보지 않고 돌려주게 한다. 담당 지정(동기)이 시작한 이슈는 이미 실행이 있어 돌려줄 것이 없다.
            deferWake && !autoStarts));
    changeNotifier.created(project, number, row.id(), callerId);
    if (!assigneeSummaries.isEmpty()) {
      // WP-2120 담당이 있는 생성도 담당 지정이다 — 시작 조건이 맞으면 같은 트랜잭션에서 워크플로우를 시작하도록 동기 이벤트를 낸다(시작이 실패하면 이슈
      // 생성도 롤백). AFTER_COMMIT 리스너용 이벤트들과 달리 이 리스너는 즉시 돈다.
      publisher.publishEvent(
          new IssueAssigneesReplacedEvent(
              row.id(), project.id(), callerId, new HashSet<>(assigneeIds)));
    }
    // WP-2120 리뷰 후속 — 위 동기 시작은 같은 트랜잭션에서 담당을 더할 수 있다(decision 을 지나 다른 역할 노드에 머무는 등). 응답과 배정 이벤트의
    // 지금 담당은 시작 뒤 값으로 다시 읽는다(시작한 경우만). 배정 이벤트의 added 는 요청 담당 그대로 둔다 — 시작이 더한 사람은 시작이 낸
    // IssueAssignedEvent 가 이미 알려, 여기 또 넣으면 배정 알림이 두 번 간다. IssueCreatedEvent 는 시작 전에 내므로 요청 담당을 싣는다.
    List<UserSummary> currentAssignees =
        autoStarts ? assigneeRepository.findByIssue(row.id()) : assigneeSummaries;
    IssueRow current =
        autoStarts
            ? issueRepository
                .findById(row.id())
                .orElseThrow(() -> new IssueNotFoundException(project.key(), number))
            : row;
    if (!assigneeSummaries.isEmpty()) {
      publisher.publishEvent(
          new IssueAssignedEvent(
              row.id(),
              project.key(),
              issueKey,
              row.title(),
              actor,
              currentAssignees,
              assigneeSummaries,
              List.of(),
              occurredAt,
              !deferWake));
    }

    // 6) 응답에 유형·담당자·부모·라벨을 채운다(#877) — 부분 응답(from)이면 저장은 됐어도 호출자(MCP create_issue 등)가 미반영으로 오판한다.
    //    새 이슈라 첨부·커스텀 필드는 없다.
    // 워크플로우를 시작하지 않았으면 생성 뒤 행이 바뀌지 않아(MCP 쓰기는 AI 작업을 시작하지 않는다, WP-1365) INSERT 결과 행 그대로다.
    return newIssueSummary(
        callerId,
        project,
        current,
        currentAssignees,
        0,
        List.of(),
        components.stream().map(ComponentRow::toSummary).toList());
  }

  /**
   * 방금 만든 이슈의 요약 응답 — 유형·부모·라벨을 읽어 채운다. 새 이슈라 자식·의존성은 없으므로 상세 조회(get)처럼 댓글·이력까지 다시 읽지 않는다. 일반
   * 생성(첨부·필드 없음)과 가져오기(원 첨부 수·필드 값)가 함께 쓴다. 라벨은 생성 때 붙였을 수 있다(WP-356, 없으면 빈 목록). 구성요소는 호출부가 붙인
   * 행(잠가서 읽은 계획의 구성요소)으로 넘겨 다시 읽지 않는다.
   */
  IssueResponse newIssueSummary(
      Long callerId,
      ProjectRow project,
      IssueRow row,
      List<UserSummary> assignees,
      int attachmentCount,
      List<IssueFieldEntry> customFields,
      List<ComponentSummary> components) {
    var type = typeRepository.findByIds(List.of(row.typeId())).get(row.typeId());
    var parentRef =
        row.parentIssueId() == null
            ? null
            // 생성 응답도 조회 응답처럼 가린다 — 하위 태스크의 할아버지 에픽이 읽을 수 없는 프로젝트일 수 있다(WP-1692)
            : parentRefReader
                .forViewer(callerId)
                .redact(
                    issueRepository.findParentRefsByIssueIds(List.of(row.id())).get(row.id()),
                    row.projectId());
    var labels = issueLabelRepository.findLabelsByIssue(row.id());
    return IssueResponse.fromWithCustomFields(
            project.key(),
            row,
            labels,
            attachmentCount,
            type,
            assignees,
            parentRef,
            0,
            0,
            List.of(),
            List.of(),
            false,
            customFields)
        .withComponents(components);
  }

  /** 한 이슈에 붙은 구성요소 요약(목록 순서, WP-933) — 없으면 빈 목록. */
  private List<ComponentSummary> componentsOf(long issueId) {
    return componentRepository.summariesByIssue(issueId);
  }

  /** 한 이슈에 붙은 수정·영향 버전 요약(목록 순서, 한 쿼리, WP-888) — 없으면 빈 쌍. */
  private VersionRepository.IssueVersionSummaries versionsOf(long issueId) {
    return versionRepository
        .summariesByIssueIdsBothKinds(List.of(issueId))
        .getOrDefault(issueId, VersionRepository.IssueVersionSummaries.EMPTY);
  }

  /** 프로젝트 내 이슈 목록 페이지 조회. */
  @Transactional(readOnly = true)
  public PageResponse<IssueResponse> list(Long callerId, String projectKey, int page, int size) {
    // read 진입점 — OPEN 은 테넌트 전원 목록 조회 허용(assertReadable).
    var project = accessGuard.assertReadable(projectKey, callerId);
    long total = issueRepository.countByProject(project.id());
    var rows = issueRepository.findByProject(project.id(), page, size);
    int totalPages = (size == 0) ? 0 : (int) Math.ceil((double) total / size);
    // WP-2306 쓴 시간(작업 기록 합)을 페이지의 이슈 id 묶음으로 한 번에(GROUP BY) — 남은 표시값도 이 값으로 맞춘다.
    var spentByIssue =
        worklogRepository.sumMinutesByIssueIds(rows.stream().map(r -> r.id()).toList());
    return new PageResponse<>(
        rows.stream()
            .map(
                r ->
                    IssueResponse.from(project.key(), r)
                        .withSpentMinutes(r, spentByIssue.getOrDefault(r.id(), 0)))
            .toList(),
        page,
        size,
        total,
        totalPages);
  }

  /**
   * 채팅 앱 링크 카드용 이슈 요약(WP-896) — 상세 조회({@link #get})와 같은 읽기 판정(assertReadable — 볼 수 없는 프로젝트는 없는
   * 프로젝트와 같은 404)을 하고, 이슈 행과 담당자만 읽는다.
   */
  @Transactional(readOnly = true)
  public IssueCardRef card(Long callerId, String projectKey, int number) {
    var project = accessGuard.assertReadable(projectKey, callerId);
    var row =
        issueRepository
            .findByProjectAndNumber(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    return new IssueCardRef(
        project.key(),
        row.number(),
        row.title(),
        row.status(),
        row.statusName(),
        row.priority(),
        assigneeRepository.findByIssue(row.id()));
  }

  /**
   * 이슈 키 목록의 상태 일괄 조회(WP-2102) — 본문의 이슈 키 링크를 완료·취소로 표시하기 위한 가벼운 조회. 키를 프로젝트별로 묶어 프로젝트마다 읽기
   * 판정(canRead) 한 번, 이슈 조회 한 번만 한다. 볼 수 없거나 없는 프로젝트·없는 번호·형식 밖 키·중복은 조용히 뺀다 — 존재 여부가 새지 않고, 한 키 때문에
   * 나머지가 실패하지 않게.
   */
  @Transactional(readOnly = true)
  public List<IssueKeyStatus> keyStatuses(Long callerId, List<String> keys) {
    // 프로젝트 키 → 번호 집합(입력 순서·중복 제거)
    Map<String, Set<Integer>> byProject = new LinkedHashMap<>();
    for (String key : keys == null ? List.<String>of() : keys) {
      // IssueKeys.parse 는 소문자·앞자리 0 도 받으므로, 정규형(대문자·양의 정수·0 없음)으로 되돌려 같을 때만 받는다.
      var parsed = IssueKeys.parse(key);
      if (parsed.isEmpty()
          || parsed.get().number() < 1
          || !IssueKeys.format(parsed.get().projectKey(), parsed.get().number()).equals(key)) {
        continue;
      }
      byProject
          .computeIfAbsent(parsed.get().projectKey(), k -> new LinkedHashSet<>())
          .add(parsed.get().number());
    }
    List<IssueKeyStatus> result = new ArrayList<>();
    for (var entry : byProject.entrySet()) {
      // 없거나 볼 수 없는 프로젝트는 예외 없이 건너뛴다 — 그 키들은 뺀다
      ProjectRow project = projectRepository.findByKey(entry.getKey()).orElse(null);
      if (project == null || !accessGuard.canRead(project, callerId)) {
        continue;
      }
      Map<Integer, IssueRow> rows =
          issueRepository.findByProjectAndNumbers(project.id(), entry.getValue());
      for (int number : entry.getValue()) {
        IssueRow row = rows.get(number);
        if (row != null) {
          result.add(
              new IssueKeyStatus(project.key() + "-" + number, row.statusName(), row.status()));
        }
      }
    }
    return result;
  }

  /** 이슈 상세 조회 (요약 + 본문 + 코멘트 + 히스토리 + 담당자 + 유형). */
  @Transactional(readOnly = true)
  public IssueDetailResponse get(Long callerId, String projectKey, int number) {
    // read 진입점 — OPEN 은 테넌트 전원 상세 조회 허용(assertReadable). TEAM/PERSONAL 은 멤버/소유자만.
    var project = accessGuard.assertReadable(projectKey, callerId);
    var row =
        issueRepository
            .findByProjectAndNumber(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    var labels = issueLabelRepository.findLabelsByIssue(row.id());
    var attachments = issueAttachmentRepository.findByIssue(row.id());
    var assignees = assigneeRepository.findByIssue(row.id());
    var typeMap = typeRepository.findByIds(List.of(row.typeId()));
    var type = typeMap.get(row.typeId());
    // 코멘트마다 보는 사람별 반응 집계(WP-504)와 멘션 사용자(WP-1095)를 싣는다 — 각각 쿼리 한 번.
    var comments =
        commentMentionService.enrich(
            commentReactionService.enrich(commentRepository.findByIssue(row.id()), callerId));
    // 관계 이력(RELATION_*)은 상대 프로젝트를 읽을 수 없는 조회자에게 상대 키·제목을 가린다(WP-887).
    var history =
        relationService.redactHistory(callerId, project, historyRepository.findByIssue(row.id()));
    // Phase 4a — 부모/자식 트리 정보. SUBTASK 면 parent 채움, 비SUBTASK 면 자식 집계.
    // WP-1038 다른 프로젝트 에픽 부모는 조회자가 그 프로젝트를 읽을 수 없으면 가린다. 하위 수는 프로젝트와 무관하게 모두 센다.
    var parentRef =
        row.parentIssueId() == null
            ? null
            : parentRefReader
                .forViewer(callerId)
                .redact(
                    issueRepository.findParentRefsByIssueIds(List.of(row.id())).get(row.id()),
                    row.projectId());
    int childCount =
        issueRepository.countChildrenByParentIds(List.of(row.id())).getOrDefault(row.id(), 0);
    int childDoneCount =
        issueRepository.countDoneChildrenByParentIds(List.of(row.id())).getOrDefault(row.id(), 0);
    // Phase 4b — 의존성 batch (단일 이슈 경로도 동일 API 사용).
    var ids = List.of(row.id());
    var blockedByMap = dependencyRepository.findBlockedByForIssues(ids);
    var blocksMap = dependencyRepository.findBlocksForIssues(ids);
    var blockedMap = dependencyRepository.findBlockedFlags(ids);
    // WP-2508 다른 프로젝트 차단 상대는 조회자가 그 프로젝트를 읽을 수 없으면 가린다(막힘 플래그는 가림과 무관하게 센다).
    var linkVisibility = parentRefReader.forViewer(callerId);
    // Phase 4c — custom field 값 batch (단일 이슈 경로도 동일 API).
    var fieldsByIssue = fieldValueRepository.findByIssueIds(ids);
    // 이미 로드된 IssueResponse 로 블로커를 결정적으로 계산한다(새 쿼리 0).
    // WP-888 — 수정·영향 버전을 한 쿼리로 읽는다.
    var versions = versionsOf(row.id());
    var summaryResponse =
        IssueResponse.fromWithCustomFields(
                project.key(),
                row,
                labels,
                attachments.size(),
                type,
                assignees,
                parentRef,
                childCount,
                childDoneCount,
                linkVisibility.redactLinks(
                    blockedByMap.getOrDefault(row.id(), List.of()), row.projectId()),
                linkVisibility.redactLinks(
                    blocksMap.getOrDefault(row.id(), List.of()), row.projectId()),
                blockedMap.getOrDefault(row.id(), false),
                fieldsByIssue.getOrDefault(row.id(), List.of()))
            .withAgentWork(agentWorkService.viewsByIssueIds(ids).getOrDefault(row.id(), List.of()))
            .withComponents(componentsOf(row.id()))
            .withVersions(versions.fix(), versions.affects())
            // WP-2306 쓴 시간 = 작업 기록 합(조회 때 계산) — 남은 표시값도 이 값으로 계산된다.
            .withSpentMinutes(row, worklogRepository.sumMinutes(row.id()));
    // WP-2307 「하위 포함」 시간 합계 — 자신 + 조회자가 읽을 수 있는 하위 1단계.
    IssueTimeRollup timeRollup = timeRollupOf(callerId, row, summaryResponse.spentMinutes());
    // AI Instant Context: 항상 반환 — 블로커는 항상 계산, summary/nextAction/generatedAt 은 저장본 없으면 null.
    // 생성 버튼은 항상 렌더(aiContext non-null)해야 하므로 저장본/블로커 여부와 무관하게 인스턴스화.
    var blockers = blockerCalculator.compute(summaryResponse);
    var stored = aiSummaryRepository.find(row.id()).orElse(null);
    IssueAiContext aiContext =
        new IssueAiContext(
            stored != null ? stored.summary() : null,
            stored != null ? stored.nextAction() : null,
            stored != null ? stored.generatedAt() : null,
            blockers);
    // viewer capability — 프론트 단일 소스. write 가드와 정확히 일치시켜 플래그가 실제 허용 여부를 예측하게 한다.
    //   워크플로(상태/유형 등)=멤버/ADMIN(assertMember 경로), 내용=멤버/ADMIN or (OPEN && reporter 본인),
    //   삭제=OWNER or reporter 본인(비멤버 reporter 는 처리팀이 손대기 전까지만 — softDelete 규칙, WP-634).
    // 역할을 한 번만 읽어 쓸 수 있는 멤버·ADMIN 여부와 보기 전용 차단을 함께 낸다(ADMIN 은 viewerRole 이 "ADMIN" 으로 돌려줘 쓸 수 있는
    // 쪽).
    String viewerRole = accessGuard.viewerRole(project, callerId);
    boolean memberOrAdmin = ProjectAccessGuard.isWriterRole(viewerRole);
    boolean isReporter = row.reporterId() != null && row.reporterId().equals(callerId);
    boolean isOwner = accessGuard.isOwner(project, callerId);
    boolean canWorkflow = memberOrAdmin;
    boolean canContent = memberOrAdmin || ("OPEN".equals(project.type()) && isReporter);
    // 댓글 = 내용 쓰기 권한 또는 설정을 켠 OPEN(WP-1495) — 위에서 계산한 canContent 를 재사용해 중복 조회를 피한다.
    // 보기 전용 멤버 댓글 설정(WP-3067)이 켜졌으면 VIEWER 도 true — 서버 판정 canComment 와 같은 항이다(ADMIN 은 이미
    // memberOrAdmin).
    boolean canComment =
        canContent
            || project.allowsNonMemberComment()
            || (project.allowsViewerComment() && "VIEWER".equals(viewerRole));
    // 보기 전용 멤버는 접수함(OPEN) 밖에서 자기 이슈도 지울 수 없다(WP-3065).
    boolean blockedViewer = ProjectAccessGuard.isViewerBlockedAs(project, viewerRole);
    boolean canDelete =
        isOwner
            || (isReporter
                && !blockedViewer
                && (memberOrAdmin
                    || untouchedByTeam(
                        row,
                        !assignees.isEmpty(),
                        comments.stream()
                            .anyMatch(c -> !Objects.equals(row.reporterId(), c.authorId())))));
    // 보고자 요약(WP-272) — 상세 화면이 이름·AI 여부를 그릴 수 있게 한다. 사용자 행이 없으면 null(프론트는 「알 수 없음」).
    // 보고자가 없는 이슈는 시스템(워크플로우 일정)이 만든 것이다(WP-2185) — 가상 SYSTEM 요약과 일정 출처를 함께 싣는다.
    UserSummary reporter =
        row.reporterId() == null
            ? UserSummary.system()
            : userRepository
                .findById(row.reporterId())
                .map(u -> new UserSummary(u.id(), u.username(), u.name(), u.kind()))
                .orElse(null);
    IssueScheduleSource scheduleSource =
        scheduleRepository
            .findSourceByIssue(row.id())
            .map(s -> new IssueScheduleSource(s.workflowId(), s.workflowName()))
            .orElse(null);

    return new IssueDetailResponse(
        summaryResponse,
        row.body(),
        comments,
        history,
        attachments,
        aiContext,
        canContent,
        canWorkflow,
        canDelete,
        canComment,
        reporter,
        accessGuard.canChangeReporter(project, row.reporterId(), callerId),
        // 관계(WP-887) — 조회자가 읽을 수 있는 상대만. 외부 링크는 외부 주소라 프로젝트 권한과 무관하게 전부 싣는다.
        relationService.listFor(callerId, row, project),
        externalLinkService.listFor(row.id()),
        // 옛 상위 키(WP-2097) — 조회 경로는 유형 변경 요청이 아니므로 늘 null, setType 이 반환 직전에 덮어쓴다.
        null,
        scheduleSource,
        // 시간 기록(WP-2306) — 작업 기록 추가 가드(IssueWorklogService.add 의 assertMember)와 같은 멤버/ADMIN 판정.
        memberOrAdmin,
        timeRollup,
        // 끊긴 AI 작업 정리(WP-2690) — 정리 API 와 같은 규칙(담당자·보고자·OWNER·ADMIN, 작업자 본인은 행마다라 제외). 정리할 행(무소식·지난
        // 예정)이 있을 때만 판정한다 — 단추가 없는 대부분의 상세 조회에 역할 조회를 더하지 않으려는 것이다.
        summaryResponse.agentWork() != null
            && summaryResponse.agentWork().stream().anyMatch(AgentWorkView::cleanable)
            && agentWorkCancelService.viewerCanCancel(
                project,
                row,
                assignees.stream().map(UserSummary::id).toList(),
                callerId,
                () -> accessGuard.viewerRole(project, callerId)));
  }

  /**
   * 상세 「하위 포함」 시간 합계(WP-2307) — 이 이슈 자신 + 조회자가 읽을 수 있는 하위 1단계(완료·취소 포함)의 예상·쓴·남은 합. 읽기 규칙은 하위
   * 목록({@code IssueSearchService.children})과 같다 — 같은 프로젝트 하위는 늘, 다른 프로젝트 하위는 조회자가 그 프로젝트를 읽을 때만. 못
   * 읽는 하위의 값·수는 새지 않게 아예 빼고, 읽을 수 있는 하위가 없으면 null(합계가 자신 값과 같아 줄을 그릴 까닭이 없다).
   *
   * <p>예상·남은은 값 있는 이슈만 더하고 하나도 없으면 null, 남은은 이슈마다 표시값({@link IssueResponse#displayRemaining})을 더해
   * 화면에 보이는 각 이슈의 남은과 합이 맞게 한다. 다만 완료·취소 이슈(자신·하위)는 남은 일이 없어 남은을 0 으로 센다(예상·쓴은 그대로). 쿼리는 하위 행 한 번 +
   * 작업 기록 합 한 번(하위 것만 — 자신의 쓴 시간은 이미 읽었다).
   *
   * @param selfSpent 이 이슈 자신의 쓴 시간(이미 계산한 summary 의 값)
   */
  private IssueTimeRollup timeRollupOf(Long callerId, IssueRow self, int selfSpent) {
    var rows = issueRepository.findActiveChildTimes(self.id());
    if (rows.isEmpty()) {
      return null;
    }
    // 다른 프로젝트 하위가 있을 때만 조회자 읽기 판정을 만든다 — 하위가 모두 같은 프로젝트면 그 판정이 필요 없다.
    var visibility =
        rows.stream().anyMatch(c -> c.projectId() != self.projectId())
            ? parentRefReader.forViewer(callerId)
            : null;
    var children =
        rows.stream()
            .filter(c -> c.projectId() == self.projectId() || visibility.canRead(c.projectId()))
            .toList();
    if (children.isEmpty()) {
      return null;
    }
    var spentById =
        worklogRepository.sumMinutesByIssueIds(
            children.stream().map(IssueRepository.ChildTimeRow::id).toList());
    // 자신을 먼저 넣고 하위를 하나씩 더한다 — null 은 「값 없음」이라 값 있는 것만 더한다.
    Integer estimate = self.estimateMinutes();
    Integer remaining =
        IssueResponse.rollupRemaining(
            self.estimateMinutes(), self.remainingMinutes(), selfSpent, self.status());
    int spent = selfSpent;
    for (var c : children) {
      int childSpent = spentById.getOrDefault(c.id(), 0);
      spent += childSpent;
      estimate = addNullable(estimate, c.estimateMinutes());
      remaining =
          addNullable(
              remaining,
              IssueResponse.rollupRemaining(
                  c.estimateMinutes(), c.remainingMinutes(), childSpent, c.status()));
    }
    return new IssueTimeRollup(estimate, spent, remaining, children.size());
  }

  /** 둘 다 없으면 null, 하나만 있으면 그 값, 둘 다 있으면 합 — 「값 있는 것만 더하기」. */
  private static Integer addNullable(Integer a, Integer b) {
    if (a == null) return b;
    if (b == null) return a;
    return a + b;
  }

  /**
   * 조회 권한(assertReadable) 확인 후 issueId 해석. 컨트롤러의 AI 요약 엔드포인트가 프록시 경유 @Transactional 호출로 GUC 주입을
   * 보장받기 위해 사용한다. OPEN 은 테넌트 전원 조회 가능.
   *
   * <p>⚠️ self-invocation 금지: 이 메서드와 get() 을 같은 빈 내부에서 조합하면 @Transactional 프록시를 우회해 GUC 미주입 → RLS
   * fail-closed. 오케스트레이션은 반드시 컨트롤러에서 각각 독립 호출한다.
   */
  @Transactional(readOnly = true)
  public long resolveAccessibleIssueId(Long callerId, String projectKey, int number) {
    // read 진입점(AI 요약 조회 프록시) — OPEN 은 테넌트 전원 허용(assertReadable).
    var project = accessGuard.assertReadable(projectKey, callerId);
    return issueRepository
        .findByProjectAndNumber(project.id(), number)
        .orElseThrow(() -> new IssueNotFoundException(projectKey, number))
        .id();
  }

  /** 이슈 부분 수정. null 필드는 변경 없음, clearDueDate 플래그로 명시적 NULL 설정 지원. 담당자는 별도 PUT /assignees 흐름에서 관리. */
  public IssueDetailResponse update(
      Long callerId, String projectKey, int number, UpdateIssueRequest rawReq) {
    // WP-3338 이슈를 찾기 전에 볼 수 있는지부터 본다 — 뒤에 보면 볼 수 없는 프로젝트의 있는 번호와 없는 번호가 다른 404 가 돼 번호가 드러난다.
    var project = accessGuard.assertReadable(projectKey, callerId);
    // WP-870 상태 이름은 맨 앞에서 상태 id(범주 코드면 범주)로 바꾼다 — 아래의 잠금 순서·권한·정리성 판정이 모두
    // status/statusId 만 보므로, 바꾸지 않으면 이름으로 지정한 상태가 명시적 상태 변경으로 취급되지 않는다.
    // 상태 id 지정이면 그 상태 행을 한 번만 읽어(이름으로 찾았으면 그 행 그대로) 잠금 순서 판정과 아래 상태 해석에 함께 쓴다(WP-807).
    RequestedStatus named = resolveStatusName(project, rawReq);
    applyUpdate(callerId, project, projectKey, number, named.req(), named.status(), true);
    return get(callerId, projectKey, number);
  }

  /**
   * 수정 본체 — 잠금·권한·검증·쓰기·이벤트·이력·알림과 완료 에픽 연쇄 재오픈(WP-689)까지. {@link #update} 와 연쇄 재오픈이 함께 쓴다.
   *
   * @param enforcePermission false 는 연쇄 재오픈 전용(WP-1038) — 하위를 다시 연 쓰기의 결과로 완료 에픽을 진행 중으로 되돌리는 것이라,
   *     에픽이 다른 프로젝트에 있고 호출자가 그 프로젝트를 읽기만 할 수 있어도 막지 않는다(막으면 하위 재오픈이 403 으로 실패하거나 완료 에픽 아래 미완료 하위가
   *     남는다). 다른 경로에서 false 로 부르지 않는다
   */
  private void applyUpdate(
      Long callerId,
      ProjectRow project,
      String projectKey,
      int number,
      UpdateIssueRequest req,
      Optional<ProjectStatusRow> requestedStatus,
      boolean enforcePermission) {
    lockParentIfReopening(project, number, req, requestedStatus);
    // #611 읽은 값에 요청 필드를 병합해 전 컬럼을 다시 쓰므로 행을 잠가 동시 수정이 서로를 되돌리지 않게 한다.
    var before =
        issueRepository
            .findByProjectAndNumberForUpdate(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));

    // 권한: 멤버/ADMIN 은 전 필드(내용+워크플로), OPEN reporter 는 내용(제목/본문)만.
    //   - 비멤버는 먼저 assertContentWritable 로 내용 편집 자격(=OPEN reporter 본인)을 강제한다(아니면 403).
    //   - 워크플로 필드(상태·우선순위·시작일·마감일·마일스톤·예상/남은 시간)는 절대 비멤버에게 열리지 않는다 — touchesWorkflow 면 403.
    //     조건에 항목을 더하면 거절 문구도 함께 고친다(WP-3300).
    //   - updateStatus() 는 update() 를 호출하므로 비멤버 reporter 의 상태 변경도 여기서 자동 차단된다.
    boolean fullEdit = !enforcePermission || accessGuard.isMemberOrAdmin(project, callerId);
    if (!fullEdit) {
      accessGuard.assertContentWritable(project, before.reporterId(), callerId);
      boolean touchesWorkflow =
          req.status() != null
              || req.statusId() != null
              || req.statusName() != null // 못 찾은 상태 이름(resolveStatusName)
              || req.priority() != null
              || req.dueDate() != null
              || Boolean.TRUE.equals(req.clearDueDate())
              || req.startDate() != null
              || Boolean.TRUE.equals(req.clearStartDate())
              || req.milestoneId() != null
              || Boolean.TRUE.equals(req.clearMilestone())
              // WP-2306 예상·남은 시간도 처리팀이 정하는 칸이다.
              || req.touchesTime();
      if (touchesWorkflow) {
        throw new ProjectAccessDeniedException("상태·우선순위·일정·마일스톤·예상/남은 시간은 처리팀(멤버)만 변경할 수 있습니다");
      }
    }
    // WP-3338 못 찾은 상태 이름은 권한을 본 뒤에 알린다 — 상태를 못 바꾸는 사람에게 쓸 수 있는 이름을 안내하지 않게.
    if (req.statusName() != null) {
      throw unknownStatusName(project, req.statusName());
    }

    // #611 클라이언트가 읽은 뒤 다른 편집이 먼저 반영됐으면 덮어쓰지 않고 409 로 알린다.
    if (req.version() != null && req.version() != before.version()) {
      throw new IssueConflictException(project.key() + "-" + number);
    }

    // WP-1780 fileIds 만 담은 요청은 이슈 행(version·updated_at)·이력을 건드리지 않고 첨부만 붙인다 — 예전 claim 엔드포인트처럼
    // 편집기를 연 사람이 이 쓰기 때문에 #611 409 를 받지 않게 한다. 권한·충돌 검사는 위에서 이미 지났다.
    if (req.isAttachOnly()) {
      issueAttachmentService.attachStaged(
          project,
          before.id(),
          callerId,
          mergeFileIds(req.fileIds(), IssueBodyImageService.ResolvedBody.empty()));
      // 첨부는 작업 쓰기다(isOrganizingOnly 가 fileIds 를 보고 거른다) — AI 작업 터치 이벤트를 낸다.
      changeNotifier.updated(project, number, before.id(), callerId);
      return;
    }

    String newTitle = req.title() != null ? normalizeTitle(req.title()) : before.title();
    // WP-1634 본문의 스테이징 파일 자리표시를 실제 주소로 바꾼다 — 권한·충돌 검사를 지난 뒤, 저장 전에(못 쓰는 번호면 예외로 아무것도 바뀌지 않는다).
    IssueBodyImageService.ResolvedBody resolvedBody =
        req.body() != null
            ? bodyImageService.resolveStagedPlaceholders(project, callerId, req.body())
            : null;
    String newBody = resolvedBody != null ? resolvedBody.body() : before.body();
    // WP-3332 본문 없는 이슈(null)에 빈 본문을 보낸 것도 바뀐 것이 아니다 — 저장값 그대로 두어 아래 비교들이 변경으로 보지 않게 한다.
    if (before.body() == null && newBody != null && newBody.isEmpty()) {
      newBody = null;
    }
    // WP-2113: version 없는 글 필드(제목·본문) 변경은 값이 실제로 바뀔 때만 막는다 — 에코(같은 값 재전송)는
    // 아무것도 지우지 못하므로 통과시키고, 남이 저장한 글을 알림 없이 덮는 경우만 409 로 막는다.
    // 단일 값 필드(상태·우선순위 등)의 version 없는 변경은 위 #611 주석대로 그대로 둔다.
    boolean titleChanged = req.title() != null && !newTitle.equals(before.title());
    boolean bodyChanged = req.body() != null && !Objects.equals(newBody, before.body());
    if (req.version() == null && (titleChanged || bodyChanged)) {
      throw new IssueTextWriteRequiresVersionException(project.key() + "-" + number);
    }
    // WP-807 상태 — statusId 우선, 범주만 오면 이미 그 범주면 유지·아니면 범주 기본 상태. 이하 종료 시각·에픽 차단·AI 작업 종료는 범주로 판정한다.
    ResolvedStatus resolved =
        resolveStatus(project, req.statusId(), requestedStatus, req.status(), before);
    String newStatus = resolved.category();
    String newPriority = req.priority() != null ? req.priority() : before.priority();
    LocalDate newDue =
        Boolean.TRUE.equals(req.clearDueDate())
            ? null
            : (req.dueDate() != null ? req.dueDate() : before.dueDate());
    // 시작일 — dueDate 와 동일한 부분수정 규약(null=미변경, clear 플래그=삭제).
    LocalDate newStart =
        Boolean.TRUE.equals(req.clearStartDate())
            ? null
            : (req.startDate() != null ? req.startDate() : before.startDate());
    if (newStart != null && newDue != null && newStart.isAfter(newDue)) {
      throw new InvalidIssueDateRangeException(newStart, newDue);
    }
    // 마일스톤 — 같은 프로젝트 소속 검증 후 연결(loadInProject 가 격리 보장).
    Long newMilestoneId =
        Boolean.TRUE.equals(req.clearMilestone())
            ? null
            : (req.milestoneId() != null
                ? milestoneService.loadInProject(req.milestoneId(), project.id()).id()
                : before.milestoneId());

    // WP-2306 예상·남은 시간 — clear 플래그가 이긴다(마감일과 같은 규약).
    Integer newEstimate =
        Boolean.TRUE.equals(req.clearEstimate())
            ? null
            : (req.estimateMinutes() != null ? req.estimateMinutes() : before.estimateMinutes());
    Integer newRemaining = resolveRemaining(req, before, newEstimate);

    // closed_at 전이: 종료 상태로 진입 시 now(), 재오픈 시 NULL, 그 외 유지
    boolean wasClosed = IssueStatuses.CLOSED.contains(before.status());
    boolean nowClosed = IssueStatuses.CLOSED.contains(newStatus);
    Instant newClosedAt;
    if (nowClosed && !wasClosed) {
      newClosedAt = Instant.now();
    } else if (!nowClosed && wasClosed) {
      newClosedAt = null;
    } else {
      newClosedAt = before.closedAt();
    }

    // EPIC → DONE 전이 시 미완료 자식 이슈가 있으면 하드 차단(#710). silent-cascade 로 EPIC 만 완료 처리되고
    // 자식이 미완료로 남는 불일치 상태를 막는다(#678 커스텀 역할 삭제와 동일한 hard-block 정책, 경고 후 강제진행 옵션은 두지 않음).
    // 자식 유형과 무관하게(SUBTASK 뿐 아니라 TASK 등 전체) 하나라도 미완료면 차단 — 보드 카드의 SUBTASK 전용 집계와는 별개 기준.
    // WP-2510 이니셔티브도 같다 — 미완료 에픽(다른 프로젝트 포함)이 남으면 완료를 막고, 문구만 「미완료 에픽」으로 적는다.
    if (IssueStatuses.DONE.equals(newStatus) && !IssueStatuses.DONE.equals(before.status())) {
      var beforeLevel =
          ChildLevel.of(typeRepository.findById(before.typeId()).orElseThrow().name());
      if (beforeLevel.isContainer()) {
        var incompleteChildren = issueRepository.findIncompleteChildKeys(before.id());
        if (!incompleteChildren.isEmpty()) {
          String noun = beforeLevel == ChildLevel.INITIATIVE ? "에픽이" : "하위 이슈가";
          throw new EpicHasIncompleteChildrenException(
              incompleteChildrenMessage(callerId, project, incompleteChildren, noun));
        }
      }
    }

    // WP-3332 병합 결과가 저장값과 모두 같으면 이슈 행을 다시 쓰지 않는다 — version 이 오르면 앞서 읽은 다른 편집자가 이유 없이 409 를
    // 받고, updated_at 이 올라 「최근 수정 순」도 흔들린다. updateAll 에 칸을 더하면 이 비교에도 더해야 한다(빠지면 그 칸만 바꾼 저장이 버려진다).
    boolean rowChanged =
        !(Objects.equals(newTitle, before.title())
            && Objects.equals(newBody, before.body())
            && Objects.equals(newStatus, before.status())
            && Objects.equals(resolved.id(), before.statusId())
            && Objects.equals(newPriority, before.priority())
            && Objects.equals(newDue, before.dueDate())
            && Objects.equals(newStart, before.startDate())
            && Objects.equals(newMilestoneId, before.milestoneId())
            && Objects.equals(newClosedAt, before.closedAt())
            && Objects.equals(newEstimate, before.estimateMinutes())
            && Objects.equals(newRemaining, before.remainingMinutes()));
    if (rowChanged) {
      issueRepository.updateAll(
          before.id(),
          newTitle,
          newBody,
          newStatus,
          resolved.id(),
          newPriority,
          newDue,
          newStart,
          newMilestoneId,
          newClosedAt,
          newEstimate,
          newRemaining);
    }
    // 종료 상태(DONE/CANCELED)로 진입하면 그 이슈의 진행 중 AI 작업을 전부 끝낸다(WP-377 §4.3).
    // DONE 은 COMPLETED(착수 전 SUBMITTED 만 CANCELED), CANCELED 는 CANCELED 로 닫고, 재오픈은 되살리지 않는다.
    // 알림은 아래 changeNotifier.updated 가 이미 보내므로 여기서는 기록만 닫는다.
    if (nowClosed && !wasClosed) {
      if (IssueStatuses.DONE.equals(newStatus)) {
        agentWorkService.endAllOnIssueDone(List.of(before.id()));
      } else {
        agentWorkService.cancelAllForIssues(List.of(before.id()));
      }
      // 닫힌 이슈의 활성 워크플로우 실행은 취소로 끝낸다(WP-1986 §5-4) — 다시 열어도 되살리지 않는다.
      workflowBridge.onIssuesClosed(List.of(before.id()));
    }
    // WP-199 본문이 바뀐 요청만 이미지 연결 상태를 맞춘다 — 상태·담당자만 바꾸는 PATCH 에서 불필요한 잠금을 잡지 않는다.
    // 새 본문·이전 본문 모두 이미지 참조가 없으면 syncIssueImages 가 추가 쿼리 없이 돌아간다.
    if (req.body() != null) {
      bodyImageService.syncIssueImages(project, before.id(), callerId, before.body(), newBody);
    }
    // WP-1634 본문 자리표시의 이미지가 아닌 파일 + WP-1780 요청 fileIds 는 이슈 첨부로 — 만들기와 같이 mergeFileIds 로 합쳐
    // 한 번만 붙인다(자리표시로 이미 처리된 번호는 뺀다). 내용 편집 권한(위 가드)을 지났으므로 첨부 클레임 API 와 같은 자격이다.
    List<Long> stagedFileIds =
        mergeFileIds(
            req.fileIds(),
            resolvedBody != null ? resolvedBody : IssueBodyImageService.ResolvedBody.empty());
    if (!stagedFileIds.isEmpty()) {
      issueAttachmentService.attachStaged(project, before.id(), callerId, stagedFileIds);
    }
    var after = issueRepository.findById(before.id()).orElseThrow();

    // 상태·우선순위 전이가 있을 때 각각 이벤트 발행 (AFTER_COMMIT 에서 ai-agent/알림 발사 후보).
    // 우선순위는 상태와 대칭적으로 모든 변경에 발행(임계치 조건 없음, #613).
    // 상태는 프로젝트 상태 id 로 비교한다 — 같은 범주 안 이동(진행 중 → 검토 중)도 알림·이력에 남는다(WP-807).
    boolean statusChanged = !Objects.equals(before.statusId(), after.statusId());
    if (statusChanged || !before.priority().equals(after.priority())) {
      var actor =
          userRepository
              .findById(callerId)
              .map(u -> new UserSummary(u.id(), u.username(), u.name(), u.kind()))
              .orElse(null);
      var currentAssignees = assigneeRepository.findByIssue(after.id());
      String issueKey = project.key() + "-" + after.number();

      if (statusChanged) {
        publisher.publishEvent(
            new IssueStatusChangedEvent(
                after.id(),
                project.key(),
                issueKey,
                after.title(),
                actor,
                currentAssignees,
                before.status(),
                after.status(),
                before.statusName(),
                after.statusName(),
                Instant.now()));
      }

      if (!before.priority().equals(after.priority())) {
        publisher.publishEvent(
            new IssuePriorityChangedEvent(
                after.id(),
                project.key(),
                issueKey,
                after.title(),
                actor,
                currentAssignees,
                before.priority(),
                after.priority(),
                Instant.now()));
      }
    }

    historyRecorder.recordChanges(callerId, before, after);
    // 실시간 무효화 — 제목·본문·날짜 등 모든 필드 변경을 알린다(목록/상세가 보여주므로). MCP 쓰기는 이미 있는 AI 작업만 터치하고 이슈 상태는
    // 바꾸지 않는다(WP-1365). 제목·본문·상태 없이 우선순위·날짜·마일스톤만 바꾼 요청은 정리성 쓰기라 AI 작업을 터치하지 않는다(WP-425).
    if (isOrganizingOnly(req)) {
      changeNotifier.updatedWithoutTouch(project, number, before.id(), callerId);
    } else {
      changeNotifier.updated(project, number, before.id(), callerId);
    }
    // WP-689 완료(DONE) 에픽의 하위가 다시 열리면 에픽도 진행 중으로 되돌린다 — 완료 에픽 아래 미완료 하위가 남지 않게.
    // 같은 수정 본체로 바꿔 상태 이력·이벤트·실시간 무효화를 그대로 남긴다.
    // WP-2510 부모가 완료 이니셔티브여도 같다 — 에픽을 다시 열면 이 재귀가 한 번 더 돌아 이니셔티브까지 되돌린다(이니셔티브는 부모가 없어 멈춘다).
    // WP-1038 부모는 다른 프로젝트일 수 있다 — 그 프로젝트의 진행 중 상태로, 권한 검사 없이(하위 재오픈의 연쇄) 되돌린다.
    if (wasClosed && !nowClosed && before.parentIssueId() != null) {
      var parent = issueRepository.findById(before.parentIssueId()).orElseThrow();
      // 범주 「진행 중」으로 보내면 resolveStatus 가 그 범주 기본 상태로 옮긴다(사용자 정의 완료 상태 「배포됨」 에픽도 같다, WP-807).
      if (IssueStatuses.DONE.equals(parent.status())
          && ChildLevel.of(typeRepository.findById(parent.typeId()).orElseThrow().name())
              .isContainer()) {
        ProjectRow epicProject =
            parent.projectId().equals(project.id())
                ? project
                : projectRepository.findById(parent.projectId()).orElseThrow();
        applyUpdate(
            callerId,
            epicProject,
            epicProject.key(),
            parent.number(),
            UpdateIssueRequest.statusOnly(IssueStatuses.IN_PROGRESS, null, null),
            Optional.empty(),
            false);
      }
    }
  }

  /**
   * 수정 뒤 저장할 남은 시간(WP-2306). 우선순위: clearRemaining → 요청의 remainingMinutes → 예상이 실제로 바뀌었으면 지움(새 예상 기준
   * 계산값으로 — 예상을 다시 잡으면 남은 시간도 다시 잡는 흔한 경우) → 그대로. 같은 예상 값 재전송은 바뀐 것이 아니라 저장된 남은 값을 지킨다.
   */
  private static Integer resolveRemaining(
      UpdateIssueRequest req, IssueRow before, Integer newEstimate) {
    if (Boolean.TRUE.equals(req.clearRemaining())) {
      return null;
    }
    if (req.remainingMinutes() != null) {
      return req.remainingMinutes();
    }
    if (!Objects.equals(newEstimate, before.estimateMinutes())) {
      return null;
    }
    return before.remainingMinutes();
  }

  /**
   * 에픽 완료 차단 메시지(#710) — 미완료 하위를 각자의 프로젝트 키로 적는다(WP-1038). 호출자가 읽을 수 없는 프로젝트의 하위는 키를 적지 않고 「외
   * N건」으로만 센다(비공개 프로젝트 이슈 키가 새지 않게). 건수는 모든 하위를 센다.
   *
   * @param noun 머리말의 대상 — 에픽은 「하위 이슈가」, 이니셔티브는 「에픽이」(WP-2510). 나머지 모양은 같다
   */
  private String incompleteChildrenMessage(
      Long callerId, ProjectRow epicProject, List<IssueRepository.ChildKey> children, String noun) {
    var visibility = parentRefReader.forViewer(callerId);
    List<String> keys =
        children.stream()
            .filter(c -> c.projectId() == epicProject.id() || visibility.canRead(c.projectId()))
            .map(IssueRepository.ChildKey::issueKey)
            .toList();
    int hidden = children.size() - keys.size();
    String listed = String.join(", ", keys);
    if (hidden > 0) {
      listed =
          keys.isEmpty() ? "보이지 않는 이슈 %d건".formatted(hidden) : listed + " 외 %d건".formatted(hidden);
    }
    return "미완료 %s %d건 있어 완료로 변경할 수 없습니다: %s".formatted(noun, children.size(), listed);
  }

  /**
   * 끝난 하위를 다시 여는 요청이면 그 부모를 하위보다 먼저 쓰기 잠금한다(WP-771). 다시 연 하위는 완료 에픽도 다시 열어야 하는데(WP-689), 에픽 완료가 동시에
   * 오면 완료 쪽은 하위가 아직 끝난 것으로, 다시 여는 쪽은 에픽이 아직 열린 것으로 보고 둘 다 통과해 완료 에픽 아래 미완료 하위가 남았다. 부모를 먼저 잠그면 늦은
   * 쪽이 앞선 결과를 본다. 순서를 에픽 완료·삭제와 같은 「부모→하위」로 맞춰 서로 기다리지 않게 한다 — 그래서 하위 행을 잠그기 전에, 잠그지 않은 읽기로 대상을
   * 고른다(그 사이 상태·부모가 바뀌면 아래 다시 열기 판정이 잠근 행으로 다시 본다).
   */
  private void lockParentIfReopening(
      ProjectRow project,
      int number,
      UpdateIssueRequest req,
      Optional<ProjectStatusRow> requestedStatus) {
    // 상태 id 로 다시 여는 요청(WP-807)도 같은 잠금 순서를 지키도록 그 상태의 범주로 판정한다(없는 id 는 뒤의 resolveStatus 가 400).
    String target =
        req.statusId() != null
            ? requestedStatus.map(ProjectStatusRow::category).orElse(null)
            : req.status();
    if (target == null || IssueStatuses.isClosed(target)) return;
    var reopening =
        issueRepository
            .findByProjectAndNumber(project.id(), number)
            .filter(
                row -> row.parentIssueId() != null && IssueStatuses.CLOSED.contains(row.status()));
    if (reopening.isEmpty()) return;
    Long parentId = reopening.get().parentIssueId();
    // WP-2510 연쇄가 두 단계(하위 → 에픽 → 이니셔티브)로 오를 수 있으니, 부모가 에픽이고 그 위에 이니셔티브가 있으면 이니셔티브를 먼저 잠근다 —
    // 잠금 순서를 「이니셔티브 → 에픽 → 하위」로 위에서 아래로 맞춰 이니셔티브 완료·동시 재열기와 서로 기다리지 않게 한다.
    issueRepository
        .findById(parentId)
        .filter(p -> p.parentIssueId() != null)
        .filter(
            p ->
                ChildLevel.of(typeRepository.findById(p.typeId()).orElseThrow().name())
                    == ChildLevel.EPIC)
        .ifPresent(p -> issueRepository.lockActiveByIdForUpdate(p.parentIssueId()));
    issueRepository.lockActiveByIdForUpdate(parentId);
  }

  /**
   * 요청의 상태 이름(WP-870)을 상태 id 또는 범주로 바꾼 요청과 그 statusId 의 상태 행을 돌려준다(이름으로 찾았으면 그 행을 그대로 실어 다시 읽지
   * 않는다). statusId 가 있으면 이름은 무시하고(우선순위 statusId → statusName → status), 이름이 없으면 요청을 그대로 둔다. 이름이 범주
   * 코드(대소문자·앞뒤 공백 무시)면 범주로 본다 — 1차의 「범주가 이름보다 먼저」 규칙이고 상태 이름은 범주 코드와 같을 수 없다. 아니면 프로젝트 상태 중 {@link
   * IssueStatuses#statusNameKey} 가 같은 것을 고른다. 못 찾으면 던지지 않고 이름을 남긴 요청을 돌려준다 — {@link #applyUpdate} 가
   * 권한을 본 뒤 {@link #unknownStatusName} 을 던진다(WP-3338).
   */
  private RequestedStatus resolveStatusName(ProjectRow project, UpdateIssueRequest req) {
    if (req.statusName() == null) return withLookedUpStatus(req);
    if (req.statusId() != null) {
      return withLookedUpStatus(req.withResolvedStatus(req.status(), req.statusId()));
    }
    String category = req.statusName().strip().toUpperCase(Locale.ROOT);
    if (IssueStatuses.isCategory(category)) {
      return withLookedUpStatus(req.withResolvedStatus(category, null));
    }
    String key = IssueStatuses.statusNameKey(req.statusName());
    return projectStatusRepository.findByProject(project.id()).stream()
        .filter(s -> IssueStatuses.statusNameKey(s.name()).equals(key))
        .findFirst()
        .map(s -> new RequestedStatus(req.withResolvedStatus(req.status(), s.id()), Optional.of(s)))
        .orElseGet(() -> withLookedUpStatus(req));
  }

  /** 못 찾은 상태 이름의 400 — 검색 필터와 같은 문구로 사용 가능 이름을 담는다. */
  private InvalidStatusForProjectException unknownStatusName(ProjectRow project, String name) {
    var available =
        projectStatusRepository.findByProject(project.id()).stream()
            .map(ProjectStatusRow::name)
            .toList();
    return new InvalidStatusForProjectException(
        IssueFilterResolver.notFoundMessage("상태", name.strip(), available));
  }

  /**
   * DnD 등에서 상태만 변경. update(...) 의 단축 경로 — 히스토리 기록도 동일하게 수행. statusId(프로젝트 상태, WP-807)가 있으면 그것이 이기고
   * 범주는 그 상태의 범주를 따른다. 범주만 오면 이미 그 범주일 때 지금 상태를 유지하고 아니면 범주 기본 상태로 간다 — 시스템 전이(AI 작업 시작·에픽 재오픈)가 이
   * 경로라 사용자가 고른 같은 범주 상태를 되돌리지 않는다.
   */
  public IssueDetailResponse updateStatus(
      Long callerId, String projectKey, int number, String category, Long statusId) {
    return updateStatus(callerId, projectKey, number, category, statusId, null);
  }

  /** PATCH /status — 상태 이름(WP-870)까지 받는다. 이름 해석은 {@link #update} 맨 앞에서 한다. */
  public IssueDetailResponse updateStatus(
      Long callerId,
      String projectKey,
      int number,
      String category,
      Long statusId,
      String statusName) {
    return update(
        callerId,
        projectKey,
        number,
        UpdateIssueRequest.statusOnly(category, statusId, statusName));
  }

  /** 범주만으로 상태를 바꾸는 단축 — 시스템 전이·테스트 호출부용({@link #updateStatus(Long, String, int, String, Long)}). */
  public IssueDetailResponse updateStatus(
      Long callerId, String projectKey, int number, String category) {
    return updateStatus(callerId, projectKey, number, category, null);
  }

  /**
   * 이슈 유형 변경 — 멤버 권한. 같은 프로젝트의 유형만 허용. 기존과 동일한 유형이면 history 미기록 fast-return. 변경 시 TYPE_CHANGED
   * history 한 건 기록.
   */
  public IssueDetailResponse setType(Long callerId, String projectKey, int number, Long newTypeId) {
    return setType(callerId, projectKey, number, newTypeId, null);
  }

  /**
   * 유형 변경과 부모 지정을 한 번에(WP-745). parentNumber 를 주면 새 유형 규칙으로 그 부모를 검증해 유형과 부모를 한 트랜잭션에서 바꾼다 — 일반 이슈는
   * 에픽만 부모로 둘 수 있어 「부모부터 지정하고 유형을 바꾸는」 순서가 불가능했고, 유형만 먼저 바꾸면 부모 없는 하위 태스크가 생겼다. parentNumber 없이
   * SUBTASK 로 바꾸려면 이미 하위 태스크의 부모가 될 수 있는 부모가 있어야 한다.
   */
  public IssueDetailResponse setType(
      Long callerId, String projectKey, int number, Long newTypeId, Integer parentNumber) {
    return setType(callerId, projectKey, number, newTypeId, parentNumber, null);
  }

  /**
   * {@link #setType(Long, String, int, Long, Integer)} 에 부모 키(WP-1038)를 더한 것 — parentKey 로 다른 프로젝트
   * 에픽을 부모로 함께 지정할 수 있다(일반 이슈만). parentNumber·parentKey 가 모두 null 이면 부모를 함께 지정하지 않는다.
   */
  public IssueDetailResponse setType(
      Long callerId,
      String projectKey,
      int number,
      Long newTypeId,
      Integer parentNumber,
      String parentKey) {
    // 기존 호출부는 옵션 없이 쓴다 — 옛 상위 관련 관계 유지(WP-2097)는 명시적으로 켠 요청에서만.
    return setType(callerId, projectKey, number, newTypeId, parentNumber, parentKey, false);
  }

  /**
   * {@link #setType(Long, String, int, Long, Integer, String)} 에 옛 상위 관련 관계 유지 옵션(WP-2097)을 더한 것 —
   * relateToReleasedParent 를 켜고 상위가 실제로 바뀌면(해제 또는 에픽 이동) 옛 상위와 시스템 「관련(RELATES)」 관계를 유형·부모 변경과 같은
   * 트랜잭션에서 만든다. 관계를 만들 수 없으면 유형도 바뀌지 않는다(완료 기준 5).
   */
  public IssueDetailResponse setType(
      Long callerId,
      String projectKey,
      int number,
      Long newTypeId,
      Integer parentNumber,
      String parentKey,
      boolean relateToReleasedParent) {
    return setType(
        callerId,
        projectKey,
        number,
        newTypeId,
        parentNumber,
        parentKey,
        relateToReleasedParent,
        null);
  }

  /**
   * {@link #setType(Long, String, int, Long, Integer, String, boolean)} 에 하위 태스크 일괄 변환 옵션(WP-2098)을
   * 더한 것 — 하위 태스크가 달린 이슈를 에픽으로 바꿀 때 convertSubtasksToTypeId(이 프로젝트의 EPIC·SUBTASK 가 아닌 유형)를 주면 그 하위
   * 태스크들을 그 유형으로 먼저 바꾼 뒤 에픽이 된다. 같은 트랜잭션이라 하나라도 못 바꾸면 전부 되돌아간다. 옵션 없이 하위 태스크가 있으면 {@link
   * SubtaskConversionRequiredException}.
   */
  public IssueDetailResponse setType(
      Long callerId,
      String projectKey,
      int number,
      Long newTypeId,
      Integer parentNumber,
      String parentKey,
      boolean relateToReleasedParent,
      Long convertSubtasksToTypeId) {
    var project = accessGuard.assertMember(projectKey, callerId);
    ParentTarget parentTarget = ParentTarget.of(parentNumber, parentKey, project.key());
    // 행을 잠근 채 읽는다(setParent 와 같은 이유).
    var issue =
        issueRepository
            .findByProjectAndNumberForUpdate(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    var newType =
        typeRepository.findById(newTypeId).orElseThrow(InvalidTypeForProjectException::new);
    if (!newType.projectId().equals(project.id())) {
      throw new InvalidTypeForProjectException();
    }
    // 개인 프로젝트는 TASK 단일 유형만 허용(#226) — 비TASK 유형으로의 변경을 400 으로 거부한다.
    if ("PERSONAL".equals(project.type()) && !"TASK".equals(newType.name())) {
      throw new com.workplace.issue.exception.PersonalProjectTypeFixedException();
    }
    if (newType.id().equals(issue.typeId())) {
      return parentTarget == null
          ? get(callerId, projectKey, number)
          : setParent(callerId, projectKey, number, parentNumber, parentKey);
    }
    var oldType = typeRepository.findById(issue.typeId()).orElseThrow();
    boolean newIsSubtask = "SUBTASK".equals(newType.name());
    ChildLevel oldLevel = ChildLevel.of(oldType.name());
    ChildLevel newLevel = ChildLevel.of(newType.name());

    // WP-2510 ① 담긴 에픽이 있는 이니셔티브는 유형을 바꾸지 않는다 — 에픽은 이니셔티브 아래에만 둘 수 있어, 바꾸면 담긴 에픽이 모두 규칙을 어기게 된다.
    // ② 하위가 있는 이슈는 이니셔티브가 될 수 없다 — 이니셔티브 아래에는 에픽만 두므로 지금 하위(일반·하위 태스크)가 모두 규칙을 어긴다.
    // 둘 다 사용자가 하위를 먼저 정리하도록 아래의 자식별 판정보다 앞에서 한 문구로 거절한다.
    // 활성 자식 id 는 한 번만 읽어 ⑤ 자식 검증에도 쓴다(하위 태스크 변환은 자식의 유형만 바꾸고 소속은 그대로다).
    var childIds = issueRepository.findActiveChildIds(issue.id());
    if (oldLevel == ChildLevel.INITIATIVE || newLevel == ChildLevel.INITIATIVE) {
      boolean hasChildren = !childIds.isEmpty();
      if (hasChildren && oldLevel == ChildLevel.INITIATIVE) {
        throw new InvalidParentException("담긴 에픽이 있는 이니셔티브는 유형을 바꿀 수 없습니다. 에픽을 먼저 빼 주세요");
      }
      if (hasChildren) {
        throw new InvalidParentException("하위 이슈가 있는 이슈는 이니셔티브로 바꿀 수 없습니다. 하위를 먼저 옮기거나 떼 주세요");
      }
    }

    // 함께 온 부모는 새 유형의 단계 규칙으로 검증한다(에픽은 이니셔티브만, 이니셔티브는 상위 없음 — WP-2510). 그러면 기존 부모의 해제·유지 판정은
    // 필요 없다.
    ResolvedParent newParent = null;
    if (parentTarget != null) {
      newParent =
          resolveParent(callerId, project, issue, newLevel, parentTarget, issue.status(), true);
    } else if (newIsSubtask && issue.parentIssueId() == null) {
      // 부모 없는 하위 태스크를 만들지 않는다 — 생성과 같은 규칙(WP-745).
      throw new SubtaskParentRequiredException();
    }

    // ③ 단계가 바뀌면(하위 태스크로 가는 경우 제외) 지금 상위를 떼고 PARENT_CHANGED 를 기록한다(WP-2510) — 예: 태스크(부모=에픽)
    // → 에픽, 에픽(부모=이니셔티브) → 태스크. 새 단계에서 지금 상위는 맞는 상위가 아니므로 떼야 불변식이 깨지지 않는다. 새 부모를 함께 지정했으면
    // 그 부모가 대신하므로 떼는 판정은 하지 않는다.
    boolean releasesParent =
        newParent == null && issue.parentIssueId() != null && releasesParent(oldLevel, newLevel);

    // ④ 떼지 않고 유지되는 상위가 새 유형의 상위로도 맞는지 부모 규칙 한 곳(checkParentRules)으로 본다 — 생성·setParent 와 같은 판정.
    // 상태는 바뀌지 않으므로 완료 부모 규칙(⑤)은 건너뛴다.
    if (newParent == null && !releasesParent && issue.parentIssueId() != null) {
      var retainedParent = issueRepository.findById(issue.parentIssueId()).orElseThrow();
      var retainedParentType = typeRepository.findById(retainedParent.typeId()).orElseThrow();
      var retainedParentProject =
          retainedParent.projectId().equals(project.id())
              ? project
              : projectRepository
                  .findById(retainedParent.projectId())
                  .orElseThrow(() -> new InvalidParentException("부모로 지정한 이슈를 찾을 수 없습니다"));
      var violation =
          checkParentRules(
              project,
              newLevel,
              issue.status(),
              retainedParent,
              retainedParentType,
              retainedParentProject,
              false);
      if (violation != null) throw violation.toException();
    }

    // WP-2098 에픽으로 바꾸는데 하위 태스크 자식이 있으면, 옵션이 없을 땐 막고 있을 땐 먼저 일반 유형으로 바꾼다.
    // 아래 자식 검증이 변환 뒤 자식을 다시 읽으므로, 변환에서 놓친 하위 태스크가 있어도 그대로 걸러진다.
    if (newLevel == ChildLevel.EPIC) {
      convertSubtaskChildren(callerId, project, issue, convertSubtasksToTypeId);
    }

    // ⑤ 이 이슈의 활성 자식이 새 유형 아래에서도 맞는지 자식마다 부모 규칙(checkParentRules)으로 본다 — 이 이슈를 새 유형의 부모로 보고 판정한다.
    // 예: 에픽 → 태스크면 일반 자식이 NOT_EPIC, 태스크 → 에픽이면 남은 하위 태스크가 SUBTASK_PARENT_EPIC. 완료 부모 규칙은 건너뛴다.
    // 관리 작업이라 N+1 허용(자식 목록은 대개 소수). 다른 프로젝트 자식(WP-1038)의 프로젝트는 한 번씩만 읽는다.
    var childProjects = new HashMap<Long, ProjectRow>();
    childProjects.put(project.id(), project);
    for (Long childId : childIds) {
      var child = issueRepository.findById(childId).orElseThrow();
      var childType = typeRepository.findById(child.typeId()).orElseThrow();
      var childProject =
          childProjects.computeIfAbsent(
              child.projectId(), pid -> projectRepository.findById(pid).orElseThrow());
      var violation =
          checkParentRules(
              childProject,
              ChildLevel.of(childType.name()),
              child.status(),
              issue,
              newType,
              project,
              false);
      if (violation != null) throw violation.toException();
    }

    // WP-1038 부모가 바뀌면 다른 프로젝트 에픽(옛·새)의 프로젝트도 갱신한다 — 에픽 하위 수·진행률이 바뀐다.
    // 옛 부모 행은 부모가 실제로 바뀔 때만 읽는다(유형만 바꾸는 흔한 경로에서 조회를 아낀다).
    boolean parentChanges =
        releasesParent
            || (newParent != null && !newParent.row().id().equals(issue.parentIssueId()));
    IssueRow oldParentRow =
        !parentChanges || issue.parentIssueId() == null
            ? null
            : issueRepository.findById(issue.parentIssueId()).orElse(null);
    // WP-2097 — 옛 상위와의 관련 관계: 부모·유형을 바꾸기 전에 만든다. 같은 트랜잭션이라 관계를 만들다 예외가
    // 나면(예: RELATES 유형이 없음) 유형·부모 변경도 함께 롤백된다.
    // 이 조건이 거짓이어도 유형·부모 변경은 그대로 진행한다 — 관계를 건너뛰는 갈래와 까닭은 이렇다(리뷰 후속 요청).
    //   ① relateToReleasedParent 를 안 켠 요청 — 기존 호출부(웹 일반 변경·SUBTASK 부모 지정 등)가 옵션을 안 줘
    //      서버 기본값 false 로 들어온다.
    //   ② 이번 변경으로 상위가 그대로 — releasesParent(하위 태스크→비태스크, →에픽)도 아니고 부모를 새로 지정하지도
    //      않았거나(부모 유지) 옛 부모와 같은 부모를 다시 지정한 경우라 풀어지는 상위가 없어 남길 관계가 없다.
    //   ③ 이 이슈에 옛 상위가 없다(부모 없는 이슈).
    // 관계를 만들기 직전의 두 갈래도 건너돈다(둘 다 예외가 아니라 false — 유형·부모 변경은 진행, 이력·신호만 남지 않는다).
    //   ④ 호출자가 옛 상위 프로젝트를 읽을 수 없으면(IssueRelationService.relateToReleasedParent 문서의 「읽을 수 없어
    //      건너뜀」 — 아래 releasedParentKey 도 같은 canRead 로 가려지는 게 맞다)
    //   ⑤ 교차 프로젝트인데 어느 한쪽이 개인 프로젝트면(같은 메서드의 「개인 프로젝트가 끼어 건너뜀」 — add 가 막을 일을
    //      여기서는 예외 대신 건너뛴다)
    // releasedParentKey 와의 관계는 갈래마다 다르다: ①·②·③·⑤ 는 키와 무관하고(그 키는 옵션과 무관하게 상위가 실제로
    // 바뀌었는지만 본다), ④ 에서는 위와 같은 canRead 로 키도 함께 가려진다(아래 releasedParentKey 계산의 주석).
    if (relateToReleasedParent && parentChanges && oldParentRow != null) {
      relationService.relateToReleasedParent(callerId, issue, oldParentRow);
    }
    if (releasesParent) {
      issueRepository.updateParent(issue.id(), null);
      historyRecorder.recordParentChanged(callerId, issue.id(), parentRefOf(oldParentRow), null);
      notifyParentProject(project, oldParentRow, callerId);
    } else if (parentChanges) {
      issueRepository.updateParent(issue.id(), newParent.row().id());
      historyRecorder.recordParentChanged(
          callerId,
          issue.id(),
          parentRefOf(oldParentRow),
          toParentRef(newParent.row(), newParent.type(), newParent.project().key()));
      notifyParentProject(project, oldParentRow, callerId);
      notifyParentProject(project, newParent.row(), callerId);
    }

    issueRepository.updateType(issue.id(), newType.id());
    // WP-1017 에픽이 됐는데 색이 없으면(처음 에픽이 됨) 자동 색을 붙인다. 예전에 에픽이었다가 돌아온 이슈는 남아 있던 색을 그대로 쓴다.
    if ("EPIC".equals(newType.name()) && issue.epicColor() == null) {
      assignEpicColor(issue, issue.id());
    }
    historyRecorder.recordTypeChanged(
        callerId,
        issue.id(),
        new IssueTypeSummary(oldType.id(), oldType.name(), oldType.colorToken(), oldType.icon()),
        new IssueTypeSummary(newType.id(), newType.name(), newType.colorToken(), newType.icon()));
    // 유형 변경은 정리성 쓰기 — AI 작업을 시작·터치하지 않는다(WP-425).
    changeNotifier.updatedWithoutTouch(project, number, issue.id(), callerId);
    // WP-2097 — 옛 상위 키는 옵션과 무관하게 이번 변경으로 상위가 바뀌었을 때만 싣는다: 키가 없으면 상위가 안 바뀐 것이다.
    // 읽을 수 없는 옛 상위(교차 프로젝트, 접근 미회여)의 키는 응답·MCP 결과로 드러내지 않는다 — 관계를 건너뛰는 canRead 와 같은 판정(반려 요청).
    String releasedParentKey =
        parentChanges
                && oldParentRow != null
                && accessGuard.canRead(oldParentRow.projectId(), callerId)
            ? releasedParentKeyOf(oldParentRow)
            : null;
    return get(callerId, projectKey, number).withReleasedParentKey(releasedParentKey);
  }

  /**
   * 유형 변경으로 지금 상위를 떼야 하는가(WP-2510) — 상위가 있고 새 상위를 함께 지정하지 않을 때만 쓴다. 단계(이니셔티브·에픽·일반·하위 태스크)가 같으면 상위가
   * 그대로 맞으니 떼지 않고, 하위 태스크로 가면 지금 상위를 하위 태스크의 부모로 쓰니(유지되는 상위 검증이 가른다) 떼지 않는다. 그 밖에 단계가 달라지면 지금 상위는 새
   * 단계의 상위가 될 수 없으므로 뗀다. 웹 {@code issueTypeParentLink.releasesParentType} 과 한 쌍이다.
   */
  static boolean releasesParent(ChildLevel oldLevel, ChildLevel newLevel) {
    if (oldLevel == newLevel) return false;
    return newLevel != ChildLevel.SUBTASK;
  }

  /**
   * 에픽 전환 전 하위 태스크 자식을 정리한다(WP-2098) — 하위 태스크 자식이 없으면 아무것도 하지 않는다. 있으면 convertTypeId 가 없을 때 {@link
   * SubtaskConversionRequiredException}(번호 순 키 전체), 있으면 그 유형(이 프로젝트의 EPIC·SUBTASK 가 아닌 유형)으로 바꾼다.
   * 하위 태스크가 다른 프로젝트에 있으면 그 프로젝트 멤버여야 하고, 같은 이름의 그 프로젝트 유형으로 바꾼다 — 없으면 400 으로 전체를 되돌린다. 상위 이슈는 그대로
   * 둔다(유형만 바뀐다).
   */
  private void convertSubtaskChildren(
      Long callerId, ProjectRow project, IssueRow issue, Long convertTypeId) {
    // 대상 유형은 하위 태스크 유무와 상관없이 먼저 본다 — 하위 태스크가 있을 때만 400 이면 같은 잘못된 요청이 이슈에 따라 200·400 으로 갈린다.
    IssueTypeRow target = null;
    if (convertTypeId != null) {
      target =
          typeRepository.findById(convertTypeId).orElseThrow(InvalidTypeForProjectException::new);
      if (!target.projectId().equals(project.id())
          || ChildLevel.of(target.name()) == ChildLevel.EPIC
          || ChildLevel.of(target.name()) == ChildLevel.INITIATIVE
          || "SUBTASK".equals(target.name())) {
        throw new InvalidTypeForProjectException();
      }
    }
    // 자식 행·유형을 묶어서 한 번씩 읽는다(자식마다 두 번 읽지 않게).
    var children = issueRepository.findByIds(issueRepository.findActiveChildIds(issue.id()));
    if (children.isEmpty()) return;
    var childTypes =
        typeRepository.findByIds(children.stream().map(IssueRow::typeId).distinct().toList());
    var subtasks = new ArrayList<IssueRow>();
    for (var child : children) {
      var childType = childTypes.get(child.typeId());
      if (childType != null && "SUBTASK".equals(childType.name())) subtasks.add(child);
    }
    if (subtasks.isEmpty()) return;
    // 프로젝트가 섞여도 키 순서가 일정하도록 (프로젝트 키, 번호) 순으로 정렬한다.
    var projectKeys = new HashMap<Long, String>();
    for (var child : subtasks) {
      projectKeys.computeIfAbsent(
          child.projectId(),
          pid -> projectRepository.findById(pid).map(ProjectRow::key).orElseThrow());
    }
    subtasks.sort(
        Comparator.<IssueRow, Integer>comparing(c -> c.projectId().equals(project.id()) ? 0 : 1)
            .thenComparing(c -> projectKeys.get(c.projectId()))
            .thenComparing(IssueRow::number));
    if (convertTypeId == null) {
      // 읽을 수 없는 프로젝트의 하위 태스크 키는 드러내지 않고 개수로만 센다(releasedParentKey 와 같은 canRead 규칙).
      var readable =
          subtasks.stream().filter(c -> accessGuard.canRead(c.projectId(), callerId)).toList();
      throw new SubtaskConversionRequiredException(
          readable.stream().map(c -> projectKeys.get(c.projectId()) + "-" + c.number()).toList(),
          subtasks.size() - readable.size());
    }
    for (var child : subtasks) {
      // 변환 중 다른 요청이 같은 행을 바꾸지 못하게 잠근 뒤, 잠근 시점의 행을 다시 읽어 그 값으로 처리한다.
      // 그 사이 지워졌거나 하위 태스크가 아니게 됐거나 상위가 바뀐 행은 건너뛴다(아래 자식 검증이 남은 자식을 다시 본다).
      if (issueRepository.lockActiveByIdForUpdate(child.id()).isEmpty()) continue;
      var fresh = issueRepository.findById(child.id()).orElse(null);
      if (fresh == null || !issue.id().equals(fresh.parentIssueId())) continue;
      var oldType = typeRepository.findById(fresh.typeId()).orElseThrow();
      if (!"SUBTASK".equals(oldType.name())) continue;
      boolean sameProject = child.projectId().equals(project.id());
      var childProject =
          sameProject
              ? project
              : accessGuard.assertMember(projectKeys.get(child.projectId()), callerId);
      var childTarget =
          sameProject
              ? target
              : typeRepository
                  .findByProjectAndName(childProject.id(), target.name())
                  .orElseThrow(InvalidTypeForProjectException::new);
      issueRepository.updateType(child.id(), childTarget.id());
      historyRecorder.recordTypeChanged(
          callerId,
          child.id(),
          new IssueTypeSummary(oldType.id(), oldType.name(), oldType.colorToken(), oldType.icon()),
          new IssueTypeSummary(
              childTarget.id(), childTarget.name(), childTarget.colorToken(), childTarget.icon()));
      changeNotifier.updatedWithoutTouch(childProject, child.number(), child.id(), callerId);
    }
  }

  /**
   * 옛 상위 행 → 응답용 키({@code 프로젝트키-번호}) — 옛 상위가 다른 프로젝트여도 같은 꼴이라 IssueRelationView·parentRefOf 가 쓰는
   * 형식과 같다(WP-2097). 프로젝트를 모르면 null(응답에도 null).
   */
  private String releasedParentKeyOf(IssueRow parent) {
    String key = projectRepository.findById(parent.projectId()).map(ProjectRow::key).orElse(null);
    return key == null ? null : key + "-" + parent.number();
  }

  /**
   * 이슈 제목 정규화(WP-585) — 앞뒤 공백을 다듬고, 남는 것이 없으면(빈 문자열·공백뿐) 400. 생성은 @NotBlank 가 막지만 수정은 null=미변경이라
   * DTO 로 막을 수 없어, 생성·수정(웹·MCP·AI 도구 공통) 모두 이 경로로 저장한다.
   */
  static String normalizeTitle(String raw) {
    // 한 줄로 다듬는다 — 앞뒤 공백뿐 아니라 제로폭 문자만 남은 제목도 빈 제목으로 본다(WP-628)
    String title = raw == null ? "" : SingleLineTitles.normalize(raw);
    if (title.isEmpty()) {
      throw new IllegalArgumentException("이슈 제목을 입력해 주세요");
    }
    return title;
  }

  /**
   * 정리성 수정인지 — 제목·본문·상태를 하나도 바꾸지 않는 요청(우선순위·날짜·마일스톤·version 만)이다(WP-425). 이런 수정은 이슈를 정리할 뿐 그 일을 한
   * 것이 아니라 MCP 경유라도 AI 작업을 시작하지 않는다.
   */
  private static boolean isOrganizingOnly(UpdateIssueRequest req) {
    // WP-1780 첨부(fileIds)는 그 일을 한 쓰기라 정리성이 아니다 — 예전 claim 경로(changeNotifier.updated)와 같게 AI 작업을
    // 터치한다.
    return req.title() == null
        && req.body() == null
        && req.status() == null
        && req.statusId() == null
        && (req.fileIds() == null || req.fileIds().isEmpty());
  }

  /**
   * 이슈 soft-delete. reporter 본인 또는 프로젝트 OWNER 만 가능.
   *
   * <p>OPEN 프로젝트는 비멤버 reporter 도 자기 이슈를 삭제할 수 있으므로, 기존 assertMember 선검증 대신 resolve 로 멤버십 없이 프로젝트
   * row 를 얻고, reporter/OWNER/ADMIN 여부로 직접 판정한다.
   */
  public void softDelete(Long callerId, String projectKey, int number) {
    var target = checkDeletable(callerId, projectKey, number);
    // 지울 행을 잠근다(WP-759) — 이 이슈 아래로 부모를 지정하거나 하위를 만드는 요청은 새 부모를 공유 잠금으로 읽으므로, 삭제가 커밋될 때까지
    // 기다렸다가 거절되고, 먼저 잠근 쪽이 있으면 삭제가 기다렸다가 새로 붙은 하위까지 함께 처리한다(에픽이면 떼고, 일반 이슈면 하위 태스크를 지운다).
    var row =
        issueRepository
            .findByProjectAndNumberForUpdate(target.project().id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    var now = Instant.now();
    List<Long> childIds;
    if (ChildLevel.of(typeRepository.findById(row.typeId()).orElseThrow().name()).isContainer()) {
      // WP-2510 이니셔티브도 같다 — 담긴 에픽(다른 팀 프로젝트 포함)은 지우지 않고 떼고 이니셔티브만 지운다.
      // WP-1038 에픽을 지워도 하위는 지우지 않고 뗀다 — 하위가 다른 프로젝트에 있을 수 있어(남의 프로젝트 이슈를 지우면 안 된다) 같은 프로젝트 하위도
      // 같은 규칙으로 둔다. 에픽이 아직 활성일 때(이력의 from 을 만들 수 있게) 떼고 나서 지운다.
      epicChildDetacher.detachChildrenOfDeletedEpic(callerId, row);
      childIds = List.of();
      issueRepository.softDelete(row.id(), now);
    } else {
      // Phase 4a — 일반 이슈는 부모 자체와 활성 하위 태스크에 동일 timestamp 로 cascade soft-delete.
      // 자식 id 는 softDeleteChildren 호출 전에 수집해야 한다 (삭제 후엔 DELETED_AT 필터로 목록이 비어버림).
      childIds = issueRepository.findActiveChildIds(row.id());
      issueRepository.softDelete(row.id(), now);
      issueRepository.softDeleteChildren(row.id(), now);
    }
    // 이슈(부모+자식) 삭제 시 연결된 드라이브 ref 정리 (source_id 는 비-FK 이므로 명시적 purge 필요)
    driveLinkService.purgeSource("ISSUE", row.id());
    driveLinkService.purgeSources("ISSUE", childIds);
    // 본문 이미지 강등(WP-199) — 삭제 후엔 syncIssueImages 가 불리지 않아 만료 해제 상태로 남는다. 부모+자식 모두 대상.
    var deletedIds = new java.util.ArrayList<Long>(childIds);
    deletedIds.add(row.id());
    bodyImageService.demoteAllOfIssues(deletedIds);
    // 삭제된 이슈(부모+자식)의 진행 중 AI 작업 종료(WP-377) — 남겨 두면 AI 위임 작업 건수·담당 작업 흐름에 유령 작업으로 남는다.
    agentWorkService.cancelAllForIssues(deletedIds);
    // 삭제된 이슈(부모+자식)의 활성 워크플로우 실행도 취소로 끝낸다(WP-1986 §5-4).
    workflowBridge.onIssuesClosed(deletedIds);
    // 실시간 무효화 — checkDeletable 이 이미 resolve 한 project 를 재사용(중복 조회 방지)
    changeNotifier.deleted(target.project(), number, row.id(), callerId);
  }

  /** 이슈 삭제 사전검증(#856) — 확인 카드 dry-run 이 {@link #softDelete} 와 같은 {@link #checkDeletable} 을 쓴다. */
  @Transactional(readOnly = true)
  public void validateDeletable(Long callerId, String projectKey, int number) {
    checkDeletable(callerId, projectKey, number);
  }

  /**
   * 이슈 삭제 술어 — reporter·프로젝트 OWNER·ADMIN(개인 프로젝트 제외)만. 삭제 대상 프로젝트·행을 돌려준다.
   *
   * <p>프로젝트를 볼 수 없는 사람에게는, 그 이슈의 제보자가 아니면 이슈가 있든 없든 조회와 같은 404({@link
   * ProjectNotFoundException#hidden})를 돌려준다(WP-1178) — 전에는 있는 이슈 403·없는 이슈 404 로 갈려, 비멤버가 번호를 넣어 보며
   * 비공개 프로젝트 키와 이슈 수를 알 수 있었다(조회 쪽은 WP-588). 볼 수 없어도 자기 제보는 지울 수 있다(공개 접수함 비멤버 제보자, WP-634).
   */
  private DeletableIssue checkDeletable(Long callerId, String projectKey, int number) {
    // 멤버십 선검증 대신 reporter/OWNER 로 직접 판정 (비멤버 reporter 허용)
    var project = accessGuard.resolve(projectKey);
    var found = issueRepository.findByProjectAndNumber(project.id(), number);
    if (!accessGuard.canRead(project, callerId)
        && found.map(r -> !Objects.equals(r.reporterId(), callerId)).orElse(true)) {
      throw ProjectNotFoundException.hidden();
    }
    var row = found.orElseThrow(() -> new IssueNotFoundException(projectKey, number));

    // 보고자가 없는(시스템이 만든, WP-2185) 이슈는 누구의 제보도 아니다.
    boolean isReporter = Objects.equals(row.reporterId(), callerId);
    boolean isOwner = accessGuard.isOwner(project, callerId);
    // ADMIN 회귀 방지: 기존 구현은 assertMember(ADMIN 우회) + assertWithRole(OWNER, ADMIN 우회)로
    // ADMIN 이 비PERSONAL 이슈를 삭제할 수 있었다. resolve 로 전환하면서 이 능력이 사라지므로 명시 복원.
    boolean isAdmin =
        !"PERSONAL".equals(project.type()) && permissionChecker.userHasRole(callerId, "ADMIN");

    if (!isReporter && !isOwner && !isAdmin) {
      throw new ProjectAccessDeniedException("이슈는 작성자나 프로젝트 소유자만 삭제할 수 있습니다");
    }
    // 보기 전용(VIEWER) 멤버는 접수함(OPEN) 밖에서 자기 이슈도 지울 수 없다 — MEMBER 때 올린 이슈도 마찬가지(WP-3065).
    // OPEN 에서는 비멤버 제보자와 같게 아래 규칙을 따른다. 역할은 한 번만 읽어 아래 멤버 판정에도 쓴다.
    String viewerRole = accessGuard.viewerRole(project, callerId);
    if (!isOwner && ProjectAccessGuard.isViewerBlockedAs(project, viewerRole)) {
      throw new ProjectAccessDeniedException("보기 전용 멤버는 바꿀 수 없습니다");
    }
    // 비멤버 제보자(공개 접수함 등)는 처리팀이 손대기 전까지만 지울 수 있다(WP-634) — 담당·답변·진행이 생긴 뒤
    // 제보자가 지우면 처리팀의 기록이 함께 사라지기 때문이다. 그 뒤 삭제는 OWNER 에게 요청한다.
    if (!isOwner
        && !isAdmin
        && !ProjectAccessGuard.isWriterRole(viewerRole)
        && !untouchedByTeam(
            row,
            !assigneeRepository.findUserIdsByIssue(row.id()).isEmpty(),
            commentRepository.existsFromOthers(row.id(), row.reporterId()))) {
      throw new ProjectAccessDeniedException("처리팀이 이미 맡았거나 답한 제보는 지울 수 없습니다. 담당 팀에 삭제를 요청해 주세요");
    }
    return new DeletableIssue(project, row);
  }

  /** 처리팀이 아직 손대지 않은 이슈인지(WP-634) — 「할 일」 상태이고 담당자도, 제보자 외 사람의 코멘트도 없다. */
  private static boolean untouchedByTeam(
      IssueRow row, boolean hasAssignee, boolean othersCommented) {
    return IssueStatuses.TODO.equals(row.status()) && !hasAssignee && !othersCommented;
  }

  /** checkDeletable 결과 — 삭제 대상 이슈 행과 이미 resolve 된 프로젝트(알림 발행에 재사용). */
  private record DeletableIssue(ProjectRow project, IssueRow row) {}

  /**
   * 이슈의 부모 설정/해제. newParentNumber == null 이면 해제. 에픽은 이니셔티브만, 이니셔티브는 부모 없음(WP-2510). SUBTASK 는
   * 비-EPIC 비-SUBTASK 부모만, 일반 이슈는 EPIC 부모만 허용한다. diff 0 이면 history 미기록 fast-return.
   */
  public IssueDetailResponse setParent(
      Long callerId, String projectKey, int number, Integer newParentNumber) {
    return setParent(callerId, projectKey, number, newParentNumber, null);
  }

  /**
   * {@link #setParent(Long, String, int, Integer)} 에 부모 키(WP-1038)를 더한 것 — parentKey 로 다른 프로젝트 에픽을
   * 부모로 둘 수 있다(일반 이슈만, 개인 프로젝트 불가, 호출자가 에픽 프로젝트를 읽을 수 있어야 함). 둘 다 null 이면 해제.
   */
  public IssueDetailResponse setParent(
      Long callerId, String projectKey, int number, Integer newParentNumber, String newParentKey) {
    var project = accessGuard.assertMember(projectKey, callerId);
    ParentTarget target = ParentTarget.of(newParentNumber, newParentKey, project.key());
    // WP-1604 자기 행보다 먼저 같은 프로젝트 새 부모를 잠가야 하면(id 순) 여기서 잠근다 — 교차 부모 지정 데드락 방지.
    lockSameProjectParentFirstIfLower(project.id(), number, target);
    // 행을 잠근 채 읽는다 — 동시 부모·유형 변경이 옛 부모로 검증·이력(from)을 남기지 않게 한다.
    var row =
        issueRepository
            .findByProjectAndNumberForUpdate(project.id(), number)
            .orElseThrow(() -> new IssueNotFoundException(projectKey, number));
    var currentType = typeRepository.findById(row.typeId()).orElseThrow();
    ChildLevel childLevel = ChildLevel.of(currentType.name());
    boolean isSubtask = childLevel == ChildLevel.SUBTASK;

    // 하위 태스크의 부모는 뗄 수 없다 — 다른 부모로 바꾸는 것만 된다(WP-745).
    if (isSubtask && target == null) {
      throw new SubtaskParentRequiredException();
    }
    Long newParentId = null;
    ParentRef newRef = null;
    IssueRow newParentRow = null;
    if (target != null) {
      var resolved = resolveParent(callerId, project, row, childLevel, target, row.status(), true);
      newParentRow = resolved.row();
      newParentId = newParentRow.id();
      newRef = toParentRef(newParentRow, resolved.type(), resolved.project().key());
    }

    Long currentParentId = row.parentIssueId();
    if (java.util.Objects.equals(currentParentId, newParentId)) {
      return get(callerId, projectKey, number);
    }

    IssueRow oldParent =
        currentParentId == null ? null : issueRepository.findById(currentParentId).orElseThrow();
    // 이미 읽은 옛 부모 행으로 이력의 from 을 만든다(같은 행을 다시 읽지 않게).
    ParentRef oldRef = parentRefOf(oldParent);

    issueRepository.updateParent(row.id(), newParentId);
    historyRecorder.recordParentChanged(callerId, row.id(), oldRef, newRef);
    // 부모 변경은 정리성 쓰기 — AI 작업을 시작·터치하지 않는다(WP-425).
    changeNotifier.updatedWithoutTouch(project, number, row.id(), callerId);
    // WP-1038 다른 프로젝트 에픽(옛·새)의 프로젝트도 갱신한다 — 에픽 하위 수·진행률이 바뀐다.
    notifyParentProject(project, oldParent, callerId);
    notifyParentProject(project, newParentRow, callerId);
    return get(callerId, projectKey, number);
  }

  /**
   * setParent 의 행 잠금 순서를 이슈 id 순으로 고정한다(WP-1604). setParent 는 자기 행을 FOR NO KEY UPDATE 로 잠근 뒤 {@link
   * #tryResolveParent} 에서 새 부모 행을 FOR SHARE 로 잠그는데, A→부모 B 와 B→부모 A 를 동시에 보내면 두 요청이 서로 반대 순서로 잠가
   * PostgreSQL 데드락(→ 500)이 났다. 그래서 같은 프로젝트 부모일 때 잠그지 않고 자기 id·부모 id 를 먼저 읽어, 부모 id 가 더 작으면 부모 행을 먼저
   * 공유 잠금한다. 그러면 두 요청 모두 「작은 id → 큰 id」 순으로 잠가 서로 기다리기만 하고, 나중 요청은 규칙 위반(400)으로 끝난다.
   *
   * <p>부모를 먼저 잠그는 방향은 에픽 삭제(에픽 행 → 하위 행 순으로 잠금)와 같아 새 교착을 만들지 않는다. 여기서 잡은 공유 잠금은 같은 트랜잭션이라 뒤의
   * tryResolveParent 가 같은 행을 다시 잠가도 그대로 지나간다(결과는 버린다 — 규칙 판정은 거기서 잠근 뒤 읽은 최신 행으로 한다). 미리 읽은 id 는
   * 순서를 정하는 데만 쓰므로 그 사이 바뀌어도 정합성에는 영향이 없다. 다른 프로젝트 부모는 프로젝트 공유 잠금과 프로젝트 삭제 사이의 순서까지 얽혀 이번에는 바꾸지
   * 않는다(남는 교착은 GlobalExceptionHandler 가 409 로 바꾼다).
   */
  private void lockSameProjectParentFirstIfLower(Long projectId, int number, ParentTarget target) {
    if (target == null || target.crossProject() || target.number() == number) {
      return;
    }
    Long childId =
        issueRepository.findByProjectAndNumber(projectId, number).map(IssueRow::id).orElse(null);
    Long parentId =
        issueRepository
            .findByProjectAndNumber(projectId, target.number())
            .map(IssueRow::id)
            .orElse(null);
    if (childId != null && parentId != null && parentId < childId) {
      issueRepository.findActiveByIdForShare(parentId);
    }
  }

  /** 부모 에픽 외부 링크 변환 한 건의 쓰기 결과(WP-1038) — {@link #attachParentFromLink} 가 던지지 않고 돌려준다. */
  enum LinkAttachResult {
    /** 부모를 붙였다. */
    ATTACHED,
    /** 그사이 부모가 생겼다(동시 수정) — 아무것도 쓰지 않았다. */
    HAS_PARENT,
    /** 판정과 쓰기 사이에 자식이 지워졌거나, 에픽이 완료·삭제됐거나, 에픽 프로젝트가 지워지는 등 부모 규칙이 더는 맞지 않는다 — 아무것도 쓰지 않았다. */
    CHANGED
  }

  /**
   * 부모 에픽 외부 링크 변환(WP-1038) 한 건 — 부모가 없는 이슈에 target 에픽을 부모로 붙인다. 관리자 일괄 변환({@link
   * ParentEpicLinkConversionService})만 부르며, 호출자는 이미 사람 관리자로 확인됐고 줄별 판정도 마쳤다. 규칙은 {@link
   * #tryResolveParent} 로 다시 본다(판정과 쓰기 사이에 바뀐 경우를 막는 마지막 확인). 권한은 관리자 우회라 프로젝트 멤버 확인을 하지 않는다.
   *
   * <p>바뀐 경우에도 예외를 던지지 않고 결과로 돌려준다 — 일괄 변환은 한 트랜잭션이라, 프록시를 거친 이 메서드에서 예외가 나가면 바깥 트랜잭션이
   * rollback-only 로 표시돼 잡아도 배치 전체가 되돌려진다. 그 줄만 「바뀜」으로 남기고 나머지는 계속 바꾸게 한다.
   *
   * <p>setParent 와 같이 부모 변경 이력을 남기고 양쪽 프로젝트 화면을 갱신하지만, 정리성 쓰기라 워처 알림·AI 작업은 건드리지 않는다.
   *
   * @return ATTACHED 면 붙였다. HAS_PARENT·CHANGED 면 아무것도 쓰지 않았다
   */
  LinkAttachResult attachParentFromLink(
      Long callerId, ProjectRow childProject, int childNumber, ParentTarget target) {
    // 행을 잠근 채 읽는다(setParent 와 같은 이유) — 같은 순간의 부모 지정과 겹쳐 이력 from 이 어긋나지 않게.
    var row =
        issueRepository
            .findByProjectAndNumberForUpdate(childProject.id(), childNumber)
            .orElse(null);
    // 그사이 자식이 지워졌다.
    if (row == null) return LinkAttachResult.CHANGED;
    if (row.parentIssueId() != null) return LinkAttachResult.HAS_PARENT;
    ChildLevel childLevel =
        ChildLevel.of(typeRepository.findById(row.typeId()).orElseThrow().name());
    // 던지지 않는 판정 — 실패면 만든 예외를 던지지 않고 버린다(트랜잭션을 rollback-only 로 만들지 않게).
    var resolution =
        tryResolveParent(callerId, childProject, row, childLevel, target, row.status(), true);
    if (resolution.failure() != null) return LinkAttachResult.CHANGED;
    var resolved = resolution.resolved();
    issueRepository.updateParent(row.id(), resolved.row().id());
    historyRecorder.recordParentChanged(
        callerId,
        row.id(),
        null,
        toParentRef(resolved.row(), resolved.type(), resolved.project().key()));
    changeNotifier.updatedWithoutTouch(childProject, childNumber, row.id(), callerId);
    notifyParentProject(childProject, resolved.row(), callerId);
    return LinkAttachResult.ATTACHED;
  }

  /** 시스템 생성 규칙 위반의 갈래(WP-2185) — 게시 검사가 갈래마다 다른 오류 코드·위치를 붙인다. */
  public enum SystemCreateRule {
    /** 개인 프로젝트는 TASK 유형만 만든다. */
    TYPE_NOT_ALLOWED,
    /** 단계 규칙 위반(WP-2510) — 에픽의 상위가 이니셔티브가 아님·이니셔티브에 상위·이니셔티브 아래 비에픽. */
    PARENT_NOT_ALLOWED,
    /** 하위 태스크는 상위가 있어야 한다. */
    PARENT_REQUIRED,
    /** 상위 유형·상태 규칙({@link #checkParentRules}) 위반 — 하위 태스크·완료 에픽·완료 이니셔티브 아래 등. */
    PARENT_INVALID
  }

  /**
   * 시스템 생성 규칙 위반 한 건(WP-2185).
   *
   * @param rule 위반 갈래
   * @param error {@link #createBySystem} 이 던질 예외 — 메시지를 사람에게 보일 까닭으로도 쓴다
   */
  public record SystemCreateViolation(SystemCreateRule rule, RuntimeException error) {

    /** 사람이 읽는 까닭. */
    public String message() {
      return error.getMessage();
    }
  }

  /**
   * 시스템 생성({@link #createBySystem})의 유형·상위 규칙을 예외 없이 판정한다(WP-2185). 생성 경로·일정 회차의 사전 판정·일정 게시 검사가 이
   * 한 곳을 써서 「게시는 통과했는데 회차마다 실패」하는 조합이 없게 한다. 상위 유형·상태 규칙은 일반 경로와 같은 {@link #checkParentRules} 다(같은
   * 프로젝트 상위만).
   *
   * @param project 이슈를 만들 프로젝트
   * @param type 만들 이슈 유형(이 프로젝트의 것)
   * @param parent 같은 프로젝트에서 찾은 활성 상위(없으면 null)
   * @param parentType 상위의 유형(상위가 없으면 null)
   * @param childStatus 새 이슈의 상태 범주 — 시스템 생성은 할 일 기본 상태라 보통 {@link IssueStatuses#TODO}
   * @return 위반이 없으면 빈 값
   */
  public static Optional<SystemCreateViolation> checkSystemCreate(
      ProjectRow project,
      IssueTypeRow type,
      IssueRow parent,
      IssueTypeRow parentType,
      String childStatus) {
    if (project.isPersonal() && !"TASK".equals(type.name())) {
      return Optional.of(
          new SystemCreateViolation(
              SystemCreateRule.TYPE_NOT_ALLOWED, new InvalidTypeForProjectException()));
    }
    ChildLevel childLevel = ChildLevel.of(type.name());
    if (parent == null) {
      return childLevel == ChildLevel.SUBTASK
          ? Optional.of(
              new SystemCreateViolation(
                  SystemCreateRule.PARENT_REQUIRED, new SubtaskParentRequiredException()))
          : Optional.empty();
    }
    ParentViolation violation =
        checkParentRules(project, childLevel, childStatus, parent, parentType, project, true);
    if (violation == null) return Optional.empty();
    // 이니셔티브 단계 위반 넷(WP-2510)은 예전 「에픽은 상위 불가」와 같은 칸(PARENT_NOT_ALLOWED) — 문구는 예외의 새 문구.
    SystemCreateRule rule =
        violation.isLevelViolation()
            ? SystemCreateRule.PARENT_NOT_ALLOWED
            : SystemCreateRule.PARENT_INVALID;
    return Optional.of(new SystemCreateViolation(rule, violation.toException()));
  }

  /**
   * 부모 규칙 위반(WP-1038) — 규칙 판정을 {@link #checkParentRules} 한 곳에 두고, 일반 경로(resolveParent)는 예외로, 부모 에픽
   * 링크 변환(ParentEpicLinkConversionService)은 줄별 판정으로 바꾼다. 둘이 같은 판정을 써서 dryRun 과 실제 변환이 어긋나지 않는다.
   */
  enum ParentViolation {
    /** 어느 한쪽이 개인 프로젝트인데 프로젝트가 다르다. */
    PERSONAL,
    /** 하위 태스크의 부모가 다른 프로젝트에 있다. */
    SUBTASK_CROSS_PROJECT,
    /** 하위 태스크의 부모가 하위 태스크다. */
    SUBTASK_PARENT_SUBTASK,
    /** 하위 태스크의 부모가 에픽이다. */
    SUBTASK_PARENT_EPIC,
    /** 일반 이슈의 부모가 에픽이 아니다(다른 프로젝트 부모 포함). */
    NOT_EPIC,
    /** 완료 에픽 아래에 미완료 하위를 넣게 된다(WP-689). */
    DONE_EPIC_OPEN_CHILD,
    /** 이니셔티브는 최상위라 상위를 둘 수 없다(WP-2510). */
    INITIATIVE_NO_PARENT,
    /** 에픽의 상위가 이니셔티브가 아니다(WP-2510, 다른 프로젝트 부모 포함). */
    EPIC_PARENT_NOT_INITIATIVE,
    /** 이니셔티브 아래에 에픽이 아닌 이슈(일반·하위 태스크)를 둔다(WP-2510). */
    INITIATIVE_CHILD_NOT_EPIC,
    /** 완료 이니셔티브 아래에 미완료 에픽을 넣게 된다(WP-2510, WP-689 와 같은 규칙). */
    DONE_INITIATIVE_OPEN_EPIC;

    /**
     * 이니셔티브 단계 규칙 위반(WP-2510) — 시스템 생성 사전 판정이 PARENT_NOT_ALLOWED 칸으로 묶는다. 완료 이니셔티브 아래 미완료 에픽은 구조가
     * 아니라 상태 문제라 완료 에픽(DONE_EPIC_OPEN_CHILD)과 같은 PARENT_INVALID 칸에 둔다.
     */
    boolean isLevelViolation() {
      return this == INITIATIVE_NO_PARENT
          || this == EPIC_PARENT_NOT_INITIATIVE
          || this == INITIATIVE_CHILD_NOT_EPIC;
    }

    /**
     * 일반 경로가 던지는 예외 — 지금 갈래는 예전 메시지·예외 유형 그대로, 이니셔티브 갈래(WP-2510)는 모두 400 InvalidParentException.
     */
    RuntimeException toException() {
      return switch (this) {
        case PERSONAL -> new InvalidParentException("개인 프로젝트는 다른 프로젝트와 부모 관계를 맺을 수 없습니다");
        case SUBTASK_CROSS_PROJECT -> new InvalidParentException("하위 태스크의 부모는 같은 프로젝트 이슈여야 합니다");
        case SUBTASK_PARENT_SUBTASK -> new ParentCannotBeSubtaskException();
        case SUBTASK_PARENT_EPIC -> new SubtaskParentCannotBeEpicException();
        case NOT_EPIC -> new ParentNotAllowedException();
        case DONE_EPIC_OPEN_CHILD ->
            new InvalidParentException("완료된 에픽에는 미완료 하위 이슈를 넣을 수 없습니다. 에픽을 먼저 다시 열어 주세요");
        case INITIATIVE_NO_PARENT -> new InvalidParentException("이니셔티브는 상위를 둘 수 없습니다");
        case EPIC_PARENT_NOT_INITIATIVE -> new InvalidParentException("에픽의 상위는 이니셔티브만 둘 수 있습니다");
        case INITIATIVE_CHILD_NOT_EPIC -> new InvalidParentException("이니셔티브 아래에는 에픽만 둘 수 있습니다");
        case DONE_INITIATIVE_OPEN_EPIC ->
            new InvalidParentException("완료된 이니셔티브에는 미완료 에픽을 넣을 수 없습니다. 이니셔티브를 먼저 다시 열어 주세요");
      };
    }
  }

  /**
   * 찾아 둔 부모를 자식의 부모로 둘 수 있는지 판정한다(예외 없이) — 위반이 없으면 null. 계층은 이니셔티브 → 에픽 → 일반 → 하위 태스크(WP-2510). 순서:
   * ⓪ 이니셔티브는 상위 없음 ② 다른 프로젝트인데 어느 한쪽이 개인 프로젝트 ②' 이니셔티브 아래에는 에픽만(하위 태스크의 같은·다른 프로젝트 판정보다 앞 — 어느 쪽이든
   * 문구는 「이니셔티브 아래에는 에픽만」) ③ 하위 태스크는 같은 프로젝트의 비-에픽 비-하위 태스크 부모만 ④ 에픽은 이니셔티브 부모만(다른 팀 프로젝트 포함) ④' 일반
   * 이슈는 에픽 부모만(다른 프로젝트 포함) ⑤ 완료 에픽·이니셔티브 아래 미완료 자식 금지. 부모를 찾을 수 없음·읽을 수 없음(①)과 자기 자신은 부모를 찾는 쪽이
   * 가른다.
   *
   * @param childProject 자식의 프로젝트
   * @param childLevel 자식의 단계({@link ChildLevel#of})
   * @param childStatus 자식의 상태 범주
   * @param checkOpenChild false 면 ⑤ 를 건너뛴다(가져오기)
   */
  static ParentViolation checkParentRules(
      ProjectRow childProject,
      ChildLevel childLevel,
      String childStatus,
      IssueRow parent,
      IssueTypeRow parentType,
      ProjectRow parentProject,
      boolean checkOpenChild) {
    // ⓪ 이니셔티브는 최상위 — 부모가 무엇이든 거절한다.
    if (childLevel == ChildLevel.INITIATIVE) return ParentViolation.INITIATIVE_NO_PARENT;
    boolean cross = !parentProject.id().equals(childProject.id());
    ChildLevel parentLevel = ChildLevel.of(parentType.name());
    // ② 개인 프로젝트는 비공개라 다른 프로젝트와 부모 관계를 맺지 않는다(관계 WP-887 과 같은 규칙).
    if (cross && (childProject.isPersonal() || parentProject.isPersonal())) {
      return ParentViolation.PERSONAL;
    }
    // ②' 이니셔티브 아래에는 에픽만 — 일반·하위 태스크는 같은 문구로 거절한다.
    if (parentLevel == ChildLevel.INITIATIVE
        && (childLevel == ChildLevel.SUBTASK || childLevel == ChildLevel.NORMAL)) {
      return ParentViolation.INITIATIVE_CHILD_NOT_EPIC;
    }
    switch (childLevel) {
      case SUBTASK -> {
        // ③ 하위 태스크는 부모 이슈의 일부라 같은 프로젝트에 둔다. 부모는 비-에픽 비-하위 태스크.
        if (cross) return ParentViolation.SUBTASK_CROSS_PROJECT;
        if (parentLevel == ChildLevel.SUBTASK) return ParentViolation.SUBTASK_PARENT_SUBTASK;
        if (parentLevel == ChildLevel.EPIC) return ParentViolation.SUBTASK_PARENT_EPIC;
      }
      // ④ 에픽의 상위는 이니셔티브만 — 같은·다른 팀 프로젝트 모두.
      case EPIC -> {
        if (parentLevel != ChildLevel.INITIATIVE) return ParentViolation.EPIC_PARENT_NOT_INITIATIVE;
      }
      // ④' 일반 이슈의 상위는 에픽만 — 다른 프로젝트 부모도 에픽만(WP-1038).
      case NORMAL -> {
        if (parentLevel != ChildLevel.EPIC) return ParentViolation.NOT_EPIC;
      }
      // INITIATIVE 는 ⓪ 에서 이미 반환했다.
      default -> {}
    }
    // ⑤ 완료 에픽·이니셔티브 아래 미완료 자식 금지 — 다른 프로젝트 자식도 같다.
    return checkOpenChild ? doneParentViolation(parent, parentType.name(), childStatus) : null;
  }

  /**
   * 완료 부모 아래 미완료 자식 위반(WP-689·WP-2510) — 부모가 완료 에픽이면 {@link ParentViolation#DONE_EPIC_OPEN_CHILD},
   * 완료 이니셔티브면 {@link ParentViolation#DONE_INITIATIVE_OPEN_EPIC}, 아니면 null. 취소 부모·이미 끝난 자식은 막지 않는다.
   */
  private static ParentViolation doneParentViolation(
      IssueRow parent, String parentTypeName, String childStatus) {
    if (!isDoneEpicWithOpenChild(parent, childStatus)) return null;
    return switch (ChildLevel.of(parentTypeName)) {
      case EPIC -> ParentViolation.DONE_EPIC_OPEN_CHILD;
      case INITIATIVE -> ParentViolation.DONE_INITIATIVE_OPEN_EPIC;
      default -> null;
    };
  }

  /** 완료(DONE) 부모(에픽·이니셔티브) 아래 미완료 하위가 되는가(WP-689) — 취소 부모·이미 끝난 하위는 아니다. */
  private static boolean isDoneEpicWithOpenChild(IssueRow epic, String childStatus) {
    return IssueStatuses.DONE.equals(epic.status()) && !IssueStatuses.CLOSED.contains(childStatus);
  }

  /** 검증을 마친 새 부모 — 행·유형과 부모가 속한 프로젝트(같은 프로젝트면 자식의 프로젝트, WP-1038). */
  private record ResolvedParent(IssueRow row, IssueTypeRow type, ProjectRow project) {}

  /**
   * target 의 이슈를 부모로 둘 수 있는지 검증한다 — 생성(planCreate)·setParent·setType 공통(WP-1038 에서 하나로 합침). SUBTASK
   * 는 비-EPIC 비-SUBTASK 부모만, 일반 이슈는 EPIC 부모만, 에픽은 이니셔티브 부모만, 이니셔티브는 부모 없음(WP-2510). 완료 에픽·이니셔티브에는
   * 미완료 하위를 넣지 않는다(WP-689).
   *
   * <p>다른 프로젝트 부모(WP-1038)는 다음 순서로 거른다 — ① 부모 프로젝트·이슈가 없거나 호출자가 그 프로젝트를 읽을 수 없으면 「찾을 수 없습니다」(존재를
   * 드러내지 않는다) ② 어느 한쪽이라도 개인 프로젝트면 거절 ③ 하위 태스크는 같은 프로젝트 부모만 ④ 부모가 에픽이 아니면 {@link
   * ParentNotAllowedException} ⑤ 완료 에픽 규칙. 단계별 전체 순서는 {@link #checkParentRules}.
   *
   * @param row 부모를 바꿀 이슈(행 잠금을 쥔 채). 생성이면 null — 사전검증과 공유해 잠그지 않는다(실행 경로가 lockParentForShare 로 다시
   *     읽는다)
   * @param childLevel 자식(바뀔 유형이면 새 유형)의 단계
   * @param childStatus 자식의 상태 범주 — 완료 에픽 규칙 판정
   * @param checkOpenChild false 면 완료 에픽 규칙을 건너뛴다(가져오기)
   */
  private ResolvedParent resolveParent(
      Long callerId,
      ProjectRow project,
      IssueRow row,
      ChildLevel childLevel,
      ParentTarget target,
      String childStatus,
      boolean checkOpenChild) {
    var resolution =
        tryResolveParent(callerId, project, row, childLevel, target, childStatus, checkOpenChild);
    if (resolution.failure() != null) throw resolution.failure();
    return resolution.resolved();
  }

  /**
   * 부모 검증 결과 — 성공이면 resolved, 실패면 던질 예외(failure, 아직 던지지 않음). 둘 중 하나만 채운다. 일반 경로는 {@link
   * #resolveParent} 가 failure 를 던지고, 부모 에픽 링크 변환은 던지지 않고 그 줄만 「바뀜」으로 둔다(WP-1038).
   */
  private record ParentResolution(ResolvedParent resolved, RuntimeException failure) {

    static ParentResolution fail(RuntimeException failure) {
      return new ParentResolution(null, failure);
    }
  }

  /**
   * {@link #resolveParent} 의 던지지 않는 판정 본체 — 규칙·순서는 그 Javadoc 과 같다. 위반이면 던질 예외를 만들어 결과에 담아
   * 돌려준다(WP-1038, 프록시를 거친 트랜잭션 메서드에서 예외가 나가면 바깥 트랜잭션이 rollback-only 가 되므로 일괄 변환은 예외 없이 판정해야 한다).
   */
  private ParentResolution tryResolveParent(
      Long callerId,
      ProjectRow project,
      IssueRow row,
      ChildLevel childLevel,
      ParentTarget target,
      String childStatus,
      boolean checkOpenChild) {
    boolean cross = target.crossProject();
    if (!cross && row != null && target.number() == row.number()) {
      return ParentResolution.fail(new InvalidParentException("자기 자신을 부모로 지정할 수 없습니다"));
    }
    // ① 부모 프로젝트 — 없거나(삭제 포함) 읽을 수 없으면 이슈가 없는 것과 같은 400 으로 가린다. 쓰기 경로(row 있음)는 그 프로젝트 행을 공유 잠금해
    // 프로젝트 삭제와 차례를 세운다(삭제가 먼저면 커밋 뒤 「찾을 수 없습니다」). 생성은 사전검증과 공유해 잠그지 않고 lockParentForShare 가 잠근다.
    ProjectRow parentProject = project;
    if (cross) {
      parentProject =
          (row == null
                  ? projectRepository.findByKey(target.projectKey())
                  : projectRepository.findByKeyForShare(target.projectKey()))
              .filter(p -> accessGuard.canRead(p, callerId))
              .orElse(null);
      if (parentProject == null) {
        return ParentResolution.fail(new InvalidParentException("부모로 지정한 이슈를 찾을 수 없습니다"));
      }
    }
    // 새 부모는 공유 잠금으로 읽는다(WP-759) — 그 부모를 지우는 중이면 삭제 커밋을 기다렸다 「찾을 수 없습니다」. 이미 지금 부모면 잠그지 않는다:
    // 그 부모의 삭제는 이 행(이미 잠금)을 하위로 함께 처리하려 기다리므로, 여기서 부모를 또 기다리면 서로 기다리게 된다. 생성(row=null)은 잠그지 않는다.
    final long parentProjectId = parentProject.id();
    boolean alreadyParent =
        row != null
            && row.parentIssueId() != null
            && issueRepository
                .findById(row.parentIssueId())
                .map(p -> p.projectId() == parentProjectId && p.number() == target.number())
                .orElse(false);
    var newParent =
        (row == null || alreadyParent
                ? issueRepository.findByProjectAndNumber(parentProjectId, target.number())
                : issueRepository.findByProjectAndNumberForShare(parentProjectId, target.number()))
            .orElse(null);
    if (newParent == null) {
      return ParentResolution.fail(new InvalidParentException("부모로 지정한 이슈를 찾을 수 없습니다"));
    }
    var newParentType = typeRepository.findById(newParent.typeId()).orElse(null);
    if (newParentType == null) {
      return ParentResolution.fail(new InvalidParentException("부모로 지정한 이슈의 유형을 확인할 수 없습니다"));
    }
    // ②~⑤ 규칙은 checkParentRules 한 곳 — 부모 에픽 링크 변환도 같은 판정을 쓴다.
    ParentViolation violation =
        checkParentRules(
            project,
            childLevel,
            childStatus,
            newParent,
            newParentType,
            parentProject,
            checkOpenChild);
    if (violation != null) return ParentResolution.fail(violation.toException());
    return new ParentResolution(new ResolvedParent(newParent, newParentType, parentProject), null);
  }

  /**
   * 부모가 자식과 다른 프로젝트면 그 부모(에픽) 프로젝트에 실시간 무효화를 낸다(WP-1038) — 에픽의 하위 수·진행률이 바뀌었다. 같은 프로젝트·부모 없음이면 아무것도
   * 하지 않는다(자식 쪽 알림이 같은 프로젝트를 이미 갱신한다). 정리성 쓰기라 AI 작업을 건드리지 않는다. 가져오기·부모 링크 변환도 쓴다.
   */
  void notifyParentProject(ProjectRow childProject, IssueRow parent, Long callerId) {
    if (parent == null || parent.projectId().equals(childProject.id())) return;
    projectRepository
        .findById(parent.projectId())
        .ifPresent(
            p -> changeNotifier.updatedWithoutTouch(p, parent.number(), parent.id(), callerId));
  }

  /** 이미 읽은 부모 행 → 이력의 from 용 부모 참조 — null 이면 null. 부모 프로젝트 키를 함께 싣는다(WP-1038). */
  private ParentRef parentRefOf(IssueRow parent) {
    if (parent == null) return null;
    String parentKey =
        projectRepository.findById(parent.projectId()).map(ProjectRow::key).orElse(null);
    return toParentRef(parent, typeRepository.findById(parent.typeId()).orElseThrow(), parentKey);
  }

  /**
   * 부모 이슈 행·유형 행 → 응답·이력용 부모 요약(번호·제목·유형·상태, WP-247). 상위 변경 경로와 에픽 하위 떼기(EpicChildDetacher)가 같은
   * 모양으로 만든다. projectKey 는 부모의 프로젝트 키(WP-1038, 모르면 null).
   */
  static ParentRef toParentRef(IssueRow parent, IssueTypeRow type, String projectKey) {
    return new ParentRef(
        parent.number(),
        parent.title(),
        // 에픽 부모는 에픽 색(WP-1017) — 응답 경로(IssueRepository.findParentRefsByIssueIds)와 같은 규칙.
        new IssueTypeSummary(
            type.id(),
            type.name(),
            IssueRepository.parentTypeColor(type.name(), type.colorToken(), parent.epicColor()),
            type.icon()),
        parent.status(),
        // 부모의 사용자 정의 상태(WP-869) — findById 가 ISSUE_WITH_STATUS 조인으로 채운 값
        parent.statusId(),
        parent.statusName(),
        parent.statusColor(),
        projectKey,
        false,
        parent.projectId(),
        null);
  }
}
