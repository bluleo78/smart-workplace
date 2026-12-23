package com.workplace.issue.workflow.service;

import com.workplace.global.dto.UserSummary;
import com.workplace.global.security.PermissionChecker;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.outbound.IssueChatPoster;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueBodyImageService;
import com.workplace.issue.workflow.domain.AssigneeResolution;
import com.workplace.issue.workflow.domain.AssigneeResolution.Resolution;
import com.workplace.issue.workflow.domain.MoveActor;
import com.workplace.issue.workflow.domain.MoveRules;
import com.workplace.issue.workflow.domain.MoveRules.MovePlan;
import com.workplace.issue.workflow.domain.MoveViolation;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.domain.OutputRules;
import com.workplace.issue.workflow.domain.ReservedOutcomes;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.StartChoice;
import com.workplace.issue.workflow.domain.WorkflowHandoffNote;
import com.workplace.issue.workflow.domain.WorkflowMigrationCheck;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowModel.Outcome;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import com.workplace.issue.workflow.domain.WorkflowRouting;
import com.workplace.issue.workflow.domain.WorkflowRouting.Route;
import com.workplace.issue.workflow.domain.WorkflowRouting.StartMatch;
import com.workplace.issue.workflow.dto.IssueWorkflowView;
import com.workplace.issue.workflow.dto.MoveRequest;
import com.workplace.issue.workflow.dto.StartOptionsView;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.repository.IdempotentRow;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.repository.WorkflowVersionRef;
import com.workplace.issue.workflow.service.WorkflowRunViews.Snapshot;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 워크플로우 실행의 시작·이동·조회(WP-1985). 판정은 순수 함수({@link WorkflowRouting}·{@link AssigneeResolution}·{@link
 * MoveRules})가 하고, 이 서비스는 읽기·잠금·순서·쓰기를 맡는다(원장 R1 — 규칙을 다시 쓰지 않는다).
 *
 * <p>순서(설계 §6·§7): 이슈 읽기(404) → 쓰기 권한(403) → 이슈 행 잠금 → 판정 → 쓰기. 잠금 순서는 이슈 → 구성원 → 실행 → 나머지다: 담당 변경
 * → 의견 댓글(둘 다 구성원 행을 잠근다)을 실행 행 revision 갱신·node_run·이벤트보다 먼저 쓴다. 댓글을 담당 변경 뒤에 쓰는 것은 댓글 알림이 댓글 쓸 때의
 * 담당에게 가기 때문이다(빠지는 옛 담당이 아니라 새 담당이 받게). 설계 §9 의 「실행·node_run → 댓글 → 담당」과 순서가 다르지만 한 트랜잭션이라 저장 결과는
 * 같고, 이슈 행 잠금 덕에 그 사이 revision 이 바뀌지 않는다(revision 비교 갱신은 그래도 지킨다).
 *
 * <p>agent_work·AI 깨우기는 이 서비스가 직접 쓰지 않는다 — 진입은 {@link WorkflowAgentWorkBridge} 가 진입 이벤트로, 떠남은 이동이
 * 다리의 {@code onNodeLeft} 를 불러 같은 트랜잭션에서 한다(WP-1986). 담당·댓글은 좁은 경로만 쓴다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class WorkflowRunService {

  private static final String OWNER = "OWNER";
  private static final String ADMIN = "ADMIN";

  /** 질문·답 기록(context 예약 키)과 남기는 최대 개수. */
  static final String QA_KEY = "_qa";

  /** _qa 항목 중 같은 답 노드의 뒤 질문에 밀려난 미답 질문 표시(WP-3084 리뷰 후속 C) — 답·질문 대기 판정에서 뺀다. */
  static final String SUPERSEDED_KEY = "superseded";

  static final int QA_MAX = 50;

  /** 질문 대기 노드에서 질문한 AI 노드로 돌아가는 결과 키(WP-2093 챗 답 이동). */
  static final String ANSWERED = ReservedOutcomes.ANSWERED;

  /** 챗 답 이동의 멱등 키 앞머리 — 글 id 를 붙여 같은 글이 두 번 옮기지 않게 한다. */
  static final String CHAT_ANSWER_KEY_PREFIX = "chat-answer-";

  private final IssueRepository issueRepository;
  private final IssueAssigneeRepository assigneeRepository;
  private final ProjectRepository projectRepository;
  private final ProjectAccessGuard accessGuard;
  private final PermissionChecker permissionChecker;
  private final WorkflowRepository workflowRepository;
  private final WorkflowRunRepository runRepository;
  private final WorkflowMemberLookup memberLookup;
  private final WorkflowAssignmentLookup assignmentLookup;
  private final WorkflowModelLoader modelLoader;
  // 시작 단계 유형 조건에 견줄 이슈 유형 이름(시스템 유형은 저장·화면 이름 둘 다, WP-2182).
  private final WorkflowVocabularyLookup vocabularyLookup;
  private final WorkflowRunWriter writer;
  private final WorkflowRunViews views;
  private final WorkflowAgentWorkBridge agentWorkBridge;
  private final WorkflowAssigneeAvailabilityGuard assigneeAvailabilityGuard;
  private final IssueChatPoster chatPoster;
  // 질문 챗 글의 스테이징 파일 자리표시(WP-1634)를 챗 첨부·파일 이름으로 바꾼다(WP-2093).
  private final IssueBodyImageService bodyImageService;
  private final ObjectMapper objectMapper;

  // ───────────────────────── 조회 ─────────────────────────

  /** 이슈의 실행 view — 활성, 없으면 가장 최근 실행, 하나도 없으면 빈 view(설계 §11). 못 보는 이슈는 404. */
  @Transactional(readOnly = true)
  public IssueWorkflowView view(long issueId, long actorId) {
    IssueRow issue = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    ProjectRow project = readableProject(issue, actorId);
    Optional<RunRow> run = currentRun(issue.id());
    if (run.isEmpty()) {
      return IssueWorkflowView.none();
    }
    return views.build(snapshot(project, issue, run.get()));
  }

  // ───────────────────────── 시작 ─────────────────────────

  /**
   * 게시된 활성 버전으로 실행을 시작한다(설계 §6). 사람이 고른 시작(화면·MCP·REST)이라 활성 게시본에 수동 시작 트리거가 없으면 422
   * WORKFLOW_NO_MANUAL_TRIGGER 다(WP-2182). dryRun 이면 같은 검사·판정으로 view 만 돌려주고 행·이벤트·담당은 바꾸지 않는다(잠그지도
   * 않는다).
   */
  public IssueWorkflowView start(long issueId, long workflowId, boolean dryRun, long actorId) {
    return start(issueId, workflowId, dryRun, actorId, Set.of());
  }

  /**
   * {@link #start(long, long, boolean, long)} 와 같되 시작 단계·담당을 고를 수 있다(WP-2911) — 끝난 실행·실행 없는 이슈를 원하는
   * 단계에서 다시 돌리려고. startNode 가 null·빈 글이고 assigneeIds 가 null·빈 목록이면 지금 시작과 똑같다(시작 규칙 경로).
   *
   * <p>검사 순서: 쓰기 권한 → 닫힌 이슈 → 정의·꺼짐·게시 → 수동 시작 트리거 → 이미 활성 409 → 시작 단계 422 → 관리자 403 → 담당 422. 모든
   * 검사는 담당 반영보다 먼저라 거절되면 아무것도 남지 않는다. dryRun 도 같은 판정이다.
   *
   * @param startNode 시작할 task 노드 키(없으면 시작 규칙이 정한다). 시작 규칙이 닿지 않는 노드는 프로젝트 관리자만 고른다
   * @param assigneeIds 머무는 노드의 담당(그 노드 역할 후보 안이어야 한다, 중복은 한 번)
   */
  public IssueWorkflowView start(
      long issueId,
      long workflowId,
      boolean dryRun,
      long actorId,
      String startNode,
      List<Long> assigneeIds) {
    return startDirect(issueId, workflowId, dryRun, actorId, Set.of(), startNode, assigneeIds);
  }

  /**
   * {@link #start(long, long, boolean, long)} 와 같되, 같은 트랜잭션에서 앞선 담당 교체가 이미 ASSIGNED 를 보낸 사람을 시작 노드
   * 진입의 「이미 알림 받은 사람」에 더한다(「지정하고 바로 시작」 — 원장 R3 진입당 ASSIGNED 하나). 담당 계산·워크플로우가 넣은 사람(added)에는 섞지
   * 않는다.
   *
   * <p>검사 순서: 쓰기 권한 → 닫힌 이슈 → 정의 없음 → 꺼짐 → 게시 없음 → 수동 시작 트리거 없음 422 → 이미 활성 → 시작 규칙.
   *
   * @param alreadyNotified 앞선 담당 교체로 이미 ASSIGNED 를 받은 사람
   */
  IssueWorkflowView start(
      long issueId, long workflowId, boolean dryRun, long actorId, Set<Long> alreadyNotified) {
    return startDirect(issueId, workflowId, dryRun, actorId, alreadyNotified, null, null);
  }

  /** 사람이 고른 시작의 본문 — 쓰기 권한·잠금·정의·수동 트리거를 본 뒤 시작 본체로 넘긴다(시작 단계·담당은 그대로 전달, WP-2911). */
  private IssueWorkflowView startDirect(
      long issueId,
      long workflowId,
      boolean dryRun,
      long actorId,
      Set<Long> alreadyNotified,
      String startNode,
      List<Long> assigneeIds) {
    IssueRow seen = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    // 사람이 고른 시작은 쓰기 권한(구성원)을 본다.
    ProjectRow project = writableProject(seen, actorId);
    IssueRow issue = lockUnlessDryRun(seen, dryRun);
    Published published = published(issue, project, workflowId, dryRun, false);
    authorizeDirectStart(published.model());
    return start(
        project, issue, published, dryRun, actorId, alreadyNotified, false, startNode, assigneeIds);
  }

  /**
   * 트리거로 시작한다(WP-2182) — 이슈 생성·라벨 추가·상태 변경 트리거가 부른다(담당 지정 자동 시작은 {@link #startIfStillStartable}).
   * 사람이 고른 시작이 아니므로 「수동 시작 트리거가 있어야 한다」 검사({@link #authorizeDirectStart})와 actorId 의 구성원(쓰기 권한) 확인을
   * 하지 않고(시스템 시작 — actorId 는 기록만 한다), 그 밖의 검사·판정·쓰기는 직접 시작과 같다. 어느 트리거로 시작할지(트리거가 있는지·거르기)는 부르는 쪽이
   * 이미 골랐다.
   *
   * <p>사건 자체(담당 지정·생성·라벨·상태 변경)가 이미 그 사람의 권한을 확인했고, 커밋 뒤 트리거는 사건 주체와 시작 권한이 어긋나도(예: 이슈 쓰기만 되는 사람)
   * 막히면 안 된다.
   *
   * @param alreadyNotified 같은 트랜잭션에서 앞선 담당 교체로 이미 ASSIGNED 를 받은 사람(없으면 빈 집합)
   */
  public IssueWorkflowView startByTrigger(
      long issueId, long workflowId, long actorId, Set<Long> alreadyNotified) {
    return startByTrigger(issueId, workflowId, actorId, alreadyNotified, false);
  }

  /**
   * 담당 지정 자동 시작용(WP-2180 리뷰 후속) — {@link #startByTrigger(long, long, long, Set)} 와 같은 트리거
   * 시작이되(WP-2182), 고른 정의가 그사이 삭제·꺼짐·게시 해제됐거나 새로 게시된 버전의 시작 조건에 더는 맞지 않으면 예외 대신 빈 값을 돌려준다. 자동 시작은
   * pick(잠금 없음)과 start 사이에 정의가 바뀔 수 있는데, 그때 던지면 같은 트랜잭션의 담당 지정·이슈 생성까지 되돌아간다 — 「자동 시작 없음」으로 넘긴다. 다른
   * 거절(배정 위반 등)은 그대로 던진다.
   *
   * @return 시작한 실행의 view, 위 이유로 시작하지 않았으면 빈 값
   */
  Optional<IssueWorkflowView> startIfStillStartable(
      long issueId, long workflowId, long actorId, Set<Long> alreadyNotified) {
    return Optional.ofNullable(startByTrigger(issueId, workflowId, actorId, alreadyNotified, true));
  }

  /**
   * 트리거 시작 본문. {@code skipMissing} 이 참이면 정의를 못 찾거나(삭제됨) 꺼졌거나 게시가 없거나 시작 조건에 맞지 않을 때 예외 대신 null 을
   * 돌려준다 — 예외를 던지고 바깥에서 잡으면 트랜잭션이 rollback-only 로 표시돼 담당 지정까지 되돌아가므로, 던지기 전에 가른다.
   */
  private IssueWorkflowView startByTrigger(
      long issueId, long workflowId, long actorId, Set<Long> alreadyNotified, boolean skipMissing) {
    IssueRow seen = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    ProjectRow project =
        projectRepository.findById(seen.projectId()).orElseThrow(IssueNotFoundException::new);
    IssueRow issue = lockUnlessDryRun(seen, false);
    Published published = published(issue, project, workflowId, false, skipMissing);
    if (published == null) {
      return null;
    }
    return start(
        project, issue, published, false, actorId, alreadyNotified, skipMissing, null, null);
  }

  /**
   * 일정 트리거 시작(WP-2185) — 일정이 방금 만든 이슈를, 회차를 고른 게시 버전({@code expectedVersionId})으로 시작한다. 시스템 시작이라
   * 시작한 사람이 없다: 실행의 started_by·이벤트 행위자·담당 지정자·이력 행위자가 모두 비어(null) 「시스템」으로 남는다(사람으로 가장하지 않는다 — 사람 결정
   * 2026-11-30). 수동 시작 트리거·구성원 확인은 하지 않는다(트리거 시작과 같다).
   *
   * <p>정의가 그사이 지워졌거나 꺼졌거나, 다른 버전이 게시됐거나(회차를 고른 버전과 다르면 그 일정이 지금도 이 분인지 알 수 없다), 시작 조건에 더는 맞지 않으면 예외
   * 대신 빈 값을 돌려준다 — 부르는 쪽이 트랜잭션을 되돌려 이슈도 남기지 않는다. 정의 행은 이슈 잠금 뒤 공유 잠금으로 읽어 커밋까지 게시·끄기와 겹치지 않는다(잠금 순서
   * 이슈 → 정의).
   *
   * @param alreadyNotified 이슈를 만들며 이미 ASSIGNED 를 받은 일정 담당자
   * @return 시작한 실행의 view, 위 이유로 시작하지 않았으면 빈 값
   */
  Optional<IssueWorkflowView> startBySchedule(
      long issueId, long workflowId, long expectedVersionId, Set<Long> alreadyNotified) {
    IssueRow seen = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    ProjectRow project =
        projectRepository.findById(seen.projectId()).orElseThrow(IssueNotFoundException::new);
    IssueRow issue = lockUnlessDryRun(seen, false);
    Published published = published(issue, project, workflowId, false, true);
    if (published == null || published.versionId() != expectedVersionId) {
      return Optional.empty();
    }
    return Optional.ofNullable(
        start(project, issue, published, false, null, alreadyNotified, true, null, null));
  }

  /** dryRun 이 아니면 이슈 행을 잠가 다시 읽는다(dryRun 은 잠그지 않고 읽은 행 그대로). */
  private IssueRow lockUnlessDryRun(IssueRow seen, boolean dryRun) {
    return dryRun
        ? seen
        : issueRepository
            .findActiveByIdForNoKeyUpdate(seen.id())
            .orElseThrow(IssueNotFoundException::new);
  }

  /** 시작할 정의의 활성 게시 버전과 그 모델. */
  record Published(long versionId, WorkflowModel model) {}

  /**
   * 시작 앞 공통 검사 — 닫힌 이슈 → 정의 없음 → 꺼짐 → 게시 없음 순으로 보고 활성 버전의 모델을 돌려준다. {@code skipMissing} 이면 정의
   * 없음·꺼짐·게시 없음에 예외 대신 null 을 돌려준다(담당 지정 자동 시작, WP-2180 리뷰 후속).
   */
  private Published published(
      IssueRow issue, ProjectRow project, long workflowId, boolean dryRun, boolean skipMissing) {
    if (IssueStatuses.isClosed(issue.status())) {
      throw WorkflowException.issueClosed();
    }
    return publishedDefinition(project, workflowId, dryRun, skipMissing);
  }

  /**
   * 정의 쪽 검사만 — 개인 프로젝트 → 정의 없음 → 꺼짐 → 게시 없음(닫힌 이슈는 보지 않는다). 시작 창 선택지 조회처럼 이슈 상태와 따로 정의를 확인할 곳이 다시
   * 쓰도록 닫힌 이슈 검사와 나눠 둔다(WP-2911). {@code dryRun} 이면 정의를 잠그지 않는다.
   */
  Published publishedDefinition(
      ProjectRow project, long workflowId, boolean dryRun, boolean skipMissing) {
    // 개인 프로젝트는 워크플로우를 지원하지 않는다(WP-2638) — 사람이 고른 시작은 400, 자동·트리거·일정 시작(skipMissing)은 조용히 시작하지
    // 않는다(던지면 같은 트랜잭션의 이슈 생성·담당 지정까지 되돌아간다). 진행 중이던 실행에는 영향이 없다(시작 앞 검사일 뿐).
    if (project.isPersonal()) {
      if (skipMissing) {
        return null;
      }
      throw WorkflowException.personalProject();
    }
    // 실제 시작은 이슈 잠금 뒤 정의를 공유 잠금으로 읽어 숨김 삭제와 겹치지 않게 한다(WP-2180, 잠금 순서 이슈 → 정의).
    // dryRun 은 잠그지 않으므로 지운 정의만 걸러 낸다.
    Optional<WorkflowRow> found =
        dryRun
            ? workflowRepository.findById(workflowId).filter(w -> w.deletedAt() == null)
            : workflowRepository.lockByIdForShare(workflowId);
    Optional<WorkflowRow> inProject = found.filter(w -> w.projectId() == project.id());
    if (inProject.isEmpty() && skipMissing) {
      return null;
    }
    WorkflowRow workflow = inProject.orElseThrow(WorkflowException::notFound);
    // 자동 시작은 pick(잠금 없음)과 이 잠금 사이에 정의가 꺼지거나 새로 게시될 수 있다(WP-2180 리뷰 후속) — 그때도 예외 대신 건너뛰어
    // 담당 지정이 남게 한다. 던지기 전에 판정해야 트랜잭션이 rollback-only 로 찍히지 않는다.
    if (skipMissing && (!workflow.enabled() || workflow.activeVersionId() == null)) {
      return null;
    }
    if (!workflow.enabled()) {
      throw WorkflowException.disabled();
    }
    if (workflow.activeVersionId() == null) {
      throw WorkflowException.notPublishedForStart();
    }
    long versionId = workflow.activeVersionId();
    // 워크플로우 행이 RLS 로 보였으므로 그 활성 버전도 이 테넌트의 것이다 — 그 뒤에만 캐시를 쓴다.
    return new Published(versionId, model(versionId));
  }

  /**
   * 사람이 고른 시작만의 검사 — 활성 게시본에 수동 시작 트리거가 없으면 422 WORKFLOW_NO_MANUAL_TRIGGER(WP-2182). 트리거 키가 없는 옛
   * 게시본은 수동 시작을 가진 것으로 읽혀({@link WorkflowModel#effectiveTriggers}) 지금처럼 시작된다. 트리거 시작은 부르지 않는다.
   */
  private static void authorizeDirectStart(WorkflowModel model) {
    if (!model.hasTrigger(TriggerKind.MANUAL)) {
      throw WorkflowException.noManualTrigger();
    }
  }

  /**
   * 시작 본체 — 앞 검사를 지난 뒤: 이미 활성 → 시작 계획({@link #planStart}: 시작 규칙 또는 고른 단계) → 쓰기(dryRun 이면 view 만).
   * {@code skipMissing} 이면 시작 조건에 맞지 않을 때 예외 대신 null 을 돌려준다. 시작 규칙 경로와 고른 단계 경로가 같은 쓰기·가드(이슈 잠금·활성
   * 실행 확인·부분 유일 색인)를 쓴다(WP-2911).
   *
   * @param startNode 고른 시작 단계(트리거·일정 시작은 null)
   * @param assigneeIds 고른 담당(트리거·일정 시작은 null)
   */
  private IssueWorkflowView start(
      ProjectRow project,
      IssueRow issue,
      Published published,
      boolean dryRun,
      Long actorId,
      Set<Long> alreadyNotified,
      boolean skipMissing,
      String startNode,
      List<Long> assigneeIds) {
    long versionId = published.versionId();
    WorkflowModel model = published.model();
    if (runRepository.findActiveByIssue(issue.id()).isPresent()) {
      throw WorkflowException.alreadyActive();
    }
    WorkflowVersionRef version =
        workflowRepository.findVersionRefById(versionId).orElseThrow(WorkflowException::notFound);
    RunRoleMembers members =
        assignmentLookup.membersOf(
            model, memberLookup.activeMembersOf(project.id()), version.workflowId());
    List<Long> issueAssignees = issueAssignees(issue.id());

    StartPlan plan =
        planStart(
            project,
            issue,
            model,
            members,
            issueAssignees,
            actorId,
            startNode,
            assigneeIds,
            skipMissing);
    if (plan == null) {
      return null;
    }
    StartMatch match = plan.match();
    Route route = plan.route();
    List<Long> next = plan.assignees();
    // 안전망(WP-2482, 이동과 같은 규칙): 검사 대상(plan.toCheck) 중 꺼졌거나 새 작업을 안 받는 AI 가 있으면 아무것도 쓰기 전에 거절한다.
    // end·한도로 담당을 무시했으면 보지 않는다. dryRun 도 같은 판정이다.
    if (actorId != null && !route.limitExceeded() && !plan.toCheck().isEmpty()) {
      assigneeAvailabilityGuard.check(
          actorId, model.nodes().get(route.stopNode()), plan.toCheck(), issueAssignees);
    }
    // 이미 이슈 담당이던 사람은 사람이 넣은 것이라 워크플로우 것으로 적지 않는다(설계 §6).
    List<Long> added = minus(next, issueAssignees);
    String status = statusOf(model, route);
    String startKey = startNodeKey(model);
    Instant now = now();

    if (dryRun) {
      return views.build(
          dryRunSnapshot(
              version, model, members, issue, route, startKey, match, next, added, status, now));
    }

    writer.applyAssignees(actorId, project, issue, Set.copyOf(added), Set.of());
    RunRow run =
        runRepository
            .insertRun(issue.id(), versionId, status, route.stopNode(), "{}", actorId, now)
            .orElseThrow(WorkflowException::alreadyActive);
    if (RunState.COMPLETED.equals(status)) {
      // 시작하자마자 end 에 닿았다 — 끝난 시각을 남긴다. insertRun 은 ended_at 을 받지 않아(Task 1 저장소) 비교 갱신을 한 번 더
      // 쓰므로 revision 이 1 이 된다. 끝난 실행이라 이 revision 으로 이동할 일이 없고, 드문 경로에 저장소 계약을 넓히지 않으려고
      // 이대로 둔다(설계 §16 빌더 결정). 같은 트랜잭션에서 이슈 행을 잠근 채 방금 넣은 행이라 갱신은 늘 1 행이다.
      runRepository.compareAndAdvance(run.id(), 0, status, route.stopNode(), "{}", now);
    }
    writer.event(
        run.id(),
        WorkflowRunWriter.RUN_STARTED,
        WorkflowRunWriter.map(
            "workflowId", version.workflowId(),
            "versionNo", version.versionNo(),
            "startIndex", match.index(),
            "to", match.to(),
            "matched", match.matched(),
            "added", added,
            // 시작 단계를 사람이 골랐는지(WP-2911) — 고른 단계면 startIndex 는 -1 이다.
            "chosenNode", plan.chosenNode()),
        actorId,
        now);
    writer.enter(
        new WorkflowRunWriter.Entry(
            run.id(),
            issue.id(),
            model,
            List.of(),
            startKey,
            null,
            route,
            next,
            added,
            match.matched(),
            List.of(),
            actorId,
            now,
            union(added, alreadyNotified)));
    // 버전 ref·모델·구성원은 위에서 읽은 것을 그대로 쓴다(쓰기로 바뀌지 않는다).
    return views.build(
        snapshot(
            issue,
            runRepository.findRun(run.id()).orElseThrow(),
            version.workflowId(),
            version.versionNo(),
            model,
            members));
  }

  /**
   * 시작 계획(WP-2911) — 머무를 곳(매치·route)과 그 담당. 쓰기는 이 계획만 보고 한다.
   *
   * @param match 시작 줄 매치. 고른 단계면 index -1·매치한 사람 없음
   * @param route 시작 노드부터의 경로(머무는 노드·지난 decision·한도 초과)
   * @param assignees 머무는 노드의 담당(end·한도면 빈 목록)
   * @param chosenNode 사람이 시작 단계를 골랐는지(RUN_STARTED 의 chosenNode)
   * @param toCheck 가용성 검사 대상 — 실제 담당 중 요청이 명시한 사람 ∪ (고른 단계 경로면) 서버가 후보에서 자동으로 고른, 이슈 담당이 아니던 사람. 규칙
   *     경로의 자동 배정은 보지 않는다(WP-2482)
   */
  record StartPlan(
      StartMatch match,
      Route route,
      List<Long> assignees,
      boolean chosenNode,
      List<Long> toCheck) {}

  /** 가용성 검사 대상을 가린다 — 담당(next) 중 요청이 명시한 사람, 고른 단계면 이슈 담당이 아니던 사람도 더한다. */
  private static List<Long> availabilityTargets(
      List<Long> next, List<Long> requested, List<Long> issueAssignees, boolean chosenNode) {
    return next.stream()
        .filter(id -> requested.contains(id) || (chosenNode && !issueAssignees.contains(id)))
        .toList();
  }

  /**
   * 시작 규칙 매치 — 주어진 담당 기준으로 유형·라벨까지 읽어 시작 줄을 고른다. 시작 계획({@link #planStart})과 시작 창 기본값({@link
   * #startOptions})이 같은 호출을 쓰게 한 곳에 둔다.
   */
  private Optional<StartMatch> ruleMatch(
      WorkflowModel model, IssueRow issue, RunRoleMembers members, Collection<Long> assignees) {
    return WorkflowRouting.start(
        model,
        assignees,
        members,
        vocabularyLookup.issueTypeNames(issue),
        vocabularyLookup.issueLabelsFor(model, issue));
  }

  /**
   * 시작 계획을 세운다(WP-2911) — 판정만 하고 쓰지 않는다. 고른 단계가 있으면: 고를 수 있는 노드인지(422 START_NODE_INVALID) → 시작 규칙이
   * 닿지 않는 노드면 관리자인지(403 NOT_MANAGER) → 담당({@link AssigneeResolution#forChosen}). 없으면 지금 시작 규칙
   * 그대로이고, assigneeIds 가 있으면 머무는 task 노드의 후보 안이어야 하며 그 사람들이 담당이다(end·한도면 무시).
   *
   * @param actorId 시작한 사람(일정 시작은 null — 고른 단계가 없으므로 관리자 판정에 쓰이지 않는다)
   * @param skipMissing 시작 규칙에 맞지 않으면 예외 대신 null(자동 시작 경합)
   * @return 계획. 시작 규칙에 맞지 않고 skipMissing 이면 null
   */
  StartPlan planStart(
      ProjectRow project,
      IssueRow issue,
      WorkflowModel model,
      RunRoleMembers members,
      List<Long> issueAssignees,
      Long actorId,
      String startNode,
      List<Long> assigneeIds,
      boolean skipMissing) {
    List<Long> requested = AssigneeResolution.distinct(assigneeIds);
    if (startNode != null && !startNode.isBlank()) {
      Node node = model.nodes().get(startNode);
      if (!StartChoice.isChoosable(node)) {
        throw WorkflowException.startNodeInvalid();
      }
      // 시작 규칙으로도 닿는 단계는 누구나 고른다 — 규칙 밖 단계는 흐름을 건너뛰는 것이라 관리자만.
      if (!StartChoice.ruleTargets(model).contains(startNode)
          && (actorId == null || !isManager(project, actorId))) {
        throw WorkflowException.notManagerToStartAt();
      }
      Resolution chosen = AssigneeResolution.forChosen(node, requested, issueAssignees, members);
      if (requested.isEmpty() && chosen.violation() != null) {
        chosen = queueDefaultStart(model, issue, members, issueAssignees, startNode).orElse(chosen);
      }
      if (chosen.violation() != null) {
        throw WorkflowException.fromViolation(chosen.violation());
      }
      // 고른 노드는 task 라 route 는 그 노드에 그대로 멈춘다(지난 decision 없음).
      Route route = WorkflowRouting.route(model, startNode, chosen.assignees(), Map.of(), members);
      return new StartPlan(
          new StartMatch(-1, startNode, List.of(), false),
          route,
          chosen.assignees(),
          true,
          availabilityTargets(chosen.assignees(), requested, issueAssignees, true));
    }

    // 시작 단계 없이 담당만 주면 그 담당도 시작 규칙에 맞춘다(담당 없는 이슈에 lead 만 넘겨도 lead 규칙으로 시작).
    // 지금 이슈 담당 뒤에 요청 순서대로 중복 없이 잇는다 — 담당을 안 줬으면 이슈 담당 그대로라 달라지는 것이 없다.
    List<Long> matchAssignees = issueAssignees;
    if (!requested.isEmpty()) {
      Set<Long> merged = new LinkedHashSet<>(issueAssignees);
      merged.addAll(requested);
      matchAssignees = List.copyOf(merged);
    }
    Optional<StartMatch> startMatch = ruleMatch(model, issue, members, matchAssignees);
    // 새로 게시된 버전의 시작 조건에 더는 맞지 않으면 자동 시작은 건너뛴다(위와 같은 경합, 리뷰 후속).
    if (startMatch.isEmpty() && skipMissing) {
      return null;
    }
    StartMatch match = startMatch.orElseThrow(WorkflowException::noStartMatch);
    Route route = WorkflowRouting.route(model, match.to(), match.matched(), Map.of(), members);
    Node stop = route.limitExceeded() ? null : model.nodes().get(route.stopNode());
    Resolution resolution =
        !requested.isEmpty() && stop != null && NodeTypes.isTask(stop)
            // 담당을 골랐으면 머무는 노드 후보 안 검사만 하고 그 사람들이 담당이다(매치·이슈 담당보다 앞선다).
            ? AssigneeResolution.forChosen(stop, requested, issueAssignees, members)
            : AssigneeResolution.forStart(model, match, route, issueAssignees, members);
    if (resolution.violation() != null) {
      throw WorkflowException.fromViolation(resolution.violation());
    }
    return new StartPlan(
        match,
        route,
        resolution.assignees(),
        false,
        availabilityTargets(resolution.assignees(), requested, issueAssignees, false));
  }

  /**
   * 고른 단계가 시작 규칙의 유형·라벨 대기열 도착 단계와 같고 담당을 주지 않았으면 규칙 시작({@link AssigneeResolution#forStart})과 같게 빈
   * 담당 시작을 허용한다(WP-2911 리뷰 후속). 왜: 시작 창은 그 경우 기본값으로 단계만·빈 담당을 주는데(WP-2186 대기열), 그대로 보내면 고른 단계 경로가
   * 후보 둘 이상에서 422 ASSIGNEE_REQUIRED 로 막혀 「기본값으로 바로 시작」이 안 된다. 그 밖이면 원래 판정을 그대로 돌려준다.
   */
  private Optional<Resolution> queueDefaultStart(
      WorkflowModel model,
      IssueRow issue,
      RunRoleMembers members,
      List<Long> issueAssignees,
      String startNode) {
    return ruleMatch(model, issue, members, issueAssignees)
        .filter(StartMatch::byTypeOrLabel)
        .flatMap(
            match -> {
              Route route =
                  WorkflowRouting.route(model, match.to(), match.matched(), Map.of(), members);
              return route.limitExceeded() || !startNode.equals(route.stopNode())
                  ? Optional.empty()
                  : Optional.of(
                      AssigneeResolution.forStart(model, match, route, issueAssignees, members));
            });
  }

  /**
   * 시작 창의 선택지·기본값(WP-2911) — 읽기 전용. 읽을 수 있는 프로젝트·같은 프로젝트·켜짐·게시·수동 시작 트리거를 시작과 같은 예외로 확인한다(닫힌 이슈·진행
   * 중 실행은 막지 않는다 — 창을 열어 보는 것뿐이다). nodes 는 고를 수 있는 모든 task 노드이고 managerOnly 는 시작 규칙이 닿지 않는 단계다.
   * 기본값은 시작 규칙({@link WorkflowRouting#start})이 정한 단계·담당(유형·라벨 줄이 빈 담당으로 시작하는 대기열이면 빈 채), 매치가 없으면 첫
   * 시작 줄 도착 단계와 후보 첫 사람이다. 머무는 곳이 고를 수 없는 노드(end·한도 등)면 기본값은 비운다.
   */
  @Transactional(readOnly = true)
  public StartOptionsView startOptions(long issueId, long workflowId, long actorId) {
    IssueRow issue = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    ProjectRow project = readableProject(issue, actorId);
    Published published = publishedDefinition(project, workflowId, true, false);
    WorkflowModel model = published.model();
    authorizeDirectStart(model);
    WorkflowVersionRef version =
        workflowRepository
            .findVersionRefById(published.versionId())
            .orElseThrow(WorkflowException::notFound);
    // 시작 본체와 같은 구성원 표 — 후보가 시작 검사(forChosen)와 어긋나지 않게 한다.
    RunRoleMembers members =
        assignmentLookup.membersOf(
            model, memberLookup.activeMembersOf(project.id()), version.workflowId());
    List<Long> issueAssignees = issueAssignees(issue.id());

    Set<String> ruleTargets = StartChoice.ruleTargets(model);
    List<Node> choosable = StartChoice.choosableNodes(model);
    Set<Long> ids = new LinkedHashSet<>();
    choosable.forEach(n -> ids.addAll(members.nodeIds(n)));
    Map<Long, UserSummary> users = views.users(ids);

    List<StartOptionsView.StartNodeOption> nodes =
        choosable.stream()
            .map(
                n ->
                    new StartOptionsView.StartNodeOption(
                        n.key(),
                        n.name(),
                        n.type(),
                        n.roleKey(),
                        !ruleTargets.contains(n.key()),
                        WorkflowRunViews.summaries(members.nodeIds(n), users)))
            .toList();

    // 기본값 — 시작 규칙이 정할 단계·담당.
    String defaultNode = null;
    List<Long> defaultAssignees = List.of();
    boolean ruleStart = false;
    Optional<StartMatch> startMatch = ruleMatch(model, issue, members, issueAssignees);
    Route route = null;
    StartMatch match = null;
    if (startMatch.isPresent()) {
      match = startMatch.get();
      route = WorkflowRouting.route(model, match.to(), match.matched(), Map.of(), members);
    } else if (!model.start().isEmpty()) {
      // 맞는 시작 줄이 없으면 첫 시작 줄의 도착 단계를 빈 기준으로 따라간다.
      route = WorkflowRouting.route(model, model.start().get(0).to(), List.of(), Map.of(), members);
    }
    Node stop = route == null || route.limitExceeded() ? null : model.nodes().get(route.stopNode());
    if (StartChoice.isChoosable(stop)) {
      defaultNode = stop.key();
      Resolution resolution =
          match == null
              ? null
              : AssigneeResolution.forStart(model, match, route, issueAssignees, members);
      List<Long> pool = members.nodeIds(stop);
      boolean ok = resolution != null && resolution.violation() == null;
      boolean assigned = ok && !resolution.assignees().isEmpty();
      boolean queueStart = ok && match.byTypeOrLabel();
      // 규칙 시작이 기본값과 같은 결과를 낼 때만 참 — 담당을 정했거나, 유형·라벨 줄 대기열이라 빈 담당으로 시작하는 경우.
      ruleStart = assigned || queueStart;
      if (assigned) {
        defaultAssignees = resolution.assignees();
      } else if (!queueStart && !pool.isEmpty()) {
        // 유형·라벨 줄 시작은 담당을 못 정하면 빈 담당으로 시작한다(WP-2186 대기열) — 후보 첫 사람을 권하지 않는다.
        // 그 밖(위반·매치 없음·빈 담당)은 후보 첫 사람을 권한다.
        defaultAssignees = List.of(pool.get(0));
      }
    }
    return new StartOptionsView(
        version.workflowId(),
        isManager(project, actorId),
        nodes,
        defaultNode,
        defaultAssignees,
        ruleStart);
  }

  // ───────────────────────── 빈 노드 채우기 ─────────────────────────

  /**
   * 빈 담당 노드 채우기(WP-2186) — 유형·라벨 줄 시작이 담당을 정하지 못해 빈 채로 머무는 노드 방문에, 이번 담당 교체로 새로 이슈 담당이 된 그 노드 역할
   * 구성원을 노드 담당으로 넣고 노드 진입처럼 깨운다. 담당 교체 리스너({@link WorkflowAutoStartService#on})가 이슈 행을 잠근 같은 트랜잭션에서
   * 부른다 — 잠금 순서(이슈 → 구성원 → 실행)는 그대로다.
   *
   * <p>채우지 않는 경우(지금 동작 그대로): 활성 실행이 없거나 멈춤(SUSPENDED — 사람 조치가 먼저. 다만 「담당 없음」(UNASSIGNED) 멈춤은 담당을 넣는
   * 것이 곧 그 조치라 멈춤을 풀고 채운다, WP-3243), 지금 방문이 ACTIVE·빈 담당이 아니거나(노드 담당은 이동이 정한다), 노드가
   * agent_task·human_task 가 아니거나, 새로 더한 사람 중 그 역할 구성원이 없을 때.
   *
   * @param added 이번 교체로 새로 이슈 담당이 된 사람
   * @param actorId 담당을 넣은 사람 — 실행 이벤트·진입 이벤트의 행위자
   * @return 채웠으면 true
   */
  public boolean fillEmptyNode(long issueId, Set<Long> added, long actorId) {
    if (added == null || added.isEmpty()) {
      return false;
    }
    // 싼 판정부터 — 담당 교체마다 지나는 길이고 대부분의 이슈에는 활성 실행이 없다.
    RunRow run = runRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null) {
      return false;
    }
    // 「담당 없음」(UNASSIGNED)으로 멈춘 실행(WP-3243)은 AI 를 다시 넣은 이번 교체가 곧 조치라 채울 수 있다 — 채울 게 확실해진 뒤 풀어야 해서
    // (채우지 못한 채 풀면 빈 담당으로 RUNNING 이 된다) 여기서는 판정만 하고 풀기는 채우기 직전에 한다. 다른 까닭의 멈춤은 그대로 둔다.
    boolean suspended = RunState.SUSPENDED.equals(run.status());
    if (!suspended
        && !RunState.RUNNING.equals(run.status())
        && !RunState.WAITING.equals(run.status())) {
      return false;
    }
    // 닫힌 이슈에는 활성 실행이 남아 있을 수 있다(MoveRules 도 issueClosed 를 본다) — 담당을 넣어도 빈 노드를 채우거나
    // AI 를 깨우지 않는다. 자동 시작(WorkflowAutoStartService.pick)이 닫힌 이슈를 건너뛰는 것과 같은 기준.
    IssueRow issue = issueRepository.findById(issueId).orElse(null);
    if (issue == null || IssueStatuses.isClosed(issue.status())) {
      return false;
    }
    List<NodeRunRow> visits = runRepository.findNodeRuns(run.id());
    if (visits.isEmpty()) {
      return false;
    }
    NodeRunRow visit = visits.getLast();
    // 멈춘 실행은 나중에 풀 바로 이 방문이 「담당 없음」 멈춤인지 본다 — 방문을 한 번만 읽어 판정과 풀기가 같은 방문을 가리키게 한다.
    boolean resumeFirst = false;
    if (suspended) {
      // 싼 조건(방문 FAILED·빈 담당·AI 작업 단계)부터 거른 뒤에야 멈춤 이벤트를 읽는다(unassignedSuspended 는 이벤트 조회).
      if (!RunState.NODE_FAILED.equals(visit.status()) || !visit.assigneeIds().isEmpty()) {
        return false;
      }
      if (!WorkflowAgentWorkBridge.isAgentTask(
          model(run.versionId()).nodes().get(visit.nodeKey()))) {
        return false;
      }
      resumeFirst = agentWorkBridge.unassignedSuspended(run, visit);
      if (!resumeFirst) {
        return false;
      }
    }
    // 풀기 전의 멈춘 방문은 FAILED 다 — 풀면 ACTIVE 가 되므로 그 경우만 FAILED 를 받는다.
    if (!(resumeFirst ? RunState.NODE_FAILED : RunState.NODE_ACTIVE).equals(visit.status())
        || !visit.nodeKey().equals(run.currentNode())
        || !visit.assigneeIds().isEmpty()) {
      return false;
    }
    WorkflowModel model = model(run.versionId());
    Node node = model.nodes().get(visit.nodeKey());
    if (node == null || !NodeTypes.isTask(node)) {
      return false;
    }
    WorkflowVersionRef version =
        workflowRepository.findVersionRefById(run.versionId()).orElse(null);
    if (version == null) {
      return false;
    }
    RunRoleMembers members =
        assignmentLookup.membersOf(
            model, memberLookup.activeMembersOf(issue.projectId()), version.workflowId());
    // 이슈 담당 순서와 무관하게 노드 후보 순서(활성 구성원 조회 순서)로 고른다 — 시작·이동의 담당 순서와 같은 기준.
    List<Long> ids = members.nodeIds(node).stream().filter(added::contains).toList();
    if (ids.isEmpty()) {
      return false;
    }
    Instant now = now();
    if (resumeFirst) {
      // 채울 수 있음이 확인됐으니 멈춤을 푼다(방문 ACTIVE·실행 RUNNING·revision+1) — 이어서 채우기가 RUNNING 실행처럼 돈다.
      run =
          agentWorkBridge
              .resumeUnassigned(
                  run, visit, WorkflowAgentWorkBridge.ResumeVia.ISSUE_ASSIGN, actorId, now)
              .run();
    }
    // 방문을 먼저 채운다(빈 ACTIVE 방문만 갱신하는 조건부 UPDATE) — 채우지 못하면 아무것도 바꾸지 않고 끝낸다.
    if (!runRepository.fillNodeRunAssignees(visit.id(), ids)) {
      if (resumeFirst) {
        // 풀어 둔 뒤라 되돌리지 않으면 빈 담당으로 RUNNING 이 남는다 — 이슈 행을 잠근 뒤라 일어나지 않아야 하는 경우.
        throw staleNow(run);
      }
      return false;
    }
    // 그다음 revision 을 올린다(같은 노드·status·context) — 담당이 바뀐 view 로만 이동하게, 낡은 expectedRevision 은 409 로
    // 막는다. 이슈 행을 잠근 채라 0 행은 오지 않지만, 오면 채운 방문이 낡은 revision 과 함께 남지 않게 예외로 되돌린다.
    if (!runRepository.compareAndAdvance(
        run.id(), run.revision(), run.status(), run.currentNode(), run.contextJson(), null)) {
      throw staleNow(run);
    }
    writer.event(
        run.id(),
        WorkflowRunWriter.NODE_ASSIGNEES_FILLED,
        // nodeRunId — 기다림 시각(재할당·반응 없음)을 채운 때부터 세려고 이 방문에 묶는다(WP-3243).
        WorkflowRunWriter.map("node", visit.nodeKey(), "nodeRunId", visit.id(), "assignees", ids),
        actorId,
        now);
    // 깨우기는 노드 진입과 같은 길(WorkflowAgentWorkBridge.onNodeEntered)을 쓴다 — 담당 교체는 활성 실행이 있어 깨우기·「시작 전」 작업을
    // 이미 껐다. 새로 넣은 사람은 이번 교체로 ASSIGNED 알림을 받았으므로 이미 알림 받은 사람으로 넘겨 알림이 겹치지 않게 한다.
    writer.nodeEntered(
        run.id(),
        issueId,
        visit.nodeKey(),
        node.type(),
        ids,
        actorId,
        Set.copyOf(ids),
        // 새로 넣은 담당은 이미 ASSIGNED 로 알림을 받았고 알림 받은 사람이 곧 전체 대상이라 받을 사람이 남지 않는다 — 차례 알림은 끈다(WP-2267)
        false,
        // 차례 알림을 끄므로 행위자 제외 여부는 쓰이지 않는다
        false,
        // WP-2711: 이동이 아니라 앞 노드를 모르므로 「→ 지금 노드」
        WorkflowHandoffNote.arrivedAt(WorkflowMigrationCheck.nodeName(node, node.key())));
    return true;
  }

  // ───────────────────────── 이동 ─────────────────────────

  /**
   * 409 STALE — 실행을 다시 읽어 지금 노드·revision 을 싣는다(코드 리뷰 R29).
   *
   * <p>왜: 비교 갱신이 0 행이면 손에 든 run 은 이미 옛 값이다. 옛 값을 주면 요청자가 그 revision 으로 다시 보내 또 STALE 을 받는다. 다시 읽지
   * 못하면(그사이 지워짐 등) 손에 든 값으로 응답한다.
   */
  WorkflowException staleNow(RunRow run) {
    RunRow now = runRepository.findRun(run.id()).orElse(run);
    return WorkflowException.fromViolation(MoveViolation.stale(now.currentNode(), now.revision()));
  }

  /**
   * 노드 이동(설계 §7). 겨눈 실행(요청의 runId, 없으면 지금 실행)·key·요청자의 재시도는 저장한 첫 응답을 그대로, 다른 요청자의 같은 key 는 409
   * STALE. 옛 실행을 겨눈 새 key 는 받지 않는다(409 STALE). 성공 응답만 멱등 저장한다.
   */
  public IssueWorkflowView move(long issueId, MoveRequest req, long actorId) {
    // 1. 이슈 읽기(404)·쓰기(403) → 이슈 행 잠금
    IssueRow seen = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    ProjectRow project = writableProject(seen, actorId);
    IssueRow issue =
        issueRepository
            .findActiveByIdForNoKeyUpdate(seen.id())
            .orElseThrow(IssueNotFoundException::new);

    // 2. 실행 = 활성, 없으면 가장 최근
    RunRow run =
        currentRun(issue.id())
            .orElseThrow(() -> WorkflowException.fromViolation(MoveViolation.notActive()));

    // 3. 멱등 — 판정보다 먼저(끝난 뒤의 재시도도 첫 결과를 받게). 요청이 겨눈 실행 하나에서만 찾는다(리뷰 후속 R40).
    // 왜 이슈 전체가 아니라 겨눈 실행: AI 는 key 를 결정적으로 만들어 실행 A 에서 쓴 key 를 실행 B 에서 다시 쓴다. 이슈 전체에서 찾으면 같은
    // 요청자는 A 의 응답을 받고 B 는 움직이지 않으며, 다른 요청자는 맞는 revision 이어도 늘 STALE 이다.
    // runId 가 없거나 지금 실행이면 지금 실행을 겨눈 것이다(하위 호환). 옛 실행을 겨누면 그 실행의 첫 응답을 돌려주는 재시도만 받는다 — A 를 끝낸
    // 이동의 응답을 잃은 사이 B 가 시작돼도 재시도가 B 의 새 이동이 되지 않게. 다른 이슈의 runId·없는 runId 는 존재를 드러내지 않게 404 가 아니라
    // 같은 STALE 이다(실행의 issue_id 를 비교한다).
    boolean targetsCurrent = req.runId() == null || req.runId() == run.id();
    if (!targetsCurrent
        && runRepository.findRun(req.runId()).filter(r -> r.issueId() == issue.id()).isEmpty()) {
      // 이 이슈의 실행이 아니다 — 다른 이슈의 실행 멱등 응답을 읽거나 존재를 알아내지 못하게 STALE.
      throw staleNow(run);
    }
    long targetRunId = targetsCurrent ? run.id() : req.runId();
    Optional<IdempotentRow> stored =
        runRepository.findIdempotent(targetRunId, req.idempotencyKey());
    if (stored.isPresent()) {
      // 요청자를 모르면(탈퇴 등) 다른 요청자로 본다. STALE 은 지금 실행 기준의 노드·revision 을 싣는다.
      if (!Objects.equals(stored.get().actorId(), actorId)) {
        throw staleNow(run);
      }
      return objectMapper.readValue(stored.get().responseJson(), IssueWorkflowView.class);
    }
    if (!targetsCurrent) {
      // 옛 실행을 겨눈 새 이동 — 요청자가 본 실행이 이미 지나갔으니 지금 실행 기준으로 다시 보게 한다.
      throw staleNow(run);
    }
    // WP-2347: 반응 없음으로 멈춘 방문의 담당 AI 가 이동하면 멈춤이 근거를 잃는다 — 판정(revision·멈춤 검사) 전에 풀고 푼 뒤 revision 으로
    // 이어 간다(보고가 먼저 풀어 준 직후의 낡은 revision 도 좁게 받는다). 이동이 다른 까닭으로 거절되면 트랜잭션이 풀림까지 되돌린다.
    // 멈춘 실행이거나 revision 이 낡은 RUNNING 일 때만 물어 보통 이동은 추가 조회가 없다.
    RunRow target = run;
    MoveRequest effective = req;
    if (RunState.SUSPENDED.equals(run.status())
        || (RunState.RUNNING.equals(run.status()) && req.expectedRevision() < run.revision())) {
      Integer revision =
          agentWorkBridge.prepareMove(
              issue.id(), run, req.fromNode(), req.expectedRevision(), actorId);
      if (revision != null) {
        if (RunState.SUSPENDED.equals(run.status())) {
          target = runRepository.findRun(run.id()).orElse(run); // 푼 뒤의 실행 모습
        }
        effective = req.withExpectedRevision(revision);
      }
    }
    return advance(
        project,
        issue,
        target,
        effective,
        new MoveActor(actorId, isManager(project, actorId)),
        null);
  }

  /**
   * 이슈 챗 사람 글을 질문 대기 노드의 답으로 받아 {@code answered} 이동을 한다(WP-2093, 설계 §2). 질문 대기가 아니면 아무것도 쓰지 않고 빈
   * 값이다.
   *
   * <p>답으로 보는 때: 글쓴이가 프로젝트 구성원(쓰기 권한 — 아니면 「답 아님」)이고, 이슈의 활성 실행이 WAITING 이고, 지금 노드가 {@code
   * returnTo} 가 있는 human_task(질문 이동이 들어간 노드)이고 {@code answered} 결과가 있고, 글이 그 질문 글보다 뒤다(질문을 챗 글로 남기지
   * 않은 옛 댓글 질문이면 이 비교는 건너뛴다 — 배포 전부터 기다리던 실행도 챗 답으로 풀리게). 멈춤(SUSPENDED)·끝난 실행·일반 사람 노드 대기는 답이 아니다.
   *
   * <p>이동은 {@link #move} 와 같은 경로({@link #advance})로 돈다 — revision 은 잠근 실행의 지금 값, 멱등 키는 글 id 로 만든
   * {@code chat-answer-<messageId>}. 담당 검사만 챗 답 행위자로 통과시키고(override 로 적지 않는다), 의견 댓글은 만들지 않으며(답은 챗
   * 글 그 자체), {@code _qa} 에 {@code answerMessageId} 를 남긴다. 그 밖의 판정(결과·의견·담당 계산) 위반은 그대로 던진다 — 부르는 쪽이
   * 세이브포인트로 감싸 「답 아님」으로 바꾼다.
   *
   * @param body 챗 글 본문(멘션 토큰 포함 원문) — 이동 의견·{@code _qa.answer} 가 된다
   * @return 이동 뒤 실행 모습. 답이 아니면 빈 값
   */
  public Optional<IssueWorkflowView> answerFromChat(
      long issueId, long messageId, long actorId, String body) {
    IssueRow seen = issueRepository.findById(issueId).orElse(null);
    if (seen == null) {
      return Optional.empty();
    }
    ProjectRow project;
    try {
      project = writableProject(seen, actorId);
    } catch (IssueNotFoundException | ProjectNotFoundException | ProjectAccessDeniedException e) {
      // 구성원이 아니면 이동 권한이 없다 — 오류가 아니라 「답 아님」이다(글은 그대로 저장된다).
      return Optional.empty();
    }
    IssueRow issue = issueRepository.findActiveByIdForNoKeyUpdate(seen.id()).orElse(null);
    if (issue == null) {
      return Optional.empty();
    }
    // 이슈 행을 잠근 뒤 읽은 활성 실행 — 그 revision 으로 옮긴다(그사이 다른 이동이 끼지 못한다).
    RunRow run =
        runRepository
            .findActiveByIssue(issue.id())
            .filter(r -> RunState.WAITING.equals(r.status()))
            .orElse(null);
    if (run == null || run.currentNode() == null) {
      return Optional.empty();
    }
    WorkflowModel model = model(run.versionId());
    Node node = model.nodes().get(run.currentNode());
    if (node == null
        || !NodeTypes.HUMAN_TASK.equals(node.type())
        || node.returnTo() == null
        || !node.outcomes().containsKey(ANSWERED)) {
      return Optional.empty();
    }
    Long questionMessageId = pendingQuestionMessageId(readContext(run.contextJson()), node.key());
    if (questionMessageId != null && messageId <= questionMessageId) {
      return Optional.empty();
    }
    MoveRequest req =
        new MoveRequest(
            node.key(),
            ANSWERED,
            null,
            null,
            body,
            run.revision(),
            CHAT_ANSWER_KEY_PREFIX + messageId,
            run.id());
    return Optional.of(advance(project, issue, run, req, MoveActor.chatAnswer(actorId), messageId));
  }

  /**
   * 그 답 노드의 마지막 미답 질문이 챗 글로 남긴 질문 글 id — 없으면(옛 댓글 질문·질문 기록 없음) null. {@link #withQa} 가 답을 채울 항목과 같은
   * 항목을 본다.
   */
  private static Long pendingQuestionMessageId(Map<String, Object> context, String answerNode) {
    if (!(context.get(QA_KEY) instanceof List<?> qa)) {
      return null;
    }
    for (int i = qa.size() - 1; i >= 0; i--) {
      if (qa.get(i) instanceof Map<?, ?> m && isPendingQuestion(m, answerNode)) {
        return m.get("questionMessageId") instanceof Number n ? n.longValue() : null;
      }
    }
    return null;
  }

  /**
   * {@code _qa} 항목의 answer 값이 「아직 답 없음」인지 — 칸이 없거나(null) JSON null 이면 미답이다. 답 채우기({@link
   * #withQa})·챗 답의 질문 글 찾기·조회의 질문 대기 표시({@code WorkflowRunQueryService.pendingQuestion})가 같은 기준을 쓴다
   * — 한쪽만 answer:null 을 미답으로 보면 화면에는 질문이 보이는데 챗 답이 다른 항목을 채우는 어긋남이 생긴다(WP-2093 리뷰 후속).
   *
   * @param answer Map 으로 읽은 값(없으면 null) 또는 Jackson 트리 노드
   */
  static boolean isUnanswered(Object answer) {
    return answer == null || (answer instanceof JsonNode node && node.isNull());
  }

  /**
   * _qa 항목(Map)이 그 답 노드가 아직 받을 질문인지 — 답 노드가 같고 미답이며, 뒤 질문에 밀려나지({@link #SUPERSEDED_KEY}) 않았다. 같은 답
   * 노드에 미답 질문이 둘 쌓이면 답이 어느 쪽에 붙는지·화면이 어느 질문을 보이는지가 갈리므로(WP-3084 리뷰 후속 C) 답 채우기·질문 글 찾기·복구의 미답 판정이
   * 모두 이 기준을 쓴다.
   */
  static boolean isPendingQuestion(Map<?, ?> entry, String answerNode) {
    return answerNode.equals(entry.get("answerNode"))
        && isUnanswered(entry.get("answer"))
        && !Boolean.TRUE.equals(entry.get(SUPERSEDED_KEY));
  }

  /**
   * 이동 판정·쓰기 본체 — {@link #move}(화면·도구)와 {@link #answerFromChat}(챗 답)이 같이 쓴다. 이슈 행은 이미 잠갔고 run 은 겨눈
   * 지금 실행이다.
   *
   * @param answerMessageId 챗 답 이동이면 그 챗 글 id(의견 댓글을 쓰지 않고 {@code _qa.answerMessageId} 로 남긴다), 일반
   *     이동이면 null
   */
  private IssueWorkflowView advance(
      ProjectRow project,
      IssueRow issue,
      RunRow run,
      MoveRequest req,
      MoveActor actor,
      Long answerMessageId) {
    long actorId = actor.id();
    // 4~8. 판정
    Snapshot before = snapshot(project, issue, run);
    RunState state = WorkflowRunViews.stateOf(before);
    WorkflowModel model = before.model();
    Node from = state.currentNode() == null ? null : model.nodes().get(state.currentNode());
    Outcome outcome = from == null ? null : from.outcomes().get(req.outcome());
    List<MoveViolation> violations =
        MoveRules.check(from, outcome, req, state, actor, before.members());
    if (!violations.isEmpty()) {
      throw WorkflowException.fromViolation(violations.getFirst());
    }
    // 시안 첨부·답 선택지(WP-2147)는 질문 이동의 질문 글에만 붙는다 — 쓰기 전에 거른다(붙일 글이 없는데 조용히 버리지 않게).
    // 질문 이동은 MoveRules 가 의견을 필수로 보아(WP-3073) 여기 오면 질문 글이 늘 있으니, 질문이 아닌 이동만 거른다.
    boolean askMove = OutputRules.isQuestion(model, from, outcome);
    if (req.hasQuestionExtras() && !askMove) {
      throw WorkflowException.questionExtrasWithoutQuestion();
    }
    MovePlan plan = MoveRules.plan(from, outcome, req, state, before.members());
    Route route = plan.route();
    NodeRunRow leaving = WorkflowRunViews.currentVisit(before);

    // 담당(설계 §9) — 조치(onError·옮기기)와 같은 계산을 쓴다(원장 R1).
    List<Long> next = plan.resolution().assignees();
    // 안전망(WP-2482): AI 가 꺼졌거나 새 작업을 안 받는 AI 를 담당으로 명시해 넘기면 아무것도 쓰기 전에 거절한다.
    // 방문 상한 초과·도착 노드 없음이면 머무는 노드가 없어 검사하지 않는다. 요청이 명시해 확정된 담당만 보고(자동 배정은 판정하지
    // 않는다), 「이미 맡은 사람」은 이슈 담당이다(판정 규칙은 가드의 rejectReason).
    if (route.stopNode() != null && !route.limitExceeded() && req.assigneeIds() != null) {
      assigneeAvailabilityGuard.check(
          actorId,
          model.nodes().get(route.stopNode()),
          req.assigneeIds().stream().filter(next::contains).toList(),
          before.issueAssignees());
    }
    AssigneeDiff diff =
        assigneeDiff(
            before.issueAssignees(), leaving.workflowAssignedIds(), next, route.limitExceeded());
    Set<Long> add = diff.add();
    Set<Long> remove = diff.remove();
    List<Long> nextW = diff.nextWorkflowAssigned();

    Instant now = now();
    // 담당 교체 → 의견 댓글 순서: 댓글 알림(COMMENTED)의 받는 담당은 댓글을 쓸 때의 이슈 담당이라, 교체 뒤에 써야 빠지는 옛 담당이 아니라
    // 새 담당이 받는다(리뷰 후속). 둘 다 실행 행 갱신 전이라 잠금 순서(이슈 → 구성원 → 실행)는 그대로다.
    writer.applyAssignees(actorId, project, issue, add, remove);
    // 질문 이동(WP-2093): AI 의 질문은 이슈 댓글이 아니라 이슈 챗의 「답변 필요 질문」으로 남긴다 — 사람이 챗에서 질문을 보고 거기서 답하게.
    // 이 경우 node_run.comment_id 는 null 이고 질문 글 id 는 _qa 에 questionMessageId 로 남는다.
    // 질문 알림(AI_QUESTION)도 챗 글 이벤트가 낸다. 질문 결과는 의견이 필수라(WP-3073, MoveRules) 여기 오면 질문 글이 늘 있다.
    // 담당 교체 뒤에 쓰는 순서는 댓글과 같다(질문 알림이 새 담당에게 가게).
    WorkflowRunWriter.WrittenComment comment = null;
    Long questionMessageId = null;
    String questionText = null;
    if (askMove) {
      // 의견의 file:N 자리표시는 댓글처럼 본문 주소로 바꾸지 않고 챗 글 첨부로 붙이며, 그 자리는 파일 이름으로 바꾼다(깨진 링크가 남지 않게).
      // _qa.question 에도 바꾼 본문을 남긴다 — 원문의 file:N 은 저장 뒤 쓸모가 없다.
      IssueBodyImageService.ChatBody chatBody =
          bodyImageService.resolveStagedPlaceholdersForChat(
              actorId, req.comment(), IssueChatPoster.BODY_MAX);
      questionText = chatBody.body();
      // 요청의 fileIds(시안, WP-2147)를 자리표시 첨부 뒤에 붙인다 — 같은 파일을 두 번 클레임하지 않게 겹치는 id 는 한 번만. 선택지를 주면
      // 그대로 칩으로 저장하고, 안 주면(null) 서버가 커밋 뒤 질문 글에서 뽑는다(WP-1569).
      LinkedHashSet<Long> files = new LinkedHashSet<>(chatBody.fileIds());
      files.addAll(req.fileIds());
      questionMessageId =
          chatPoster.post(
              actorId,
              project.key(),
              issue.number(),
              chatBody.body(),
              true,
              List.copyOf(files),
              req.normalizedOptions());
    } else if (answerMessageId == null) {
      comment = writer.comment(actorId, issue.id(), req.comment());
    }
    // 챗 답 이동(WP-2093)은 의견 댓글을 쓰지 않는다 — 답은 챗 글 그 자체라 _qa 에 그 본문과 글 id 를 남긴다.
    Long commentId = comment == null ? null : comment.id();

    String status = statusOf(model, route);
    // _qa 에 남길 본문 — 질문 이동이면 챗 질문 글 본문, 챗 답 이동이면 답 챗 글 본문, 그 밖에는 저장된(첨부 자리 표시를 바꾼) 댓글 본문(요청
    // 원문의 file:N 은 저장 뒤 쓸모가 없다, 리뷰 후속). 의견 글을 만들지 않았으면 null.
    String qaBody;
    if (askMove) {
      qaBody = questionText;
    } else if (answerMessageId != null) {
      qaBody = req.comment();
    } else {
      qaBody = comment == null ? null : comment.body();
    }
    Map<String, Object> context =
        withQa(
            plan.context(),
            model,
            from,
            outcome,
            qaBody,
            questionMessageId,
            answerMessageId,
            actorId);
    if (!runRepository.compareAndAdvance(
        run.id(),
        run.revision(),
        status,
        route.stopNode(),
        writer.json(context),
        RunState.COMPLETED.equals(status) ? now : null)) {
      throw staleNow(run);
    }
    runRepository.completeNodeRun(
        leaving.id(),
        WorkflowRunWriter.NODE_COMPLETED,
        outcome.key(),
        outputsJson(req.outputs()),
        commentId,
        null,
        actorId,
        now);
    writer.event(
        run.id(),
        WorkflowRunWriter.MOVED,
        WorkflowRunWriter.map(
            "from", from.key(),
            "to", outcome.to(),
            "outcome", outcome.key(),
            "override", actor.isOverride(state),
            "added", List.copyOf(add),
            "removed", List.copyOf(remove)),
        actorId,
        now);
    // AI 작업 떠남(WP-1986) — 다음 노드 진입(enter 가 낸 진입 이벤트로 다리가 SUBMITTED 를 연다)보다 먼저 한다. 같은 AI 가 다음 노드도
    // 맡으면 이 닫기(COMPLETED) 뒤에 진입이 새 SUBMITTED 를 열어야 진행 중 행 유일성과 충돌하지 않는다. 반복 회수를 작업 기록보다 먼저 —
    // AgentWorkService 의 잠금 순서(반복 → 작업 기록)와 맞춘다.
    agentWorkBridge.retireRemovedAgents(issue.id(), remove);
    if (NodeTypes.AGENT_TASK.equals(from.type())) {
      agentWorkBridge.onNodeLeft(
          issue.id(),
          leaving.assigneeIds(),
          OutputRules.isQuestion(model, from, outcome),
          outcome.review());
    }
    writer.enter(
        new WorkflowRunWriter.Entry(
            run.id(),
            issue.id(),
            model,
            before.nodeRuns(),
            null,
            from.returnTo(),
            route,
            next,
            nextW,
            leaving.assigneeIds(),
            leaving.workflowAssignedIds(),
            actorId,
            now,
            Set.copyOf(add),
            false,
            // 질문 글을 실제로 올렸을 때만(그 글이 AI_QUESTION 을 낸다) 차례 알림을 건너뛴다 — 게시 결과로 판정해 조건이 어긋나지
            // 않게(WP-2267)
            questionMessageId != null,
            // onError 조치가 아닌 이동이다
            false,
            // WP-2711: 넘겨받는 외부 AI 의 작업 행 note(「앞 노드(결과) → 지금 노드」)용 — 노드 이름이 없으면 키로 대신하고, 결과
            // 이름은 outcomeLabel 이 정한다
            new WorkflowRunWriter.Handoff(
                WorkflowMigrationCheck.nodeName(from, from.key()),
                WorkflowRunWriter.outcomeLabel(outcome))));

    IssueWorkflowView view =
        views.build(snapshot(issue, runRepository.findRun(run.id()).orElseThrow(), before));
    runRepository.insertIdempotent(run.id(), req.idempotencyKey(), actorId, writer.json(view));
    return view;
  }

  // ───────────────────────── 권한 ─────────────────────────

  /** 읽을 수 있는 이슈의 프로젝트 — 못 보면 없는 이슈와 같은 404. */
  ProjectRow readableProject(IssueRow issue, long actorId) {
    return projectRepository
        .findById(issue.projectId())
        .filter(p -> accessGuard.canRead(p, actorId))
        .orElseThrow(IssueNotFoundException::new);
  }

  /**
   * 쓸 수 있는 이슈의 프로젝트 — 프로젝트 구성원(비PERSONAL ADMIN 우회). 볼 수 없으면 404, 볼 수만 있으면(OPEN 비구성원) 403. 이동은
   * 담당·관리자 판정을 더 한다.
   */
  ProjectRow writableProject(IssueRow issue, long actorId) {
    ProjectRow project =
        projectRepository.findById(issue.projectId()).orElseThrow(IssueNotFoundException::new);
    // 못 보는 프로젝트는 없는 이슈와 같은 본문의 404 — assertMember 의 숨김 문구로 이슈 존재가 드러나지 않게 먼저 거른다.
    if (!accessGuard.canRead(project, actorId)) {
      throw new IssueNotFoundException();
    }
    return accessGuard.assertMember(project.key(), actorId);
  }

  /** 프로젝트 관리자 — project:manage + OWNER(비PERSONAL ADMIN 우회), 정의 편집과 같은 기준(설계 §5). */
  boolean isManager(ProjectRow project, long actorId) {
    String role = accessGuard.viewerRole(project, actorId);
    return (OWNER.equals(role) || ADMIN.equals(role))
        && permissionChecker.hasPermission(actorId, "project:manage");
  }

  // ───────────────────────── 읽기 ─────────────────────────

  /** 활성 실행, 없으면 가장 최근 실행. */
  Optional<RunRow> currentRun(long issueId) {
    return runRepository.findCurrentByIssue(issueId);
  }

  /** DB 에서 읽은 실행의 모습. 실행 행이 RLS 로 보였으므로 그 버전도 이 테넌트의 것이다 — 그 뒤에만 캐시를 쓴다. */
  Snapshot snapshot(ProjectRow project, IssueRow issue, RunRow run) {
    WorkflowVersionRef version =
        workflowRepository
            .findVersionRefById(run.versionId())
            .orElseThrow(WorkflowException::notFound);
    WorkflowModel model = model(run.versionId());
    WorkflowMemberLookup.RunActive runActive = memberLookup.runActiveOf(project);
    RunRoleMembers members =
        assignmentLookup
            .membersOf(model, runActive.active(), version.workflowId())
            // 개인 프로젝트의 지정 불가 AI 는 열린 노드 후보에서만 뺀다(WP-2714) — 역할·직접 지정 노드는 그대로.
            .withOpenExcluded(runActive.openExcluded());
    return snapshot(issue, run, version.workflowId(), version.versionNo(), model, members);
  }

  /**
   * 쓰기 뒤 응답용 실행 모습 — 쓰기 전에 읽은 버전 ref·모델·활성 구성원을 그대로 쓰고, 쓰기로 바뀌는 것(실행 행·node_run·이슈 담당·context)만 다시
   * 읽는다. 버전은 실행에 고정이고 모델은 바꾸지 않으며, 같은 트랜잭션의 쓰기는 구성원을 바꾸지 않으므로 다시 읽은 것과 같은 view 가 나온다(멱등 저장 본문이 이것이라
   * 바이트 단위로 같아야 한다).
   */
  Snapshot snapshot(IssueRow issue, RunRow run, Snapshot before) {
    return snapshot(
        issue, run, before.workflowId(), before.versionNo(), before.model(), before.members());
  }

  /** 실행 행·node_run·이슈 담당·context 를 읽어 주어진 버전·모델·구성원과 함께 실행 모습을 만든다. */
  private Snapshot snapshot(
      IssueRow issue,
      RunRow run,
      long workflowId,
      int versionNo,
      WorkflowModel model,
      RunRoleMembers members) {
    return new Snapshot(
        run.id(),
        run.status(),
        run.revision(),
        workflowId,
        versionNo,
        model,
        members,
        run.currentNode(),
        runRepository.findNodeRuns(run.id()),
        issueAssignees(issue.id()),
        IssueStatuses.isClosed(issue.status()),
        readContext(run.contextJson()),
        run.endedAt());
  }

  /** 저장하지 않은 시작 계획의 모습(dryRun) — 실제 시작과 같은 방문을 만든 것처럼 꾸민다(id 0). */
  private Snapshot dryRunSnapshot(
      WorkflowVersionRef version,
      WorkflowModel model,
      RunRoleMembers members,
      IssueRow issue,
      Route route,
      String startKey,
      StartMatch match,
      List<Long> next,
      List<Long> added,
      String status,
      Instant now) {
    List<NodeRunRow> visits = new ArrayList<>();
    if (startKey != null) {
      visits.add(planned(startKey, WorkflowRunWriter.NODE_COMPLETED, List.of(), List.of(), now));
    }
    route
        .passed()
        .forEach(s -> visits.add(planned(s.nodeKey(), "COMPLETED", List.of(), List.of(), now)));
    String stopStatus;
    List<Long> stopAssignees = next;
    List<Long> stopW = added;
    if (route.limitExceeded()) {
      stopStatus = RunState.NODE_FAILED;
      stopAssignees = match.matched();
      stopW = List.of();
    } else if (RunState.COMPLETED.equals(status)) {
      stopStatus = WorkflowRunWriter.NODE_COMPLETED;
    } else {
      stopStatus = RunState.NODE_ACTIVE;
    }
    visits.add(planned(route.stopNode(), stopStatus, stopAssignees, stopW, now));
    List<Long> assigneesAfter = new ArrayList<>(issueAssignees(issue.id()));
    added.forEach(assigneesAfter::add);
    return new Snapshot(
        null,
        status,
        0,
        version.workflowId(),
        version.versionNo(),
        model,
        members,
        route.stopNode(),
        visits,
        assigneesAfter,
        false,
        Map.of(),
        null);
  }

  /** dryRun 의 꾸민 방문 한 줄. */
  private static NodeRunRow planned(
      String key, String status, List<Long> assignees, List<Long> workflowAssigned, Instant now) {
    boolean left = !RunState.NODE_ACTIVE.equals(status);
    return new NodeRunRow(
        0L,
        0L,
        key,
        1,
        status,
        assignees,
        workflowAssigned,
        null,
        null,
        null,
        null,
        null,
        now,
        left ? now : null,
        null,
        false);
  }

  /** 버전 모델 사본(캐시). 부르는 쪽이 RLS 로 버전이 보이는 것을 확인한 뒤에만 부른다. */
  private WorkflowModel model(long versionId) {
    return modelLoader.get(versionId);
  }

  /** 진입의 「이미 알림 받은 사람」 — 시작이 넣은 사람과 앞선 담당 교체가 알린 사람을 합친다. */
  private static Set<Long> union(List<Long> added, Set<Long> alreadyNotified) {
    Set<Long> all = new LinkedHashSet<>(added);
    all.addAll(alreadyNotified);
    return all;
  }

  /** 지금 이슈 담당 — 저장소가 순서를 정하지 않아 id 오름차순으로 고정한다(시작 매치·응답이 실행마다 같게). */
  private List<Long> issueAssignees(long issueId) {
    return assigneeRepository.findUserIdsByIssue(issueId).stream().sorted().toList();
  }

  /** 저장된 context JSON 을 맵으로(옮기기 검사도 같은 읽기를 쓰므로 패키지 공개). */
  Map<String, Object> readContext(String json) {
    if (json == null || json.isBlank()) {
      return Map.of();
    }
    return objectMapper.readValue(json, new TypeReference<LinkedHashMap<String, Object>>() {});
  }

  // ───────────────────────── 계산 ─────────────────────────

  /**
   * 노드를 떠나 다음 담당으로 바꿀 때의 이슈 담당 변화(설계 §9).
   *
   * @param add 넣을 사람 = N − C
   * @param remove 뺄 사람 = (W ∩ C) − N
   * @param nextWorkflowAssigned 머무는 노드의 workflow_assigned_ids = 넣음 ∪ (W ∩ C ∩ N)
   */
  record AssigneeDiff(Set<Long> add, Set<Long> remove, List<Long> nextWorkflowAssigned) {}

  /**
   * 담당 변화 계산 — 이동과 조치(onError·관리자 옮기기)가 같이 쓴다(원장 R1 — 규칙을 두 곳에 쓰지 않는다). 연쇄 한도를 넘었으면 담당을 바꾸지 않는다(설계
   * §8). 넣음 ⊆ ¬C, 뺌 ⊆ C 라 둘은 겹치지 않는다({@code applyWorkflowChange} 의 겹침 예외가 나지 않는다).
   *
   * @param current C — 지금 이슈 담당
   * @param leavingWorkflowAssigned W — 떠나는 노드의 workflow_assigned_ids
   * @param next N — 머무는 노드의 담당
   */
  static AssigneeDiff assigneeDiff(
      Collection<Long> current,
      Collection<Long> leavingWorkflowAssigned,
      List<Long> next,
      boolean limitExceeded) {
    Set<Long> add = new LinkedHashSet<>();
    Set<Long> remove = new LinkedHashSet<>();
    Set<Long> nextW = new LinkedHashSet<>();
    if (!limitExceeded) {
      Set<Long> c = new LinkedHashSet<>(current);
      Set<Long> n = new LinkedHashSet<>(next);
      Set<Long> wc = new LinkedHashSet<>(leavingWorkflowAssigned);
      wc.retainAll(c);
      remove.addAll(wc);
      remove.removeAll(n); // 뺌 = (W ∩ C) − N
      add.addAll(n);
      add.removeAll(c); // 넣음 = N − C
      nextW.addAll(add);
      Set<Long> kept = new LinkedHashSet<>(wc);
      kept.retainAll(n);
      nextW.addAll(kept); // 다음 W = 넣음 ∪ (W ∩ C ∩ N)
    }
    return new AssigneeDiff(add, remove, List.copyOf(nextW));
  }

  /**
   * 머무는 곳에 따른 실행 상태 — 한도 초과 SUSPENDED, end COMPLETED, agent_task RUNNING, human_task WAITING(설계
   * §8).
   */
  static String statusOf(WorkflowModel model, Route route) {
    if (route.limitExceeded()) {
      return RunState.SUSPENDED;
    }
    Node stop = model.nodes().get(route.stopNode());
    if (stop == null || "end".equals(stop.type())) {
      return RunState.COMPLETED;
    }
    return "human_task".equals(stop.type()) ? RunState.WAITING : RunState.RUNNING;
  }

  /** start 노드 키(검증을 통과한 게시본에는 하나 있다). */
  private static String startNodeKey(WorkflowModel model) {
    for (Node n : model.nodes().values()) {
      if ("start".equals(n.type())) {
        return n.key();
      }
    }
    return null;
  }

  /**
   * _qa 에 쌓을 질문 항목 {@code {askNode, answerNode, question, questionMessageId, askedBy}} — 값이 없는 칸은
   * 넣지 않는다. 이동의 질문과 복구 옮기기(WP-3084)의 질문 글이 같은 모양을 쓰도록 한 곳에 둔다.
   */
  static Map<String, Object> questionEntry(
      String askNode, String answerNode, String question, Long questionMessageId, long askedBy) {
    Map<String, Object> entry = new LinkedHashMap<>();
    entry.put("askNode", askNode);
    entry.put("answerNode", answerNode);
    if (question != null) {
      entry.put("question", question);
    }
    if (questionMessageId != null) {
      entry.put("questionMessageId", questionMessageId);
    }
    entry.put("askedBy", askedBy);
    return entry;
  }

  /** _qa 항목(Map)의 고칠 수 있는 사본 — 키는 글자로, 순서는 그대로. 계획의 맵은 공유되므로 고칠 때는 늘 이 사본을 쓴다. */
  private static Map<String, Object> copyEntry(Map<?, ?> entry) {
    Map<String, Object> copy = new LinkedHashMap<>();
    entry.forEach((k, v) -> copy.put(String.valueOf(k), v));
    return copy;
  }

  /**
   * planned 의 _qa 목록 뒤에 항목을 더한 새 context 사본(최근 {@link #QA_MAX} 개만). 이동의 질문과 복구 옮기기의 질문 글이 같이 쓴다.
   */
  static Map<String, Object> appendQuestion(
      Map<String, Object> planned, Map<String, Object> entry) {
    List<Object> qa = new ArrayList<>();
    if (planned.get(QA_KEY) instanceof List<?> previous) {
      qa.addAll(previous);
    }
    // 같은 답 노드의 앞 미답 질문은 밀려난 것으로 표시한다(WP-3084 리뷰 후속 C) — 답을 받기 전에 다른 노드로 옮겼다가 같은 질문 단계로 다시
    // 오면 미답 항목이 둘 쌓여, 답·질문 대기 표시가 어느 항목을 보는지 갈렸다. 항목은 지우지 않아 질문 기록은 남는다.
    if (entry.get("answerNode") instanceof String key) {
      for (int i = 0; i < qa.size(); i++) {
        if (qa.get(i) instanceof Map<?, ?> m && isPendingQuestion(m, key)) {
          Map<String, Object> superseded = copyEntry(m);
          superseded.put(SUPERSEDED_KEY, true);
          qa.set(i, superseded);
        }
      }
    }
    qa.add(entry);
    while (qa.size() > QA_MAX) {
      qa.removeFirst();
    }
    Map<String, Object> copy = new LinkedHashMap<>(planned);
    copy.put(QA_KEY, List.copyOf(qa));
    return copy;
  }

  /**
   * 저장할 context — {@link MovePlan#context()}(이번 출력을 덮은 것)를 그대로 쓰고, 질문·답이면 예약 키 {@code _qa} 만 새 목록으로
   * 바꾼 사본을 만든다. 계획의 맵과 그 안의 노드·질문 맵은 바꾸지 않는다(얕은 불변 사본이라 안쪽은 공유된다).
   *
   * <ul>
   *   <li>질문(목적 노드의 returnTo 가 지금 노드): {@code {askNode, answerNode, question, askedBy}} 를 더한다
   *   <li>답(떠나는 노드의 returnTo 로 가는 결과): 그 답 노드의 마지막 미답 질문에 {@code answer, answeredBy} 를 채운 새 맵으로 바꾼다
   *   <li>최근 {@link #QA_MAX} 개만 남긴다. 값이 없는 칸은 넣지 않는다
   * </ul>
   *
   * @param commentBody 질문이면 요청 의견 원문(챗 질문 글 본문 그대로), 답이면 저장된 의견 댓글 본문(자리 표시를 바꾼 것). 만든 글이
   *     없으면(없음·공백뿐) null 이라 question·answer 칸을 넣지 않는다
   * @param questionMessageId 질문을 이슈 챗 글로 남겼으면 그 메시지 id(WP-2093), 아니면 null
   * @param answerMessageId 답을 이슈 챗 글로 받았으면 그 메시지 id(WP-2093 챗 답 이동), 아니면 null
   */
  private static Map<String, Object> withQa(
      Map<String, Object> planned,
      WorkflowModel model,
      Node from,
      Outcome outcome,
      String commentBody,
      Long questionMessageId,
      Long answerMessageId,
      long actorId) {
    boolean question = OutputRules.isQuestion(model, from, outcome);
    boolean answer = from.returnTo() != null && from.returnTo().equals(outcome.to());
    if (!question && !answer) {
      return planned;
    }
    if (question) {
      // 질문 항목 더하기·QA_MAX 자르기는 복구 옮기기(WP-3084)와 같은 함수를 쓴다.
      return appendQuestion(
          planned,
          questionEntry(from.key(), outcome.to(), commentBody, questionMessageId, actorId));
    }
    List<Object> qa = new ArrayList<>();
    if (planned.get(QA_KEY) instanceof List<?> previous) {
      qa.addAll(previous);
    }
    for (int i = qa.size() - 1; i >= 0; i--) {
      if (qa.get(i) instanceof Map<?, ?> m && isPendingQuestion(m, from.key())) {
        Map<String, Object> filled = copyEntry(m);
        if (commentBody != null) {
          filled.put("answer", commentBody);
        }
        filled.put("answeredBy", actorId);
        if (answerMessageId != null) {
          filled.put("answerMessageId", answerMessageId);
        }
        qa.set(i, filled);
        break;
      }
    }
    while (qa.size() > QA_MAX) {
      qa.removeFirst();
    }
    Map<String, Object> copy = new LinkedHashMap<>(planned);
    copy.put(QA_KEY, List.copyOf(qa));
    return copy;
  }

  /** 떠나는 방문에 남길 출력 JSON — 값이 있는 키만(context 와 같은 규칙), 하나도 없으면 null. */
  private String outputsJson(Map<String, Object> outputs) {
    if (outputs == null) {
      return null;
    }
    Map<String, Object> kept = new LinkedHashMap<>();
    outputs.forEach(
        (k, v) -> {
          if (k != null && v != null) {
            kept.put(k, v);
          }
        });
    return kept.isEmpty() ? null : writer.json(kept);
  }

  /** source 순서를 지키며 other 에 없는 것만. */
  private static List<Long> minus(List<Long> source, List<Long> other) {
    List<Long> out = new ArrayList<>();
    for (Long id : source) {
      if (!other.contains(id) && !out.contains(id)) {
        out.add(id);
      }
    }
    return List.copyOf(out);
  }

  /** 요청 하나의 시각 — DB 단위(마이크로초)로 잘라 응답과 저장 값이 같게. */
  static Instant now() {
    return Instant.now().truncatedTo(ChronoUnit.MICROS);
  }
}
