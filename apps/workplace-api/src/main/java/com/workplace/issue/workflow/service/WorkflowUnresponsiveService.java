package com.workplace.issue.workflow.service;

import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.realtime.AgentConnectionRepository.LastSeen;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeUnresponsive;
import com.workplace.issue.repository.AiAgentRepository;
import com.workplace.issue.repository.AiAgentRepository.WorkRow;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.AiAgentStatusService;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.UnresponsiveRules;
import com.workplace.issue.workflow.domain.UnresponsiveRules.AgentFacts;
import com.workplace.issue.workflow.domain.UnresponsiveRules.Verdict;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Unresponsive;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.dto.AssigneeInfo;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 담당 AI 반응 없음 감시(WP-2249, 설계 「감시」) — 워크플로우 실행이 머문 agent_task 방문에서 담당 AI 가 모두 기준 시간 넘게 반응하지 않으면(시작 안
 * 함·소식 없음) 실행을 SUSPENDED(조치 필요)로, 방문을 FAILED(error = 까닭 문구)로 바꾸고 NODE_UNRESPONSIVE 이벤트를 남긴 뒤 이슈 담당
 * 사람·프로젝트 관리자에게 알린다. 판정 규칙은 {@link UnresponsiveRules}, 멈춤 쓰기는 실패 보고와 같은 {@link
 * WorkflowAgentWorkBridge#suspendVisit} 이다.
 *
 * <p>대상: 열린 실행의 ACTIVE 방문 중 실행이 RUNNING · 노드가 agent_task · 유효 unresponsive 가 off 아님 · 방문 담당에 AI 가 한
 * 명 이상. 사람 차례(WAITING)·이미 멈춘 실행·사람만 맡은 노드는 보지 않는다.
 *
 * <p>트랜잭션 구조는 기다림 타이머({@link WorkflowTimerService})와 같다: 후보 조회 한 번과 방문마다 짧은 트랜잭션(NESTED)을 따로 열어
 * 커밋한다. 한 방문의 실패는 그 방문만 되돌리고 로그를 남긴 뒤 다음 방문으로 간다. 왜 타이머 안에 두지 않나: 타이머는 「알림만, 상태를 바꾸지 않는다」는 계약이다.
 */
@Slf4j
@Component
public class WorkflowUnresponsiveService {

  /**
   * 다른 이슈의 진행 행이 이 상태면 담당 AI 는 「다른 일 중」이다(WP-2404). WORKING 은 지금 하는 중, WAITING(리뷰·CI
   * 대기)·SCHEDULED(예약)는 그 이슈를 맡아 둔 채 기다리는 중이라 새 일을 바로 못 집을 수 있다.
   * INPUT_REQUIRED·BLOCKED·AUTH_REQUIRED 등 사람·외부 입력을 기다리며 손이 비는 상태는 바쁨으로 세지 않는다.
   *
   * <p>슬롯 상한({@link AiAgentStatusService#SLOT_STATES})과 일부러 다르다 — 그쪽은 「이 AI 가 쥔 일의 수」(사람 답을 기다리는
   * INPUT_REQUIRED· AUTH_REQUIRED 포함, 예약 SCHEDULED 제외)이고, 이쪽은 「새로 받은 노드를 바로 못 집는 사정이 있는가」다.
   */
  private static final Set<String> BUSY_STATES =
      Set.of(AgentWorkState.WORKING, AgentWorkState.WAITING, AgentWorkState.SCHEDULED);

  private final WorkflowRunRepository runRepository;
  private final WorkflowModelLoader modelLoader;
  private final IssueRepository issueRepository;
  private final ProjectRepository projectRepository;
  private final AgentConnectionRepository agentConnectionRepository;
  private final AgentRuntimeSummaries agentRuntimeSummaries;
  private final AiAgentRepository aiAgentRepository;
  private final WorkflowAgentWorkBridge bridge;
  private final ApplicationEventPublisher publisher;

  /** 후보 조회·방문마다 쓰는 짧은 트랜잭션 — NESTED 를 고른 이유는 {@link WorkflowTimerService} 의 같은 칸과 같다. */
  private final TransactionTemplate visitTx;

  public WorkflowUnresponsiveService(
      WorkflowRunRepository runRepository,
      WorkflowModelLoader modelLoader,
      IssueRepository issueRepository,
      ProjectRepository projectRepository,
      AgentConnectionRepository agentConnectionRepository,
      AgentRuntimeSummaries agentRuntimeSummaries,
      AiAgentRepository aiAgentRepository,
      WorkflowAgentWorkBridge bridge,
      ApplicationEventPublisher publisher,
      PlatformTransactionManager txManager) {
    this.runRepository = runRepository;
    this.modelLoader = modelLoader;
    this.issueRepository = issueRepository;
    this.projectRepository = projectRepository;
    this.agentConnectionRepository = agentConnectionRepository;
    this.agentRuntimeSummaries = agentRuntimeSummaries;
    this.aiAgentRepository = aiAgentRepository;
    this.bridge = bridge;
    this.publisher = publisher;
    this.visitTx = new TransactionTemplate(txManager);
    this.visitTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  /**
   * 현재 테넌트({@link TenantContext})에서 반응 없는 방문을 멈춘다. 들어간 지 가장 짧은 기준 시간도 안 된 방문은 실행·모델만으로 걸러 잠그지 않는다 —
   * 그보다 일찍 반응 없음이 될 수 없다(소식 없음도 들어간 시각부터 센다). 기준을 넘긴 방문도 먼저 잠그지 않고 판정해 보고, 반응 없음일 때만 이슈 행을 잠가 다시
   * 확인한다 — 오래 일하는 방문(대부분 반응 있음)이 매 회차 잠금을 잡지 않게 한다.
   *
   * @return 멈춘 방문 수
   */
  public int runDue(Instant now) {
    Map<Long, Optional<WorkflowModel>> models = new HashMap<>();
    Map<Long, Optional<RunRow>> runs = new HashMap<>();
    // 프로젝트 id → 프로젝트 키 — 이슈 키(managed 판정)를 방문마다 다시 읽지 않는다.
    Map<Long, Optional<String>> projectKeys = new HashMap<>();
    int suspended = 0;
    // TIMER_ESCALATE 가 남은 방문도 봐야 하므로 타이머 후보가 아닌 전용 조회를 쓴다.
    List<NodeRunRow> visits = visitTx.execute(s -> runRepository.findActiveNodeRunsOfRunningRuns());
    for (NodeRunRow visit : visits) {
      try {
        RunRow run = cached(runs, visit.runId(), runRepository::findRun).orElse(null);
        if (run == null || !RunState.RUNNING.equals(run.status())) continue;
        WorkflowModel model = cached(models, run.versionId(), modelLoader::find).orElse(null);
        if (model == null) continue;
        Unresponsive rule = ruleOf(model, visit.nodeKey());
        if (rule == null || visit.enteredAt().plus(shortest(rule)).isAfter(now)) continue;
        // 잠그기 전 판정 — 반응 있음이면 잠금·재확인 없이 넘어간다.
        Boolean likely =
            visitTx.execute(
                s ->
                    issueRepository
                        .findById(run.issueId())
                        .map(i -> judgeAll(i, visit, rule, now, projectKeys) != null)
                        .orElse(false));
        if (!Boolean.TRUE.equals(likely)) continue;
        Boolean acted = visitTx.execute(s -> handle(run.issueId(), visit, rule, now, projectKeys));
        if (Boolean.TRUE.equals(acted)) suspended++;
      } catch (Exception e) {
        // 한 방문의 실패가 나머지 방문을 막지 않게 한다.
        log.warn("[workflow-unresponsive] 방문 {} 처리 실패 — 건너뜀", visit.id(), e);
      }
    }
    return suspended;
  }

  /** 호출 안 캐시 조회 — 없는 값도 담고, 짧은 트랜잭션(또는 세이브포인트) 안에서 읽는다(타이머와 같다). */
  private <V> Optional<V> cached(
      Map<Long, Optional<V>> cache, long key, Function<Long, Optional<V>> loader) {
    Optional<V> hit = cache.get(key);
    if (hit != null) return hit;
    Optional<V> loaded = visitTx.execute(s -> loader.apply(key));
    cache.put(key, loaded);
    return loaded;
  }

  /** 노드의 유효 감시 기준 — agent_task 가 아니거나(effectiveUnresponsive 가 null) off 면 null(감시 안 함). */
  private static Unresponsive ruleOf(WorkflowModel model, String nodeKey) {
    Unresponsive u = model.effectiveUnresponsive(model.nodes().get(nodeKey));
    return u == null || u.off() ? null : u;
  }

  /** 세 기준 중 가장 짧은 것 — 이보다 먼저 들어간 방문은 아무 규칙에도 걸리지 않는다. */
  private static Duration shortest(Unresponsive u) {
    return Stream.of(u.pickup(), u.pickupBusy(), u.silence())
        .min(Duration::compareTo)
        .orElseThrow();
  }

  /**
   * 방문 하나를 판정하고 반응 없음이면 멈춘다(방문 트랜잭션 안). 이슈 행을 먼저 잠가 — 이동·조치·보고와 같은 순서 — 그사이 바뀌지 못하게 한 뒤 실행과 지금 방문을
   * 다시 읽어 실행 RUNNING·지금 방문이 후보와 같고 ACTIVE 인지 확인한다. 아니면 아무것도 쓰지 않는다.
   *
   * @return 멈췄는지
   */
  private boolean handle(
      long issueId,
      NodeRunRow candidate,
      Unresponsive rule,
      Instant now,
      Map<Long, Optional<String>> projectKeys) {
    IssueRow issue = issueRepository.findActiveByIdForNoKeyUpdate(issueId).orElse(null);
    if (issue == null) return false;
    RunRow run = runRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null || !RunState.RUNNING.equals(run.status())) return false;
    NodeRunRow visit =
        NodeRunRow.latestVisit(runRepository.findNodeRuns(run.id()), run.currentNode());
    if (visit == null
        || visit.id() != candidate.id()
        || !RunState.NODE_ACTIVE.equals(visit.status())) {
      return false;
    }
    // 잠근 뒤의 사실로 다시 판정한다 — 잠그기 전 판정 뒤 AI 가 보고했을 수 있다.
    Judged judged = judgeAll(issue, visit, rule, now, projectKeys);
    if (judged == null) return false;
    List<AgentFacts> facts = judged.facts();
    List<Verdict> verdicts = judged.verdicts();
    String message = UnresponsiveRules.message(facts, verdicts, visit.enteredAt(), now);
    if (!bridge.suspendVisit(
        run,
        visit,
        WorkflowRunWriter.NODE_UNRESPONSIVE,
        payload(visit, facts, verdicts, message),
        message,
        null,
        now)) {
      return false;
    }
    publisher.publishEvent(
        new WorkflowNodeUnresponsive(
            TenantContext.get(), run.id(), run.issueId(), visit.nodeKey(), message));
    return true;
  }

  /** 담당 AI 모두의 사실과 판정(같은 순서) — 모두 반응 없음일 때만 만든다. */
  private record Judged(List<AgentFacts> facts, List<Verdict> verdicts) {}

  /**
   * 방문 담당 AI 를 모두 판정한다. 담당에 AI 가 없거나 한 명이라도 반응 있으면 null(멈추지 않는다).
   *
   * @param projectKeys 호출 안 프로젝트 키 캐시(runDue 한 번 동안)
   */
  private Judged judgeAll(
      IssueRow issue,
      NodeRunRow visit,
      Unresponsive rule,
      Instant now,
      Map<Long, Optional<String>> projectKeys) {
    List<AssigneeInfo> agents = bridge.agentsOf(visit.assigneeIds());
    if (agents.isEmpty()) return null;
    List<AgentFacts> facts = factsOf(issue, agents, issueKeyOf(issue, projectKeys));
    List<Verdict> verdicts = new ArrayList<>();
    for (AgentFacts f : facts) {
      Verdict v = UnresponsiveRules.judge(f, rule, visit.enteredAt(), now);
      // 한 명이라도 반응 있으면 멈추지 않는다.
      if (!v.unresponsive()) return null;
      verdicts.add(v);
    }
    return new Judged(facts, verdicts);
  }

  /**
   * 담당 AI 마다 판정 사실을 모은다. 접속(agent_connection)·실행 설정 요약·열린 작업 행은 담당 AI id 로 한 번씩 읽는다 — 가용성
   * 조회(WP-2244 {@code AgentAvailabilityService})와 같은 출처·같은 꺼짐 기준(외부 AI 만, 마지막 접속 15분, DB 시계)이다. 마지막
   * 소식 계산용으로 행의 하트비트 시각(WP-2352)도 함께 넘기고, managed AI 가 이 이슈의 하위 키를 들고 있으면 들고 있는 키에 이 이슈 키를 더해 「들고
   * 있지 않음」으로 몰리지 않게 한다.
   */
  private List<AgentFacts> factsOf(IssueRow issue, List<AssigneeInfo> agents, String issueKey) {
    List<Long> ids = agents.stream().map(AssigneeInfo::id).toList();
    Map<Long, LastSeen> seen = agentConnectionRepository.findLastSeen(ids);
    Map<Long, AgentRuntimeSummary> summaries = agentRuntimeSummaries.summariesOf(ids);
    Map<Long, List<WorkRow>> works =
        aiAgentRepository.findLiveWorks(ids).stream()
            .collect(Collectors.groupingBy(WorkRow::workerId));
    List<AgentFacts> facts = new ArrayList<>();
    // 이 이슈의 하위 키 집합 — 담당 AI 마다 재귀 쿼리를 되풀이하지 않게 필요할 때 한 번만 읽는다.
    Supplier<Set<String>> descendants = memoize(() -> issueRepository.descendantKeys(issue.id()));
    for (AssigneeInfo a : agents) {
      LastSeen s = seen.get(a.id());
      boolean external = a.isExternalAgent();
      boolean online =
          external
              && s != null
              && AiAgentStatusService.isConnectedWithin(
                  s.at(), s.now(), AiAgentStatusService.ASSIGNABLE_ONLINE_WINDOW);
      List<WorkRow> rows = works.getOrDefault(a.id(), List.of());
      WorkRow here = rows.stream().filter(r -> r.issueId() == issue.id()).findFirst().orElse(null);
      // 다른 이슈에서 바쁜 진행 행의 이슈 키들 — 비어 있지 않으면 이 AI 는 다른 일 중이다(WP-2404).
      List<String> otherBusyKeys = otherBusyKeys(rows, issue.id(), descendants);
      AgentRuntimeSummary summary = summaries.get(a.id());
      List<String> held = summary == null ? List.of() : summary.issueKeys();
      // 하위 이슈 키를 들고 있으면 이 이슈 일을 하는 것이다(WP-2352) — rules 는 그대로 두고 이 이슈 키를 더해 넘긴다.
      if (issueKey != null
          && !held.isEmpty()
          && !held.contains(issueKey)
          && holdsDescendant(descendants.get(), held)) {
        List<String> withThis = new ArrayList<>(held);
        withThis.add(issueKey);
        held = withThis;
      }
      facts.add(
          new AgentFacts(
              a.id(),
              a.name(),
              external,
              online,
              s == null ? null : s.at(),
              here == null ? null : here.state(),
              here == null ? null : here.updatedAt(),
              otherBusyKeys,
              summary != null,
              held,
              issueKey,
              here == null ? null : here.heartbeatAt()));
    }
    return facts;
  }

  /**
   * 다른 이슈에서 바쁜(BUSY_STATES) 진행 행의 이슈 키들(중복 없이, 행 순서). 이 이슈 자신의 행과 이 이슈의 하위(손자 이하 포함) 이슈 행은 뺀다 — 하위의
   * 리뷰·CI 를 기다리는 것은 이 이슈 일의 일부라 「다른 일」이 아니다(managed AI 의 하위 키 보유와 같은 이유, WP-2352). 하위 키 집합은 후보 키가
   * 있을 때만 읽는다.
   */
  private static List<String> otherBusyKeys(
      List<WorkRow> rows, long issueId, Supplier<Set<String>> descendants) {
    List<String> keys =
        rows.stream()
            .filter(r -> r.issueId() != issueId && BUSY_STATES.contains(r.state()))
            .map(WorkRow::issueKey)
            .toList();
    if (keys.isEmpty()) return keys;
    Set<String> own = descendants.get();
    return keys.stream().filter(k -> !own.contains(k)).toList();
  }

  /** 들고 있는 키 중 이 이슈의 하위(손자 이하 포함) 이슈 키가 있는지 — 하위 키 집합은 이슈마다 DB 재귀 한 번으로 읽어 넘긴다. */
  private static boolean holdsDescendant(Set<String> descendants, List<String> held) {
    return held.stream().anyMatch(descendants::contains);
  }

  /** 처음 부를 때 한 번만 계산해 두는 공급자 — 하위 키 집합을 담당 AI 수만큼 다시 읽지 않으려는 것(스레드 하나에서만 쓴다). */
  private static <T> Supplier<T> memoize(Supplier<T> source) {
    Object[] box = new Object[1];
    boolean[] done = new boolean[1];
    return () -> {
      if (!done[0]) {
        box[0] = source.get();
        done[0] = true;
      }
      @SuppressWarnings("unchecked")
      T value = (T) box[0];
      return value;
    };
  }

  /**
   * 이슈 키(예: WP-12) — 프로젝트가 안 보이면 null(그때 판정은 managed 의 「들고 있지 않음」 검사만 건너뛰고 다른 판정은 그대로 한다). 프로젝트 키는
   * runDue 한 번 동안 프로젝트마다 한 번만 읽는다.
   */
  private String issueKeyOf(IssueRow issue, Map<Long, Optional<String>> projectKeys) {
    return projectKeys
        .computeIfAbsent(issue.projectId(), id -> projectRepository.findById(id).map(p -> p.key()))
        .map(key -> IssueKeys.format(key, issue.number()))
        .orElse(null);
  }

  /**
   * NODE_UNRESPONSIVE payload — {node, nodeRunId, rule, thresholdMinutes, message, agents:[{id,
   * name, lastSeenAt, lastReportAt, busyKeys}]}. rule·thresholdMinutes 는 문구와 같이 첫 AI 기준이다. 화면·MCP 의
   * 멈춘 까닭(view suspendReason)이 이 이벤트 종류와 방문 error 를 읽는다.
   */
  private static Map<String, Object> payload(
      NodeRunRow visit, List<AgentFacts> facts, List<Verdict> verdicts, String message) {
    List<Map<String, Object>> agents = new ArrayList<>();
    for (int i = 0; i < facts.size(); i++) {
      AgentFacts f = facts.get(i);
      Map<String, Object> a = new LinkedHashMap<>();
      a.put("id", f.id());
      a.put("name", f.name());
      a.put("lastSeenAt", f.lastSeenAt() == null ? null : f.lastSeenAt().toString());
      a.put("lastReportAt", f.rowUpdatedAt() == null ? null : f.rowUpdatedAt().toString());
      // 마지막 하트비트(WP-2352) — 문구의 경과 시간은 보고·하트비트 중 늦은 쪽이라 payload 에도 함께 남긴다.
      a.put("heartbeatAt", f.rowHeartbeatAt() == null ? null : f.rowHeartbeatAt().toString());
      a.put("busyKeys", verdicts.get(i).busyKeys());
      agents.add(a);
    }
    Verdict first = verdicts.getFirst();
    return WorkflowRunWriter.map(
        "node",
        visit.nodeKey(),
        "nodeRunId",
        visit.id(),
        "rule",
        first.rule(),
        "thresholdMinutes",
        first.threshold().toMinutes(),
        "message",
        message,
        "agents",
        agents);
  }
}
