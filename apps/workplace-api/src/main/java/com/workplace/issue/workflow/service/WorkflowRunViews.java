package com.workplace.issue.workflow.service;

import com.workplace.global.dto.MentionResponse;
import com.workplace.global.dto.UserSummary;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.MentionParser;
import com.workplace.issue.dto.IssueCommentResponse;
import com.workplace.issue.repository.IssueCommentRepository;
import com.workplace.issue.service.IssueCommentMentionService;
import com.workplace.issue.workflow.domain.AssigneeResolution;
import com.workplace.issue.workflow.domain.AssigneeResolution.Options;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.domain.OutputRules;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.WorkflowDisplayNames;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowModel.Outcome;
import com.workplace.issue.workflow.dto.IssueWorkflowView;
import com.workplace.issue.workflow.dto.IssueWorkflowView.ChoiceOutput;
import com.workplace.issue.workflow.dto.IssueWorkflowView.HandoffView;
import com.workplace.issue.workflow.dto.IssueWorkflowView.LimitWait;
import com.workplace.issue.workflow.dto.IssueWorkflowView.NodeRunSummary;
import com.workplace.issue.workflow.dto.IssueWorkflowView.NodeView;
import com.workplace.issue.workflow.dto.IssueWorkflowView.OutcomeView;
import com.workplace.issue.workflow.dto.IssueWorkflowView.ReassignScope;
import com.workplace.issue.workflow.dto.IssueWorkflowView.RequiredOutput;
import com.workplace.issue.workflow.dto.IssueWorkflowView.SuspendReason;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunEventRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * 실행 view({@link IssueWorkflowView}) 조립(WP-1985). 조회·시작·이동·dryRun 이 같은 조립을 쓰도록 실행의 모습을 {@link
 * Snapshot} 하나로 받는다 — dryRun 은 저장하지 않은 계획을, 나머지는 DB 에서 다시 읽은 값을 넣는다.
 *
 * <p>사람 요약은 한 번의 조회로 모아 붙인다(목록 길이만큼 질의하지 않는다).
 */
@Slf4j
@Component
@RequiredArgsConstructor
class WorkflowRunViews {

  private final UserRepository userRepository;
  private final WorkflowRunRepository runRepository;

  private final IssueCommentRepository commentRepository;
  // 의견 댓글의 멘션 사용자를 싣는다(WP-2266) — 코멘트 응답과 같은 규칙(워크스페이스 구성원만).
  private final IssueCommentMentionService commentMentionService;
  // 질문 멘션 사용자도 같은 규칙으로 거른다(WP-2266 리뷰) — 다른 워크스페이스 사용자의 이름이 나가지 않게.
  private final MembershipGuard membershipGuard;

  private final ObjectMapper objectMapper;

  /**
   * view 를 만들 실행의 모습.
   *
   * @param runId 실행 id(dryRun 이면 null)
   * @param model 실행이 고정한 게시본 모델(사본)
   * @param currentNode 지금 노드 키
   * @param nodeRuns 들어간 순서의 노드 방문(마지막 것이 지금 노드)
   * @param issueAssignees 지금 이슈 담당
   * @param context 실행 context
   * @param endedAt 실행이 끝난 시각(진행 중·dryRun 이면 null)
   */
  record Snapshot(
      Long runId,
      String status,
      int revision,
      long workflowId,
      int versionNo,
      WorkflowModel model,
      RunRoleMembers members,
      String currentNode,
      List<NodeRunRow> nodeRuns,
      List<Long> issueAssignees,
      boolean issueClosed,
      Map<String, Object> context,
      Instant endedAt) {}

  /**
   * 판정에 쓸 실행 상태 — 이동 판정과 view 의 후보 계산이 같은 값을 보게 여기 한 곳에서 만든다. {@code lastAssigneesByNode} 는 노드마다 가장
   * 최근 방문의 담당이고, 지금 노드의 방문도 들어간다(돌아오는 keep 이 같은 사람을 다시 고르는 근거).
   */
  static RunState stateOf(Snapshot s) {
    NodeRunRow current = currentVisit(s);
    Map<String, List<Long>> last = new LinkedHashMap<>();
    for (NodeRunRow r : s.nodeRuns()) {
      last.put(r.nodeKey(), r.assigneeIds());
    }
    return new RunState(
        s.model(),
        s.status(),
        s.revision(),
        s.issueClosed(),
        s.currentNode(),
        current == null ? null : current.status(),
        current == null ? List.of() : current.assigneeIds(),
        new LinkedHashSet<>(s.issueAssignees()),
        last,
        s.context());
  }

  /** 지금 노드의 방문 — 그 노드 키를 가진 가장 최근 방문(없으면 null). */
  static NodeRunRow currentVisit(Snapshot s) {
    return NodeRunRow.latestVisit(s.nodeRuns(), s.currentNode());
  }

  /** 지금 노드의 결과 하나와 그 결과의 담당 후보 — 결과 순서대로 한 목록에 둔다. */
  private record OutcomeOptions(Outcome outcome, Options options) {}

  /**
   * 담당 바꾸기 후보 id(WP-2691) — 게시 스냅샷이 아닌 LIVE 담당 지정(s.members())에서 읽어 서버 reassign 검증과 같은 원천을 쓴다. 범위는
   * {@link #reassignScope} 를 따른다(WP-2698): ROLE·DIRECT 면 그 노드의 LIVE 구성원(직접 지정 0명이면 빈 목록, WP-2697)을
   * 싣고, ANY 는 nodeIds 가 활성 구성원 전체라 매 조회마다 큰 목록을 싣지 않으려고 빈 목록으로 둔다(웹이 프로젝트 구성원 목록에서 고른다). null 이면 빈
   * 목록.
   */
  private static List<Long> reassignCandidateIds(Snapshot s, Node node, ReassignScope scope) {
    boolean listed = scope == ReassignScope.ROLE || scope == ReassignScope.DIRECT;
    return listed ? s.members().nodeIds(node) : List.of();
  }

  /**
   * 담당 바꾸기 범위(WP-2698) — 진행 중 실행의 작업 노드만 바꿀 수 있고(아니면 null), 역할이 있으면 ROLE·직접 지정이면 DIRECT·둘 다 아니면 ANY
   * (활성 구성원 누구나). 웹이 후보 목록을 쓸지 프로젝트 구성원 목록을 쓸지 가르는 근거다. 이슈 view 와 실행 상세가 같은 판정을 쓰게 여기 한 곳에 둔다.
   *
   * @param active 실행이 진행 중(RUNNING·WAITING·SUSPENDED)인지
   */
  static ReassignScope reassignScope(Node node, boolean active) {
    if (node == null || !active || !NodeTypes.isTask(node)) {
      return null;
    }
    if (node.roleKey() != null) {
      return ReassignScope.ROLE;
    }
    return node.assignDirect() ? ReassignScope.DIRECT : ReassignScope.ANY;
  }

  /** view 를 조립한다. */
  IssueWorkflowView build(Snapshot s) {
    RunState state = stateOf(s);
    WorkflowModel model = s.model();
    NodeRunRow current = currentVisit(s);
    Node node = s.currentNode() == null ? null : model.nodes().get(s.currentNode());

    // 결과별 후보를 먼저 계산해 사람 id 를 모은 뒤 한 번에 요약한다.
    List<OutcomeOptions> choices = new ArrayList<>();
    if (node != null && state.isActive() && NodeTypes.isTask(node)) {
      for (Outcome o : node.outcomes().values()) {
        choices.add(new OutcomeOptions(o, AssigneeResolution.options(node, o, state, s.members())));
      }
    }
    Set<Long> ids = new LinkedHashSet<>();
    if (current != null) {
      ids.addAll(current.assigneeIds());
    }
    choices.forEach(c -> ids.addAll(c.options().candidates()));
    ReassignScope reassignScope = reassignScope(node, state.isActive());
    List<Long> reassignCandidateIds = reassignCandidateIds(s, node, reassignScope);
    ids.addAll(reassignCandidateIds);
    List<NodeRunRow> passed = passedVisits(s, current);
    // 넘겨받은 의견 — 보낸 방문과 삭제되지 않은 댓글이 모두 있을 때만(WP-2266).
    // 지금 노드 자체가 질문 노드면 handoff 를 두지 않는다 — 질문이 '질문 줄'과 '볼 것'에 두 번 보이지 않게.
    NodeRunRow sender = node != null && node.returnTo() != null ? null : handoffSender(s, current);
    IssueCommentResponse handoffComment =
        sender == null || sender.commentId() == null
            ? null
            : commentRepository
                .findById(sender.commentId())
                .map(commentMentionService::enrich)
                .orElse(null);
    if (handoffComment != null && sender.actorId() != null) {
      ids.add(sender.actorId());
    }
    // 지금 노드의 대기 질문에 든 멘션 — 질문 노드는 handoff 가 없어 이름을 따로 싣는다.
    List<Long> questionMentionIds =
        memberOnly(pendingQuestionMentionIds(s.context(), s.currentNode()));
    ids.addAll(questionMentionIds);
    passed.forEach(
        r -> {
          if (r.actorId() != null) {
            ids.add(r.actorId());
          }
        });
    Map<Long, UserSummary> users = users(ids);

    NodeView nodeView =
        node == null
            ? null
            : new NodeView(
                node.key(),
                node.name(),
                node.type(),
                node.roleKey(),
                current == null ? List.of() : summaries(current.assigneeIds(), users),
                current == null ? null : current.enteredAt(),
                current == null ? null : current.status(),
                node.instructions(),
                node.returnTo(),
                suspendReason(s, current),
                handoffComment == null ? null : handoff(model, sender, handoffComment, users),
                questionMentions(questionMentionIds, users),
                limitWait(s, current),
                summaries(reassignCandidateIds, users),
                reassignScope);

    List<OutcomeView> outcomeViews = new ArrayList<>();
    for (OutcomeOptions c : choices) {
      Outcome o = c.outcome();
      Options opt = c.options();
      // 다음 노드의 정의상 이름 — 화면 툴팁에 키(영문) 대신 보이려고 싣는다. 노드·이름이 없으면 null
      Node toNode = o.to() == null ? null : model.nodes().get(o.to());
      String toNodeName = toNode == null ? null : toNode.name();
      outcomeViews.add(
          new OutcomeView(
              o.key(),
              WorkflowDisplayNames.outcome(o.key(), o.name()),
              o.to(),
              toNodeName,
              requiredOutputs(model, node, o),
              choiceOutputs(model, node, o),
              // 질문 결과는 의견이 필수다(WP-3073) — 서버 이동 판정(MoveRules)과 같은 함수로 화면에 알린다.
              OutputRules.commentRequired(model, node, o),
              o.assignTo(),
              summaries(opt.candidates(), users),
              opt.required()));
    }

    List<NodeRunSummary> path = new ArrayList<>();
    for (NodeRunRow r : passed) {
      Node n = model.nodes().get(r.nodeKey());
      path.add(
          new NodeRunSummary(
              r.nodeKey(),
              n == null ? null : n.name(),
              r.outcome(),
              outcomeName(n, r.outcome()),
              user(r.actorId(), users),
              r.enteredAt(),
              r.leftAt()));
    }

    return new IssueWorkflowView(
        s.runId(),
        s.status(),
        s.revision(),
        s.workflowId(),
        s.versionNo(),
        nodeView,
        List.copyOf(outcomeViews),
        List.copyOf(path),
        state.isActive() ? remaining(model, s.currentNode()) : List.of(),
        s.context(),
        s.endedAt(),
        irreversibleGuardNodes(model, s.nodeRuns()));
  }

  /**
   * 지금 방문의 담당 AI 계정 사용 한도 대기(WP-2401) — 방문이 ACTIVE 이고 그 방문의 가장 최근 한도 이벤트가 NODE_LIMIT_WAIT 면 payload
   * 의 agents[].name 과 resetsAt 으로 만든다. 풀림(NODE_LIMIT_CLEARED)이 더 최근이거나 이벤트가 없거나 dryRun(runId 없음)이면
   * null.
   */
  private LimitWait limitWait(Snapshot s, NodeRunRow current) {
    if (current == null || s.runId() == null || !RunState.NODE_ACTIVE.equals(current.status())) {
      return null;
    }
    return runRepository
        .findLatestVisitEvent(s.runId(), WorkflowRunWriter.LIMIT_EVENTS, current.id())
        .filter(e -> WorkflowRunWriter.NODE_LIMIT_WAIT.equals(e.type()))
        .map(e -> parseLimitWait(s.runId(), e))
        .orElse(null);
  }

  /** WAIT payload 를 읽는다 — 깨진 payload 는 화면 전체를 500 으로 만들지 않게 경고만 남기고 null(대기 표시 없음)로 둔다. */
  private LimitWait parseLimitWait(Long runId, RunEventRow e) {
    try {
      WorkflowRunWriter.LimitWaitRecord w = WorkflowRunWriter.limitWaitOf(objectMapper, e);
      return new LimitWait(
          w.agents().stream().map(WorkflowRunWriter.WaitAgent::name).toList(), w.resetsAt());
    } catch (RuntimeException ex) {
      log.warn("한도 대기 payload 를 읽지 못해 대기 표시를 건너뜁니다: runId={}, eventId={}", runId, e.id(), ex);
      return null;
    }
  }

  /**
   * 지금 방문이 BLOCKED·FAILED 일 때 멈춘 까닭 — 그 방문(nodeRunId)의 가장 최근 멈춤 이벤트 종류가 rule 이다(NODE_UNRESPONSIVE →
   * UNRESPONSIVE, NODE_BLOCKED → BLOCKED, NODE_FAILED → FAILED). 방문에 묶인 멈춤 이벤트가 없으면 연쇄
   * 한도(VISIT_LIMIT)로 멈춘 것이다. 그 밖의 방문이거나 저장 전 계획(dryRun, runId 없음)이면 null. message 는 방문의 error.
   */
  private SuspendReason suspendReason(Snapshot s, NodeRunRow current) {
    if (current == null
        || s.runId() == null
        || !(RunState.NODE_BLOCKED.equals(current.status())
            || RunState.NODE_FAILED.equals(current.status()))) {
      return null;
    }
    // 세 멈춤 이벤트 중 가장 최근 것 하나를 한 번에 읽는다 — 없으면 연쇄 한도다.
    var latest =
        runRepository.findLatestVisitEvent(
            s.runId(), WorkflowRunWriter.SUSPEND_EVENTS, current.id());
    String rule =
        latest
            .map(e -> WorkflowRunRepository.SUSPEND_RULES.get(e.type()))
            .orElse(WorkflowRunRepository.VISIT_LIMIT_RULE);
    // WP-3035: 반응 없음 이벤트의 payload rule(OFFLINE 등)을 cause 로 싣는다 — 화면이 「담당 AI 오프라인」을 가른다.
    String cause =
        latest
            .filter(e -> WorkflowRunWriter.NODE_UNRESPONSIVE.equals(e.type()))
            .map(e -> causeOf(e.payloadJson()))
            .orElse(null);
    return new SuspendReason(rule, current.error(), cause);
  }

  /**
   * 반응 없음 이벤트 payload 의 rule(OFFLINE·SILENCE·PICKUP 등) — 읽지 못하거나 없으면 null(구 이벤트는 cause 없이 기존 문구).
   */
  private String causeOf(String payloadJson) {
    if (payloadJson == null) return null;
    try {
      var rule = objectMapper.readTree(payloadJson).path("rule");
      return rule.isTextual() ? rule.asText() : null;
    } catch (Exception ex) {
      return null;
    }
  }

  /**
   * 되돌릴 수 없는 노드(irreversible)를 지난 방문 — 들어간 순서. COMPLETED 방문에 더해, 지금 머무는(가장 늦게 들어간) 방문이 아직 끝나지 않았어도
   * 그 노드가 되돌릴 수 없는 노드면 지난 것으로 본다 — 리뷰·머지 노드 한가운데서 보고 없이 멈춘 실행은 이미 머지했을 수 있어서다(WP-2246 최종 리뷰). 없으면 빈
   * 목록.
   */
  private static List<NodeRunRow> passedIrreversibleVisits(
      WorkflowModel model, List<NodeRunRow> visits) {
    // 되돌릴 수 없는 노드가 없는 모델(대부분)은 방문을 훑지 않는다.
    if (model.nodes().values().stream().noneMatch(Node::irreversible)) {
      return List.of();
    }
    // 지금 방문 — 가장 늦게 들어간 방문(같은 시각이면 목록 뒤쪽).
    NodeRunRow current = null;
    for (NodeRunRow r : visits) {
      if (current == null || !r.enteredAt().isBefore(current.enteredAt())) {
        current = r;
      }
    }
    final NodeRunRow cur = current;
    return visits.stream()
        .filter(
            r -> {
              Node n = model.nodes().get(r.nodeKey());
              return n != null
                  && n.irreversible()
                  && (RunState.COMPLETED.equals(r.status()) || r == cur);
            })
        .toList();
  }

  /**
   * 이 실행에서 되돌릴 수 없는 노드 N 의 COMPLETED 방문 V 가 있을 때, 방문 중 들어간 시각이 V 이하인 노드 키들(N 포함, 중복 없음, 들어간 순서) — 이
   * 노드들로 옮기면 이미 지난 일이 다시 일어날 수 있어 확인이 필요하다(WP-2246). V 가 여럿이면 가장 늦은 것을 기준으로 한다(가장 넓다). 없으면 빈 목록.
   */
  static List<String> irreversibleGuardNodes(WorkflowModel model, List<NodeRunRow> visits) {
    List<NodeRunRow> passed = passedIrreversibleVisits(model, visits);
    if (passed.isEmpty()) {
      return List.of();
    }
    Instant limit = passed.get(passed.size() - 1).enteredAt();
    Set<String> keys = new LinkedHashSet<>();
    for (NodeRunRow r : visits) {
      // start 노드는 MOVE_TO 대상이 될 수 없어 확인 표시를 붙일 곳이 아니다.
      if (!r.enteredAt().isAfter(limit) && !isStart(model, r.nodeKey())) {
        keys.add(r.nodeKey());
      }
    }
    return List.copyOf(keys);
  }

  /** 노드가 start 타입인지. */
  private static boolean isStart(WorkflowModel model, String key) {
    Node n = model.nodes().get(key);
    return n != null && NodeTypes.START.equals(n.type());
  }

  /**
   * target 으로 옮기면 다시 지나게 되는 되돌릴 수 없는 노드의 키(지난 순서, 중복 없음) — target 의 방문 중 어느 하나가 그 노드의 COMPLETED 방문
   * 이전(같은 시각 포함)에 들어간 것이면 그 노드는 앞으로 되돌아가는 것이다. 없으면 빈 목록(WP-2246).
   */
  static List<String> irreversibleCrossed(
      WorkflowModel model, List<NodeRunRow> visits, String target) {
    Set<String> out = new LinkedHashSet<>();
    for (NodeRunRow v : passedIrreversibleVisits(model, visits)) {
      boolean crossed =
          visits.stream()
              .anyMatch(r -> r.nodeKey().equals(target) && !r.enteredAt().isAfter(v.enteredAt()));
      if (crossed) {
        out.add(v.nodeKey());
      }
    }
    return List.copyOf(out);
  }

  /**
   * 방문이 고른 결과의 표시 이름 — 실행이 고정한 모델의 노드·결과에서 찾고, 노드·결과가 모델에 없으면 key 기준(질문 줄임 기본 이름 포함). 결과가 없으면 null.
   * 실행 상세({@link WorkflowRunQueryService})도 같이 쓴다.
   */
  static String outcomeName(Node node, String outcomeKey) {
    if (outcomeKey == null) {
      return null;
    }
    Outcome o = node == null ? null : node.outcomes().get(outcomeKey);
    return WorkflowDisplayNames.outcome(outcomeKey, o == null ? null : o.name());
  }

  /**
   * 지금 노드로 넘긴 방문 — 지금 방문 바로 앞에서부터 거슬러 올라가며, 질문 왕복(질문 노드 방문과 그 앞의 자기 방문)만 건너뛴다. 그래야 질문에 답하고 돌아온 노드가
   * 질문 앞의 일반 이동 의견을 보고, 질문 노드가 다른 결과로 넘긴 노드는 질문 노드 방문을 sender 로 본다(WP-2266). 없으면 null.
   */
  private static NodeRunRow handoffSender(Snapshot s, NodeRunRow current) {
    if (current == null) {
      return null;
    }
    List<NodeRunRow> runs = s.nodeRuns();
    int idx = -1;
    for (int i = 0; i < runs.size(); i++) {
      if (runs.get(i) == current) {
        idx = i;
      }
    }
    for (int i = idx - 1; i >= 0; i--) {
      NodeRunRow r = runs.get(i);
      Node n = s.model().nodes().get(r.nodeKey());
      // (a) 질문 노드 방문 — answered 로 원래 노드(returnTo)에 돌아온 왕복일 때만 건너뛴다.
      // reject 등 다른 결과로 넘겼다면 returnTo 로 돌아왔어도 그 방문이 sender(되돌린 의견)다.
      if (n != null && n.returnTo() != null) {
        if (isAskRoundTrip(s, r, current)) {
          continue;
        }
        return r;
      }
      // (c) 일 노드가 아닌 방문(결정·시작 등 자동 통과)은 의견을 남기지 않으므로 건너뛰어 그 앞의 일 노드 방문을 sender 로 본다.
      // 기획 검토 approve → 결정(plan_gate) → 사람 확정 경로가 이 경우다.
      if (n != null && !NodeTypes.isTask(n)) {
        continue;
      }
      // (d) 결과(outcome) 없이 닫힌 같은 키의 앞 방문은 상태와 상관없이 건너뛴다 — 관리자 「다시 시도」(FAILED)·조치로 닫히거나 같은 노드로 옮겨진
      // 방문은 이어받은 같은 노드 시도라 넘겨받은 의견이 아니다. 진짜 이동(결과 있음)은 sender 로 남는다.
      // 다만 「다시 시도」 메모(댓글)를 남겼으면 그 방문이 sender 다 — 메모가 「볼 것」에 보이게.
      if (r.nodeKey().equals(current.nodeKey()) && r.outcome() == null && r.commentId() == null) {
        continue;
      }
      // (b) 지금 노드와 같은 키의 앞 방문 — 바로 뒤가 이 노드로 돌아온 질문 방문일 때(질문 왕복 전)만 건너뛴다.
      // A→B→A 같은 자기 반복·되돌림은 바로 앞 방문이 sender 이므로 여기서 걸리지 않는다.
      if (r.nodeKey().equals(current.nodeKey()) && isAskRoundTrip(s, runs.get(i + 1), current)) {
        continue;
      }
      return r;
    }
    return null;
  }

  /** {@code visit} 가 {@code current} 노드로 돌아오는 질문 노드 방문인지 — 질문 왕복 판정. */
  private static boolean isAskRoundTrip(Snapshot s, NodeRunRow visit, NodeRunRow current) {
    Node n = s.model().nodes().get(visit.nodeKey());
    return n != null
        && current.nodeKey().equals(n.returnTo())
        && "answered".equals(visit.outcome());
  }

  /**
   * 지금 노드의 대기 질문(context._qa 의 마지막 미답 항목, answerNode 가 이 노드)에 든 멘션 토큰 id — 웹 pendingQuestion 과 같은
   * 기준(WP-2266). 질문이 없으면 빈 목록.
   */
  private static List<Long> pendingQuestionMentionIds(Map<String, Object> context, String nodeKey) {
    if (context == null
        || nodeKey == null
        || !(context.get(WorkflowRunService.QA_KEY) instanceof List<?> qa)) {
      return List.of();
    }
    for (int i = qa.size() - 1; i >= 0; i--) {
      // 뒤 질문에 밀려난 항목(superseded)은 대기 질문이 아니다(WP-3084 리뷰 후속 C) — 답 채우기·웹 pendingQuestion 과 같은 기준.
      if (qa.get(i) instanceof Map<?, ?> e
          && WorkflowRunService.isPendingQuestion(e, nodeKey)
          && e.get("question") instanceof String q) {
        return MentionParser.parse(q);
      }
    }
    return List.of();
  }

  /** 현재 워크스페이스 구성원이 아닌 id 를 뺀다 — 코멘트 멘션({@link IssueCommentMentionService})과 같은 기준. */
  private List<Long> memberOnly(List<Long> ids) {
    if (ids.isEmpty()) {
      return ids;
    }
    Set<Long> foreign = new HashSet<>(membershipGuard.nonMemberUserIds(ids));
    return ids.stream().filter(id -> !foreign.contains(id)).toList();
  }

  /** 질문 멘션 id 를 사용자 요약 맵으로 풀어 MentionResponse 목록으로 — 사용자 행이 없는 id 는 빠진다. */
  private static List<MentionResponse> questionMentions(
      List<Long> ids, Map<Long, UserSummary> users) {
    List<MentionResponse> out = new ArrayList<>();
    for (Long id : ids) {
      UserSummary u = users.get(id);
      if (u != null) {
        out.add(new MentionResponse(u.id(), u.username(), u.name(), u.kind()));
      }
    }
    return List.copyOf(out);
  }

  /** 넘긴 방문과 댓글로 HandoffView 를 만든다. */
  private static HandoffView handoff(
      WorkflowModel model,
      NodeRunRow sender,
      IssueCommentResponse comment,
      Map<Long, UserSummary> users) {
    Node from = model.nodes().get(sender.nodeKey());
    return new HandoffView(
        sender.nodeKey(),
        from == null ? null : from.name(),
        user(sender.actorId(), users),
        sender.leftAt(),
        comment.id(),
        comment.body(),
        comment.mentions() == null ? List.of() : comment.mentions());
  }

  /** 지나온 방문 — 지금 노드의 방문을 뺀 나머지(들어간 순서). */
  private static List<NodeRunRow> passedVisits(Snapshot s, NodeRunRow current) {
    // 같은 객체인지(identity)로 뺀다 — 같은 값의 다른 방문은 남긴다.
    return s.nodeRuns().stream().filter(r -> r != current).toList();
  }

  /** 꼭 내놓아야 할 값 — 질문 결과는 묻지 않으므로 빈 목록(설계 §7). 선택 출력은 선택 항목을 함께 싣는다(WP-2181). */
  private static List<RequiredOutput> requiredOutputs(WorkflowModel model, Node from, Outcome o) {
    if (OutputRules.isQuestion(model, from, o)) {
      return List.of();
    }
    List<RequiredOutput> out = new ArrayList<>();
    from.outputs()
        .forEach(
            (key, spec) -> {
              if (spec.required()) {
                out.add(
                    new RequiredOutput(
                        key,
                        WorkflowDisplayNames.output(key, spec.name()),
                        spec.type(),
                        "choice".equals(spec.type()) ? spec.options() : null));
              }
            });
    return List.copyOf(out);
  }

  /**
   * 필수가 아닌 선택 출력과 그 선택 항목 — 내면 항목 밖 값은 거절되므로 항목을 함께 보인다. 질문 결과는 출력을 묻지 않으므로 빈 목록(requiredOutputs 와
   * 같은 규칙, WP-2181).
   */
  private static List<ChoiceOutput> choiceOutputs(WorkflowModel model, Node from, Outcome o) {
    if (OutputRules.isQuestion(model, from, o)) {
      return List.of();
    }
    List<ChoiceOutput> out = new ArrayList<>();
    from.outputs()
        .forEach(
            (key, spec) -> {
              if (!spec.required() && "choice".equals(spec.type())) {
                out.add(
                    new ChoiceOutput(
                        key, WorkflowDisplayNames.output(key, spec.name()), spec.options()));
              }
            });
    return List.copyOf(out);
  }

  /**
   * end 까지 남은 기본 경로 — 지금 노드에서 BFS 최단 경로(지금 노드 제외, end 포함). 질문 경로(returnTo 가 있는 노드로 가는 결과)와 onError
   * 는 따르지 않고, 동률은 정의 순서(결과·조건·default 순)로 정한다. 닿을 수 없으면 빈 목록.
   */
  static List<String> remaining(WorkflowModel model, String from) {
    if (from == null || !model.nodes().containsKey(from)) {
      return List.of();
    }
    Map<String, String> parent = new HashMap<>();
    // 방문 여부만 본다(순서는 queue 가 정한다).
    Set<String> seen = new HashSet<>();
    Deque<String> queue = new ArrayDeque<>();
    seen.add(from);
    queue.add(from);
    String found = null;
    while (!queue.isEmpty()) {
      String key = queue.poll();
      Node n = model.nodes().get(key);
      if (n != null && "end".equals(n.type()) && !key.equals(from)) {
        found = key;
        break;
      }
      for (String next : nextKeys(model, n)) {
        if (next != null && model.nodes().containsKey(next) && seen.add(next)) {
          parent.put(next, key);
          queue.add(next);
        }
      }
    }
    if (found == null) {
      return List.of();
    }
    List<String> path = new ArrayList<>();
    for (String k = found; !k.equals(from); k = parent.get(k)) {
      path.add(k);
    }
    Collections.reverse(path);
    return List.copyOf(path);
  }

  /** 노드에서 나가는 기본 간선(정의 순서) — 질문 경로는 뺀다. */
  private static List<String> nextKeys(WorkflowModel model, Node n) {
    List<String> out = new ArrayList<>();
    if (n == null) {
      return out;
    }
    if (NodeTypes.START.equals(n.type())) {
      for (Condition c : model.start()) {
        out.add(c.to());
      }
    }
    for (Outcome o : n.outcomes().values()) {
      Node target = o.to() == null ? null : model.nodes().get(o.to());
      if (target != null && target.returnTo() != null) {
        continue;
      }
      out.add(o.to());
    }
    for (Condition c : n.conditions()) {
      out.add(c.to());
    }
    if (n.defaultTo() != null) {
      out.add(n.defaultTo());
    }
    return out;
  }

  /** id → 사람 요약(한 번의 조회). 사용자 행이 없으면 빠진다. */
  Map<Long, UserSummary> users(Set<Long> ids) {
    if (ids.isEmpty()) {
      return Map.of();
    }
    Map<Long, UserSummary> out = new HashMap<>();
    for (AssigneeInfo u : userRepository.findAssigneeInfos(ids, TenantContext.get())) {
      out.put(u.id(), new UserSummary(u.id(), u.username(), u.name(), u.kind()));
    }
    return out;
  }

  /** id 하나의 요약(id 가 null 이거나 사용자 행이 없으면 null). 실행 조회({@link WorkflowRunQueryService})도 같이 쓴다. */
  static UserSummary user(Long id, Map<Long, UserSummary> users) {
    return id == null ? null : users.get(id);
  }

  /** id 순서대로 요약(행이 없는 사람은 건너뜀). 실행 조회({@link WorkflowRunQueryService})도 같이 쓴다. */
  static List<UserSummary> summaries(List<Long> ids, Map<Long, UserSummary> users) {
    List<UserSummary> out = new ArrayList<>();
    for (Long id : ids) {
      UserSummary u = users.get(id);
      if (u != null) {
        out.add(u);
      }
    }
    return List.copyOf(out);
  }
}
