package com.workplace.issue.outbound;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.outbound.ProjectAudienceResolver;
import com.workplace.project.repository.ProjectRepository;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 워크플로우 실행 변경 → {@link ResourceChangedEvent} 발행 헬퍼 (WP-2289). 실행 이벤트 줄(시작·이동·멈춤·취소 등)을 쌓는 곳이 쓰기
 * 트랜잭션 안에서 {@link #changed}/{@link #created} 를 부르면, 같은 트랜잭션에서 아무리 여러 줄이 쌓여도 실행당 이벤트 1건만 낸다.
 * 내용(노드·담당 등)은 싣지 않는다 — 웹은 이 신호로 실행 쿼리를 다시 읽을 뿐이다.
 *
 * <p>트랜잭션 안에서 발행하면 ResourceSseDispatcher(BEFORE_COMMIT 리스너)가 커밋 직전에 SSE 로 보낸다. 롤백되면 이벤트도 없다. 트랜잭션
 * 동기화가 없는 곳에서 불리면(단위 시험 등) 즉시 발행한다. 행위자는 알 수 없어 null 로 둔다 — 받는 사람 규칙은 ResourceSseDispatcher 가
 * 정한다(프로젝트 구성원만). revision 은 싣지 않는다 — 같은 트랜잭션에서 더 올라갈 수 있어 낡은 값이 될 수 있고 웹은 쓰지 않는다.
 *
 * <p>한계(알고 둔 것): 안쪽 NESTED(savepoint)만 롤백돼도 이미 낸 이벤트는 바깥 트랜잭션이 커밋되면 나간다 — 웹은 다시 읽기만 하므로 헛 신호일 뿐 해롭지
 * 않다.
 */
@Component
@RequiredArgsConstructor
public class WorkflowRunChangeNotifier {

  /** 리소스 이름 — 프론트 무효화 맵과 계약 테스트(resource-contract.json)로 일치를 고정한다. */
  public static final String RESOURCE_WORKFLOW_RUN = "workflow-run";

  private final ApplicationEventPublisher publisher;
  private final WorkflowRunRepository runRepository;
  private final WorkflowRepository workflowRepository;
  private final IssueRepository issueRepository;
  private final ProjectRepository projectRepository;

  /** 실행이 바뀌었음을 알린다(op=updated). 같은 트랜잭션의 같은 실행은 한 번만 나간다. */
  public void changed(long runId) {
    collect(runId, ResourceChangedEvent.OP_UPDATED);
  }

  /**
   * 실행이 시작되었음을 알린다(op=created). 같은 트랜잭션의 같은 실행은 첫 호출만 나간다 — 시작 이벤트(RUN_STARTED)가 그 실행의 첫 줄이라 보통 이
   * 호출이 먼저 와 created 로 나가지만, 다른 알림이 먼저 왔다면 updated 로 나간 뒤라 created 는 나가지 않는다.
   */
  public void created(long runId) {
    collect(runId, ResourceChangedEvent.OP_CREATED);
  }

  /**
   * 여러 실행이 한꺼번에 바뀌었음을 알린다(op=updated) — 이슈 일괄 닫힘처럼 한 트랜잭션에서 실행이 많이 끝나는 경로용이다. 실행마다 이슈·프로젝트·정의를 읽지
   * 않고 이슈 한 번·프로젝트당 한 번만 읽어 프로젝트당 이벤트 1건(ids=[runId…])을 낸다. 실행이 섞여 있어 workflowId·issueId 는 싣지 않는다 —
   * 웹은 이 경우 실행·이슈 카드 캐시를 접두사로 넓게 다시 읽는다. 이미 이 트랜잭션에서 알린 실행은 뺀다.
   */
  public void changedAll(Collection<RunRow> runs) {
    List<RunRow> fresh = runs.stream().filter(r -> markPublished(r.id())).toList();
    if (fresh.isEmpty()) {
      return;
    }
    Map<Long, IssueRow> issues = new HashMap<>();
    issueRepository
        .findByIds(fresh.stream().map(RunRow::issueId).distinct().toList())
        .forEach(i -> issues.put(i.id(), i));
    Map<Long, List<Long>> runIdsByProject = new LinkedHashMap<>();
    for (RunRow run : fresh) {
      IssueRow issue = issues.get(run.issueId());
      if (issue != null) {
        runIdsByProject.computeIfAbsent(issue.projectId(), k -> new ArrayList<>()).add(run.id());
      }
    }
    runIdsByProject.forEach(
        (projectId, runIds) ->
            projectRepository
                .findById(projectId)
                .ifPresent(
                    project ->
                        publisher.publishEvent(
                            ResourceChangedEvent.of(
                                RESOURCE_WORKFLOW_RUN,
                                ResourceChangedEvent.OP_UPDATED,
                                ProjectAudienceResolver.SCOPE,
                                project.id(),
                                runIds,
                                Map.of("projectKey", project.key()),
                                null))));
  }

  /** 트랜잭션이 있으면 그 트랜잭션에서 실행당 첫 호출 때만 바로 발행하고, 없으면 바로 발행한다. */
  private void collect(long runId, String op) {
    if (markPublished(runId)) {
      publish(runId, op);
    }
  }

  /**
   * 이 실행을 현재 트랜잭션에서 처음 알리는지 — 처음이면 true 로 기록해 두고, 이미 알렸으면 false. 동기화가 없으면 모아 둘 곳이 없어 늘 true.
   *
   * <p>알린 실행 집합은 트랜잭션 동기화 목록에 등록한 {@link Published} 객체에 둔다. 동기화 목록은 트랜잭션별이라(안쪽 REQUIRES_NEW 가 바깥을
   * 멈추면 새 목록을 쓴다) 바깥·안쪽 트랜잭션이 집합을 공유하지 않는다 — 고정 키 자원에 두면 공유돼 안쪽이 낸 실행을 바깥이 다시 바꿔도 이벤트가 빠진다. 커밋
   * 직전(beforeCommit)에 모아 내지 않는 이유: ResourceSseDispatcher 가 BEFORE_COMMIT 리스너라, 트랜잭션이 beforeCommit 을
   * 도는 중에 발행하면 리스너 등록이 늦어 SSE 로 나가지 않는다(라이브 검증에서 확인). 그래서 트랜잭션 안에서 발행하고 리스너가 커밋 직전에 보낸다 — 롤백이면 리스너가
   * 돌지 않아 이벤트도 없다.
   */
  private boolean markPublished(long runId) {
    if (!TransactionSynchronizationManager.isSynchronizationActive()) {
      return true;
    }
    Published published =
        TransactionSynchronizationManager.getSynchronizations().stream()
            .filter(Published.class::isInstance)
            .map(Published.class::cast)
            .findFirst()
            .orElse(null);
    if (published == null) {
      published = new Published();
      TransactionSynchronizationManager.registerSynchronization(published);
    }
    return published.runIds.add(runId);
  }

  /** 한 트랜잭션에서 이미 알린 실행 id 집합 — 동기화 목록에 달려 그 트랜잭션이 끝나면 함께 사라진다. */
  private static final class Published implements TransactionSynchronization {
    private final Set<Long> runIds = new HashSet<>();
  }

  /** 실행→이슈→프로젝트·정의를 읽어 이벤트 1건을 낸다. 하나라도 없으면(지워진 이슈 등) 조용히 건너뛴다. */
  private void publish(long runId, String op) {
    var run = runRepository.findRun(runId).orElse(null);
    if (run == null) {
      return;
    }
    var issue = issueRepository.findById(run.issueId()).orElse(null);
    if (issue == null) {
      return;
    }
    var project = projectRepository.findById(issue.projectId()).orElse(null);
    if (project == null) {
      return;
    }
    Map<String, Object> attrs = new LinkedHashMap<>();
    attrs.put("projectKey", project.key());
    attrs.put("issueId", issue.id());
    attrs.put("issueNumber", issue.number());
    workflowRepository
        .findVersionRefById(run.versionId())
        .ifPresent(v -> attrs.put("workflowId", v.workflowId()));
    publisher.publishEvent(
        ResourceChangedEvent.of(
            RESOURCE_WORKFLOW_RUN,
            op,
            ProjectAudienceResolver.SCOPE,
            project.id(),
            List.of(runId),
            attrs,
            null));
  }
}
