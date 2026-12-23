package com.workplace.issue.workflow.service;

import com.workplace.global.ai.AgentDifficulty;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.AgentAvailabilityResponse;
import com.workplace.issue.dto.AgentAvailabilityResponse.Agent;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.AiAgentRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.AgentAvailabilityService;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.UnresponsiveRules;
import com.workplace.issue.workflow.domain.UnresponsiveRules.AgentFacts;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunEventRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.service.WorkflowReassignService.VisitAssigneeWrite;
import com.workplace.issue.workflow.service.WorkflowRunViews.Snapshot;
import com.workplace.issue.workflow.service.WorkflowRunWriter.WrittenComment;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import com.workplace.user.dto.AgentRuntime;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.function.ToIntFunction;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 다시 나누기(WP-2778) — 자리가 찬 AI 에게 배정돼 아직 시작하지 않은 agent_task 방문을, 같은 노드 후보 중 여유 있는 AI 로 옮긴다. 한 AI 에게
 * 일이 몰려 다른 AI 가 노는 동안 줄 선 노드가 오래 기다리지 않게 하려는 것이다.
 *
 * <p>옮기는 조건(모두 참): 실행 RUNNING · 지금 방문이 열린 agent_task 이고 노드 설정 {@code rebalance} 가 켜짐 · 방문 담당이 AI 한
 * 명이고 그 AI 의 이 이슈 작업 행이 없거나 시작 전(SUBMITTED) · 그 AI 의 자리가 참(slots.used ≥ limit) · 들어간 시각 (이 방문의 담당이
 * 바뀐 적이 있으면 마지막으로 바뀐 시각)부터 rebalance.after 이상 · 같은 실행에 같은 노드 키의 앞 방문이 없음(되돌림·질문 뒤 돌아온 방문은 맥락이 있어
 * 옮기지 않는다).
 *
 * <p>받을 AI: 노드 후보 중 원래 AI 가 아니고, 꺼짐·접속 없음·새 일 안 받음이 아니며, 서버 안(INTERNAL) AI 가 아니고, 자리(slots.used)와
 * 진행 중 작업 수가 모두 자리 상한 미만이며, 맡을 난이도가 원래 AI 이상. 고르는 순서는 난이도 낮은 순 → 진행 중 작업 수 적은 순 → 후보 목록 순(높은 등급 AI
 * 를 아껴 둔다).
 *
 * <p>트랜잭션 구조는 {@link WorkflowUnresponsiveService} 와 같다: 후보 조회 한 번, 방문마다 잠그기 전 판정과 이슈 행을 잠근 뒤의
 * 재판정·쓰기를 짧은 트랜잭션(NESTED)으로 따로 연다. 한 방문의 실패는 그 방문만 되돌리고 로그를 남긴 뒤 다음 방문으로 간다. 쓰기는 관리자 담당 바꾸기와 같은
 * {@link WorkflowReassignService#writeVisitAssignees} 를 시스템 행위자(null)로 부른다.
 *
 * <p>돌아온 방문(WP-3028): 같은 실행에 같은 노드 키의 다른 방문이 있거나, 앞선 방문의 담당에 원래 AI 가 있으면(반려로 다시 들어온 노드·머지 뒤 검토 대기
 * 보고) 돌아온 방문이다. 노드에 {@code rebalance.returnAfter} 를 적었을 때만 옮기며, 원래 AI 가 기준 시각(들어간 시각 또는 마지막 담당 변경)
 * 뒤에 일을 집었다는 보고({@code AiAgentRepository#reportedStartedSince} 가 정한 상태)가 없을 때, 접속이 끊겼거나(OFFLINE)
 * 실행이 꺼졌으면(STOPPED) 바로, 아니면 returnAfter 가 지나고 자리가 찬 채일 때 옮긴다. 댓글에는 앞 PR 을 남겨 받은 AI 가 이어 하게 한다. 적지
 * 않으면 돌아온 방문은 옮기지 않는다.
 */
@Slf4j
@Component
public class WorkflowRebalanceService {

  /** payload reason — 담당 변경 이벤트가 사람이 아니라 다시 나누기가 바꾼 것임을 표시한다. */
  static final String REASON_REBALANCE = "rebalance";

  /**
   * payload reason — 담당 AI 가 오프라인 기준 시간 넘게 접속하지 않아 반응 없음 감시가 옮긴 것임을 표시한다(WP-3035). 저장 자리(담당 변경 이벤트
   * payload 의 reason)는 자유 문자열이라 enum·CHECK·화이트리스트가 없다.
   */
  static final String REASON_REBALANCE_OFFLINE = "rebalance_offline";

  private final WorkflowRunRepository runRepository;
  private final WorkflowModelLoader modelLoader;
  private final IssueRepository issueRepository;
  private final ProjectRepository projectRepository;
  private final AiAgentRepository aiAgentRepository;
  private final AgentAvailabilityService availabilityService;
  private final WorkflowRunService runService;
  private final WorkflowReassignService reassignService;
  private final WorkflowRunWriter writer;
  private final ProjectAccessGuard accessGuard;
  private final UserRepository userRepository;

  /** 후보 조회·방문마다 쓰는 짧은 트랜잭션 — NESTED 를 고른 이유는 {@link WorkflowTimerService} 의 같은 칸과 같다. */
  private final TransactionTemplate visitTx;

  /** 서버 전체 스위치 — 꺼져 있으면 회차가 아무것도 하지 않는다(노드 설정과 무관하게 운영에서 끌 수 있게). */
  @Value("${workplace.workflow.rebalance.enabled:true}")
  private boolean enabled;

  /** 외부 AI 가 이 시간 넘게 접속하지 않으면 오프라인으로 보고 시작 전 노드를 옮긴다(WP-3035, 반응 없음 감시와 같은 값). */
  private final Duration offlineAfter;

  public WorkflowRebalanceService(
      WorkflowRunRepository runRepository,
      WorkflowModelLoader modelLoader,
      IssueRepository issueRepository,
      ProjectRepository projectRepository,
      AiAgentRepository aiAgentRepository,
      AgentAvailabilityService availabilityService,
      WorkflowRunService runService,
      WorkflowReassignService reassignService,
      WorkflowRunWriter writer,
      ProjectAccessGuard accessGuard,
      UserRepository userRepository,
      PlatformTransactionManager txManager,
      @Value("${workplace.workflow.offline-after:PT2H}") Duration offlineAfter) {
    this.runRepository = runRepository;
    this.modelLoader = modelLoader;
    this.issueRepository = issueRepository;
    this.projectRepository = projectRepository;
    this.aiAgentRepository = aiAgentRepository;
    this.availabilityService = availabilityService;
    this.runService = runService;
    this.reassignService = reassignService;
    this.writer = writer;
    this.accessGuard = accessGuard;
    this.userRepository = userRepository;
    this.offlineAfter = offlineAfter;
    this.visitTx = new TransactionTemplate(txManager);
    this.visitTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  /**
   * 현재 테넌트에서 옮길 방문을 옮긴다. 후보는 오래 기다린 방문부터(들어간 시각 이른 순) 본다. 받을 AI 의 가용성은 회차 동안 한 번만 읽어 두고, 옮길 때마다 그
   * AI 의 진행 중 작업 수를 1 올려 한 회차에 자리 수보다 많이 몰아주지 않는다(새 AI 의 시작 전 작업 행이 DB 에 생겨도 다시 읽지 않으므로 두 번 세지
   * 않는다). 원래 AI 의 자리·작업 행은 방문마다(잠근 뒤에도) 새로 읽는다.
   *
   * @return 옮긴 방문 수(스위치가 꺼져 있으면 0)
   */
  public int runDue(Instant now) {
    if (!enabled) return 0;
    Map<Long, Optional<WorkflowModel>> models = new HashMap<>();
    Map<Long, Optional<RunRow>> runs = new HashMap<>();
    Receivers receivers = new Receivers();
    List<NodeRunRow> visits =
        new ArrayList<>(visitTx.execute(s -> runRepository.findActiveNodeRunsOfRunningRuns()));
    visits.sort(Comparator.comparing(NodeRunRow::enteredAt).thenComparingLong(NodeRunRow::id));
    int moved = 0;
    for (NodeRunRow visit : visits) {
      try {
        RunRow run = cached(runs, visit.runId(), runRepository::findRun).orElse(null);
        if (run == null || !RunState.RUNNING.equals(run.status())) continue;
        WorkflowModel model = cached(models, run.versionId(), modelLoader::find).orElse(null);
        if (model == null) continue;
        // 실행·모델만으로 거를 수 있는 것은 잠그기 전·DB 를 더 읽기 전에 거른다.
        Node visitNode = model.nodes().get(visit.nodeKey());
        Duration after = model.rebalanceAfter(visitNode);
        Duration returnAfter = model.rebalanceReturnAfter(visitNode);
        if (visit.assigneeIds().size() != 1 || (after == null && returnAfter == null)) continue;
        // returnAfter 가 없으면 첫 방문 규칙 그대로 거른다. 있으면 첫 방문인지 돌아온 방문인지는 plan 이 가른다(WP-3028).
        if (returnAfter == null
            && (visit.enteredAt().plus(after).isAfter(now) || visit.visitNo() != 1)) {
          continue;
        }
        // 잠그기 전 판정 — 옮길 일이 없으면 잠그지 않는다.
        Plan pre =
            visitTx.execute(
                s ->
                    issueRepository
                        .findById(run.issueId())
                        .flatMap(i -> projectOf(i).map(p -> plan(p, i, run, visit, now, receivers)))
                        .orElse(null));
        if (pre == null) continue;
        Long receiver = visitTx.execute(s -> handle(run.issueId(), visit, now, receivers));
        if (receiver != null) {
          receivers.taken(receiver);
          moved++;
        }
      } catch (Exception e) {
        // 한 방문의 실패가 나머지 방문을 막지 않게 한다.
        log.warn("[workflow-rebalance] 방문 {} 처리 실패 — 건너뜀", visit.id(), e);
      }
    }
    return moved;
  }

  /** 호출 안 캐시 조회 — 없는 값도 담고, 짧은 트랜잭션(또는 세이브포인트) 안에서 읽는다(반응 없음 감시와 같다). */
  private <V> Optional<V> cached(
      Map<Long, Optional<V>> cache, long key, Function<Long, Optional<V>> loader) {
    Optional<V> hit = cache.get(key);
    if (hit != null) return hit;
    Optional<V> loaded = visitTx.execute(s -> loader.apply(key));
    cache.put(key, loaded);
    return loaded;
  }

  private Optional<ProjectRow> projectOf(IssueRow issue) {
    return projectRepository.findById(issue.projectId());
  }

  /**
   * 옮길 계획 — 원래 AI·받을 AI 와 판정에 쓴 실행 스냅숏.
   *
   * @param original 원래 AI(지금 방문 담당) 가용성
   * @param receiverId 받을 AI id
   * @param receiver 받을 AI 가용성
   */
  private record Plan(
      Snapshot snapshot,
      Node node,
      long originalId,
      Agent original,
      long receiverId,
      Agent receiver,
      Instant base,
      boolean returned) {}

  /**
   * 방문 하나를 판정한다(잠그기 전·잠근 뒤 같은 함수). 옮길 수 없으면 null. 조건은 클래스 설명 참고.
   *
   * @param receivers 회차 동안의 받을 AI 가용성 캐시와 이번 회차에 옮겨 받은 수
   */
  private Plan plan(
      ProjectRow project,
      IssueRow issue,
      RunRow run,
      NodeRunRow visit,
      Instant now,
      Receivers receivers) {
    Snapshot snapshot = runService.snapshot(project, issue, run);
    Node node = snapshot.model().nodes().get(visit.nodeKey());
    Duration after = snapshot.model().rebalanceAfter(node);
    Duration returnAfter = snapshot.model().rebalanceReturnAfter(node);
    if (after == null && returnAfter == null) return null;
    // 방문 담당이 AI 한 명일 때만 — 여럿이 함께 맡은 노드는 누가 줄을 세웠는지 가를 수 없다.
    if (visit.assigneeIds().size() != 1) return null;
    if (isReturned(snapshot, run.id(), visit, returnAfter != null)) {
      // returnAfter 없는 정의의 다시 들어온 방문은 옮기지 않는다(옛 규칙 — WP-2778 그대로).
      return returnAfter == null
          ? null
          : planReturned(snapshot, node, issue, run, visit, now, receivers, returnAfter);
    }
    if (after == null) return null;
    // DB 를 읽기 전에 메모리만으로 거를 수 있는 것부터 거른다(첫 방문이 아니면 위에서 돌아온 방문으로 갈렸다).
    if (visit.visitNo() != 1) return null;
    // 기다림 기준 시각 — 들어간 시각과 이 방문의 마지막 담당 변경(앞 다시 나누기·관리자 담당 바꾸기 등 까닭 무관) 중 늦은 것. 옮긴 노드가
    // 다시 rebalance.after 를 기다린 뒤에야 또 옮겨지게 해, 자리 찬 AI 사이를 오가며 「[재할당]」 댓글이 쌓이지 않게 한다. 잠그기 전·잠근 뒤
    // 판정이 같은 함수라 둘 다 이 기준을 쓴다(runDue 의 들어간 시각 거름은 DB 를 읽기 전 하한일 뿐이다).
    Instant base = waitBase(run.id(), visit);
    if (base.plus(after).isAfter(now)) return null;
    long originalId = visit.assigneeIds().getFirst();
    if (started(issue.id(), originalId)) return null;
    // 원래 AI 의 자리는 늘 새로 읽는다 — 그사이 다른 일을 끝냈으면 곧 이 일을 집는다. 사람·비활성이면 결과에 없어(null) 옮기지 않는다.
    Agent original = availabilityService.byIds(List.of(originalId)).get(originalId);
    if (original == null || original.slots().used() < original.slots().limit()) return null;

    List<Long> candidates =
        snapshot.members().nodeIds(node).stream().filter(id -> id != originalId).toList();
    Map<Long, Agent> avail = receivers.availability(candidates);
    Long best = choose(candidates, avail, id -> receivers.load(id, avail.get(id)), original);
    if (best == null) return null;
    return new Plan(snapshot, node, originalId, original, best, avail.get(best), base, false);
  }

  /**
   * 돌아온 방문인가(WP-3028) — 같은 실행에 같은 노드 키의 다른 방문이 있거나, 이 방문보다 앞선(id 작은) 방문의 담당에 원래 AI 가 있다. 앞 노드 담당
   * 조건은 노드에 returnAfter 를 적었을 때만 쓴다 — 안 적은 정의는 옛 분류(WP-2778)를 그대로 지킨다.
   */
  private boolean isReturned(
      Snapshot snapshot, long runId, NodeRunRow visit, boolean returnAfterSet) {
    if (snapshot.nodeRuns().stream()
        .anyMatch(r -> r.id() != visit.id() && r.nodeKey().equals(visit.nodeKey()))) {
      return true;
    }
    if (!returnAfterSet) return false;
    // 이 방문의 담당 이력 — 지금 담당 + 옮기기 전 담당(previous). 앞 AI 에서 B 로 옮긴 뒤에도 돌아온 방문으로 남아 returnAfter 를 다시
    // 기다린다.
    // 지금 담당만으로 맞으면 담당 변경 이벤트를 읽지 않는다.
    if (heldEarlierVisit(snapshot, visit, Set.copyOf(visit.assigneeIds()))) return true;
    Set<Long> previous = writer.visitPreviousAssignees(runId, visit.id());
    return !previous.isEmpty() && heldEarlierVisit(snapshot, visit, previous);
  }

  /** 이 방문보다 앞선(id 작은) 방문의 담당에 ids 중 누가 있는가. */
  private static boolean heldEarlierVisit(Snapshot snapshot, NodeRunRow visit, Set<Long> ids) {
    return snapshot.nodeRuns().stream()
        .anyMatch(r -> r.id() < visit.id() && r.assigneeIds().stream().anyMatch(ids::contains));
  }

  /**
   * 돌아온 방문 판정(WP-3028). returnAfter 를 안 적었으면 옮기지 않는다. 원래 AI 가 기준 시각 뒤 일을 집었다고 보고했으면(WORKING·WAITING
   * 등 — {@code AiAgentRepository#reportedStartedSince}) 아님(잠깐 끊긴 AI 의 일을 빼앗지 않는다). 오프라인·실행 꺼짐이면 바로,
   * 아니면 기준 시각+returnAfter 가 지났고 자리가 찬 채일 때만 받을 AI 를 고른다.
   */
  private Plan planReturned(
      Snapshot snapshot,
      Node node,
      IssueRow issue,
      RunRow run,
      NodeRunRow visit,
      Instant now,
      Receivers receivers,
      Duration returnAfter) {
    Instant base = waitBase(run.id(), visit);
    long originalId = visit.assigneeIds().getFirst();
    // 사람·비활성이면 결과에 없어(null) 옮기지 않는다.
    Agent original = availabilityService.byIds(List.of(originalId)).get(originalId);
    if (original == null) return null;
    // 집을 수 없는 AI(접속 끊김·실행 꺼짐)는 기다리지 않는다. 그 밖은 기준 시각+returnAfter 가 지났고 자리가 찬 채일 때만 — 값싼 이 판정을
    // DB 를 읽는 「집음」 확인보다 먼저 한다.
    if (!unreachable(original)
        && (base.plus(returnAfter).isAfter(now)
            || original.slots().used() < original.slots().limit())) {
      return null;
    }
    if (aiAgentRepository.reportedStartedSince(issue.id(), originalId, base)) return null;
    List<Long> candidates =
        snapshot.members().nodeIds(node).stream().filter(id -> id != originalId).toList();
    Map<Long, Agent> avail = receivers.availability(candidates);
    Long best = choose(candidates, avail, id -> receivers.load(id, avail.get(id)), original);
    if (best == null) return null;
    return new Plan(snapshot, node, originalId, original, best, avail.get(best), base, true);
  }

  /**
   * 일을 집을 수 없는 AI 인가(WP-3028) — 접속이 끊겼거나(OFFLINE) 실행이 꺼졌다(STOPPED, 가용성은 꺼짐을 접속 없음보다 먼저 알린다). 돌아온
   * 방문은 기다려도 집지 못하니 바로 옮긴다.
   */
  private static boolean unreachable(Agent a) {
    return AgentAvailabilityResponse.REASON_OFFLINE.equals(a.reason())
        || AgentAvailabilityResponse.REASON_STOPPED.equals(a.reason());
  }

  /** 주소 끝의 PR(/pull/n)·MR(/merge_requests/n) 번호. */
  private static final Pattern PR_NUMBER = Pattern.compile("/(?:pull|merge_requests)/(\\d+)");

  /**
   * 앞 PR 안내 문구(WP-3028) — 이 노드 자신의 출력에 prUrl 이 있으면 그것(반려로 다시 들어온 개발 노드의 자기 PR), 없으면 실행 맥락에서 prUrl 이
   * 있는 노드 중 가장 최근에 방문한 노드의 값(검토 대기 보고처럼 PR 을 낸 앞 노드). 없으면 빈 문자열(옮기기는 그대로 된다).
   */
  private static String priorPrPhrase(Snapshot snapshot, String nodeKey) {
    Map<String, Object> context = snapshot.context();
    if (context == null) return "";
    List<String> keys = new ArrayList<>();
    keys.add(nodeKey);
    List<NodeRunRow> visits = snapshot.nodeRuns();
    for (int i = visits.size() - 1; i >= 0; i--) keys.add(visits.get(i).nodeKey());
    for (String key : keys) {
      if (!(context.get(key) instanceof Map<?, ?> out)) continue;
      if (!(out.get("prUrl") instanceof String url) || url.isBlank()) continue;
      Matcher m = PR_NUMBER.matcher(url);
      StringBuilder s = new StringBuilder(" — 앞 PR ");
      if (m.find()) s.append('#').append(m.group(1)).append(' ');
      s.append(url);
      if (out.get("branch") instanceof String b && !b.isBlank()) {
        s.append(" (브랜치 ").append(b).append(')');
      }
      return s.append(" 에서 이어 하세요").toString();
    }
    return "";
  }

  /**
   * 방문의 기다림 기준 시각 — max(들어간 시각, 이 방문의 마지막 담당 변경·채우기 시각). 채우기(NODE_ASSIGNEES_FILLED)도 보는 까닭: 담당이 빠진
   * 지 한참 뒤 이슈 담당에 AI 를 다시 넣으면, 빠진 시각부터 세어 방금 받은 AI 가 다음 감시에서 바로 멈추거나 다른 AI 로 옮겨진다(WP-3243).
   */
  private Instant waitBase(long runId, NodeRunRow visit) {
    Instant entered = visit.enteredAt();
    return runRepository
        .findLatestVisitEvent(
            runId,
            List.of(
                WorkflowRunWriter.NODE_ASSIGNEES_CHANGED, WorkflowRunWriter.NODE_ASSIGNEES_FILLED),
            visit.id())
        .map(RunEventRow::at)
        .filter(changed -> changed.isAfter(entered))
        .orElse(entered);
  }

  /**
   * 원래 AI 가 이 이슈 일을 이미 시작했는지 — 반응 없음 감시의 「시작함」({@code UnresponsiveRules.AgentFacts#started})과 같은
   * 기준: 이 이슈의 열린 작업 행이 있고 시작 전(SUBMITTED)이 아니다.
   */
  private boolean started(long issueId, long agentId) {
    return aiAgentRepository.findLiveWorks(List.of(agentId)).stream()
        .anyMatch(r -> r.issueId() == issueId && !AgentWorkState.SUBMITTED.equals(r.state()));
  }

  /**
   * 받을 AI 를 고른다 — 받을 수 있는({@link #canReceive}) 후보 중 난이도 낮은 순 → 진행 중 작업 수 적은 순 → 후보 목록 순. 없으면 null.
   *
   * @param candidates 노드 후보 id(원래 AI 제외, 목록 순서가 마지막 기준)
   * @param avail 후보 가용성(없는 id 는 받을 수 없다)
   * @param load 후보의 이번 회차 기준 진행 중 작업 수
   */
  static Long choose(
      List<Long> candidates, Map<Long, Agent> avail, ToIntFunction<Long> load, Agent original) {
    Long best = null;
    for (Long id : candidates) {
      Agent a = avail.get(id);
      if (a == null || !canReceive(a, load.applyAsInt(id), original)) continue;
      if (best == null || better(a, load.applyAsInt(id), avail.get(best), load.applyAsInt(best))) {
        best = id;
      }
    }
    return best;
  }

  /** 받을 수 있는 AI 인지 — 꺼짐·접속 없음·새 일 안 받음·서버 안 AI·자리 없음·낮은 난이도면 아니다. */
  private static boolean canReceive(Agent a, int load, Agent original) {
    String reason = a.reason();
    if (AgentAvailabilityResponse.REASON_STOPPED.equals(reason)
        || AgentAvailabilityResponse.REASON_OFFLINE.equals(reason)
        || AgentAvailabilityResponse.REASON_NOT_ACCEPTING.equals(reason)
        || AgentAvailabilityResponse.REASON_SLOTS_FULL.equals(reason)) {
      return false;
    }
    // 자리(slots.used — AUTH_REQUIRED 를 세고 SUBMITTED 를 세지 않음)와 진행 중 작업 수(그 반대)는 세는 상태가 달라, 둘 다 여유가
    // 있어야 받는다.
    // 진행 중 작업 수만 보면 AUTH_REQUIRED 로 자리가 찬 AI 나 자리 찬 원래 AI 가 받을 AI 로 뽑힌다.
    if (a.slots().used() >= a.slots().limit()) return false;
    if (AgentRuntime.INTERNAL.equals(a.agentRuntime())) return false;
    if (load >= a.slots().limit()) return false;
    return rank(a.maxDifficulty()) >= rank(original.maxDifficulty());
  }

  /** 난이도 낮은 순 → 진행 중 작업 수 적은 순. 같으면 앞 후보(목록 순)를 지킨다. */
  private static boolean better(Agent a, int aLoad, Agent b, int bLoad) {
    int byGrade = Integer.compare(rank(a.maxDifficulty()), rank(b.maxDifficulty()));
    if (byGrade != 0) return byGrade < 0;
    return aLoad < bLoad;
  }

  /** 난이도 순위(LOW &lt; MID &lt; HIGH) — 모르면 가장 낮게 본다. */
  private static int rank(AgentDifficulty d) {
    return d == null ? -1 : d.ordinal();
  }

  /**
   * 오프라인 이동의 방문 기준 시각(WP-3035) — 방문 들어간 시각과 마지막 담당 변경 시각 중 늦은 것(재분배의 기다림 기준과 같다). 오프라인 시간은 이 시각과
   * 마지막 접속 중 늦은 것부터 센다({@link UnresponsiveRules#offlineBase}). 반응 없음 감시가 멈춤 판정과 {@link
   * #moveOffline} 에 같은 시각을 쓰도록 공개한다. 반응 없음 감시는 시작 전 AI 의 PICKUP 기준으로도 이 시각을 쓴다(담당을 바꾸면 새 담당이 시간을 새로
   * 받는다).
   */
  public Instant offlineVisitBase(long runId, NodeRunRow visit) {
    return waitBase(runId, visit);
  }

  /**
   * 오프라인 이동({@link #moveOffline})이 옮길 수 있는 방문인지(WP-3035) — 첫 방문(visitNo 1)이고 담당이 AI 한 명. 반응 없음 감시도
   * 같은 정의로 「시작 전 PICKUP 을 2시간까지 미룰지」를 정한다(옮길 수 없는 방문은 기다려도 옮겨지지 않으니 예전처럼 PICKUP 으로 알린다). 「다시 시도」는
   * 방문 번호를 하나 올리므로 다시 시도한 방문은 옮길 수 없는 방문이 되어 PICKUP 으로 돌아간다 — 받아들인 한계다(WP-3028 범위).
   */
  public static boolean offlineMovable(NodeRunRow visit) {
    return visit.visitNo() == 1 && visit.assigneeIds().size() == 1;
  }

  /**
   * 오프라인 2시간 담당의 시작 전 노드를 온라인 후보로 옮긴다(WP-3035). 반응 없음 감시가 멈추기 전에 부른다 — 옮겼으면 멈추지 않는다. 노드의 {@code
   * rebalance} 설정·after·원래 AI 의 자리 참 여부는 보지 않는다(AI 가 접속하지 않아 아예 집지 못하니 설정과 무관하게 옮긴다). 다만 서버 스위치
   * {@code workplace.workflow.rebalance.enabled=false} 면 옮기지 않는다 — 「자동 재할당을 끈다」는 운영 뜻은 하나라 스위치를 따로
   * 두지 않고, 호출자(반응 없음 감시)가 OFFLINE 으로 멈추고 알린다.
   *
   * <p>옮길 조건(모두 참): 실행 RUNNING · 지금 방문이 {@code nodeKey} 의 열린 첫 방문이고 반응 없음 감시가 켜진 agent_task · 방문
   * 담당이 AI 한 명 · 그 AI 가 이 일을 시작하지 않음(작업 행 없음·SUBMITTED) · {@link UnresponsiveRules#offlineFor}(외부
   * AI 가 접속 중이 아니고 방문 기준 시각·마지막 접속 중 늦은 것부터 offlineAfter 지남). 받을 AI 는 기존 {@link #choose}·{@link
   * #canReceive} 로 고르고(오프라인 후보는 받지 못한다), 쓰기는 재분배와 같은 {@link #write} 경로다. 후보가 없으면 옮기지 않는다(호출자가
   * 오프라인으로 멈춘다).
   *
   * <p>방문 트랜잭션(NESTED) 안에서 이슈 행을 잠근 뒤 판정·쓰기까지 한 번에 한다. 호출자가 이미 같은 이슈를 잠갔어도 다시 잠그는 것은 무해하다.
   *
   * @return 옮겼으면 true, 대상이 아니거나 후보가 없으면 false
   */
  public boolean moveOffline(long runId, String nodeKey, Instant now) {
    // 서버 스위치가 꺼져 있으면 판정 없이 옮기지 않는다(runDue 와 같은 스위치) — 감시가 OFFLINE 으로 멈추고 알린다.
    if (!enabled) return false;
    return Boolean.TRUE.equals(visitTx.execute(s -> moveOfflineLocked(runId, nodeKey, now)));
  }

  /** {@link #moveOffline} 본체 — 이슈 행을 잠근 뒤 다시 판정하고 옮긴다(방문 트랜잭션 안). */
  private boolean moveOfflineLocked(long runId, String nodeKey, Instant now) {
    RunRow found = runRepository.findRun(runId).orElse(null);
    if (found == null) return false;
    IssueRow issue = issueRepository.findActiveByIdForNoKeyUpdate(found.issueId()).orElse(null);
    if (issue == null || IssueStatuses.isClosed(issue.status())) return false;
    // 잠근 뒤 실행을 다시 읽는다 — 그사이 멈췄거나 노드를 떠났을 수 있다.
    RunRow run = runRepository.findActiveByIssue(issue.id()).orElse(null);
    if (run == null || run.id() != runId || !RunState.RUNNING.equals(run.status())) return false;
    NodeRunRow visit = NodeRunRow.latestVisit(runRepository.findNodeRuns(runId), run.currentNode());
    if (visit == null
        || !visit.nodeKey().equals(nodeKey)
        || visit.leftAt() != null
        || !RunState.NODE_ACTIVE.equals(visit.status())
        // 첫 방문·담당 AI 한 명일 때만 — 되돌림으로 돌아온 방문은 앞 맥락이 있어 옮기지 않고, 여럿이 맡은 노드는 누가 오프라인인지 가를 수 없다.
        || !offlineMovable(visit)) {
      return false;
    }
    ProjectRow project = projectOf(issue).orElse(null);
    if (project == null) return false;
    Snapshot snapshot = runService.snapshot(project, issue, run);
    Node node = snapshot.model().nodes().get(nodeKey);
    // 반응 없음 감시가 꺼진 노드(agent_task 가 아니거나 off)는 오프라인 이동도 없다.
    var unresponsive = snapshot.model().effectiveUnresponsive(node);
    if (unresponsive == null || unresponsive.off()) return false;
    long originalId = visit.assigneeIds().getFirst();
    if (started(issue.id(), originalId)) return false;
    // 사람·비활성이면 결과에 없어(null) 옮기지 않는다.
    Agent original = availabilityService.byIds(List.of(originalId)).get(originalId);
    if (original == null) return false;
    Instant base = waitBase(run.id(), visit);
    AgentFacts facts = offlineFacts(originalId, original);
    if (!UnresponsiveRules.offlineFor(facts, base, offlineAfter, now)) return false;

    List<Long> candidates =
        snapshot.members().nodeIds(node).stream().filter(id -> id != originalId).toList();
    Receivers receivers = new Receivers();
    Map<Long, Agent> avail = receivers.availability(candidates);
    Long best = choose(candidates, avail, id -> receivers.load(id, avail.get(id)), original);
    if (best == null) return false;
    Plan plan = new Plan(snapshot, node, originalId, original, best, avail.get(best), base, false);
    String body = offlineBody(plan, facts, now);
    write(project, issue, run, visit, plan, now, REASON_REBALANCE_OFFLINE, body);
    return true;
  }

  /**
   * 오프라인 판정에 쓰는 사실 — 가용성 조회({@link Agent})의 외부 여부·접속 중(15분)·마지막 접속만 {@link AgentFacts} 에 옮겨 담는다. 반응
   * 없음 감시가 쓰는 같은 판정 함수({@link UnresponsiveRules#offlineFor})를 그대로 부르려는 것이라 나머지 칸은 판정에 쓰이지 않는다.
   *
   * <p>{@code alive}: 오프라인 판정은 「접속 중이 아니고 살아 있지도 않음」일 때만 선다. 비managed AI 는 alive == online 이라 그대로
   * 맞춘다. managed AI 의 살아 있음(WP-3034 — 하트비트·runner 판정·활동 창)은 가용성 조회에 없어 여기서 다시 계산하지 않고 online 과 같게
   * 둔다 — 이 메서드는 반응 없음 감시가 자기 판정으로 이미 OFFLINE(= 살아 있지 않음 포함)이라고 한 뒤에만 부르므로 안전하다(감시가 managed 의 살아 있음을
   * 이미 걸렀다).
   */
  private static AgentFacts offlineFacts(long id, Agent a) {
    boolean online = Boolean.TRUE.equals(a.online());
    return new AgentFacts(
        id,
        display(a),
        AgentRuntime.EXTERNAL.equals(a.agentRuntime()),
        online,
        a.lastSeenAt(),
        null,
        null,
        online,
        false,
        List.of(),
        null,
        null,
        null,
        null);
  }

  /**
   * 오프라인 이동 댓글 — 「[재할당] {이전} 가 {h시간 m분|m분} 동안 접속하지 않아 {새 담당} 로 옮김 (마지막 접속 {M/d HH:mm}|접속 기록 없음)」.
   * 접속하지 않은 시간은 오프라인을 세는 기준({@link UnresponsiveRules#offlineBase})부터 지금까지다. 마지막 접속은 서울 시각, 기록이 없으면
   * 안내 문구.
   */
  private static String offlineBody(Plan plan, AgentFacts facts, Instant now) {
    Duration away = Duration.between(UnresponsiveRules.offlineBase(facts, plan.base()), now);
    long minutes = Math.max(0, away.toMinutes());
    String elapsed = minutes >= 60 ? (minutes / 60) + "시간 " + (minutes % 60) + "분" : minutes + "분";
    String lastSeen =
        facts.lastSeenAt() == null
            ? "접속 기록 없음"
            : "마지막 접속 "
                + UnresponsiveRules.MONTH_DAY_TIME.format(
                    facts.lastSeenAt().atZone(UnresponsiveRules.SEOUL));
    return "[재할당] "
        + display(plan.original())
        + " 가 "
        + elapsed
        + " 동안 접속하지 않아 "
        + display(plan.receiver())
        + " 로 옮김 ("
        + lastSeen
        + ")";
  }

  /**
   * 방문 하나를 다시 판정하고 옮긴다(방문 트랜잭션 안). 이슈 행을 먼저 잠가 — 이동·조치·보고와 같은 순서 — 그사이 바뀌지 못하게 한 뒤 실행 RUNNING·지금
   * 방문이 후보와 같고 열림·원래 AI 미시작·자리 참을 다시 확인한다. 원래 AI 가 그사이 일을 집었으면 아무것도 쓰지 않는다.
   *
   * @return 받은 AI id(옮겼을 때), 아니면 null
   */
  private Long handle(long issueId, NodeRunRow candidate, Instant now, Receivers receivers) {
    IssueRow issue = issueRepository.findActiveByIdForNoKeyUpdate(issueId).orElse(null);
    if (issue == null || IssueStatuses.isClosed(issue.status())) return null;
    RunRow run = runRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null || !RunState.RUNNING.equals(run.status())) return null;
    NodeRunRow visit =
        NodeRunRow.latestVisit(runRepository.findNodeRuns(run.id()), run.currentNode());
    if (visit == null
        || visit.id() != candidate.id()
        || visit.leftAt() != null
        || !RunState.NODE_ACTIVE.equals(visit.status())) {
      return null;
    }
    ProjectRow project = projectOf(issue).orElse(null);
    if (project == null) return null;
    Plan plan = plan(project, issue, run, visit, now, receivers);
    if (plan == null) return null;
    // 받을 AI 는 회차 캐시로 골랐다 — 쓰기 전에 잠근 뒤 새로 읽어 그사이 꺼짐·접속 끊김·새 일 안 받음·자리 참이 됐으면 건너뛴다. 진행 중 작업 수는
    // 새로 읽은 값과 회차 누적 값 중 큰 쪽(이번 회차에 옮긴 일이 DB 에 이미 들어 있을 수도, 아닐 수도 있어서).
    long receiverId = plan.receiverId();
    Agent fresh = availabilityService.byIds(List.of(receiverId)).get(receiverId);
    if (fresh == null
        || !canReceive(
            fresh,
            Math.max(fresh.activeWorkCount(), receivers.load(receiverId, plan.receiver())),
            plan.original())) {
      return null;
    }
    write(project, issue, run, visit, plan, now);
    return receiverId;
  }

  /**
   * 옮기기 쓰기 — 방문 담당을 받을 AI 로 바꾸고 이슈 담당에서 원래 AI 를 빼고 받을 AI 를 넣는다. 원래 AI 가 워크플로우가 넣은 담당
   * (workflow_assigned_ids)이었을 때만 그 자리를 받을 AI 로 바꾼다(받을 AI 가 이미 이슈 담당이 아니었을 때). 사람이 이슈 담당으로 넣은 AI
   * 였으면 받을 AI 도 이슈 담당에만 넣어 노드를 떠나도 이슈에 개발 AI 담당이 남게 한다. 행위자는 시스템(null)이고 payload reason 은
   * rebalance, 댓글은 「[재할당] …」 한 건이다.
   */
  private void write(
      ProjectRow project, IssueRow issue, RunRow run, NodeRunRow visit, Plan plan, Instant now) {
    // 기다린 시간은 옮길지 정한 기준 시각(들어간 시각 또는 이 방문의 마지막 담당 변경)부터 잰다 — 판정과 문구가 같은 시각을 보게.
    long minutes = Duration.between(plan.base(), now).toMinutes();
    String why =
        !(plan.returned() && unreachable(plan.original()))
            ? " 가 다른 일을 하는 중이라 "
            : AgentAvailabilityResponse.REASON_STOPPED.equals(plan.original().reason())
                ? " 가 실행이 꺼져 "
                : " 가 접속이 끊겨 ";
    String body =
        "[재할당] "
            + display(plan.original())
            + why
            + display(plan.receiver())
            + " 로 옮김 (기다린 시간 "
            + minutes
            + "분)"
            + (plan.returned() ? priorPrPhrase(plan.snapshot(), visit.nodeKey()) : "");
    write(project, issue, run, visit, plan, now, REASON_REBALANCE, body);
  }

  /**
   * 담당 바꾸기 쓰기의 공용 부분 — 재분배({@link #REASON_REBALANCE})와 오프라인 이동({@link #REASON_REBALANCE_OFFLINE},
   * WP-3035)이 사유 코드와 댓글 본문만 달리하고 같은 경로(방문 담당·이슈 담당·워크플로우 담당 자리·이벤트·댓글)로 쓴다.
   */
  private void write(
      ProjectRow project,
      IssueRow issue,
      RunRow run,
      NodeRunRow visit,
      Plan plan,
      Instant now,
      String reason,
      String body) {
    long originalId = plan.originalId();
    long receiverId = plan.receiverId();
    List<Long> currentIssueAssignees = plan.snapshot().issueAssignees();
    Set<Long> nextW = new LinkedHashSet<>(visit.workflowAssignedIds());
    boolean originalWasWorkflowAssigned = nextW.remove(originalId);
    // 받을 AI 는 원래 AI 가 워크플로우 담당일 때만 그 자리를 이어받는다 — 사람이 이슈 담당으로 넣은 원래 AI 였다면 받을 AI 도
    // 이슈 담당에만 넣어(workflow_assigned_ids 에 더하지 않음) 노드를 떠날 때 이슈에서 빠지지 않게 한다.
    boolean receiverTakesWorkflowSlot =
        originalWasWorkflowAssigned && !currentIssueAssignees.contains(receiverId);
    if (receiverTakesWorkflowSlot) nextW.add(receiverId);
    boolean wChanged = originalWasWorkflowAssigned;
    reassignService.writeVisitAssignees(
        new VisitAssigneeWrite(
            null,
            project,
            issue,
            run,
            plan.node(),
            visit,
            List.of(receiverId),
            Set.of(receiverId),
            Set.of(originalId),
            wChanged ? List.copyOf(nextW) : null,
            reason,
            () -> {
              WrittenComment written =
                  writer.comment(commentAuthor(project, issue, run, receiverId), issue.id(), body);
              return written == null ? null : written.id();
            }),
        now);
  }

  /**
   * 「[재할당]」 댓글의 작성자 — 이 워크스페이스에는 시스템·봇 사용자가 없고 issue_comment.author_id 가 NOT NULL 이라(마이그레이션 없이) 작성자
   * 없는 댓글을 쓸 수 없다. 그래서 실제 사용자 중 가장 덜 헷갈리는 사람을 고른다.
   *
   * <p>순서: 실행을 시작한 사람(startedBy — 이 실행의 자동 단계가 그를 대신해 돈다) → 이슈 보고자 → 받을 AI. 처음 두 사람은 활성이고 이 이슈에 댓글을
   * 쓸 수 있을 때만 고른다(일정 시작이라 startedBy 가 없거나, 떠났거나, 권한을 잃은 경우 다음으로). 받을 AI 는 노드 후보라 프로젝트 구성원이고 이 시점엔
   * 이슈 담당이라 늘 쓸 수 있지만, 이력이 「받을 AI 가 스스로 옮긴 것」처럼 읽혀 마지막에 둔다. 본문 「[재할당]」 머리말이 서버가 한 일임을 알린다.
   */
  private long commentAuthor(ProjectRow project, IssueRow issue, RunRow run, long receiverId) {
    List<Long> preferred = new ArrayList<>();
    if (run.startedBy() != null) preferred.add(run.startedBy());
    if (issue.reporterId() != null && !preferred.contains(issue.reporterId())) {
      preferred.add(issue.reporterId());
    }
    if (preferred.isEmpty()) return receiverId;
    Set<Long> active =
        userRepository.findAssigneeInfos(preferred, TenantContext.get()).stream()
            .filter(AssigneeInfo::isActive)
            .map(AssigneeInfo::id)
            .collect(Collectors.toSet());
    for (Long id : preferred) {
      if (active.contains(id) && accessGuard.canComment(project, issue.reporterId(), id)) {
        return id;
      }
    }
    return receiverId;
  }

  /** 사람 눈에 보이는 AI 이름 — 표시 이름, 없으면 로그인 이름. */
  private static String display(Agent a) {
    return a.name() == null || a.name().isBlank() ? a.username() : a.name();
  }

  /**
   * 회차 동안의 받을 AI 가용성 캐시와 이번 회차에 옮겨 받은 수 — 한 회차에 같은 AI 에게 자리 수보다 많이 몰아주지 않게 한다. 가용성은 AI 마다 처음 볼 때 한
   * 번만 읽는다.
   */
  private final class Receivers {
    private final Map<Long, Agent> cache = new HashMap<>();
    private final Map<Long, Integer> received = new HashMap<>();

    /** 후보들의 가용성 — 캐시에 없는 AI 만 한 번에 읽는다(사람·비활성은 결과에 없다). */
    Map<Long, Agent> availability(List<Long> ids) {
      List<Long> missing = ids.stream().filter(id -> !cache.containsKey(id)).toList();
      if (!missing.isEmpty()) {
        Map<Long, Agent> loaded = availabilityService.byIds(missing);
        // 결과에 없는 id(사람 등)도 null 로 담아 다시 읽지 않는다.
        for (Long id : missing) cache.put(id, loaded.get(id));
      }
      Map<Long, Agent> out = new HashMap<>();
      for (Long id : ids) {
        Agent a = cache.get(id);
        if (a != null) out.put(id, a);
      }
      return out;
    }

    /** 이번 회차 기준 진행 중 작업 수 — 읽어 둔 값 + 이번 회차에 옮겨 받은 수. */
    int load(long id, Agent a) {
      return a.activeWorkCount() + received.getOrDefault(id, 0);
    }

    /** 옮겨 받았다 — 진행 중 작업 수를 1 올린다. */
    void taken(long id) {
      received.merge(id, 1, Integer::sum);
    }
  }
}
