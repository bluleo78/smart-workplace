package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.domain.AssigneeResolution;
import com.workplace.issue.workflow.domain.MoveViolation;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.WorkflowHandoffNote;
import com.workplace.issue.workflow.domain.WorkflowMigrationCheck;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.dto.IssueWorkflowView;
import com.workplace.issue.workflow.dto.ReassignRequest;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.service.WorkflowRunViews.Snapshot;
import com.workplace.issue.workflow.service.WorkflowRunWriter.WrittenComment;
import com.workplace.project.dto.ProjectRow;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 진행 중(RUNNING·WAITING·SUSPENDED) 워크플로우 실행의 지금 노드 담당 바꾸기(WP-2242).
 *
 * <p>관리자가 같은 방문(node_run)의 담당만 이슈 담당과 따로 바꾼다 — 방문을 새로 열거나 닫지 않아 방문 수·경로(path)는 그대로이고, 이슈 담당 목록도
 * 건드리지 않는다. 새 담당은 이슈 담당이 아니어도 노드 담당으로서 일하고 넘길 수 있다(이동 권한은 노드 담당만 본다 — {@code
 * MoveActor#isAssignee}).
 *
 * <p>순서·잠금은 {@link WorkflowRecoveryService#recover} 와 같다: 이슈 읽기(404) → 쓰기 권한(403) → 이슈 행 잠금 → 활성
 * 실행(409 NOT_ACTIVE) → revision(409 STALE) → 관리자(403 NOT_MANAGER) → nodeKey 가 지금 노드가 아니면 409 STALE
 * → 역할 구성원·바뀜 검증(422) → 쓰기. 쓰기는 이슈 갱신 알림 → 이슈 댓글 → 실행 행 revision 갱신 → 방문 담당 교체 → 이벤트 → 새 담당 알림 순서이며
 * AI 노드는 앞 담당 AI 작업을 CANCELED 로 닫고 새 담당 AI 를 깨운다(진행 행은 노드 진입 이벤트의 다리가 연다 — 멈춘(SUSPENDED) 실행은 깨우지 않고
 * 관리자 조치(다시 시도)가 담당을 그대로 이어 받아 깨운다. 예외로 「담당 없음」(UNASSIGNED)으로 멈춘 AI 노드는 담당 바꾸기가 먼저 풀고 새 담당을 깨운다 —
 * WP-3243). 사람 노드는 새 담당 사람에게 ASSIGNED 인박스 알림을 낸다(도메인 이벤트 — 알림은 커밋 뒤에 만든다). 한 트랜잭션이라 중간에 실패하면 전부
 * 되돌아간다. 멱등 key 는 받지 않는다 — 성공하면 revision 이 올라 같은 요청의 재시도는 409 로 막힌다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class WorkflowReassignService {

  private final IssueRepository issueRepository;
  private final WorkflowRunService runService;
  private final WorkflowRunRepository runRepository;
  private final WorkflowRunWriter writer;
  private final WorkflowRunViews views;
  private final WorkflowAgentWorkBridge agentWorkBridge;
  private final UserRepository userRepository;
  private final WorkflowAssigneeAvailabilityGuard availabilityGuard;

  /**
   * 지금 노드의 담당을 바꾼다. 거절: 활성 실행 없음·이슈 닫힘 409 NOT_ACTIVE, revision·nodeKey 다름 409 STALE, 관리자 아님 403
   * NOT_MANAGER, 빈 목록 422 ASSIGNEE_REQUIRED, 그 노드 후보 밖 422 ASSIGNEE_NOT_IN_ROLE, 지금 담당과 같음 422
   * ASSIGNEE_UNCHANGED, AI 가 바꾸는데 새 담당 AI 가 꺼짐·새 작업 받기 꺼짐(agent_task 노드) 422
   * WORKFLOW_ASSIGNEE_UNAVAILABLE(WP-2482).
   *
   * @return 변경 뒤 실행 view
   */
  public IssueWorkflowView reassign(long issueId, ReassignRequest req, long actorId) {
    // 1. 이슈 읽기(404)·쓰기(403) → 이슈 행 잠금 — 이동·조치와 같은 순서
    IssueRow seen = issueRepository.findById(issueId).orElseThrow(IssueNotFoundException::new);
    ProjectRow project = runService.writableProject(seen, actorId);
    IssueRow issue =
        issueRepository
            .findActiveByIdForNoKeyUpdate(seen.id())
            .orElseThrow(IssueNotFoundException::new);

    // 2. 활성 실행 → revision → 관리자 → 지금 노드
    RunRow run =
        runRepository
            .findActiveByIssue(issue.id())
            .filter(r -> !IssueStatuses.isClosed(issue.status()))
            .orElseThrow(() -> WorkflowException.fromViolation(MoveViolation.notActive()));
    if (req.expectedRevision() != run.revision()) {
      throw runService.staleNow(run);
    }
    if (!runService.isManager(project, actorId)) {
      throw WorkflowException.notManager();
    }
    if (!req.nodeKey().equals(run.currentNode())) {
      throw runService.staleNow(run);
    }
    Snapshot before = runService.snapshot(project, issue, run);
    NodeRunRow visit = WorkflowRunViews.currentVisit(before);
    Node node = before.model().nodes().get(run.currentNode());
    if (visit == null || visit.leftAt() != null || node == null || !NodeTypes.isTask(node)) {
      // 사람·AI 가 맡는 노드의 열린 방문이 없으면 바꿀 담당이 없다(저장 상태가 깨졌거나 자동 노드).
      throw WorkflowException.fromViolation(MoveViolation.notActive());
    }

    // 3. 새 담당 검증 — 비어 있지 않고, 모두 그 노드 후보(이동의 노드 후보와 같은 기준)이며, 지금 담당과 달라야 한다
    List<Long> next = AssigneeResolution.distinct(req.assigneeIds());
    RunRoleMembers members = before.members();
    List<Long> candidates = members.nodeIds(node);
    String role = AssigneeResolution.roleLabel(node);
    if (next.isEmpty()) {
      throw WorkflowException.fromViolation(
          MoveViolation.assigneeRequired(
              role, AssigneeResolution.usernames(candidates, members), "바꿀 담당을 한 명 이상 골라 주세요."));
    }
    // 개인 프로젝트의 옛 실행(WP-2714)의 열린 노드에서만, 지금 담당인 지정 불가 AI 를 후보 검증에서 뺀다 — 후보에서 걸러진 그 AI 를 유지한 채
    // 다른 담당만 더하거나 빼도록 허용한다. 떠난 사람·비활성 사용자 같은 다른 비후보는 예외가 아니고, 팀 프로젝트는 예외가 없어
    // 예전처럼 next 전부가 후보여야 한다.
    List<Long> previous = visit.assigneeIds();
    Set<Long> keptBlocked = keptBlockedAgents(node, members, previous, next);
    List<Long> toCheck = next.stream().filter(id -> !keptBlocked.contains(id)).toList();
    if (!candidates.containsAll(toCheck)) {
      throw WorkflowException.fromViolation(
          MoveViolation.assigneeNotInRole(role, AssigneeResolution.usernames(candidates, members)));
    }
    if (previous.size() == next.size() && previous.containsAll(next)) {
      throw WorkflowException.fromViolation(MoveViolation.assigneeUnchanged());
    }
    // AI 관리자가 일을 시작할 수 없는(꺼짐·새 작업 받기 꺼짐) AI 로 바꾸면 일이 멈추므로 쓰기 전에 거절한다(WP-2482).
    // 「이미 맡은 사람」은 이동과 같은 이슈 담당 기준이다(판정 규칙은 가드의 rejectReason).
    availabilityGuard.check(actorId, node, next, before.issueAssignees());

    // 「담당 없음」으로 멈춘 실행(WP-3243)이면 새 담당을 채우기 전에 먼저 풀어, 아래 쓰기가 RUNNING 실행처럼 새 AI 를 깨우게 한다.
    // 다른 까닭으로 멈춘 실행은 그대로 둔다. 풀면 run·visit 가 바뀌므로(revision+1·방문 ACTIVE) 다시 읽어 넘긴다.
    RunRow writeRun = run;
    NodeRunRow writeVisit = visit;
    if (NodeTypes.AGENT_TASK.equals(node.type())
        && agentWorkBridge.unassignedSuspended(run, visit)) {
      var resumed =
          agentWorkBridge.resumeUnassigned(
              run,
              visit,
              WorkflowAgentWorkBridge.ResumeVia.REASSIGN,
              actorId,
              WorkflowRunService.now());
      writeRun = resumed.run();
      writeVisit = resumed.visit();
    }

    // 4. 쓰기 — 이슈 담당은 바꾸지 않는다(단계 화면을 새로 그리게 갱신 알림만 낸다, 복구와 같은 방식).
    writeVisitAssignees(
        new VisitAssigneeWrite(
            actorId,
            project,
            issue,
            writeRun,
            node,
            writeVisit,
            next,
            Set.of(),
            Set.of(),
            null,
            null,
            () -> commentId(actorId, issue.id(), node, previous, next, req.comment())),
        WorkflowRunService.now());
    return views.build(
        runService.snapshot(issue, runRepository.findRun(run.id()).orElseThrow(), before));
  }

  /**
   * 방문 담당 바꾸기의 쓰기 한 묶음 — 관리자 담당 바꾸기({@link #reassign})와 다시 나누기({@link WorkflowRebalanceService},
   * WP-2778)가 같은 순서·같은 이벤트 모양으로 쓰게 한 곳에 둔다. 부르는 쪽이 이슈 행을 잠그고 실행·방문을 검증한 뒤, 같은 트랜잭션에서 부른다.
   *
   * <p>순서: 이슈 담당 교체(바뀌는 것이 없으면 갱신 알림만) → 댓글(담당 교체 뒤 — 댓글 알림이 새 담당에게 가게) → 실행 revision 올리기 → 방문
   * 담당(필요하면 workflow_assigned_ids 도) 교체 → NODE_ASSIGNEES_CHANGED 한 건 → AI 노드면 빠진 AI 작업 CANCELED → 새
   * 담당 깨우기(AI, 멈춘 실행 제외)·ASSIGNED 알림(사람).
   *
   * <p>이슈 담당 교체는 워크플로우 경로({@code IssueAssigneeService#applyWorkflowChange})라 WP-2407 다리({@code
   * onIssueAssigneesRemoved})를 울리지 않는다 — 그래서 이슈 담당에서 AI 를 빼도 담당 변경 이벤트는 여기서 쓰는 한 건만 남는다.
   *
   * @throws com.workplace.issue.workflow.exception.WorkflowException revision·방문이 그사이 바뀌었으면 409
   *     STALE
   */
  void writeVisitAssignees(VisitAssigneeWrite w, Instant now) {
    RunRow run = w.run();
    NodeRunRow visit = w.visit();
    Node node = w.node();
    List<Long> previous = visit.assigneeIds();
    List<Long> next = w.next();
    writer.applyAssignees(w.actorId(), w.project(), w.issue(), w.issueAdd(), w.issueRemove());
    Long commentId = w.comment().get();
    // revision 만 올린다(상태·노드·context 는 그대로) — 낡은 expectedRevision 의 이동이 바뀐 담당 위에 겹치지 않게 막는다.
    if (!runRepository.compareAndAdvance(
        run.id(), run.revision(), run.status(), run.currentNode(), run.contextJson(), null)) {
      throw runService.staleNow(run);
    }
    if (!runRepository.replaceNodeRunAssignees(visit.id(), next)) {
      throw runService.staleNow(run);
    }
    if (w.nextWorkflowAssigned() != null) {
      runRepository.replaceNodeRunWorkflowAssigned(visit.id(), w.nextWorkflowAssigned());
    }
    Map<String, Object> payload =
        WorkflowRunWriter.map(
            "node", node.key(),
            "nodeRunId", visit.id(),
            "previous", List.copyOf(previous),
            "assignees", List.copyOf(next),
            "actor", w.actorId(),
            "commentId", commentId);
    // 선택 칸 reason — 사람이 바꾼 것(관리자 담당 바꾸기)은 싣지 않아 이전 이벤트 모양을 지킨다.
    if (w.reason() != null) {
      payload.put("reason", w.reason());
    }
    writer.event(run.id(), WorkflowRunWriter.NODE_ASSIGNEES_CHANGED, payload, w.actorId(), now);
    // 새로 들어온 담당에게 알린다(남는 담당은 건드리지 않는다) — AI 는 노드 진입 이벤트(깨우기), 사람은 ASSIGNED 인박스 알림.
    List<Long> removed = previous.stream().filter(id -> !next.contains(id)).toList();
    List<Long> added = next.stream().filter(id -> !previous.contains(id)).toList();
    boolean agentNode = NodeTypes.AGENT_TASK.equals(node.type());
    if (agentNode) {
      // 빠진 AI 의 작업은 넘겨준 것이라 CANCELED — 미룬 실패도 비운다(조치의 담당 넘기기와 같은 일).
      agentWorkBridge.handOffNodeAgents(w.issue().id(), removed);
    }
    // 멈춘(SUSPENDED) 실행의 AI 노드는 이동이 막혀 깨워도 헛돈다 — 깨우기는 건너뛰고 관리자 조치(다시 시도)가 깨우게 둔다.
    boolean suspendedAgent = agentNode && "SUSPENDED".equals(run.status());
    if (!added.isEmpty() && agentNode && !suspendedAgent) {
      // AI 노드 깨우기라 사람 차례 알림은 없다(WP-2267 turnNotice — 사람 노드만 참).
      writer.nodeEntered(
          run.id(),
          w.issue().id(),
          node.key(),
          node.type(),
          added,
          w.actorId(),
          Set.of(),
          false,
          // 차례 알림을 끄므로 행위자 제외 여부는 쓰이지 않는다(WP-2267 actorMoved)
          false,
          // WP-2711: 담당만 바꾼 진입이라 앞 노드를 모르므로 「→ 지금 노드」
          WorkflowHandoffNote.arrivedAt(WorkflowMigrationCheck.nodeName(node, node.key())));
    } else if (!added.isEmpty() && !agentNode) {
      // 사람 노드 — 진입 이벤트의 소비자(다리)는 AI 노드만 보므로, 새로 들어온 담당 사람은 ASSIGNED 알림 이벤트로 알린다(이슈 담당이어도
      // 담당 바꾸기는 일반 담당 지정 이벤트를 내지 않아 이 알림이 유일하다). 알림은 커밋 뒤 구독자가 만든다.
      writer.assigneesChanged(w.issue().id(), added, w.actorId());
    }
  }

  /**
   * {@link #writeVisitAssignees} 의 입력.
   *
   * @param actorId 바꾼 사람 — 시스템(다시 나누기)이면 null
   * @param next 방문의 새 담당
   * @param issueAdd 이슈 담당에 넣을 사람(지금 담당이 아닌 사람만 실제로 들어간다)
   * @param issueRemove 이슈 담당에서 뺄 사람(지금 담당인 사람만 실제로 빠진다)
   * @param nextWorkflowAssigned 방문의 새 workflow_assigned_ids — null 이면 건드리지 않는다
   * @param reason NODE_ASSIGNEES_CHANGED payload 의 reason — null 이면 싣지 않는다
   * @param comment 이슈 댓글을 쓰고 그 id 를 돌려준다(없으면 null) — 이슈 담당 교체 뒤에 부른다
   */
  record VisitAssigneeWrite(
      Long actorId,
      ProjectRow project,
      IssueRow issue,
      RunRow run,
      Node node,
      NodeRunRow visit,
      List<Long> next,
      Set<Long> issueAdd,
      Set<Long> issueRemove,
      List<Long> nextWorkflowAssigned,
      String reason,
      Supplier<Long> comment) {}

  /**
   * 이슈 댓글 「[담당 변경] &lt;노드 이름&gt;: &lt;앞&gt; → &lt;새&gt; (&lt;바꾼 사람&gt;) — &lt;남길 말&gt;」 — 이슈 이력에서
   * 누가 왜 담당을 바꿨는지 보이게 늘 남긴다(남길 말이 없으면 뒤 부분을 뺀다). 이동 의견과 같은 경로({@link WorkflowRunWriter#comment})로
   * 쓴다.
   */
  private Long commentId(
      long actorId, long issueId, Node node, List<Long> previous, List<Long> next, String comment) {
    Set<Long> all = new LinkedHashSet<>(previous);
    all.addAll(next);
    all.add(actorId);
    Map<Long, String> names =
        userRepository.findAssigneeInfos(all, TenantContext.get()).stream()
            .collect(
                Collectors.toMap(AssigneeInfo::id, WorkflowReassignService::display, (a, b) -> a));
    String nodeName = WorkflowMigrationCheck.nodeName(node, node.key());
    StringBuilder body =
        new StringBuilder("[담당 변경] ")
            .append(nodeName)
            .append(": ")
            .append(join(previous, names))
            .append(" → ")
            .append(join(next, names))
            .append(" (")
            .append(names.getOrDefault(actorId, "#" + actorId))
            .append(")");
    if (comment != null && !comment.isBlank()) {
      body.append(" — ").append(comment.strip());
    }
    WrittenComment written = writer.comment(actorId, issueId, body.toString());
    return written == null ? null : written.id();
  }

  /** 사람 눈에 보이는 이름 — 표시 이름, 없으면 로그인 이름. */
  private static String display(AssigneeInfo info) {
    return info.name() == null || info.name().isBlank() ? info.username() : info.name();
  }

  /** id 들을 이름으로 이어 붙인다(이름을 못 찾으면 id). 비어 있으면 「없음」. */
  private static String join(List<Long> ids, Map<Long, String> names) {
    if (ids.isEmpty()) {
      return "없음";
    }
    return ids.stream()
        .map(id -> names.getOrDefault(id, "#" + id))
        .collect(Collectors.joining(", "));
  }

  /**
   * 지금 담당이면서 바꾼 뒤에도 남는 AI 중 이 개인 프로젝트에 담당으로 둘 수 없는 것(WP-2639 규칙). 이슈 담당 규칙처럼 새로 담당이 되는 사람에게만 지정 불가를
   * 적용하려고, 이미 담당인 그 AI 는 후보 검증에서 뺀다. {@link RunRoleMembers#excludedFor} 가 「열린 노드에서 후보로부터 뺀 지금 활성
   * 구성원 중 지정 불가 AI」(개인 프로젝트의 열린 노드만, 그 밖은 빈 집합)라서, 프로젝트를 떠났거나 비활성인 AI 와 역할·직접 지정 노드는 예외에 들지 않는다.
   */
  private static Set<Long> keptBlockedAgents(
      Node node, RunRoleMembers members, List<Long> previous, List<Long> next) {
    Set<Long> excluded = members.excludedFor(node);
    if (excluded.isEmpty()) {
      return Set.of();
    }
    return next.stream()
        .filter(id -> previous.contains(id) && excluded.contains(id))
        .collect(Collectors.toSet());
  }
}
