package com.workplace.issue.workflow.service;

import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.domain.MigrationReason;
import com.workplace.issue.workflow.domain.MoveViolation;
import com.workplace.issue.workflow.domain.WorkflowMigrationCheck;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.dto.IssueWorkflowView;
import com.workplace.issue.workflow.dto.MigrateRequest;
import com.workplace.issue.workflow.dto.WorkflowMigrateResponse;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.repository.WorkflowVersionRef;
import com.workplace.project.dto.ProjectRow;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 진행 중 워크플로우 실행을 최신 게시 버전으로 옮긴다(WP-2490).
 *
 * <p>순서는 조치(recover)와 같다: 이슈 읽기(404) → 쓰기 권한(403) → 관리자(403) → 이슈 행 잠금 → 활성 실행(409 NOT_ACTIVE) →
 * revision(409 STALE) → 게시 버전 없음·이미 최신(409 ALREADY_LATEST) → 호환 검사(422) → 쓰기. 쓰기는 실행의 버전과 revision
 * 만 바꾼다 — node_run·context·상태·현재 노드는 그대로라 멈춘(SUSPENDED) 실행은 멈춘 채 옮겨진다. revision 이 올라가므로 옮기기 전
 * revision 으로 보낸 이동·조치는 STALE 로 막힌다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class WorkflowMigrationService {

  private final IssueRepository issueRepository;
  private final WorkflowRunService runService;
  private final WorkflowRunRepository runRepository;
  private final WorkflowRepository workflowRepository;
  private final WorkflowModelLoader modelLoader;
  private final WorkflowRunWriter writer;
  private final WorkflowRunViews views;

  /**
   * 잠금 뒤 판정·쓰기({@link #migrateLocked})의 결과 — 거절도 예외 없이 값으로 돌려줘 일괄이 건마다 다룰 수 있다.
   *
   * @param result 결과 종류
   * @param fromVersionNo 옮기기 전 버전 번호(STALE 이면 0)
   * @param toVersionNo 최신 게시 버전 번호(ALREADY_LATEST 에 게시본이 없으면 0)
   * @param reasons INCOMPATIBLE 의 거절 이유(그 밖에는 빈 목록)
   * @param after 쓴 뒤 다시 읽은 실행(MIGRATED 만, 그 밖에는 입력 run 그대로)
   */
  record MigrationOutcome(
      Result result,
      int fromVersionNo,
      int toVersionNo,
      List<MigrationReason> reasons,
      RunRow after) {

    /** revision 이 달라졌다 — 버전 번호를 아직 모르면 0. */
    static MigrationOutcome stale(int from, int to, RunRow run) {
      return new MigrationOutcome(Result.STALE, from, to, List.of(), run);
    }

    /** 이미 최신이거나 게시본이 없다. */
    static MigrationOutcome alreadyLatest(int from, int to, RunRow run) {
      return new MigrationOutcome(Result.ALREADY_LATEST, from, to, List.of(), run);
    }

    /** 새 버전과 호환되지 않는다. */
    static MigrationOutcome incompatible(
        int from, int to, List<MigrationReason> reasons, RunRow run) {
      return new MigrationOutcome(Result.INCOMPATIBLE, from, to, reasons, run);
    }

    /** dryRun — 호환이라 옮길 수 있지만 쓰지 않았다. */
    static MigrationOutcome dryRunOk(int from, int to, RunRow run) {
      return new MigrationOutcome(Result.DRY_RUN_OK, from, to, List.of(), run);
    }

    /** 옮겼다 — after 는 쓴 뒤 다시 읽은 실행. */
    static MigrationOutcome migrated(int from, int to, RunRow after) {
      return new MigrationOutcome(Result.MIGRATED, from, to, List.of(), after);
    }

    /** 판정·쓰기 결과 종류. */
    enum Result {
      /** 옮겼다. */
      MIGRATED,
      /** dryRun — 호환이라 옮길 수 있지만 쓰지 않았다. */
      DRY_RUN_OK,
      /** 이미 최신 게시 버전이거나 게시본이 없다. */
      ALREADY_LATEST,
      /** 새 버전과 호환되지 않는다(reasons 가 있다). */
      INCOMPATIBLE,
      /** revision 이 달라졌다(요청 revision 불일치 또는 쓰는 순간 다른 요청이 먼저 갱신). */
      STALE
    }
  }

  /**
   * 한 건 옮기기. 이슈 404 → 쓰기 권한 → 관리자 403 → 잠금 → 판정 → 쓰기, 거절은 예외(409·422)로 던진다.
   *
   * @return 옮긴(또는 dryRun 검사한) 결과와 새 버전 기준 실행 view
   */
  public WorkflowMigrateResponse migrate(long issueId, MigrateRequest req, long actorId) {
    IssueRow seen = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    ProjectRow project = runService.writableProject(seen, actorId);
    // 관리자 403 뒤 개인 프로젝트 400(WP-2638) — dryRun 도 막는다.
    runService.assertManagerOfTeamProject(project, actorId);
    IssueRow issue =
        issueRepository
            .findActiveByIdForNoKeyUpdate(seen.id())
            .orElseThrow(IssueNotFoundException::new);
    RunRow run =
        runRepository
            .findActiveByIssue(issue.id())
            .filter(r -> !IssueStatuses.isClosed(issue.status()))
            .orElseThrow(() -> WorkflowException.fromViolation(MoveViolation.notActive()));

    MigrationOutcome out =
        migrateLocked(project, issue, run, actorId, req.dryRun(), req.expectedRevision());
    switch (out.result()) {
      case STALE -> throw runService.staleNow(run);
      case ALREADY_LATEST -> throw WorkflowException.alreadyLatest();
      case INCOMPATIBLE ->
          throw WorkflowException.migrateIncompatible(
              out.reasons(), out.fromVersionNo(), out.toVersionNo());
      default -> {}
    }
    boolean migrated = out.result() == MigrationOutcome.Result.MIGRATED;
    // 옮겼으면 새 버전으로 모델을 다시 만든다(snapshot(issue, run, before) 는 옛 모델이 남는다). dryRun 은 지금 그대로.
    IssueWorkflowView view = views.build(runService.snapshot(project, issue, out.after()));
    return new WorkflowMigrateResponse(
        out.fromVersionNo(), out.toVersionNo(), req.dryRun(), migrated, view);
  }

  /**
   * 잠금 뒤 판정·쓰기 — 일괄(Task 3)이 실행마다 부르는 공용 몸이다. 부르는 쪽이 <b>이슈 행을 잠그고 활성 실행을 읽은 뒤</b> 부른다(이슈 닫힘 여부도 거기서
   * 거른다). 권한(쓰기·관리자)도 부르는 쪽 몫이다.
   *
   * <p>순서: revision(expectedRevision 이 null 이면 건너뜀 — 일괄은 지금 revision 을 쓴다) → 워크플로우 행 공유 잠금으로 게시 버전
   * 읽기 → 같은 버전·게시본 없음 → 호환 검사 → (dryRun 이면 여기서 끝) → compareAndMigrate + 이벤트. 거절은 예외 없이 값으로 돌려준다.
   *
   * @param expectedRevision 요청자가 본 revision, 없으면 null(검사 생략하고 run 의 revision 으로 쓴다)
   */
  MigrationOutcome migrateLocked(
      ProjectRow project,
      IssueRow issue,
      RunRow run,
      long actorId,
      boolean dryRun,
      Integer expectedRevision) {
    int revision = expectedRevision == null ? run.revision() : expectedRevision;
    if (revision != run.revision()) {
      return MigrationOutcome.stale(0, 0, run);
    }
    WorkflowVersionRef fromRef =
        workflowRepository
            .findVersionRefById(run.versionId())
            .orElseThrow(WorkflowException::notFound);
    // 게시본은 정의 행을 공유 잠금으로 읽는다 — 게시·삭제와 겹치지 않게(enabled 는 보지 않는다: 꺼진 정의의 실행도 옮길 수 있다).
    Long latestId =
        workflowRepository
            .lockByIdForShare(fromRef.workflowId())
            .map(WorkflowRow::activeVersionId)
            .orElse(null);
    if (latestId == null || latestId == run.versionId()) {
      // 게시본이 없으면 옮길 버전 번호도 없다(0) — 같은 버전이면 그 번호.
      return MigrationOutcome.alreadyLatest(
          fromRef.versionNo(), latestId == null ? 0 : fromRef.versionNo(), run);
    }
    WorkflowVersionRef toRef =
        workflowRepository.findVersionRefById(latestId).orElseThrow(WorkflowException::notFound);

    WorkflowModel from = modelLoader.get(run.versionId());
    WorkflowModel to = modelLoader.get(latestId);
    Set<String> passed = new LinkedHashSet<>();
    for (NodeRunRow v : runRepository.findNodeRuns(run.id())) {
      passed.add(v.nodeKey());
    }
    List<MigrationReason> reasons =
        WorkflowMigrationCheck.check(
            from, to, toRef.versionNo(), run.currentNode(), passed, nodeOutputs(run.contextJson()));
    if (!reasons.isEmpty()) {
      return MigrationOutcome.incompatible(fromRef.versionNo(), toRef.versionNo(), reasons, run);
    }
    if (dryRun) {
      return MigrationOutcome.dryRunOk(fromRef.versionNo(), toRef.versionNo(), run);
    }
    if (!runRepository.compareAndMigrate(run.id(), revision, latestId)) {
      return MigrationOutcome.stale(fromRef.versionNo(), toRef.versionNo(), run);
    }
    writer.event(
        run.id(),
        WorkflowRunWriter.VERSION_MIGRATED,
        WorkflowRunWriter.map(
            "fromVersionNo", fromRef.versionNo(),
            "toVersionNo", toRef.versionNo(),
            "fromVersionId", run.versionId(),
            "toVersionId", latestId,
            "node", run.currentNode(),
            "actor", actorId),
        actorId,
        WorkflowRunService.now());
    // 형제 쓰기(조치·담당 교체)와 같이 이슈 갱신 알림을 낸다 — 바뀐 버전·지시로 단계 화면을 새로 그리게(담당은 그대로).
    writer.applyAssignees(actorId, project, issue, Set.of(), Set.of());
    RunRow after = runRepository.findRun(run.id()).orElseThrow();
    return MigrationOutcome.migrated(fromRef.versionNo(), toRef.versionNo(), after);
  }

  /**
   * 저장된 context 를 {@code {"<노드>": {"<출력>": 값}}} 로 — 읽기는 {@link WorkflowRunService#readContext} 를
   * 그대로 쓴다.
   *
   * <p>왜 맵 값만 남기나: context 에는 노드 출력 말고도 예약 키 {@code _qa}(질문 기록, 값이 배열)가 같이 있다. 노드 맵으로 단정하면 질문을 한
   * 번이라도 한 실행이 깨지므로, 맵 값인 항목만 노드 출력으로 남기고 나머지(예약 키)는 건너뛴다.
   */
  private Map<String, Map<String, Object>> nodeOutputs(String json) {
    Map<String, Map<String, Object>> out = new LinkedHashMap<>();
    runService
        .readContext(json)
        .forEach(
            (k, v) -> {
              if (v instanceof Map<?, ?> m) {
                Map<String, Object> node = new LinkedHashMap<>();
                m.forEach((ok, ov) -> node.put(String.valueOf(ok), ov));
                out.put(k, node);
              }
            });
    return out;
  }
}
