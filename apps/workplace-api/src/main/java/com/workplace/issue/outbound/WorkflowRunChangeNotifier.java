package com.workplace.issue.outbound;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.outbound.ProjectAudienceResolver;
import com.workplace.project.repository.ProjectRepository;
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
 */
@Component
@RequiredArgsConstructor
public class WorkflowRunChangeNotifier {

  /** 리소스 이름 — 프론트 무효화 맵과 계약 테스트(resource-contract.json)로 일치를 고정한다. */
  public static final String RESOURCE_WORKFLOW_RUN = "workflow-run";

  /** 트랜잭션 자원 키 — 이 트랜잭션에서 이미 발행한 runId 집합. */
  private static final Object PENDING_KEY = new Object();

  private final ApplicationEventPublisher publisher;
  private final WorkflowRunRepository runRepository;
  private final WorkflowRepository workflowRepository;
  private final IssueRepository issueRepository;
  private final ProjectRepository projectRepository;

  /** 실행이 바뀌었음을 알린다(op=updated). 같은 트랜잭션의 같은 실행은 한 번만 나간다. */
  public void changed(long runId) {
    collect(runId, ResourceChangedEvent.OP_UPDATED);
  }

  /** 실행이 시작되었음을 알린다(op=created). 같은 트랜잭션에서 다른 알림과 겹치면 created 가 이긴다. */
  public void created(long runId) {
    collect(runId, ResourceChangedEvent.OP_CREATED);
  }

  /**
   * 트랜잭션이 있으면 그 트랜잭션에서 실행당 첫 호출 때만 바로 발행하고, 없으면 바로 발행한다.
   *
   * <p>커밋 직전(beforeCommit)에 모아 내지 않는 이유: ResourceSseDispatcher 가 BEFORE_COMMIT 리스너라, 트랜잭션이
   * beforeCommit 을 도는 중에 발행하면 리스너 등록이 늦어 SSE 로 나가지 않는다(라이브 검증에서 확인). 그래서 트랜잭션 안에서 발행하고 리스너가 커밋 직전에
   * 보낸다 — 롤백이면 리스너가 돌지 않아 이벤트도 없다.
   */
  @SuppressWarnings("unchecked")
  private void collect(long runId, String op) {
    if (!TransactionSynchronizationManager.isSynchronizationActive()) {
      publish(runId, op);
      return;
    }
    Set<Long> published = (Set<Long>) TransactionSynchronizationManager.getResource(PENDING_KEY);
    if (published == null) {
      published = new HashSet<>();
      TransactionSynchronizationManager.bindResource(PENDING_KEY, published);
      TransactionSynchronizationManager.registerSynchronization(new Release());
    }
    // 같은 트랜잭션의 같은 실행은 한 번만 — 시작(created)이 보통 첫 줄이라 created 가 이긴다.
    if (published.add(runId)) {
      publish(runId, op);
    }
  }

  /** 트랜잭션이 끝나면(커밋·롤백 모두) 발행한 실행 기록을 푼다. */
  private static final class Release implements TransactionSynchronization {
    @Override
    public void afterCompletion(int status) {
      TransactionSynchronizationManager.unbindResourceIfPossible(PENDING_KEY);
    }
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
