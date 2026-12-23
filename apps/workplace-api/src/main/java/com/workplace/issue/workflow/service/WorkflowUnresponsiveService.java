package com.workplace.issue.workflow.service;

import com.workplace.global.ai.AgentAccountLimit;
import com.workplace.global.ai.AgentAccountLimits;
import com.workplace.global.ai.AgentActivityLookup;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.realtime.AgentConnectionRepository.LastSeen;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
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
import com.workplace.issue.workflow.repository.RunEventRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.dto.AssigneeInfo;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 담당 AI 반응 없음 감시(WP-2249, 설계 「감시」) — 워크플로우 실행이 머문 agent_task 방문에서 담당 AI 가 모두 기준 시간 넘게 반응하지 않으면(시작 안
 * 함·소식 없음) 실행을 SUSPENDED(조치 필요)로, 방문을 FAILED(error = 까닭 문구)로 바꾸고 NODE_UNRESPONSIVE 이벤트를 남긴 뒤 이슈 담당
 * 사람·프로젝트 관리자에게 알린다. 판정 규칙은 {@link UnresponsiveRules}, 멈춤 쓰기는 실패 보고와 같은 {@link
 * WorkflowAgentWorkBridge#suspendVisit} 이다.
 *
 * <p>대상: 열린 실행의 ACTIVE 방문 중 실행이 RUNNING · 노드가 agent_task · 유효 unresponsive 가 off 아님 · 방문 담당에 AI 가 한
 * 명 이상. 사람 차례(WAITING)·이미 멈춘 실행·사람만 맡은 노드는 보지 않는다.
 *
 * <p>살아 있는 담당 AI(실행 중인 managed·접속 중인 외부·내부 AI)가 아직 시작하지 않은 것은 차례를 기다리는 것으로 보고 멈추지 않는다(WP-2596).
 *
 * <p>계정 사용 한도(WP-2401): 반응 없는 담당 AI 의 Claude 계정이 LIMIT_REACHED 면 멈추지 않고 한도 대기(NODE_LIMIT_WAIT)로
 * 기록했다가, 풀리면 NODE_LIMIT_CLEARED 를 남기고 다시 깨운 뒤 풀린 시각부터 다시 센다. 알림은 보내지 않는다.
 *
 * <p>트랜잭션 구조는 기다림 타이머({@link WorkflowTimerService})와 같다: 후보 조회 한 번과 방문마다 짧은 트랜잭션(NESTED)을 따로 열어
 * 커밋한다. 한 방문의 실패는 그 방문만 되돌리고 로그를 남긴 뒤 다음 방문으로 간다. 왜 타이머 안에 두지 않나: 타이머는 「알림만, 상태를 바꾸지 않는다」는 계약이다.
 */
@Slf4j
@Component
public class WorkflowUnresponsiveService {

  private final WorkflowRunRepository runRepository;
  private final WorkflowModelLoader modelLoader;
  private final IssueRepository issueRepository;
  private final ProjectRepository projectRepository;
  private final AgentConnectionRepository agentConnectionRepository;
  private final AgentRuntimeSummaries agentRuntimeSummaries;
  // managed AI 의 마지막 활동 시각(WP-3034, 이벤트 연결·하트비트 중 늦은 것) — 실행기 desired 의 lastSeenAt 과 같은 정의를 포트 한
  // 곳에서 읽는다.
  private final AgentActivityLookup agentActivity;
  private final AiAgentRepository aiAgentRepository;
  private final WorkflowAgentWorkBridge bridge;
  private final ApplicationEventPublisher publisher;
  // 담당 AI 계정 사용 한도(WP-2401) — issue 모듈은 agentaccount 를 모르므로 global 포트로 읽는다.
  private final AgentAccountLimits agentAccountLimits;
  // 한도 대기·풀림 이벤트 쓰기(insertEvent + 실행 화면 실시간 갱신).
  private final WorkflowRunWriter writer;
  private final ObjectMapper objectMapper;
  // 오프라인 2시간 규칙(WP-3035) — 시작 전 노드를 온라인 후보로 옮기는 일과 오프라인 판정의 방문 기준 시각을 재분배 서비스와 한 곳에서 맞춘다.
  private final WorkflowRebalanceService rebalanceService;

  /** 외부 AI 가 이 시간 넘게 접속하지 않으면 오프라인으로 본다(WP-3035, 재분배의 오프라인 이동과 같은 설정). */
  private final Duration offlineAfter;

  /**
   * 계정 조회가 이보다 오래됐으면 멈추기 전에 한 번 다시 조회한다(WP-2401) — 낡은 「한도 아님」으로 멈추지 않게.
   *
   * <p>주의: 수집기의 tryClaim 은 대략 (간격 − 여유) — 기본 10분 간격이면 약 8분 — 이 지나야 새 조회를 받아 주므로, 조회가 5~8분 묵은 경우
   * requestCheck 는 false 를 돌려주고 노드는 바로 멈춘다(스펙에서 받아들인 한계).
   */
  static final Duration RECHECK_AFTER = Duration.ofMinutes(5);

  /**
   * managed AI 의 활동 창(WP-3034) — 마지막 활동(이벤트 연결·하트비트 중 늦은 것)이 이보다 오래되면 Pod 가 떠 있어도 살아 있지 않다고 본다.
   * 실행기의 접속 감시 기준(다시 띄우기 30분 + 다시 띄운 뒤 접속 실패 15분)을 더한 값이라, 보통은 실행기의 판정(RESTARTING·CONNECT_FAILED)이
   * 먼저 나오고 이 창은 판정이 없을 때(실행기 재시작으로 메모리 판정이 사라짐·한 번도 활동 기록이 없어 실행기가 다시 띄우지 않는 AI)만 뒷받침한다. 실행기 기준을
   * 바꾸면(Helm connectionWatch) 함께 맞춘다.
   */
  static final Duration MANAGED_ACTIVITY_WINDOW = Duration.ofMinutes(45);

  /** 후보 조회·방문마다 쓰는 짧은 트랜잭션 — NESTED 를 고른 이유는 {@link WorkflowTimerService} 의 같은 칸과 같다. */
  private final TransactionTemplate visitTx;

  public WorkflowUnresponsiveService(
      WorkflowRunRepository runRepository,
      WorkflowModelLoader modelLoader,
      IssueRepository issueRepository,
      ProjectRepository projectRepository,
      AgentConnectionRepository agentConnectionRepository,
      AgentRuntimeSummaries agentRuntimeSummaries,
      AgentActivityLookup agentActivity,
      AiAgentRepository aiAgentRepository,
      WorkflowAgentWorkBridge bridge,
      ApplicationEventPublisher publisher,
      AgentAccountLimits agentAccountLimits,
      WorkflowRunWriter writer,
      ObjectMapper objectMapper,
      WorkflowRebalanceService rebalanceService,
      PlatformTransactionManager txManager,
      @Value("${workplace.workflow.offline-after:PT2H}") Duration offlineAfter) {
    this.runRepository = runRepository;
    this.modelLoader = modelLoader;
    this.issueRepository = issueRepository;
    this.projectRepository = projectRepository;
    this.agentConnectionRepository = agentConnectionRepository;
    this.agentRuntimeSummaries = agentRuntimeSummaries;
    this.agentActivity = agentActivity;
    this.aiAgentRepository = aiAgentRepository;
    this.bridge = bridge;
    this.publisher = publisher;
    this.agentAccountLimits = agentAccountLimits;
    this.writer = writer;
    this.objectMapper = objectMapper;
    this.rebalanceService = rebalanceService;
    this.offlineAfter = offlineAfter;
    this.visitTx = new TransactionTemplate(txManager);
    this.visitTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  /**
   * 현재 테넌트({@link TenantContext})에서 반응 없는 방문을 멈춘다. 들어간 지 가장 짧은 기준 시간도 안 된 방문은 실행·모델만으로 걸러 잠그지 않는다 —
   * 그보다 일찍 반응 없음이 될 수 없다(소식 없음도 들어간 시각부터 센다). 기준을 넘긴 방문도 먼저 잠그지 않고 판정해 보고, 쓸 일이 있을 때만 이슈 행을 잠가 다시
   * 확인한다 — 오래 일하는 방문(대부분 반응 있음)이 매 회차 잠금을 잡지 않게 한다.
   *
   * <p>계정 사용 한도(WP-2401): 반응 없는 담당이 한도에 걸렸으면 멈추지 않고 NODE_LIMIT_WAIT 를 남기고, 대기 중인 방문은 한도가 풀렸는지·담당이
   * 일을 시작했는지만 보고 NODE_LIMIT_CLEARED 를 남긴다(풀렸으면 다시 깨움). 멈추기 직전 계정 조회가 오래된 AI 가 있으면 트랜잭션 밖에서 한 번 다시
   * 조회하고, 조회가 실제로 돌았으면 그 회차는 미룬다.
   *
   * @return 멈춘 방문 수
   */
  public int runDue(Instant now) {
    Map<Long, Optional<WorkflowModel>> models = new HashMap<>();
    Map<Long, Optional<RunRow>> runs = new HashMap<>();
    // 프로젝트 id → 프로젝트 키 — 이슈 키(managed 판정)를 방문마다 다시 읽지 않는다.
    Map<Long, Optional<String>> projectKeys = new HashMap<>();
    int suspended = 0;
    // 방문 판정 전에 managed AI 의 「살아 있지 않게 된 시각」을 먼저 기록한다(WP-2753) — Pod 재시작·축출 직후 꺼져 있던 AI 를 감시가 처음
    // 본 때부터 시작 기준을 세려는 것이다. 기록 실패가 감시 전체를 막지 않게 경고만 남기고 계속한다.
    try {
      visitTx.execute(
          s -> {
            agentRuntimeSummaries.recordLiveness(now);
            return null;
          });
    } catch (Exception e) {
      log.warn("[workflow-unresponsive] 살아 있지 않게 된 시각 기록 실패 — 감시는 계속함", e);
    }
    // TIMER_ESCALATE 가 남은 방문도 봐야 하므로 타이머 후보가 아닌 전용 조회를 쓴다.
    List<NodeRunRow> visits = visitTx.execute(s -> runRepository.findActiveNodeRunsOfRunningRuns());
    for (NodeRunRow visit : visits) {
      try {
        RunRow run = cached(runs, visit.runId(), runRepository::findRun).orElse(null);
        if (run == null || !RunState.RUNNING.equals(run.status())) continue;
        WorkflowModel model = cached(models, run.versionId(), modelLoader::find).orElse(null);
        if (model == null) continue;
        // 담당이 비어 있고 「이슈 담당에서 빠져」 비게 된 AI 작업 단계는 반응 없음 기준(off 여부·시간)과 무관하게 「담당 없음」으로 멈춘다
        // (WP-3243) — 배포 전에 비어 있던 방문이나 담당 빼기 경로가 놓친 방문을 감시가 잡는다. 기준 거르기보다 먼저 본다. 빈 방문일 때만
        // 이벤트를 읽어 대부분의 방문은 추가 조회가 없다. 빼기 이력이 없는 빈 방문(WP-2186 대기열)은 일부러 비워 둔 것이라 멈추지 않고 아래 일반
        // 판정으로 넘긴다.
        // 이력 조회도 트랜잭션 안에서 한다 — 이벤트가 RLS 테이블이라 밖에서 읽으면 테넌트 GUC 가 없어 늘 0건이다.
        if (isEmptyAgentVisit(model, visit)
            && Boolean.TRUE.equals(visitTx.execute(s -> lostAssigneesByRemoval(visit)))) {
          Boolean acted = visitTx.execute(s -> suspendEmptyVisit(run.issueId(), visit, now));
          if (Boolean.TRUE.equals(acted)) suspended++;
          continue;
        }
        Unresponsive rule = ruleOf(model, visit.nodeKey());
        // 기준 시각(base)은 들어간 시각 이상이므로 들어간 시각으로도 미도달이면 DB 를 읽지 않고 건너뛴다. 한도 대기는 기준을 넘긴 뒤에만
        // 시작되므로 대기 중인 방문은 여기서 걸러지지 않는다.
        if (rule == null || visit.enteredAt().plus(shortest(rule)).isAfter(now)) continue;
        // 잠그기 전 판정 — 할 일이 없으면 잠금·재확인 없이 넘어간다.
        Decision pre =
            visitTx.execute(
                s ->
                    issueRepository
                        .findById(run.issueId())
                        .map(i -> decide(i, visit, rule, now, projectKeys))
                        .orElse(Decision.NONE));
        if (pre == null || pre.action() == Action.NONE) continue;
        // 멈추기 직전 재조회 — 방문 트랜잭션 밖에서(네트워크 호출) 부른다.
        // 한도 대기에 들어가기 전에도 낡은 LIMIT_REACHED 로 긴 대기를 시작하지 않게 같은 재조회를 거친다(대기 AI 만 대상).
        if ((pre.action() == Action.SUSPEND || pre.action() == Action.LIMIT_WAIT)
            && deferForRecheck(pre.judged(), now, pre.action() == Action.LIMIT_WAIT)) {
          continue;
        }
        Action expected = pre.action();
        Boolean acted =
            visitTx.execute(s -> handle(run.issueId(), visit, rule, now, projectKeys, expected));
        if (Boolean.TRUE.equals(acted) && expected == Action.SUSPEND) suspended++;
      } catch (Exception e) {
        // 한 방문의 실패가 나머지 방문을 막지 않게 한다.
        log.warn("[workflow-unresponsive] 방문 {} 처리 실패 — 건너뜀", visit.id(), e);
      }
    }
    return suspended;
  }

  /** 방문이 agent_task 노드이면서 담당이 0명인지 — 사람 작업 단계는 담당 없음 멈춤 대상이 아니다(WP-3243). */
  private static boolean isEmptyAgentVisit(WorkflowModel model, NodeRunRow visit) {
    return WorkflowAgentWorkBridge.isAgentTask(model.nodes().get(visit.nodeKey()))
        && visit.assigneeIds().isEmpty();
  }

  /**
   * 그 방문이 이슈 담당 빼기로 담당을 잃었는지 — 방문의 NODE_ASSIGNEES_CHANGED 중 reason 이 ISSUE_ASSIGNEE_REMOVED 인 이벤트가
   * 있는지. 왜: 담당이 빈 agent_task 방문에는 두 가지가 있다. 담당이 있다가 빠져 비게 된 방문은 사람이 조치해야 하지만, WP-2186 「대기열」 실행은 담당을
   * 못 정해 일부러 빈 채로 시작하고 역할 구성원이 이슈 담당이 되면 채워진다(fillEmptyNode). 뒤쪽까지 멈추면 기다리는 이슈마다 「조치 필요」 알림이 쌓이므로
   * 빼기 이력으로 가른다.
   */
  private boolean lostAssigneesByRemoval(NodeRunRow visit) {
    // 이벤트를 읽어 파싱하지 않고 SQL 로 방문·까닭을 걸러 존재만 본다.
    return runRepository.existsVisitEvent(
        visit.runId(),
        WorkflowRunWriter.NODE_ASSIGNEES_CHANGED,
        visit.id(),
        WorkflowRunWriter.REASON_ISSUE_ASSIGNEE_REMOVED);
  }

  /**
   * 담당이 빈 AI 작업 방문을 멈춘다(방문 트랜잭션 안). 이슈 행을 먼저 잠근 뒤 실행·지금 방문을 다시 읽어 RUNNING·같은 방문·ACTIVE·여전히 빈 담당일 때만
   * 쓴다 — 그사이 담당이 채워졌거나 다른 회차가 이미 멈췄으면 아무것도 하지 않아 두 번 멈추거나 알리지 않는다.
   *
   * @return 멈췄는지
   */
  private boolean suspendEmptyVisit(long issueId, NodeRunRow candidate, Instant now) {
    IssueRow issue = issueRepository.findActiveByIdForNoKeyUpdate(issueId).orElse(null);
    // 닫힌 이슈에는 활성 실행이 남아 있을 수 있다 — 멈추거나 알리지 않는다(fillEmptyNode 와 같은 기준).
    if (issue == null || IssueStatuses.isClosed(issue.status())) return false;
    RunRow run = runRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null || !RunState.RUNNING.equals(run.status())) return false;
    NodeRunRow visit =
        NodeRunRow.latestVisit(runRepository.findNodeRuns(run.id()), run.currentNode());
    if (visit == null
        || visit.id() != candidate.id()
        || !RunState.NODE_ACTIVE.equals(visit.status())
        || !visit.assigneeIds().isEmpty()
        || !lostAssigneesByRemoval(visit)) {
      return false;
    }
    return bridge.suspendUnassigned(run, visit, List.of(), null, now);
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

  /**
   * pickup·silence·오프라인 기준 중 짧은 것 — 이보다 먼저 들어간 방문은 아무 규칙에도 걸리지 않는다. 오프라인 기준(WP-3035)을 넣는 까닭: 노드의
   * pickup·silence 가 오프라인 기준보다 길게 정해져 있으면 그 사이에 걸러 버려 오프라인 판정이 늦어진다.
   */
  private Duration shortest(Unresponsive u) {
    // pickupBusy 는 WP-2596 이후 판정에 쓰지 않으므로 다음 감시 시각 계산에서도 뺀다.
    return Stream.of(u.pickup(), u.silence(), offlineAfter)
        .filter(d -> d != null)
        .min(Duration::compareTo)
        .orElseThrow();
  }

  /**
   * 멈추기 직전 계정 조회 다시 요청(WP-2401) — 반응 없음 AI 중 계정에 묶였고 마지막 조회가 없거나 {@link #RECHECK_AFTER} 보다 오래된 AI
   * 마다 조회를 한 번 요청한다. 하나라도 조회가 실제로 돌았으면(true) 이번 회차는 멈추지 않는다 — 다음 회차가 새 조회 결과로 판정한다. 선점 실패·간격
   * 제한(false)뿐이면 미루지 않는다(매 회차 미뤄지지 않게). 트랜잭션 밖에서 부른다.
   *
   * @param limitedOnly true 면 한도 대기 판정을 받은 AI 만 확인한다(한도 대기 진입 전). false 면 계정에 묶인 모든 AI(멈추기 전)
   * @return 이번 회차를 미뤄야 하는지
   */
  private boolean deferForRecheck(Judged judged, Instant now, boolean limitedOnly) {
    Instant staleBefore = now.minus(RECHECK_AFTER);
    boolean claimed = false;
    for (int i = 0; i < judged.facts().size(); i++) {
      AgentFacts f = judged.facts().get(i);
      AgentAccountLimit limit = f.limit();
      if (limit == null) continue; // 묶이지 않은 AI — 지금 규칙 그대로
      // 한도 대기 진입 전이면 한도 대기 판정을 받은 AI 만 다시 확인한다.
      if (limitedOnly && !judged.verdicts().get(i).limitWait()) continue;
      // 오프라인 판정(WP-3035)은 계정 한도와 무관하다 — 한도 조회를 다시 받아도 판정이 바뀌지 않으니 회차를 미루지 않는다.
      if (UnresponsiveRules.OFFLINE.equals(judged.verdicts().get(i).rule())) continue;
      if (limit.checkedAt() != null && !limit.checkedAt().isBefore(staleBefore)) continue;
      try {
        if (agentAccountLimits.requestCheck(f.id())) claimed = true;
      } catch (Exception e) {
        // 조회 요청 실패는 미룰 근거가 아니다 — 지금 판정대로 간다.
        log.warn("[workflow-unresponsive] AI {} 계정 조회 요청 실패", f.id(), e);
      }
    }
    return claimed;
  }

  /** 방문 하나에서 할 일 — 판정 결과의 갈래. */
  private enum Action {
    /** 아무것도 하지 않음(반응 있음·대기 계속·기준 미도달). */
    NONE,
    /** 한도 대기 시작 — NODE_LIMIT_WAIT. */
    LIMIT_WAIT,
    /** 대기 중 한도가 풀림 — NODE_LIMIT_CLEARED(reset) + 다시 깨우기. */
    CLEAR_RESET,
    /** 대기 중 담당이 일을 시작함 — NODE_LIMIT_CLEARED(alive), 깨우지 않음. */
    CLEAR_ALIVE,
    /** 반응 없음 — 멈춤(NODE_UNRESPONSIVE). */
    SUSPEND
  }

  /**
   * 방문 판정 결과.
   *
   * @param judged 담당 판정(LIMIT_WAIT·SUSPEND 때) — 문구의 기준 시각도 여기서 AI 마다 읽는다({@link Judged#judgeBase})
   * @param waitAgents 대기 중일 때 WAIT payload 의 agents(CLEARED payload 에 그대로 싣는다)
   * @param wakeIds 다시 깨울 AI(CLEAR_RESET 때)
   */
  private record Decision(Action action, Judged judged, JsonNode waitAgents, List<Long> wakeIds) {
    static final Decision NONE = new Decision(Action.NONE, null, null, List.of());
  }

  /**
   * 방문 하나를 판정한다(잠그기 전·잠근 뒤 같은 함수). 그 방문의 마지막 한도 이벤트(WAIT·CLEARED)를 한 번 읽어 대기 중인지와 기준 시각을 함께 얻는다.
   *
   * <ul>
   *   <li>대기 중(마지막이 WAIT): 판정해 담당 중 한 명이라도 반응 있음이면 CLEAR_ALIVE(일하는 AI 를 다시 깨워 되돌리지 않으려 풀림 확인보다 먼저
   *       본다). 아니면 대기 AI(지금도 방문 담당인 AI 만) 계정이 모두 한도가 아니거나 결과에서 빠졌으면(묶임 풀림·폐기) CLEAR_RESET. 그 밖에는
   *       아무것도 하지 않는다(대기 중 반복 판정·재조회·멈춤 없음)
   *   <li>대기 아님: 기준 시각(들어간 시각·마지막 담당 바꾼 시각·한도 풀림 시각 중 늦은 것) + 가장 짧은 기준이 안 됐으면 NONE. 판정해 한 명이라도 반응
   *       있음이면 NONE, 한도 대기가 하나라도 있으면 LIMIT_WAIT, 모두 반응 없음이면 SUSPEND
   * </ul>
   */
  private Decision decide(
      IssueRow issue,
      NodeRunRow visit,
      Unresponsive rule,
      Instant now,
      Map<Long, Optional<String>> projectKeys) {
    RunEventRow last =
        runRepository
            .findLatestVisitEvent(visit.runId(), WorkflowRunWriter.LIMIT_EVENTS, visit.id())
            .orElse(null);
    Instant base = visit.enteredAt();
    // 풀린 뒤에는 풀린 시각부터 다시 센다 — 다시 깨운 AI 에게 시작할 시간을 새로 준다.
    if (last != null
        && WorkflowRunWriter.NODE_LIMIT_CLEARED.equals(last.type())
        && last.at().isAfter(base)) {
      base = last.at();
    }
    if (last != null && WorkflowRunWriter.NODE_LIMIT_WAIT.equals(last.type())) {
      return decideWaiting(issue, visit, rule, now, projectKeys, last, base);
    }
    // 이른 건너뛰기 — 들어간 시각(또는 한도 풀림 시각)으로도 기준 시간 전이면 담당 바꿈 이벤트를 읽지 않는다. 담당 바꾼 시각은 들어간 시각 이상이라
    // 이 시각 전에는 어떤 경우에도 기준에 이르지 않는다.
    if (base.plus(shortest(rule)).isAfter(now)) return Decision.NONE;
    // 시작 전 AI 의 PICKUP 은 마지막 담당 바꿈 시각부터 다시 센다(judgeAll) — 오프라인 이동·사람의 담당 바꿈으로 방금 받은 AI 에게 시작할 시간을
    // 새로 준다.
    Judged judged = judgeAll(issue, visit, rule, base, true, now, projectKeys);
    if (judged == null || judged.anyAlive()) return Decision.NONE;
    Action action = judged.anyLimitWait() ? Action.LIMIT_WAIT : Action.SUSPEND;
    return new Decision(action, judged, null, List.of());
  }

  /**
   * WAIT payload 를 읽는다(WP-2401). 읽지 못하면 경고만 남기고 지금 담당 AI 를 대기 AI 로 본다({@link #assigneesAsWaiting})
   * — 예외를 그대로 던지면 그 방문이 회차마다 같은 실패로 남아 영영 대기에 묶였다. 깨진 기록은 풀릴 때까지 회차마다 다시 읽히므로 스택 없이 남긴다.
   */
  private WorkflowRunWriter.LimitWaitRecord readLimitWait(
      NodeRunRow visit, RunEventRow wait, Judged judged) {
    try {
      return WorkflowRunWriter.limitWaitOf(objectMapper, wait);
    } catch (RuntimeException ex) {
      log.warn(
          "한도 대기 payload 를 읽지 못해 지금 담당 AI 를 대기 AI 로 봅니다: nodeRunId={}, eventId={}, cause={}: {}",
          visit.id(),
          wait.id(),
          ex.getClass().getSimpleName(),
          ex.getMessage());
      return assigneesAsWaiting(judged);
    }
  }

  /**
   * 깨진 WAIT 기록 대신 쓸 대기 기록 — 방금 판정한 담당 AI 전부를 대기 AI 로 본다. 대기 AI 를 비우면 아직 한도인데도 바로 풀리고(대기·풀림이 되풀이됨),
   * 한도가 정말 풀렸을 때 아무도 깨우지 않아 반응 없음으로 멈춘다. 담당 AI 가 없으면(judged null) 빈 기록 — 풀린 것으로 처리된다.
   */
  private WorkflowRunWriter.LimitWaitRecord assigneesAsWaiting(Judged judged) {
    List<WorkflowRunWriter.WaitAgent> agents = new ArrayList<>();
    var node = objectMapper.createArrayNode();
    if (judged != null) {
      for (AgentFacts f : judged.facts()) {
        agents.add(new WorkflowRunWriter.WaitAgent(f.id(), f.name()));
        node.addObject().put("id", f.id()).put("name", f.name());
      }
    }
    return new WorkflowRunWriter.LimitWaitRecord(agents, node, null);
  }

  /** 대기 중인 방문의 판정 — {@link #decide} 참고. */
  private Decision decideWaiting(
      IssueRow issue,
      NodeRunRow visit,
      Unresponsive rule,
      Instant now,
      Map<Long, Optional<String>> projectKeys,
      RunEventRow wait,
      Instant base) {
    // 대기 중에는 PICKUP 을 담당 바꿈으로 다시 세지 않는다(기존 규칙 그대로 — 풀림 판정은 시작 여부만 본다).
    Judged judged = judgeAll(issue, visit, rule, base, false, now, projectKeys);
    // 기록 일부가 깨졌으면 빈 배열로 읽고, 기록 전체를 읽지 못하면 지금 담당 AI 를 대기 AI 로 본다.
    WorkflowRunWriter.LimitWaitRecord w = readLimitWait(visit, wait, judged);
    JsonNode waitAgents = w.agentsNode();
    // 풀림(alive)은 담당 AI 가 실제로 일을 시작했을 때만 — 살아 있어도 아직 시작 전이면 한도가 풀리기 전까지 대기를 유지한다(WP-2596).
    if (judged != null && judged.anyStarted()) {
      return new Decision(Action.CLEAR_ALIVE, judged, waitAgents, List.of());
    }
    // 대기 중에 오프라인 2시간을 넘긴 AI 가 있고 아무도 반응 있음·한도 대기가 아니면 멈춘다(WP-3035) — 한도에 먼저 닿아 대기에 들어간 AI 도
    // 접속하지 않으면 사람이 봐야 한다. 한도가 풀릴 때 접속하지 않은 AI 를 깨우고(CLEAR_RESET) 시계를 다시 세지 않게 풀림 판정보다 먼저 본다.
    if (judged != null && judged.offlineStop()) {
      return new Decision(Action.SUSPEND, judged, waitAgents, List.of());
    }
    // 대기 AI 중 지금도 이 방문 담당인 AI 만 본다 — 담당에서 빠진 AI 는 풀린 것으로 본다.
    Set<Long> assigned = new HashSet<>(visit.assigneeIds());
    List<Long> waiting = new ArrayList<>();
    for (WorkflowRunWriter.WaitAgent a : w.agents()) {
      // id 가 없거나 숫자가 아닌 항목은 건너뛴다(손상된 기록 방어).
      if (a.id() != null && assigned.contains(a.id())) waiting.add(a.id());
    }
    // 방금 판정에서 읽은 한도를 그대로 쓴다(재조회 없음) — 결과에 없는 AI(담당에서 빠짐·묶임 풀림·폐기)는 풀린 것으로 본다.
    // judgeAll 은 담당 AI 가 하나도 없을 때만 null — 그땐 한도를 읽을 AI 가 없어 빈 맵(= 풀린 것으로 봄)으로 둔다.
    Map<Long, AgentAccountLimit> limits = new HashMap<>();
    if (judged != null) {
      for (AgentFacts f : judged.facts()) {
        if (f.limit() != null) limits.put(f.id(), f.limit());
      }
    }
    boolean stillLimited =
        waiting.stream().map(limits::get).anyMatch(l -> l != null && l.limitReached());
    if (stillLimited) return Decision.NONE;
    return new Decision(Action.CLEAR_RESET, judged, waitAgents, waiting);
  }

  /**
   * 방문 하나를 다시 판정하고 할 일을 쓴다(방문 트랜잭션 안). 이슈 행을 먼저 잠가 — 이동·조치·보고와 같은 순서 — 그사이 바뀌지 못하게 한 뒤 실행과 지금 방문을
   * 다시 읽어 실행 RUNNING·지금 방문이 후보와 같고 ACTIVE 인지 확인한다. 잠근 뒤의 판정이 잠그기 전과 다르면 아무것도 쓰지 않는다 — 다음 회차가 다시 본다
   * (예: 잠그기 전 한도 대기였는데 잠근 뒤 멈춤이면 재조회 없이 멈추지 않게).
   *
   * @param expected 잠그기 전 판정의 갈래
   * @return 썼는지
   */
  private boolean handle(
      long issueId,
      NodeRunRow candidate,
      Unresponsive rule,
      Instant now,
      Map<Long, Optional<String>> projectKeys,
      Action expected) {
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
    // 잠근 뒤의 사실로 다시 판정한다 — 잠그기 전 판정 뒤 AI 가 보고했거나 다른 회차가 이미 썼을 수 있다.
    Decision decision = decide(issue, visit, rule, now, projectKeys);
    if (decision.action() != expected) return false;
    return switch (expected) {
      case SUSPEND -> suspend(run, visit, decision, now);
      case LIMIT_WAIT -> {
        writeLimitEvent(
            run, WorkflowRunWriter.NODE_LIMIT_WAIT, waitPayload(visit, decision.judged()), now);
        yield true;
      }
      case CLEAR_RESET -> {
        writeLimitEvent(
            run,
            WorkflowRunWriter.NODE_LIMIT_CLEARED,
            clearedPayload(visit, decision.waitAgents(), "reset"),
            now);
        bridge.rewake(run, visit, decision.wakeIds());
        yield true;
      }
      case CLEAR_ALIVE -> {
        writeLimitEvent(
            run,
            WorkflowRunWriter.NODE_LIMIT_CLEARED,
            clearedPayload(visit, decision.waitAgents(), "alive"),
            now);
        yield true;
      }
      default -> false;
    };
  }

  /** 한도 대기 이벤트(WAIT·CLEARED) 한 건을 행위자 없이 남긴다 — 세 갈래가 같은 모양으로 쓴다. */
  private void writeLimitEvent(RunRow run, String type, Map<String, Object> payload, Instant now) {
    writer.event(run.id(), type, payload, null, now);
  }

  /**
   * 반응 없음 멈춤 — 실패 보고와 같은 멈춤 쓰기 뒤 알림 이벤트를 낸다. 문구의 경과는 첫 AI 를 판정한 기준 시각({@link
   * Judged#judgeBase})부터다(오프라인은 방문 기준 시각·마지막 접속 중 늦은 것부터).
   *
   * <p>오프라인(WP-3035)이고 아직 시작하지 않은 노드는 멈추기 전에 온라인 후보로 옮겨 본다 — 옮겼으면 멈춤도 알림도 없다(false). 옮길 곳이 없으면
   * OFFLINE 으로 멈춘다. 이미 시작한 노드는 옮기지 않고 바로 멈춘다.
   */
  private boolean suspend(RunRow run, NodeRunRow visit, Decision decision, Instant now) {
    List<AgentFacts> facts = decision.judged().facts();
    List<Verdict> verdicts = decision.judged().verdicts();
    Verdict first = verdicts.getFirst();
    if (UnresponsiveRules.OFFLINE.equals(first.rule())
        && !facts.getFirst().started()
        && tryMoveOffline(run, visit, now)) {
      return false;
    }
    // 문구는 첫 AI 를 판정한 기준 시각으로 센다 — 시작한 AI 의 SILENCE 는 들어간 시각(base), 시작 전 AI 의 PICKUP 은 담당 바꿈 시각부터.
    String message =
        UnresponsiveRules.message(
            facts,
            verdicts,
            decision.judged().judgeBase(facts.getFirst()),
            decision.judged().visitBase(),
            now);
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
    // WP-2427: 테넌트가 없는 스레드면 알림 이벤트만 건너뛴다 — 이미 쓴 멈춤이 NPE 로 되돌아가지 않게.
    TenantEvents.publishIfTenant(
        publisher,
        WorkflowNodeUnresponsive.class,
        "runId",
        run.id(),
        tenantId ->
            new WorkflowNodeUnresponsive(
                tenantId, run.id(), run.issueId(), visit.nodeKey(), message, first.rule()));
    return true;
  }

  /**
   * 오프라인 노드를 온라인 후보로 옮겨 본다(WP-3035) — 옮겼으면 true. 옮기기는 덤이라 실패해도 멈춤·알림을 막지 않는다: 예외가 그대로 올라가면 방문 처리
   * 전체가 되돌아가 멈춤도 알림도 없이 매 조회마다 같은 실패를 되풀이한다. {@code moveOffline} 은 NESTED 방문 트랜잭션(세이브포인트) 안에서 쓰므로
   * 예외가 나면 자기 쓰기는 세이브포인트로 되돌아가고, 여기서는 경고만 남긴 뒤 false 로 돌려 호출자가 OFFLINE 으로 멈추게 한다.
   */
  private boolean tryMoveOffline(RunRow run, NodeRunRow visit, Instant now) {
    try {
      return rebalanceService.moveOffline(run.id(), visit.nodeKey(), now);
    } catch (RuntimeException e) {
      log.warn(
          "[workflow-unresponsive] 오프라인 노드 옮기기 실패 — OFFLINE 으로 멈춤 (run={}, issue={})",
          run.id(),
          run.issueId(),
          e);
      return false;
    }
  }

  /**
   * 담당 AI 모두의 사실과 판정(같은 순서). base 는 시작한 AI 의 SILENCE 기준, pickupBase 는 시작 전 AI 의 PICKUP 기준,
   * visitBase 는 오프라인을 세는 방문 기준 시각(WP-3035)이다.
   */
  private record Judged(
      List<AgentFacts> facts,
      List<Verdict> verdicts,
      Instant base,
      Instant visitBase,
      Instant pickupBase) {
    /** 이 AI 를 판정한 기준 시각 — 시작했으면 base, 아니면 pickupBase. */
    Instant judgeBase(AgentFacts f) {
      return judgeBase(f, base, pickupBase);
    }

    /** judgeAll 이 판정할 때와 문구를 만들 때가 같은 규칙을 쓰게 한 곳에 둔다. */
    static Instant judgeBase(AgentFacts f, Instant base, Instant pickupBase) {
      return f.started() ? base : pickupBase;
    }

    /** 한 명이라도 반응 있음(반응 없음도 한도 대기도 아님). */
    boolean anyAlive() {
      return verdicts.stream().anyMatch(Verdict::alive);
    }

    /** 한 명이라도 반응 있음이면서 실제로 일을 시작함(진행 행이 있고 SUBMITTED 를 지남, WP-2596). */
    boolean anyStarted() {
      return IntStream.range(0, verdicts.size())
          .anyMatch(i -> verdicts.get(i).alive() && facts.get(i).started());
    }

    /** 한 명이라도 한도 대기. */
    boolean anyLimitWait() {
      return verdicts.stream().anyMatch(Verdict::limitWait);
    }

    /** 한도 대기 중에도 멈출지 — 반응 있음·한도 대기가 아무도 없고 OFFLINE 이 한 명이라도 있다(WP-3035). */
    boolean offlineStop() {
      return !anyAlive()
          && !anyLimitWait()
          && verdicts.stream().anyMatch(v -> UnresponsiveRules.OFFLINE.equals(v.rule()));
    }
  }

  /**
   * 방문 담당 AI 를 모두 판정한다(담당에 AI 가 없으면 null). 기준 시각은 셋이다.
   *
   * <ul>
   *   <li>SILENCE(시작한 AI): {@code base}(들어간 시각·한도 풀림 시각) — 다른 AI 를 더하거나 빼는 담당 바꿈으로 다시 세지 않는다(일하던 AI
   *       의 멈춤이 미뤄지지 않게)
   *   <li>PICKUP(시작 전 AI): {@code pickupFromReassign} 이면 base·마지막 담당 바꿈 시각 중 늦은 것 — 오프라인 이동·사람의 담당
   *       바꿈으로 방금 받은 AI 에게 시작할 시간을 새로 준다. 아니면(한도 대기 중) base
   *   <li>오프라인: 방문 기준 시각(들어간 시각·마지막 담당 바꿈 중 늦은 것 — 재분배의 기다림 기준과 같아 옮기기와 멈춤이 같은 시각을 센다)
   * </ul>
   *
   * <p>마지막 담당 바꿈 이벤트는 쓸 때만 읽는다 — 시작 전 AI 의 PICKUP 을 다시 셀 때, 또는 오프라인 후보가 있고 들어간 뒤 오프라인 기준 시간이 지났을 때.
   * 그 밖에는 매 점검 DB 조회를 하지 않는다(방문 기준 시각은 들어간 시각 이상이라 그 값이 판정을 바꾸지 않는다).
   *
   * @param base 들어간 시각·한도 풀림 시각 중 늦은 것
   * @param pickupFromReassign 시작 전 AI 의 PICKUP 을 마지막 담당 바꿈부터 셀지(대기 중이 아닐 때 true)
   * @param projectKeys 호출 안 프로젝트 키 캐시(runDue 한 번 동안)
   */
  private Judged judgeAll(
      IssueRow issue,
      NodeRunRow visit,
      Unresponsive rule,
      Instant base,
      boolean pickupFromReassign,
      Instant now,
      Map<Long, Optional<String>> projectKeys) {
    List<AssigneeInfo> agents = bridge.agentsOf(visit.assigneeIds());
    if (agents.isEmpty()) return null;
    List<AgentFacts> facts = factsOf(issue, agents, issueKeyOf(issue, projectKeys), now);
    boolean pickupNeeds = pickupFromReassign && facts.stream().anyMatch(f -> !f.started());
    boolean offlineNeeds =
        offlineAfter != null
            && !visit.enteredAt().plus(offlineAfter).isAfter(now)
            && facts.stream().anyMatch(f -> UnresponsiveRules.offlineCandidate(f, offlineAfter));
    Instant visitBase =
        pickupNeeds || offlineNeeds
            ? rebalanceService.offlineVisitBase(visit.runId(), visit)
            : visit.enteredAt();
    Instant pickupBase = pickupFromReassign && visitBase.isAfter(base) ? visitBase : base;
    // 시작 전 PICKUP 을 오프라인 2시간으로 미루는 것은 moveOffline 이 옮길 수 있는 방문(같은 정의)에만 — 돌아온 방문·여럿이 맡은 노드는 예전처럼
    // PICKUP.
    boolean movable = WorkflowRebalanceService.offlineMovable(visit);
    List<Verdict> verdicts = new ArrayList<>();
    for (AgentFacts f : facts) {
      verdicts.add(
          UnresponsiveRules.judge(
              f,
              rule,
              Judged.judgeBase(f, base, pickupBase),
              visitBase,
              offlineAfter,
              movable,
              now));
    }
    return new Judged(facts, verdicts, base, visitBase, pickupBase);
  }

  /**
   * NODE_LIMIT_WAIT payload — {node, nodeRunId, agents:[{id, name, accountLabel, resetsAt}],
   * resetsAt}. agents 는 한도 대기 판정을 받은 AI 만, 최상위 resetsAt 은 그중 가장 이른 값(모두 모르면 null). 시각은
   * NODE_UNRESPONSIVE 와 같은 ISO-8601 글이다.
   */
  private static Map<String, Object> waitPayload(NodeRunRow visit, Judged judged) {
    List<Map<String, Object>> agents = new ArrayList<>();
    List<Instant> resets = new ArrayList<>();
    for (int i = 0; i < judged.facts().size(); i++) {
      if (!judged.verdicts().get(i).limitWait()) continue;
      AgentFacts f = judged.facts().get(i);
      Instant resetsAt = f.limit().resetsAt();
      Map<String, Object> a = new LinkedHashMap<>();
      a.put("id", f.id());
      a.put("name", f.name());
      a.put("accountLabel", f.limit().accountLabel());
      a.put("resetsAt", resetsAt == null ? null : resetsAt.toString());
      agents.add(a);
      if (resetsAt != null) resets.add(resetsAt);
    }
    Instant earliest = resets.stream().min(Comparator.naturalOrder()).orElse(null);
    return WorkflowRunWriter.map(
        "node",
        visit.nodeKey(),
        "nodeRunId",
        visit.id(),
        "agents",
        agents,
        "resetsAt",
        earliest == null ? null : earliest.toString());
  }

  /** NODE_LIMIT_CLEARED payload — {node, nodeRunId, agents(WAIT payload 의 agents 그대로), via}. */
  private static Map<String, Object> clearedPayload(
      NodeRunRow visit, JsonNode waitAgents, String via) {
    return WorkflowRunWriter.map(
        "node", visit.nodeKey(), "nodeRunId", visit.id(), "agents", waitAgents, "via", via);
  }

  /**
   * managed AI 가 살아 있는지(WP-2596·WP-3034) — Pod 가 돌고(running), 실행기가 접속 문제(다시 띄우는 중·접속 실패)로 판정하지 않았고,
   * 마지막 활동이 {@link #MANAGED_ACTIVITY_WINDOW} 안이다. 실행기의 판정만 믿으면 실행기 재시작(메모리 판정이 사라짐)·활동 기록이 한 번도 없는
   * AI(실행기가 다시 띄우지 않음)를 영영 살아 있다고 보므로 활동 창을 뒷받침으로 둔다.
   *
   * @param activityAt 마지막 활동(이벤트 연결·하트비트 중 늦은 것, 없으면 null — 기록이 없으면 살아 있지 않다)
   */
  private static boolean managedAlive(
      AgentRuntimeSummary summary, Instant activityAt, Instant now) {
    return summary.running()
        && !summary.connectionLost()
        && activityAt != null
        && !activityAt.isBefore(now.minus(MANAGED_ACTIVITY_WINDOW));
  }

  /**
   * managed AI 가 살아 있지 않게 된 시각(WP-2753·WP-3034) — 실행 설정 요약이 없으면 null. 요약의 꺼진 시각이 기본이고, Pod 는 떠
   * 있는데(running) 살아 있지 않은 AI 는 꺼진 시각이 남지 않을 수 있으므로(Pod 가 꺼질 때만 적힌다) 견줄 시각과 더 늦은 쪽을 쓴다 — 실행기가 접속 문제로
   * 판정했으면 {@link #verdictSince}(접속 실패면 마지막 활동과 중 이른 쪽), 아니면(활동이 창 밖·없음) 마지막 활동 시각(없으면 꺼진 시각 그대로 —
   * 그것도 없으면 호출 쪽이 방문에 들어간 시각을 쓴다). 그러지 않으면 시작 안 함 기준이 방문에 들어간 시각으로 돌아가, 살아 있는 동안 오래 기다린 방문이 살아 있지
   * 않게 되자마자 멈춘다.
   */
  private static Instant notAliveSince(AgentRuntimeSummary summary, Instant activityAt) {
    if (summary == null) return null;
    Instant since = summary.notRunningSince();
    if (!summary.running()) return since;
    Instant other = summary.connectionLost() ? verdictSince(summary, activityAt) : activityAt;
    return later(since, other);
  }

  /**
   * runner 판정이 있는 AI 를 셀 시각(PR #3043 리뷰 후속). 다시 띄우는 중(RESTARTING)은 판정 시각부터 센다 — runner 는 활동이 30분 넘게
   * 끊겨야 다시 띄우므로 마지막 활동부터 세면 새 Pod 이 붙을 틈도 없이 바로 멈춘다. 접속 실패(CONNECT_FAILED)는 판정 시각이 RESTARTING 때보다
   * 15분 뒤로 밀리므로 마지막 활동과 판정 시각 중 이른 쪽(먼저 안 시각)부터 센다 — 다시 띄워도 붙지 못했으니 기다림이 늘지 않게.
   */
  private static Instant verdictSince(AgentRuntimeSummary summary, Instant activityAt) {
    Instant verdict = summary.observedConnectionSince();
    return summary.connectFailed() ? earlier(verdict, activityAt) : verdict;
  }

  /** 두 시각 중 이른 것 — 하나가 없으면(null) 다른 하나. */
  private static Instant earlier(Instant a, Instant b) {
    if (a == null) return b;
    if (b == null) return a;
    return a.isBefore(b) ? a : b;
  }

  /** 두 시각 중 늦은 것 — 하나가 없으면(null) 다른 하나. */
  private static Instant later(Instant a, Instant b) {
    if (a == null) return b;
    if (b == null) return a;
    return a.isAfter(b) ? a : b;
  }

  /**
   * 담당 AI 마다 판정 사실을 모은다. 접속(agent_connection)·실행 설정 요약·열린 작업 행은 담당 AI id 로 한 번씩 읽는다 — 가용성
   * 조회(WP-2244 {@code AgentAvailabilityService})와 같은 출처·같은 꺼짐 기준(외부 AI 만, 마지막 접속 15분, DB 시계)이다. 마지막
   * 소식 계산용으로 행의 하트비트 시각(WP-2352)도 함께 넘기고, managed AI 가 이 이슈의 하위 키를 들고 있으면 그 키는 빼고 이 이슈 키를 더해 「들고 있지
   * 않음」으로 몰리지 않게 한다. {@code alive}(WP-2596·WP-3034)는 종류별로 정한다 — managed 는 {@link
   * #managedAlive}(running·실행기 판정 없음·마지막 활동 {@link #MANAGED_ACTIVITY_WINDOW} 안), 비managed 외부 AI 는
   * 15분 안 접속, 내부 AI 는 늘 true. managed 의 마지막 활동은 managed AI id 로만 한 번에 읽는다.
   */
  private List<AgentFacts> factsOf(
      IssueRow issue, List<AssigneeInfo> agents, String issueKey, Instant now) {
    List<Long> ids = agents.stream().map(AssigneeInfo::id).toList();
    Map<Long, LastSeen> seen = agentConnectionRepository.findLastSeen(ids);
    Map<Long, AgentRuntimeSummary> summaries = agentRuntimeSummaries.summariesOf(ids);
    // managed AI 의 마지막 활동(WP-3034) — 실행 설정 요약이 있는 AI 만 한 번에 읽는다(N+1 없음, 없으면 부르지 않는다). 키 없음 = 기록 없음.
    Map<Long, Instant> activity =
        summaries.isEmpty() ? Map.of() : agentActivity.lastActivityAt(summaries.keySet());
    // 계정 한도(WP-2401) — 묶이지 않은 AI·폐기 계정은 결과에 없어 null(지금 규칙 그대로)이 된다.
    Map<Long, AgentAccountLimit> limits = agentAccountLimits.limitsOf(ids, now);
    // 판정에는 이 이슈의 진행 행만 쓴다 — 다른 이슈 행은 바쁨 판정이 쓰던 것인데 WP-2596 에서 바쁨을 없앴다.
    Map<Long, WorkRow> here =
        aiAgentRepository.findLiveWorks(ids).stream()
            .filter(r -> r.issueId() == issue.id())
            .collect(Collectors.toMap(WorkRow::workerId, r -> r, (first, second) -> first));
    List<AgentFacts> facts = new ArrayList<>();
    // 이 이슈의 하위 키 집합 — 담당 AI 마다 재귀 쿼리를 되풀이하지 않게 필요할 때 한 번만 읽는다.
    Supplier<Set<String>> descendants = memoize(() -> issueRepository.descendantKeys(issue.id()));
    for (AssigneeInfo a : agents) {
      LastSeen s = seen.get(a.id());
      boolean external = a.isExternalAgent();
      AgentRuntimeSummary summary = summaries.get(a.id());
      // managed AI(실행 설정 요약 있음)도 접속 중 여부를 계산한다 — 까닭 문구의 마지막 접속 표기에만 쓰고 살아 있음 판정에는 쓰지 않는다(WP-3034).
      // 비managed 는 외부 AI 만 접속을 본다(지금 규칙 그대로).
      boolean online =
          (external || summary != null)
              && s != null
              && AiAgentStatusService.isConnectedWithin(
                  s.at(), s.now(), AiAgentStatusService.ASSIGNABLE_ONLINE_WINDOW);
      WorkRow row = here.get(a.id());
      // managed AI 의 마지막 활동(WP-3034) — 이벤트 연결과 하트비트 중 늦은 것(실행기 desired 의 lastSeenAt 과 같은 정의).
      Instant activityAt = activity.get(a.id());
      // 살아 있음(WP-2596) — managed 는 running·실행기 판정 없음·활동 45분 안, 비managed 외부 AI 는 접속 중, 내부 AI 는 늘
      // true.
      // 시작 안 함 판정은 살아 있는 AI 에게 하지 않는다(바빠서 못 집은 것이므로). managed 의 활동 창은 실행기의 30분+15분 뒤라 실행기 판정이
      // 먼저 나오고, 판정이 없을 때만 이 창이 뒷받침한다(WP-3034).
      boolean alive =
          summary != null ? managedAlive(summary, activityAt, now) : (!external || online);
      // 살아 있지 않게 된 시각(WP-2753) — 실행 설정 행이 없는 외부·내부 AI 는 null. Pod 는 떠 있는데 살아 있지 않은 managed AI 는 꺼진
      // 시각과 판정 시각(판정이 있으면)·마지막 활동 시각(없으면) 중 늦은 쪽을 쓴다(WP-3034).
      Instant notAliveSince = notAliveSince(summary, activityAt);
      List<String> held = summary == null ? List.of() : summary.issueKeys();
      // 하위 이슈 키 = 이 이슈 일(WP-2352) — 소식 없음의 「들고 있지 않음」 판정이 하위 키를 들고 있는 AI 를 몰지 않게 넘기는 키만 다듬는다.
      if (!held.isEmpty()) {
        held = heldWithoutDescendants(descendants.get(), held, issueKey);
      }
      facts.add(
          new AgentFacts(
              a.id(),
              a.name(),
              external,
              online,
              s == null ? null : s.at(),
              row == null ? null : row.state(),
              row == null ? null : row.updatedAt(),
              alive,
              summary != null,
              held,
              issueKey,
              row == null ? null : row.heartbeatAt(),
              limits.get(a.id()),
              notAliveSince));
    }
    return facts;
  }

  /**
   * managed AI 가 들고 있는 키에서 이 이슈의 하위(손자 이하 포함) 이슈 키를 걷어낸다. 하위 키를 들고 있다는 것은 이 이슈 일을 하는 것이라 「들고 있지
   * 않음」으로 몰리면 안 된다(WP-2352) — 그래서 하위 키는 빼고 이 이슈 키를 대신 넣는다. 하위 키가 하나도 없으면 들고 있는 목록을 그대로 돌려준다. 이슈 키를
   * 못 구했으면(null) 하위 키만 빼고 이 이슈 키는 더하지 않는다(그 판정은 이슈 키를 모르면 어차피 「들고 있지 않음」 검사를 건너뛴다). 하위 키 집합은 이슈마다
   * DB 재귀 한 번으로 읽어 넘긴다.
   */
  private static List<String> heldWithoutDescendants(
      Set<String> descendants, List<String> held, String issueKey) {
    List<String> others = held.stream().filter(k -> !descendants.contains(k)).toList();
    if (others.size() == held.size()) {
      return held;
    }
    List<String> result = new ArrayList<>(others);
    if (issueKey != null && !result.contains(issueKey)) {
      result.add(issueKey);
    }
    return result;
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
      // WP-2596 이후 busyKeys 는 늘 빈 배열이다 — 이미 기록된 이벤트와 같은 모양을 지키려 필드만 남긴다.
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
