package com.workplace.issue.workflow.service;

import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.domain.MigrationReason;
import com.workplace.issue.workflow.domain.WorkflowMigrationCheck;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.dto.MigrateRunsRequest;
import com.workplace.issue.workflow.dto.WorkflowRunsMigrateResponse;
import com.workplace.issue.workflow.dto.WorkflowRunsMigrateResponse.Item;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.repository.WorkflowVersionRef;
import com.workplace.issue.workflow.repository.WorkflowVersionRow;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.ConcurrencyFailureException;
import org.springframework.dao.NonTransientDataAccessResourceException;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 정의의 이전 버전 실행을 한꺼번에 최신 게시 버전으로 옮긴다(WP-2490).
 *
 * <p>트랜잭션 구조: 이 서비스는 일부러 {@code @Transactional} 이 아니다. 대상 목록 읽기 한 번과 <b>실행마다</b> 짧은 트랜잭션을 따로 열어
 * 커밋한다 — 한 건의 거절·예외가 다른 건을 되돌리지 않고, 이슈 행 잠금은 그 건 동안만 잡힌다. 템플릿은 {@code WorkflowTimerService} 의 방문과
 * 같이 NESTED 다: 운영(바깥 트랜잭션 없음)에서는 건마다 새 트랜잭션이고, 바깥 트랜잭션이 있는 시험에서는 그 세이브포인트로 돈다(시험 트랜잭션이 커밋하지 않은 시드도
 * 보인다). 트랜잭션 진입 때 TenantAwareTransactionManager 가 요청 스레드의 TenantContext 로 테넌트 GUC 를 넣어 RLS 가 통한다.
 *
 * <p>잠금 순서는 한 건 옮기기와 같다 — 이슈 행 잠금 → 정의 행 공유 잠금({@link WorkflowMigrationService#migrateLocked} 안).
 * 바깥에서는 정의 행을 잠그지 않고 읽기만 한다(이슈를 잠그며 정의를 먼저 잠그면 게시와 순서가 뒤집힌다).
 */
@Slf4j
@Service
public class WorkflowRunsMigrationService {

  /** 한 번에 처리하는 최대 건수 — 넘으면 remaining 으로 알리고 다시 부르게 한다. */
  static final int BATCH = 200;

  private final WorkflowRepository workflowRepository;
  private final WorkflowRunRepository runRepository;
  private final ProjectRepository projectRepository;
  private final ProjectAccessGuard accessGuard;
  private final IssueRepository issueRepository;
  private final WorkflowModelLoader modelLoader;
  private final WorkflowRunService runService;
  private final WorkflowMigrationService migrationService;
  private final TransactionTemplate tx;

  public WorkflowRunsMigrationService(
      WorkflowRepository workflowRepository,
      WorkflowRunRepository runRepository,
      ProjectRepository projectRepository,
      ProjectAccessGuard accessGuard,
      IssueRepository issueRepository,
      WorkflowModelLoader modelLoader,
      WorkflowRunService runService,
      WorkflowMigrationService migrationService,
      PlatformTransactionManager txManager) {
    this.workflowRepository = workflowRepository;
    this.runRepository = runRepository;
    this.projectRepository = projectRepository;
    this.accessGuard = accessGuard;
    this.issueRepository = issueRepository;
    this.modelLoader = modelLoader;
    this.runService = runService;
    this.migrationService = migrationService;
    this.tx = new TransactionTemplate(txManager);
    this.tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  /** 대상 한 건 — 읽기 단계에서 이슈 키·제목·지금 노드 이름·옮기기 전 버전 번호까지 만들어 둔다(실패해도 응답 항목을 채우려고). */
  private record Target(
      RunRow run, String issueKey, String title, String nodeName, int fromVersionNo) {

    Item item(int toVersionNo, List<MigrationReason> reasons) {
      return new Item(
          run.id(),
          issueKey,
          title,
          run.currentNode(),
          nodeName,
          fromVersionNo,
          toVersionNo,
          reasons);
    }
  }

  /** 한 건의 결과 — ok 면 옮김(dryRun 이면 옮길 수 있음), 아니면 거절(item.reasons 에 이유). */
  private record Done(boolean ok, Item item) {}

  /** 읽기 단계 결과. */
  private record Plan(int toVersionNo, ProjectRow project, List<Target> targets, int total) {}

  /**
   * 일괄 옮기기. 정의 404(프로젝트를 못 보면 404) → 관리자 403 → 게시본 없음·없는 fromVersionNo 는 빈 결과 → 최대 200건 처리.
   *
   * <p>잠금 실패(대기 초과·교착, {@code ConcurrencyFailureException} 계열)는 그 건만 {@code LOCKED} 로 거절하고 계속한다.
   * 트랜잭션을 못 열거나 DB 연결·자원 문제는 건 하나의 사정이 아니므로 앞선 건이 커밋된 채로 요청을 중단한다(다시 호출하면 남은 건부터 이어진다).
   *
   * <p>알려진 한계: 대상은 id 오름차순 앞 200건이고 비호환으로 거절된 실행은 그대로 남아 다음 호출에도 앞에 온다 — 비호환이 200건을 넘으면 뒤의 실행이 가려진다
   * (명세대로 순서·상한은 그대로 둔다).
   *
   * @return 옮긴·거절한 실행과 남은 수
   */
  public WorkflowRunsMigrateResponse migrateRuns(
      long workflowId, MigrateRunsRequest req, long actorId) {
    boolean dryRun = req != null && req.dryRun();
    Integer fromNo = req == null ? null : req.fromVersionNo();
    Plan plan = tx.execute(s -> plan(workflowId, fromNo, actorId));
    List<Item> migrated = new ArrayList<>();
    List<Item> rejected = new ArrayList<>();
    // plan() 이 이미 BATCH 건으로 잘라 둔 대상만 돈다.
    for (Target t : plan.targets()) {
      Done done;
      try {
        done = tx.execute(s -> migrateOne(plan.project(), t, actorId, dryRun, plan.toVersionNo()));
      } catch (ConcurrencyFailureException e) {
        // 잠금 대기 초과·교착·낙관적 잠금 실패는 그 건의 사정이다 — 건 트랜잭션(NESTED 세이브포인트)이 이미 되돌려졌으니 LOCKED 로 거절하고 다음 건으로
        // 간다.
        // (PessimisticLockingFailureException·CannotAcquireLockException·DeadlockLoserDataAccessException 이 모두 이 계열)
        log.warn("워크플로우 실행 {} 옮기기 잠금 실패 — LOCKED 로 거절하고 계속", t.run().id(), e);
        done = reject(t, plan.toVersionNo(), "LOCKED", "다른 작업과 겹쳐 잠그지 못했음 — 다시 시도해 주세요");
      } catch (TransactionException
          | TransientDataAccessException
          | NonTransientDataAccessResourceException e) {
        // 트랜잭션을 못 열거나 DB 연결·자원 문제는 건 하나의 사정이 아니다 — 나머지 실행을 전부 ERROR 거절로 바꿔 200 으로 돌려주지 말고 요청을 중단한다.
        throw e;
      } catch (RuntimeException e) {
        // 그 건의 데이터·상태 문제(깨진 모델 등)만 ERROR 로 거절하고 다음 건으로 간다.
        log.warn("워크플로우 실행 {} 옮기기 실패 — 다음 건으로 계속", t.run().id(), e);
        done = reject(t, plan.toVersionNo(), "ERROR", "옮기는 중 오류가 났음");
      }
      // 커밋된 뒤에야 결과에 담는다 — 건 트랜잭션이 실패하면 옮긴 것으로 세지 않는다.
      (done.ok() ? migrated : rejected).add(done.item());
    }
    return new WorkflowRunsMigrateResponse(
        plan.toVersionNo(),
        dryRun,
        migrated,
        rejected,
        Math.max(0, plan.total() - plan.targets().size()));
  }

  /** 권한을 보고 대상 목록을 읽는다(행 잠금 없이). 정의가 없거나 지워졌거나 프로젝트를 볼 수 없으면 404, 볼 수 있지만 프로젝트 관리자가 아니면 403. */
  private Plan plan(long workflowId, Integer fromNo, long actorId) {
    WorkflowRow wf =
        workflowRepository
            .findById(workflowId)
            .filter(w -> w.deletedAt() == null)
            .orElseThrow(WorkflowException::notFound);
    // 못 보는 프로젝트는 없는 정의와 같은 404 — 관리자 403 으로 워크플로우 id 의 존재가 드러나지 않게 먼저 거른다(WP-2640).
    ProjectRow project =
        projectRepository
            .findById(wf.projectId())
            .filter(p -> accessGuard.canRead(p, actorId))
            .orElseThrow(WorkflowException::notFound);
    if (!runService.isManager(project, actorId)) {
      throw WorkflowException.notManager();
    }
    Long activeId = wf.activeVersionId();
    if (activeId == null) {
      return new Plan(0, project, List.of(), 0);
    }
    int toNo =
        workflowRepository
            .findVersionRefById(activeId)
            .map(WorkflowVersionRef::versionNo)
            .orElse(0);
    Long fromId = null;
    if (fromNo != null) {
      Optional<WorkflowVersionRow> v = workflowRepository.findVersion(workflowId, fromNo);
      if (v.isEmpty()) {
        return new Plan(toNo, project, List.of(), 0);
      }
      fromId = v.get().id();
    }
    List<RunRow> runs =
        runRepository.findActiveRunsNotOnVersion(workflowId, activeId, fromId, BATCH + 1);
    int total =
        runs.size() <= BATCH
            ? runs.size()
            : runRepository.countActiveRunsNotOnVersion(workflowId, activeId, fromId);
    Map<Long, Integer> versionNos = new HashMap<>();
    // 같은 버전의 실행이 많으므로 모델도 버전당 한 번만 읽는다(못 읽으면 Optional.empty → 이름은 키로 대신).
    Map<Long, Optional<WorkflowModel>> models = new HashMap<>();
    List<Target> targets = new ArrayList<>();
    for (RunRow run : runs.subList(0, Math.min(runs.size(), BATCH))) {
      IssueRow issue = issueRepository.findById(run.issueId()).orElse(null);
      int fromNoOfRun =
          versionNos.computeIfAbsent(
              run.versionId(),
              id ->
                  workflowRepository
                      .findVersionRefById(id)
                      .map(WorkflowVersionRef::versionNo)
                      .orElse(0));
      targets.add(
          new Target(
              run,
              issue == null ? "" : project.key() + "-" + issue.number(),
              issue == null ? "" : issue.title(),
              nodeName(models.computeIfAbsent(run.versionId(), this::loadModel), run),
              fromNoOfRun));
    }
    return new Plan(toNo, project, targets, total);
  }

  /** 모델을 읽는다 — 모델이 없거나 깨져도 목록 읽기를 막지 않는다(비어 있으면 이름은 키로 대신). */
  private Optional<WorkflowModel> loadModel(long versionId) {
    try {
      return Optional.of(modelLoader.get(versionId));
    } catch (RuntimeException e) {
      return Optional.empty();
    }
  }

  /** 지금 노드의 이름(옮기기 전 버전 기준) — 호환 검사와 같은 규칙(이름이 없거나 공백이면 키)을 쓴다. */
  private static String nodeName(Optional<WorkflowModel> model, RunRow run) {
    return WorkflowMigrationCheck.nodeName(
        model.map(m -> m.nodes().get(run.currentNode())).orElse(null), run.currentNode());
  }

  /** 한 건 — 이슈 행 잠금 → 활성 실행 다시 읽기 → 공용 판정·쓰기. */
  private Done migrateOne(
      ProjectRow project, Target t, long actorId, boolean dryRun, int planToVersionNo) {
    Optional<IssueRow> issue = issueRepository.findActiveByIdForNoKeyUpdate(t.run().issueId());
    // 잠근 뒤 다시 읽는다 — 그 사이 끝났거나 닫혔거나 다른 실행으로 바뀌었을 수 있다.
    Optional<RunRow> run =
        issue
            .filter(i -> !IssueStatuses.isClosed(i.status()))
            .flatMap(i -> runRepository.findActiveByIssue(i.id()))
            .filter(r -> r.id() == t.run().id());
    if (run.isEmpty()) {
      return reject(t, planToVersionNo, "NOT_ACTIVE", "실행이 이미 끝났음");
    }
    WorkflowMigrationService.MigrationOutcome out =
        migrationService.migrateLocked(project, issue.get(), run.get(), actorId, dryRun, null);
    return switch (out.result()) {
      // 옮긴 건의 번호는 잠금 안에서 읽은 실제 게시 버전이다(대상 읽기 뒤 새 게시가 끼어도 맞다).
      case MIGRATED, DRY_RUN_OK -> new Done(true, t.item(out.toVersionNo(), List.of()));
      case INCOMPATIBLE -> new Done(false, t.item(out.toVersionNo(), out.reasons()));
      case ALREADY_LATEST -> reject(t, planToVersionNo, "ALREADY_LATEST", "이미 최신 버전으로 진행 중");
      case STALE -> reject(t, planToVersionNo, "STALE", "실행이 바뀌었음");
    };
  }

  private static Done reject(Target t, int toVersionNo, String code, String message) {
    return new Done(
        false, t.item(toVersionNo, List.of(new MigrationReason(code, null, null, message))));
  }
}
