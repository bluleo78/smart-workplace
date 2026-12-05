package com.workplace.issue.workflow.service;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.outbound.IssueDomainEvents.IssueAssignedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCreatedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.outbound.IssueLabelsAddedEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.ProjectVocabulary;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.WorkflowAssignments;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Trigger;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import com.workplace.issue.workflow.domain.WorkflowRouting;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRepository.EnabledPublishedDef;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.dto.AssigneeInfo;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Predicate;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 이슈 생성·라벨 추가·상태 변경 트리거로 워크플로우를 시작한다(WP-2182).
 *
 * <p>왜 커밋 뒤 별도 스레드인가: 담당 지정 자동 시작({@link WorkflowAutoStartService})은 같은 트랜잭션이라 시작 실패가 담당 교체까지
 * 되돌리지만, 이 세 사건은 시작이 실패해도(배정 규칙 위반 등) 이슈 생성·라벨·상태 변경이 남아야 한다(설계 반목표). 그래서 원 트랜잭션이 커밋된 뒤({@code
 * AFTER_COMMIT}) 일을 전용 실행기({@link WorkflowTriggerExecutorConfig})에 넘기고, 워커 스레드가 자기 트랜잭션에서 시작한다. 커밋
 * 콜백 안에서 바로 새 트랜잭션을 열면 요청 커넥션을 쥔 채 두 번째 커넥션을 빌려, 동시 커밋이 풀 크기에 닿으면 모두 멈춘다(WP-751, {@code
 * AfterCommit} 주석) — 넘기면 요청 스레드는 커넥션을 하나만 쥔다. 실패는 경고 로그만 남긴다.
 *
 * <p>고르기: 켜진 게시 정의를 id 순으로 보고, 그 사건 종류의 트리거·거르기가 맞고 시작 단계({@link WorkflowRouting#start})가 맞는 첫 정의
 * 하나만 시작한다. 이슈가 닫혔거나 활성 실행이 있으면 건너뛴다 — 담당을 붙여 만든 이슈는 담당 지정(동기)이 먼저 시작해 여기서는 활성 실행을 보고 건너뛴다. 같은 이슈의
 * 두 사건이 동시에 돌아도 실행은 하나다: 시작 본체가 이슈 행을 잠근 뒤 활성 실행을 다시 보고, 활성 실행은 부분 유일 색인({@code
 * uq_workflow_run_active_issue})이 하나로 막는다 — 진 쪽은 WORKFLOW_ALREADY_ACTIVE 로 조용히 끝난다. 이름 비교는 대소문자·앞뒤
 * 공백을 무시한다({@link ProjectVocabulary} 와 같은 정규화).
 */
@Slf4j
@Service
public class WorkflowTriggerService {

  /** 이슈 생성 트리거 — 사건 자체에는 견줄 값이 없다(유형·라벨 거르기는 {@link IssueFacts#passesCreatedFilters} 가 본다). */
  private static final Predicate<Trigger> ANY = t -> true;

  private final WorkflowRepository workflowRepository;
  private final WorkflowRunRepository runRepository;
  private final IssueRepository issueRepository;
  private final IssueAssigneeRepository assigneeRepository;
  private final ProjectRepository projectRepository;
  private final WorkflowMemberLookup memberLookup;
  private final WorkflowAssignmentLookup assignmentLookup;
  private final WorkflowModelLoader modelLoader;
  private final WorkflowRunService runService;
  private final WorkflowVocabularyLookup vocabularyLookup;
  private final WorkflowAgentWorkBridge agentWorkBridge;
  private final ApplicationEventPublisher publisher;
  private final Executor executor;

  /** 트리거 실행기가 일을 받지 않을 때 미룬 AI 깨우기만 돌리는 작은 실행기(코드 리뷰 A). */
  private final Executor fallbackExecutor;

  /** 워커의 시작·미룬 깨우기가 함께 쓰는 트랜잭션 틀 — 설정이 없어 사건마다 새로 만들 까닭이 없다. */
  private final TransactionTemplate tx;

  /** 실행기 두 개를 이름으로 골라 받고, 트랜잭션 틀은 한 번만 만든다. */
  public WorkflowTriggerService(
      WorkflowRepository workflowRepository,
      WorkflowRunRepository runRepository,
      IssueRepository issueRepository,
      IssueAssigneeRepository assigneeRepository,
      ProjectRepository projectRepository,
      WorkflowMemberLookup memberLookup,
      WorkflowAssignmentLookup assignmentLookup,
      WorkflowModelLoader modelLoader,
      WorkflowRunService runService,
      WorkflowVocabularyLookup vocabularyLookup,
      WorkflowAgentWorkBridge agentWorkBridge,
      ApplicationEventPublisher publisher,
      PlatformTransactionManager txManager,
      @Qualifier(WorkflowTriggerExecutorConfig.EXECUTOR) Executor executor,
      @Qualifier(WorkflowTriggerExecutorConfig.FALLBACK_EXECUTOR) Executor fallbackExecutor) {
    this.workflowRepository = workflowRepository;
    this.runRepository = runRepository;
    this.issueRepository = issueRepository;
    this.assigneeRepository = assigneeRepository;
    this.projectRepository = projectRepository;
    this.memberLookup = memberLookup;
    this.assignmentLookup = assignmentLookup;
    this.modelLoader = modelLoader;
    this.runService = runService;
    this.vocabularyLookup = vocabularyLookup;
    this.agentWorkBridge = agentWorkBridge;
    this.publisher = publisher;
    this.executor = executor;
    this.fallbackExecutor = fallbackExecutor;
    this.tx = new TransactionTemplate(txManager);
  }

  /**
   * 이슈 생성 트리거 — 거르기(유형·라벨, 둘 다 선택)는 커밋된 이슈의 유형·라벨을 DB 에서 읽어 본다(생성 때 붙인 라벨 포함). 시작한 사람은 만든 사람, 없으면
   * 보고자.
   */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onCreated(IssueCreatedEvent e) {
    submit(e.issueId(), null, actorIdOf(e.actor()), TriggerKind.ISSUE_CREATED, ANY, e);
  }

  /**
   * 방금 만든 이슈가 커밋 뒤 이슈 생성 트리거로 시작될지 — 쓰기 없는 판정(WP-2182 최종 리뷰 I1). 이슈 생성 경로의 깨우기 억제가 쓴다: 담당을 붙여 만든
   * 이슈가 담당 지정이 아니라 이슈 생성 트리거로 시작되면, 생성 때 「시작 전」 작업·깨우기를 열지 않아야 AI 가 노드 진입 하나로만 깨워진다. 시작은 여전히 커밋 뒤
   * {@link #onCreated} 가 한다 — 판정은 같은 고르기({@link #pick})이고, 실행을 만들지 못하면 생성 사건의 {@code wakeDeferred}
   * 를 보고 {@link #wakeDeferred} 가 미룬 깨우기를 돌려준다.
   *
   * <p>같은 트랜잭션 안에서 불린다 — 유형·라벨·담당은 이미 저장돼 있어 커밋 뒤 워커가 읽을 값과 같다. 그래서 생성 경로가 쥔 행을 그대로 받고 다시 읽지 않는다.
   *
   * @param issue 생성 경로가 방금 넣은 이슈 행
   */
  public boolean startsOnCreate(IssueRow issue) {
    return pick(issue, null, TriggerKind.ISSUE_CREATED, ANY).isPresent();
  }

  /**
   * 라벨 추가 트리거 — 이번에 새로 붙은 라벨 중 하나라도 트리거 라벨과 맞으면 맞는다. 게시 때 라벨 ID 를 이은 트리거는 ID 로, 못 이은 옛 게시본은 이름으로
   * 견준다({@code Trigger.matchesLabel}, WP-2225).
   */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onLabelsAdded(IssueLabelsAddedEvent e) {
    Map<Long, String> labels = e.labels() == null ? Map.of() : e.labels();
    submit(
        e.issueId(),
        e.projectId(),
        e.actorId(),
        TriggerKind.LABEL_ADDED,
        t -> labels.entrySet().stream().anyMatch(en -> t.matchesLabel(en.getKey(), en.getValue())),
        null);
  }

  /** 상태 변경 트리거 — 바뀐 뒤 상태 이름이 트리거 상태와 같으면 맞는다. 닫는 상태로 바꾼 것은 닫힌 이슈라 건너뛴다. */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onStatusChanged(IssueStatusChangedEvent e) {
    // 연동(actorLabel 있음)이 낸 상태 변경은 트리거 실행을 만들지 않는다 — 연동 반영이 워크플로우를 시작하는 연쇄를 막는다(WP-2367).
    if (e.actorLabel() != null) return;
    String to = e.newStatusName();
    String changedTo = to == null || to.isBlank() ? null : ProjectVocabulary.norm(to);
    submit(
        e.issueId(),
        null,
        actorIdOf(e.actor()),
        TriggerKind.STATUS_CHANGED,
        t ->
            changedTo != null
                && t.status() != null
                && changedTo.equals(ProjectVocabulary.norm(t.status())),
        null);
  }

  /**
   * 커밋 콜백에서 DB 없이 일을 전용 실행기에 넘긴다(테넌트는 실행기의 데코레이터가 옮긴다). 워커는 새 트랜잭션에서 {@link #fire} 를 부르고, 시작이 실패하면
   * 그 트랜잭션만 되돌린다. 큐가 넘치거나 종료 중이라 실행기가 받지 않으면 경고만 남긴다(요청 응답에 영향 없음 — 예외를 커밋 콜백 밖으로 내지 않는다).
   *
   * <p>이슈 생성({@code created} 가 있음)은 생성 경로가 「이 트리거가 시작할 것」으로 보고 AI 깨우기를 미뤘을 수 있다({@link
   * #startsOnCreate}, 사건의 {@code wakeDeferred}). 미뤘다면 실행을 만들지 못한 모든 경우(시작 실패, 일을 넘기지 못함, 그사이 정의를 꺼
   * 고를 것이 없음, 시작한 사람이 없음)에 미룬 깨우기를 돌려준다({@link #wakeDeferred}) — 실행도 없고 AI 도 깨워지지 않는 일이 없게(WP-2182
   * 리뷰 후속: 예전에는 시작 실패만 보고 돌려줘 앞의 두 경우에 AI 가 깨지 않은 채 남았다).
   *
   * @param projectId 사건이 프로젝트를 알면 그 id(모르면 null — 이슈 행에서 읽는다)
   * @param matches 이 사건이 트리거 하나와 맞는지(사건 값과 트리거 값 비교)
   * @param created 이슈 생성 사건(그 밖의 사건은 null)
   */
  private void submit(
      long issueId,
      Long projectId,
      Long actorId,
      TriggerKind kind,
      Predicate<Trigger> matches,
      IssueCreatedEvent created) {
    Runnable task =
        () -> {
          boolean started;
          try {
            started =
                Boolean.TRUE.equals(
                    tx.execute(status -> fire(issueId, projectId, actorId, kind, matches, status)));
          } catch (RuntimeException ex) {
            // 읽기 실패 등 시작 밖의 예외 — 워커 스레드에서 조용히 사라지지 않게 남긴다.
            log.warn(
                "워크플로우 트리거 처리 실패 — 이슈 id {} 트리거 {}: {}", issueId, kind.yamlKey(), ex.toString());
            started = false;
          }
          if (!started && deferredOnCreate(created)) {
            wakeDeferred(created);
          }
        };
    try {
      executor.execute(task);
    } catch (RejectedExecutionException ex) {
      log.warn(
          "[workflow] 트리거 큐 초과·종료 중 — 이슈 id {} 트리거 {} 버림(워크플로우가 자동 시작되지 않는다)",
          issueId,
          kind.yamlKey());
      if (deferredOnCreate(created)) {
        // 커밋 콜백 안이라 여기서 DB 를 쓰지 않는다(WP-751) — 미룬 깨우기는 따로 둔 작은 실행기에서 돌린다.
        try {
          fallbackExecutor.execute(() -> wakeDeferred(created));
        } catch (RejectedExecutionException again) {
          log.warn("[workflow] 미룬 AI 깨우기도 버림 — 이슈 id {}", issueId);
        }
      }
    }
  }

  /**
   * 생성 뒤 이 이슈에 실행이 있었는가(WP-2182 코드 리뷰 수정) — 지금 활성인 실행, 또는 생성 시각 이후 시작한 실행(끝났거나 취소된 것 포함). 활성만 보면 라벨
   * 추가·상태 변경이 시작한 실행이 이 깨우기 전에 끝났을 때 그 노드 진입이 깨운 AI 를 한 번 더 깨운다.
   */
  private boolean runSinceCreate(long issueId, IssueCreatedEvent created) {
    if (runRepository.findActiveByIssue(issueId).isPresent()) {
      return true;
    }
    return created.occurredAt() != null
        && runRepository.existsRunStartedSince(issueId, created.occurredAt());
  }

  /** 생성 경로가 이 생성 사건의 AI 깨우기를 미뤘는가 — 사건이 실어 온 판정(WP-2182 리뷰 후속). 생성 사건이 아니면 거짓. */
  private static boolean deferredOnCreate(IssueCreatedEvent created) {
    return created != null && created.wakeDeferred();
  }

  /**
   * 이슈 생성 트리거가 실행을 만들지 못했을 때, 생성 경로가 미룬 AI 깨우기를 돌려준다(코드 리뷰 A). 미뤘는지는 부르는 쪽이 사건의 {@code
   * wakeDeferred} 로 이미 가렸다 — 여기서 고르기({@link #pick})를 다시 보지 않는다(WP-2182 리뷰 후속: 그사이 정의를 끄거나 바꾸면 다시 본
   * 고르기가 비어 돌려주지 않았다). 새 트랜잭션에서 — 이슈가 열려 있고, 생성 뒤 이 이슈에 실행이 한 번도 없었을 때만(다른 사건이 실행을 만들었으면 그 노드 진입이
   * 이미 깨웠다 — 그 실행이 그사이 끝났거나 취소됐어도 다시 깨우지 않는다, WP-2182 코드 리뷰 수정) — 생성 담당 중 지금도 담당인 AI 에게 생성 경로가 건너뛴
   * 것을 한다: 외부 AI 의 「시작 전」 작업(다리의 {@link WorkflowAgentWorkBridge#submitForAgents}), 내부 AI 의 발사(깨우는
   * {@link IssueAssignedEvent}). 그 이벤트의 added 는 비운다 — 배정 알림은 생성 때 이미 갔으므로(깨우기 꺼짐은 AI 발사만 막는다) 두 번
   * 보내지 않는다.
   */
  private void wakeDeferred(IssueCreatedEvent created) {
    try {
      tx.executeWithoutResult(
          status -> {
            IssueRow issue = issueRepository.findById(created.issueId()).orElse(null);
            if (issue == null
                || IssueStatuses.isClosed(issue.status())
                || runSinceCreate(issue.id(), created)) {
              return;
            }
            Set<Long> createdIds = new HashSet<>();
            created.assignees().forEach(u -> createdIds.add(u.id()));
            List<UserSummary> current = assigneeRepository.findByIssue(issue.id());
            List<Long> ids =
                current.stream().map(UserSummary::id).filter(createdIds::contains).toList();
            if (ids.isEmpty()) {
              return;
            }
            List<AssigneeInfo> agents =
                agentWorkBridge.submitForAgents(issue.id(), issue.status(), ids);
            if (agents.isEmpty()) {
              return;
            }
            publisher.publishEvent(
                new IssueAssignedEvent(
                    issue.id(),
                    created.projectKey(),
                    created.issueKey(),
                    created.title(),
                    created.actor(),
                    current,
                    List.of(),
                    List.of(),
                    Instant.now(),
                    true));
            log.info("워크플로우 트리거 시작 안 됨 — 미룬 AI 깨우기 {} 명(이슈 {})", agents.size(), created.issueKey());
          });
    } catch (RuntimeException ex) {
      log.warn("[workflow] 미룬 AI 깨우기 실패 — 이슈 {}: {}", created.issueKey(), ex.toString());
    }
  }

  /**
   * 공통 본체 — 고르기({@link #pick})가 고른 정의를 시작한다. 시작이 실패하면(배정 규칙 위반 등) 이 트랜잭션만 되돌리고 경고 로그를 남긴다 — 원 사건(이미
   * 커밋됨)에는 영향이 없다.
   *
   * @param actorId 사건을 일으킨 사람(없으면 이슈 보고자로 대신한다) — 실행 기록에 남길 뿐 권한 확인에 쓰지 않는다(트리거 시작은 시스템 시작)
   * @param status 이 워커 트랜잭션 — 시작이 실패하면 rollback-only 로 표시한다
   * @return 이 이슈에 실행이 생겼으면 true(이번 시작, 또는 이미 실행 중이라 진 경합) — 고를 정의가 없거나 시작한 사람이 없거나 시작이 실패하면
   *     false(WP-2182 리뷰 후속: 미룬 깨우기는 「실행을 만들지 못함」 전부를 본다)
   */
  private boolean fire(
      long issueId,
      Long projectId,
      Long actorId,
      TriggerKind kind,
      Predicate<Trigger> matches,
      TransactionStatus status) {
    // 고리 막기 (3) — 사건 하나로는 정의 하나만. 시작이 실패해도 다음 정의로 넘어가지 않는다.
    Picked picked = pick(issueId, projectId, kind, matches).orElse(null);
    if (picked == null) {
      return false;
    }
    Long actor = actorId != null ? actorId : picked.issue().reporterId();
    if (actor == null) {
      return false;
    }
    return start(picked.issue(), picked.def(), actor, kind, status);
  }

  /** 고른 정의와, 고르며 읽은 이슈 행(시작이 다시 읽지 않게). */
  private record Picked(IssueRow issue, EnabledPublishedDef def) {}

  /** 이 종류의 트리거를 가진 정의 하나와 그 모델(캐시에서 꺼냄). */
  private record Candidate(EnabledPublishedDef def, WorkflowModel model) {}

  /**
   * 이슈 id 로 고른다 — 사건이 프로젝트를 알면 이슈를 읽기 전에 정의부터 본다(워크플로우를 켜지 않은 프로젝트가 대부분이라 모든 라벨 추가가 지나는 길을 가볍게). 이슈
   * 조회·닫힘 확인은 여기서 한 번만 한다.
   *
   * @param projectId 사건이 아는 프로젝트(모르면 null — 이슈 행의 것을 쓴다)
   */
  private Optional<Picked> pick(
      long issueId, Long projectId, TriggerKind kind, Predicate<Trigger> matches) {
    List<Candidate> known = projectId == null ? null : candidates(projectId, kind);
    if (known != null && known.isEmpty()) {
      return Optional.empty();
    }
    return issueRepository.findById(issueId).flatMap(issue -> pick(issue, known, kind, matches));
  }

  /**
   * 이 사건으로 시작할 정의 — 쓰기 없는 고르기. 이슈가 닫혔거나 활성 실행이 있으면 없다. 켜진 게시 정의를 id 순으로 보고, 이 종류의 트리거·거르기가 맞고 시작
   * 단계({@link WorkflowRouting#start})가 맞는 첫 정의. 시작({@link #fire})과 생성 경로의 깨우기 억제({@link
   * #startsOnCreate})가 같은 판정을 쓴다(미룬 깨우기는 사건의 판정을 쓰고 다시 고르지 않는다 — WP-2182 리뷰 후속).
   *
   * <p>싼 것부터 본다: 이 종류의 트리거를 가진 정의가 없으면 이슈의 담당·구성원·유형·라벨을 읽지 않고, 남은 후보가 있을 때만 필요한 것을 한 번씩 읽는다({@link
   * IssueFacts}).
   *
   * @param known 이미 읽은 후보(없으면 null — 이슈의 프로젝트로 읽는다)
   */
  private Optional<Picked> pick(
      IssueRow issue, List<Candidate> known, TriggerKind kind, Predicate<Trigger> matches) {
    if (IssueStatuses.isClosed(issue.status())) {
      return Optional.empty();
    }
    List<Candidate> candidates = known != null ? known : candidates(issue.projectId(), kind);
    if (candidates.isEmpty()) {
      return Optional.empty();
    }
    // 고리 막기 (1) — 이미 실행 중인 이슈는 새로 시작하지 않는다(담당 지정 동기 시작이 먼저 만든 실행 포함). 잠그지 않은 빠른 거름이고, 동시
    // 사건의 경합은 시작 본체의 행 잠금·유일 색인이 막는다.
    if (runRepository.findActiveByIssue(issue.id()).isPresent()) {
      return Optional.empty();
    }
    IssueFacts facts = new IssueFacts(issue);
    // 후보 정의의 지정표를 한 번에 읽는다(정의마다 읽지 않는다).
    Map<Long, WorkflowAssignments> assignmentsByDef =
        assignmentLookup.assignmentsOf(candidates.stream().map(c -> c.def().id()).toList());
    for (Candidate c : candidates) {
      boolean triggered =
          c.model().effectiveTriggers().stream()
              .anyMatch(t -> t.kind() == kind && matches.test(t) && facts.passesCreatedFilters(t));
      if (!triggered) {
        continue;
      }
      // 시작 단계가 맞지 않는 정의는 조용히 넘어간다 — 다음 정의를 본다.
      if (WorkflowRouting.start(
              c.model(),
              facts.assignees(),
              RunRoleMembers.of(
                  c.model(), facts.activeMembers(), assignmentsByDef.get(c.def().id())),
              facts.typeNames(),
              c.model().hasLabelStart() ? facts.issueLabels() : Map.of())
          .isEmpty()) {
        continue;
      }
      return Optional.of(new Picked(issue, c.def()));
    }
    return Optional.empty();
  }

  /** 프로젝트의 켜진 게시 정의 중 이 종류의 트리거를 가진 것(id 순). 모델은 RLS 로 보인 정의 행의 활성 버전 id 로만 꺼낸다(캐시 규칙). */
  private List<Candidate> candidates(long projectId, TriggerKind kind) {
    return workflowRepository.findEnabledPublishedDefs(projectId).stream()
        .map(d -> new Candidate(d, modelLoader.get(d.activeVersionId())))
        .filter(c -> c.model().hasTrigger(kind))
        .toList();
  }

  /** 고르기 한 번 동안의 이슈 사실 — 남은 후보가 물을 때 처음 한 번만 읽는다(담당·구성원·유형 이름·라벨). */
  private final class IssueFacts {
    private final IssueRow issue;
    private List<Long> assignees;
    private List<ActiveMember> activeMembers;
    private List<String> typeNames;
    private Map<Long, String> issueLabels;
    private Set<String> typeKeys;

    IssueFacts(IssueRow issue) {
      this.issue = issue;
    }

    /** 이슈 담당 id. */
    List<Long> assignees() {
      if (assignees == null) {
        assignees = assigneeRepository.findUserIdsByIssue(issue.id());
      }
      return assignees;
    }

    /** 프로젝트의 활성 구성원(역할 구성원 표를 만들 때). */
    List<ActiveMember> activeMembers() {
      if (activeMembers == null) {
        activeMembers = memberLookup.activeMembersOf(issue.projectId());
      }
      return activeMembers;
    }

    /** 이슈 유형 이름(저장·화면 이름) — 시작 단계 유형 조건과 유형 거르기가 쓴다. */
    List<String> typeNames() {
      if (typeNames == null) {
        typeNames = vocabularyLookup.issueTypeNames(issue);
      }
      return typeNames;
    }

    /** 지금 붙은 라벨 ID 와 이름 — 시작 조건과 이슈 생성 트리거 거르기가 같은 표를 쓴다. */
    Map<Long, String> issueLabels() {
      if (issueLabels == null) {
        issueLabels = vocabularyLookup.issueLabels(issue);
      }
      return issueLabels;
    }

    /**
     * 이슈 생성 트리거의 거르기(유형·라벨, 둘 다 선택)가 이슈의 것과 맞는가 — 다른 종류의 트리거는 이 거르기를 쓰지 않아 늘 참이다(검사기가 쓰지 않는 키라고
     * 경고한다). 비교는 {@link ProjectVocabulary#norm} 열쇠로.
     */
    boolean passesCreatedFilters(Trigger t) {
      if (t.kind() != TriggerKind.ISSUE_CREATED) {
        return true;
      }
      if (t.type() != null) {
        if (typeKeys == null) {
          typeKeys = ProjectVocabulary.normalized(typeNames());
        }
        if (!typeKeys.contains(ProjectVocabulary.norm(t.type()))) {
          return false;
        }
      }
      if (t.label() != null) {
        // 이슈 라벨은 몇 개뿐이라 그때그때 견준다(라벨 표 자체는 issueLabels() 가 한 번만 읽는다).
        // 트리거가 게시 때 라벨 ID 를 이었으면 ID 로, 아니면 이름으로 견준다(WP-2225).
        return issueLabels().entrySet().stream()
            .anyMatch(en -> t.matchesLabel(en.getKey(), en.getValue()));
      }
      return true;
    }
  }

  /**
   * 트리거 시작(수동 시작 트리거·구성원 확인을 건너뛰는 시작 본체). 실패는 이 트랜잭션만 되돌리고 로그로 남긴다.
   *
   * @return 실행이 있으면 true(시작함, 또는 이미 실행 중이라 진 경합), 시작이 실패했으면 false
   */
  private boolean start(
      IssueRow issue,
      EnabledPublishedDef def,
      long actorId,
      TriggerKind kind,
      TransactionStatus status) {
    try {
      runService.startByTrigger(issue.id(), def.id(), actorId, Set.of());
      return true;
    } catch (RuntimeException ex) {
      // 시작 본체가 트랜잭션을 rollback-only 로 표시했다 — 여기서도 로컬 rollback-only 로 표시해 커밋 대신 조용히 되돌린다
      // (표시하지 않으면 커밋 때 UnexpectedRollbackException 이 난다).
      status.setRollbackOnly();
      if (ex instanceof WorkflowException we && "WORKFLOW_ALREADY_ACTIVE".equals(we.code())) {
        // 같은 이슈의 다른 사건이 먼저 시작했다 — 실행은 하나뿐이고 정상 경합이다.
        log.debug("워크플로우 트리거 건너뜀 — 이슈 {} 는 이미 실행 중(트리거 {})", issueKey(issue), kind.yamlKey());
        return true;
      }
      log.warn(
          "워크플로우 트리거 시작 실패 — 이슈 {} 정의 '{}'({}) 트리거 {}: {}",
          issueKey(issue),
          def.name(),
          def.id(),
          kind.yamlKey(),
          ex.getMessage());
      return false;
    }
  }

  /** 로그용 이슈 키 — 실패 경로에서만 프로젝트를 읽는다(성공한 시작마다 읽지 않게). */
  private String issueKey(IssueRow issue) {
    return projectRepository
        .findById(issue.projectId())
        .map(p -> p.key() + "-" + issue.number())
        .orElse("issue#" + issue.id());
  }

  /** 이벤트의 사람 요약 → id(없으면 null). */
  private static Long actorIdOf(UserSummary actor) {
    return actor == null ? null : actor.id();
  }
}
