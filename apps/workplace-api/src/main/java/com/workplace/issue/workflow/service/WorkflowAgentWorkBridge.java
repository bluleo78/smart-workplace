package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.outbound.WorkflowRunChangeNotifier;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeResumed;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeUnresponsive;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowRunEnded;
import com.workplace.issue.outbound.WorkflowWakeContextReader;
import com.workplace.issue.repository.AgentServerRunRepository;
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.repository.AgentWorkRepository.AgentWorkRow;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.AgentWorkService;
import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.AssignedStartRule;
import com.workplace.issue.workflow.domain.MoveActor;
import com.workplace.issue.workflow.domain.MoveViolation;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.domain.RunRoleMembers;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.UnresponsiveRules;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunEventRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRepository;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.repository.WorkflowVersionRef;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 워크플로우 실행 ↔ AI 작업(agent_work)·깨우기 다리(WP-1986, 설계 §5-1). 실행 엔진({@link WorkflowRunWriter})은
 * agent_work 를 모른다 — 엔진이 내는 {@link WorkflowNodeEntered} 를 이 다리가 같은 트랜잭션의 동기 리스너로 받아 AI 작업을 열고, 노드
 * 떠남은 실행 서비스가 {@link #onNodeLeft} 로 직접 부른다(떠난 node_run·질문 여부는 이벤트에 없다). 실행·node_run·agent_work 가 한
 * 트랜잭션에서 바뀌고, 깨우기만 전용 이벤트({@link WorkflowNodeWakeEvent})의 커밋 뒤 소비자(내부 AI → 그 AI 를 실행 주체로 고정한
 * ai-agent 발사, 외부 AI → ASSIGNED 알림)가 한다. 깨울 내부 AI 는 {@link
 * WorkflowWakeContextReader#wokenInternalAgentId} 가 고른다.
 *
 * <p>왜 담당 지정 이벤트를 다시 쓰지 않나: 그 발사는 행위자가 AI 면 건너뛰고 이슈 담당 중 첫 내부 AI 를 골라, AI 가 다음 노드의 AI 에게 넘길 때 깨워야 할
 * AI 를 못 깨웠고, 이동이 새로 넣은 AI 는 ASSIGNED 알림을 두 번 받았다(리뷰 I1·I2).
 *
 * <p>왜 담당 지정 서비스에 의존하지 않나: 담당 지정 서비스가 이 다리의 판정 메서드를 부르게 되므로(담당 지정 깨우기 억제) 반대 방향 의존은 생성자 순환이다.
 */
@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class WorkflowAgentWorkBridge {

  /**
   * 노드 담당 AI 가 보고로 바꿀 수 없고 노드 이동으로 해야 하는 상태(원장 R9). 질문·검토는 이동의 결과이고, 완료·취소·반려로 작업만 끝내면 실행은
   * RUNNING·노드는 ACTIVE 인데 일하는 작업이 없어(조치도 멈춘 실행만 받는다) 실행이 조용히 멈춘다 — 노드를 끝내는 길을 이동 하나로 둬 실행과 작업이 어긋나지
   * 않게 한다. 실패는 여기 없다 — 실행을 멈춰(SUSPENDED) 조치로 잇는다.
   */
  private static final Set<String> USE_MOVE_STATES =
      Set.of(
          AgentWorkState.INPUT_REQUIRED,
          AgentWorkState.REVIEW,
          AgentWorkState.COMPLETED,
          AgentWorkState.CANCELED,
          AgentWorkState.REJECTED);

  private final AgentWorkService agentWorkService;
  private final AgentWorkRepository agentWorkRepository;
  private final AgentServerRunRepository serverRunRepository;
  private final IssueRepository issueRepository;
  private final UserRepository userRepository;
  private final WorkflowRepository workflowRepository;
  private final WorkflowRunRepository runRepository;
  private final IssueAssigneeRepository assigneeRepository;
  private final WorkflowModelLoader modelLoader;
  private final WorkflowMemberLookup memberLookup;
  private final WorkflowAssignmentLookup assignmentLookup;
  // 담당 지정 판정에 쓸 이슈 유형 이름(자동 시작 고르기와 같은 값, WP-2182).
  private final WorkflowVocabularyLookup vocabularyLookup;
  private final ApplicationEventPublisher publisher;
  private final ObjectMapper objectMapper;
  private final WorkflowRunChangeNotifier runChangeNotifier;

  /**
   * 머무는 노드 진입 — agent_task 이면 노드 담당 중 AI 를 깨운다. human_task 는 agent_work 를 만들지 않는다(사람 할 일은 다른 이슈의
   * 몫).
   *
   * <ul>
   *   <li>외부 AI: 진행 중 행이 없으면 SUBMITTED 를 연다({@code submitForAssignees}, 멱등). 이미 있으면(질문 뒤 답으로 돌아옴 —
   *       INPUT_REQUIRED) 그 행을 SUBMITTED 로 되돌린다 — 같은 AI 를 다시 깨우는 것이다
   *   <li>내부 AI: SUBMITTED 를 만들지 않는다(지금 규칙 — 내부 AI 는 서버 실행기가 보고한다). 깨우는 내부 AI 하나({@link
   *       WorkflowWakeContextReader#wokenInternalAgentId})만 남은 멈춤 상태를 푼다
   *   <li>깨우기: 노드의 AI 담당 전원·진입을 일으킨 사람·이번 담당 변경으로 이미 알림 받은 사람을 실은 {@link WorkflowNodeWakeEvent}
   * </ul>
   *
   * AI 담당이 없는 노드면 아무것도 쓰지도 내지도 않는다(사람만의 흐름은 WP-1985 그대로).
   */
  @EventListener
  public void onNodeEntered(WorkflowNodeEntered e) {
    if (!NodeTypes.AGENT_TASK.equals(e.nodeType()) || e.assigneeIds().isEmpty()) {
      return;
    }
    List<AssigneeInfo> agents = agentsOf(e.assigneeIds());
    if (agents.isEmpty()) {
      return;
    }
    IssueRow issue = issueRepository.findById(e.issueId()).orElse(null);
    if (issue == null) {
      return;
    }
    wake(
        e.tenantId(),
        issue,
        e.runId(),
        e.nodeKey(),
        agents,
        false,
        e.alreadyNotifiedIds(),
        e.actorId(),
        // WP-2711: 넘겨받는 외부 AI 의 작업 행에 「앞 노드(결과) → 지금 노드」를 note 로 남긴다
        e.handoffNote());
  }

  /**
   * 한도 대기가 풀린 방문의 담당 AI 를 다시 깨운다(WP-2401) — 노드 진입({@link #onNodeEntered})과 같은 깨우기(외부 AI 작업 행
   * SUBMITTED, 깨우는 내부 AI 의 멈춤 풀기, {@link WorkflowNodeWakeEvent} 발행)를 그 AI 들에게만 한다. 방문을 새로 열지 않는다.
   *
   * <p>작업 행이 WORKING 인 AI 는 행 상태를 바꾸지 않는다(시작 전으로 되돌리지 않음). 다만 깨우기 이벤트에는 싣는다 — 한도 풀림 다시 깨우기는 「반응
   * 없음」으로 판정된 뒤에야 닿으므로 그 WORKING 행은 낡은 것이고(한도에 걸려 작업 도중 멈춘 흔한 경우), 깨우지 않으면 그 AI 가 나중에 멈춤으로 넘어간다. 깨울
   * AI 가 없으면 아무것도 내지 않는다. 부르는 쪽이 이슈 행을 먼저 잠근다.
   *
   * @param agentIds 깨울 AI id(AI 가 아닌 id 는 무시)
   */
  public void rewake(RunRow run, NodeRunRow visit, List<Long> agentIds) {
    if (agentIds == null || agentIds.isEmpty()) {
      return;
    }
    // WP-2427: 테넌트가 없는 스레드면 깨우기(이벤트·작업 행 쓰기)를 하지 않는다 — 깨우기 이벤트는 테넌트 ID 가 필수이고,
    // null 을 풀다 NPE 가 나면 부르는 쪽의 한도 풀림 처리까지 되돌아가므로. 부르는 쪽이 이미 쓴 한도 풀림 표시는 남아 이번 깨우기는 놓친다 —
    // 타이머는 테넌트별로 돌고 테넌트 없이는 RLS 로 방문이 보이지 않아 실제로는 닿지 않는 방어 경로다.
    Long tenantId = TenantContext.get();
    if (tenantId == null) {
      // 한도 풀림 표시가 이미 써진 뒤라 이 깨우기를 놓치므로 흔적을 남긴다(WP-2427 리뷰 후속).
      TenantEvents.warnSkipped("한도 풀림 다시 깨우기", "runId", run.id());
      return;
    }
    List<AssigneeInfo> agents = agentsOf(agentIds);
    if (agents.isEmpty()) {
      return;
    }
    IssueRow issue = issueRepository.findById(run.issueId()).orElse(null);
    if (issue == null) {
      return;
    }
    // WP-2711: 다시 깨우기는 새로 넘어온 게 아니라 note 를 주지 않는다 — 행의 지금 note 를 그대로 둔다
    wake(tenantId, issue, run.id(), visit.nodeKey(), agents, true, Set.of(), null, null);
  }

  /**
   * 깨우기 본체 — 노드 진입과 한도 풀림 다시 깨우기가 같이 쓴다.
   *
   * @param keepWorkingState 작업 행이 WORKING 인 AI 의 행 상태를 그대로 두는지(다시 깨우기만 true — 깨우기 이벤트에는 그대로 싣는다. 노드
   *     진입은 false 라 지금처럼 모두 되돌린다)
   * @param handoffNote 외부 AI 의 작업 행(새 SUBMITTED·되돌린 SUBMITTED)에 쓸 「넘어온 경로」 note(WP-2711) — null 이면
   *     note 를 쓰지 않는다
   */
  private void wake(
      long tenantId,
      IssueRow issue,
      long runId,
      String nodeKey,
      List<AssigneeInfo> candidates,
      boolean keepWorkingState,
      Set<Long> alreadyNotifiedIds,
      Long actorId,
      String handoffNote) {
    // 진행 중 작업 행은 외부 AI 만 상태 처리 대상이다 — 내부 AI 는 조회하지 않아 노드 진입 때의 쿼리 수를 이전과 같게 둔다.
    Map<Long, AgentWorkRow> actives = new HashMap<>();
    for (AssigneeInfo agent : candidates) {
      if (!agent.isExternalAgent()) continue;
      agentWorkRepository
          .findActive(issue.id(), agent.id())
          .ifPresent(row -> actives.put(agent.id(), row));
    }
    // 깨우는 내부 AI 하나 — 발사 쪽과 같은 규칙으로 골라 막힘 풀기와 깨우기가 어긋나지 않게 한다.
    Long woken = WorkflowWakeContextReader.wokenInternalAgentId(candidates).orElse(null);
    for (AssigneeInfo agent : candidates) {
      AgentWorkRow active = actives.get(agent.id());
      // 다시 깨우기에서는 WORKING 행을 되돌리지 않되 깨우기 대상에는 남긴다.
      if (keepWorkingState && active != null && AgentWorkState.WORKING.equals(active.state())) {
        continue;
      }
      if (!agent.isExternalAgent()) {
        if (agent.id().equals(woken)) {
          resetInternalInterrupt(issue.id(), agent.id());
        }
        continue;
      }
      // 읽은 진행 중 행을 그대로 넘겨 markState 가 다시 읽지 않게 한다.
      if (active != null && AgentWorkState.REVIEW.equals(active.state())) {
        // review 칸으로 REVIEW 에 남은 행(WP-2364) — 옛 review note 를 지우고 시작 전으로.
        agentWorkService.reenter(issue.id(), active, handoffNote);
      } else if (active != null) {
        agentWorkService.markState(issue.id(), active, AgentWorkState.SUBMITTED, handoffNote);
      } else {
        agentWorkService.submitForAssignees(
            issue.id(), issue.status(), List.of(agent), handoffNote);
      }
    }
    publisher.publishEvent(
        new WorkflowNodeWakeEvent(
            tenantId,
            issue.id(),
            runId,
            nodeKey,
            candidates.stream().map(AssigneeInfo::id).toList(),
            alreadyNotifiedIds,
            actorId));
  }

  /**
   * 내부 AI 가 노드에 다시 들어갈 때 남은 멈춤 상태를 풀어 준다(코드 리뷰 I3). 질문으로 떠나면 {@link #onNodeLeft} 가 내부 AI 의 행도
   * INPUT_REQUIRED 로 두는데, 답으로 돌아와도 그대로면 나중의 챗 답이 그 행을 되살려 같은 AI 를 한 번 더 깨운다(진입이 이미 깨웠다). 다시 시도로 돌아온
   * 차단(BLOCKED)·권한 필요도 같고, 「이동 없이 끝나 쉬는 중」도 다시 깨웠으니 쉬는 중이 아니다. 그래서 진행 중 행이 지울 note 를 든 상태({@link
   * AgentWorkState#holdsClearableNote})면 SUBMITTED 로 되돌리고 note 를 지운다. 다른 대기 중은 무엇을 기다리는지가 사라지면 안
   * 되므로 그대로 둔다. 행이 없거나 작업 중 등이면 그대로 둔다(내부 AI 는 SUBMITTED 를 새로 만들지 않는다 — 지금 규칙).
   *
   * <p>「넘어온 경로」 note(WP-2711)는 외부 AI 전용이라 여기서는 받지 않는다 — 외부 AI 는 노드 진입 뒤 스스로 집을 때까지 작업 예정 행에 머물러 사람이
   * 그 사이 어디서 넘어왔는지 봐야 하지만, 내부 AI 는 진입 이벤트로 곧장 깨어 첫 보고가 note 를 덮으므로 넘어온 경로가 보일 틈이 없다. 되돌린 행은 note 를
   * 지운다.
   */
  private void resetInternalInterrupt(long issueId, long agentId) {
    // 한 번만 읽어 가른다 — REVIEW 는 지울 note 를 든 상태가 아니라 두 갈래가 겹치지 않는다.
    AgentWorkRow row = agentWorkRepository.findActive(issueId, agentId).orElse(null);
    if (row == null) {
      return;
    }
    if (AgentWorkState.REVIEW.equals(row.state())) {
      // review 칸으로 남은 REVIEW 행(WP-2364)도 재진입이면 옛 라벨을 지우고 되돌린다.
      agentWorkService.reenter(issueId, row);
    } else if (AgentWorkState.holdsClearableNote(row.state(), row.note())) {
      agentWorkService.markState(issueId, row, AgentWorkState.SUBMITTED);
    }
  }

  /**
   * 노드 떠남 — 실행 서비스가 떠난 노드가 agent_task 일 때 저장 뒤·다음 노드 진입 전에 부른다(같은 AI 가 다음 노드도 맡으면 이 닫기 뒤에 진입이 새
   * SUBMITTED 를 연다). 그 node_run 담당 AI 의 진행 중 작업을 COMPLETED 로 닫는다 — 이동으로 떠난 것은 실패가 아니라 끝낸 것이라
   * CANCELED 가 아니다. 질문으로 떠나면(asked) 닫지 않고 INPUT_REQUIRED 로 둔다(사람 목록에 「답변 필요」가 보이게). 진행 중 행이 없으면
   * 아무것도 하지 않는다(내부 AI 가 아직 보고하지 않음 등).
   *
   * <p>결과의 review 칸(WP-2364)이 있고 질문이 아니면 그 AI 들의 진행 중 행을 COMPLETED 로 닫지 않고 REVIEW(note=review)로 남긴다
   * — 사람 목록의 검토 대기에 한 줄 라벨이 보이게. 질문(asked)은 review 가 있어도 INPUT_REQUIRED 가 우선이다. 이슈가 DONE 으로 닫히면 기존
   * 닫힘 경로가 REVIEW 행도 COMPLETED 로 닫는다. 알림은 내지 않는다.
   *
   * @param nodeAssigneeIds 떠난 방문의 담당 — 그중 AI 만 본다
   * @param asked 대상 노드의 returnTo 가 떠난 노드인 질문 이동인지
   * @param review 결과의 review 라벨(없으면 null)
   */
  public void onNodeLeft(long issueId, List<Long> nodeAssigneeIds, boolean asked, String review) {
    // 떠난 노드에서 미룬 실패는 다음 노드의 실행 끝이 따르지 않게 비운다(같은 AI 가 다음 노드를 맡아도).
    serverRunRepository.discardPendingFailures(issueId, nodeAssigneeIds);
    if (review != null && !asked) {
      // agentsOf 가 null·빈 목록을 빈 목록으로 돌려주므로 따로 거르지 않는다.
      for (AssigneeInfo agent : agentsOf(nodeAssigneeIds)) {
        agentWorkService.markReview(issueId, agent.id(), review);
      }
      return;
    }
    markAgents(
        issueId, nodeAssigneeIds, asked ? AgentWorkState.INPUT_REQUIRED : AgentWorkState.COMPLETED);
  }

  /**
   * 실행이 끝났다(end 도달 COMPLETED·취소 CANCELED, WP-2273) — 그 실행의 질문으로 INPUT_REQUIRED 에 남은 AI 작업 행을 닫는다.
   * 질문으로 떠난 AI 의 행은 {@link #onNodeLeft} 가 닫지 않고 「답변 필요」로 두는데, 실행이 답 없이 끝나면 그 행을 닫아 줄 길이 없어 목록에 영영
   * 남는다 (조치 CANCEL 은 지금 노드 담당만 닫아 질문한 AI 가 사람 노드 뒤에 있으면 빠진다). 실행의 모든 방문 담당 중 AI 의 진행 중 행이
   * INPUT_REQUIRED 일 때만 COMPLETED(끝에 도달)·CANCELED(취소)로 끝낸다 — WORKING 등 다른 상태의 행은 건드리지 않는다. 가정: 이슈당
   * AI 별 진행 중 행은 하나라 실행을 거친 AI 의 INPUT_REQUIRED 는 이 실행의 질문으로 본다(실행 밖에서 같은 AI 가 따로 낸 질문 행도 실행이 끝나며
   * 함께 닫힐 수 있다 — 실행이 끝난 이슈의 질문 대기를 남기지 않는 쪽을 택했다). 이슈 닫힘 경로는 곁에서 행을 먼저 닫으므로 진행 중 행이 없어 이중 처리되지 않는다.
   * 실행 종료 이벤트의 동기 리스너로 모든 종료 경로(이동·자동 연쇄·시작 즉시 끝·취소)가 한곳을 지난다.
   */
  @EventListener
  public void onRunEnded(WorkflowRunEnded e) {
    boolean canceled = RunState.CANCELED.equals(e.status());
    if (!canceled && !RunState.COMPLETED.equals(e.status())) {
      return;
    }
    onRunEnded(e.issueId(), e.runId(), canceled);
  }

  /**
   * {@link #onRunEnded(WorkflowRunEnded)} 의 본체 — 실행 id 의 방문 담당 AI 중 질문 대기(INPUT_REQUIRED) 행을 끝낸다.
   */
  public void onRunEnded(long issueId, long runId, boolean canceled) {
    Set<Long> visitors = new LinkedHashSet<>();
    for (NodeRunRow visit : runRepository.findNodeRuns(runId)) {
      visitors.addAll(visit.assigneeIds());
    }
    if (visitors.isEmpty()) {
      return;
    }
    String terminal = canceled ? AgentWorkState.CANCELED : AgentWorkState.COMPLETED;
    for (AssigneeInfo agent : agentsOf(visitors)) {
      agentWorkRepository
          .findActive(issueId, agent.id())
          .filter(row -> AgentWorkState.INPUT_REQUIRED.equals(row.state()))
          .ifPresent(row -> agentWorkService.markState(issueId, row, terminal));
    }
  }

  /**
   * 조치(WP-2251)·반응 없음 조치(WP-2242)처럼 사람이 멈춘 노드를 다른 곳·다른 담당으로 넘길 때, 앞 담당 중 AI 의 끝나지 않은 진행 행을 CANCELED
   * 로 닫는다(막힘·작업 중 행이 그대로 남아 새 담당과 겹치지 않게). 떠난 노드에서 미룬 서버 실행 실패도 비워 다음 노드의 실행 끝이 따르지 않게 한다. 이미 끝난
   * 행(FAILED 등)은 {@code markState} 규칙대로 건드리지 않는다. 깨우기는 하지 않는다 — 새 노드 진입({@link #onNodeEntered})이
   * 한다. 이동의 {@link #onNodeLeft}(COMPLETED)와 달리 정상 끝이 아니라 취소다. 공용 함수(WP-2242 도 쓴다).
   *
   * @param previousAssigneeIds 앞 방문의 담당 — 그중 AI 만 본다
   */
  public void handOffNodeAgents(long issueId, List<Long> previousAssigneeIds) {
    if (previousAssigneeIds == null || previousAssigneeIds.isEmpty()) {
      return;
    }
    serverRunRepository.discardPendingFailures(issueId, previousAssigneeIds);
    markAgents(issueId, previousAssigneeIds, AgentWorkState.CANCELED);
  }

  /**
   * 조치 RETRY(WP-2251) — 같은 노드에 다시 들어가기 전에 앞 방문의 외부 AI 행만 {@link #handOffNodeAgents} 처럼 CANCELED 로
   * 닫아 진입이 새 SUBMITTED 행을 열게 한다. 내부 AI 는 행을 새로 만들지 않고 진입({@link #onNodeEntered})이 남은 멈춤 상태를 제자리에서
   * 풀므로 건드리지 않는다.
   */
  void handOffExternalNodeAgents(long issueId, List<Long> previousAssigneeIds) {
    // 빈 담당은 agentsOf·handOffNodeAgents 가 각각 아무것도 하지 않는다.
    List<Long> external =
        agentsOf(previousAssigneeIds).stream()
            .filter(AssigneeInfo::isExternalAgent)
            .map(AssigneeInfo::id)
            .toList();
    handOffNodeAgents(issueId, external);
  }

  /** 워크플로우 이동이 이슈 담당에서 뺀 사람 중 AI 의 반복만 거둔다 — 그 AI 의 작업은 {@link #onNodeLeft} 가 닫는다(설계 §5-1). */
  void retireRemovedAgents(long issueId, Collection<Long> removedIds) {
    if (removedIds == null || removedIds.isEmpty()) {
      return;
    }
    List<Long> agentIds = agentsOf(removedIds).stream().map(AssigneeInfo::id).toList();
    agentWorkService.retireRecurrence(issueId, agentIds);
  }

  /**
   * 이슈 담당에서 AI 가 빠졌을 때(WP-2407) 활성 실행의 지금 방문(node_run) 담당에서도 그 AI 를 뺀다. 화면의 이슈 담당과 실제로 일하는(이동 권한을
   * 가진) AI 가 어긋나지 않게 하려는 것이다 — 이슈 담당에서 AI 를 뺐는데 방문 담당에 남으면 빠진 AI 가 계속 이동·보고를 할 수 있고 단계 화면에도 남는다.
   *
   * <p>사람은 건드리지 않는다 — 사람 노드 담당은 이슈 담당과 따로 움직이는 값이라(WP-2242 담당 바꾸기 규칙) 이슈 담당에서 빠져도 그대로 둔다({@link
   * #agentsOf} 가 사람을 이미 거른다). 활성 실행이나 열린 방문이 없거나, 빠진 AI 가 방문 담당이 아니면 아무것도 쓰지 않는다. 방문 담당이 바뀌면 다른 담당은
   * 순서를 지킨 채 남기고, 실행 revision 만 올려(상태·노드·context 불변) 낡은 expectedRevision 의 이동이 바뀐 담당 위에 겹치지 않게 막고,
   * 이벤트 {@code NODE_ASSIGNEES_CHANGED}(reason {@code ISSUE_ASSIGNEE_REMOVED})를 쌓고 실행 화면을 갱신한다.
   * agent_work 는 건드리지 않는다.
   *
   * <p>잠금: 부르는 쪽이 이슈 행을 먼저 잠근 트랜잭션 안에서 부른다 — 그래서 revision 올리기가 실패하는 일은 없어야 하고, 실패하면 반쯤 반영하지 않게
   * {@link IllegalStateException} 으로 전체를 되돌린다.
   *
   * @param removedIds 이번 변경으로 이슈 담당에서 빠진 사람 — 그중 AI 만 본다
   * @param actorId 담당을 바꾼 사람(시스템이면 null)
   * @return 방문 담당에서 실제로 뺀 AI 의 이름들(뺀 것이 없으면 빈 목록) — 멈춤 판정은 하지 않는다({@link #suspendIfUnassigned})
   */
  public List<String> onIssueAssigneesRemoved(
      long issueId, Collection<Long> removedIds, Long actorId) {
    if (removedIds == null || removedIds.isEmpty()) {
      return List.of();
    }
    RunRow run = runRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null) {
      return List.of();
    }
    NodeRunRow visit = currentVisit(run);
    if (visit == null || visit.leftAt() != null) {
      return List.of();
    }
    List<Long> previous = visit.assigneeIds();
    // 사용자 조회 전에 빠진 사람이 방문 담당인지부터 본다 — 아니면(흔한 경우) 조회 없이 끝낸다.
    Set<Long> hit = new HashSet<>(previous);
    hit.retainAll(removedIds);
    if (hit.isEmpty()) {
      return List.of();
    }
    // 빠진 AI 의 id → 이름 — 아래 이름 목록을 방문 담당 순서대로 뽑는 데 쓴다.
    Map<Long, String> removedNamesById = new HashMap<>();
    for (AssigneeInfo agent : agentsOf(hit)) {
      removedNamesById.put(agent.id(), agent.name());
    }
    Set<Long> removedAgents = removedNamesById.keySet();
    // 빠진 AI 중 방문 담당인 것만 뺀다 — 순서는 그대로 둔다.
    List<Long> next = previous.stream().filter(id -> !removedAgents.contains(id)).toList();
    if (next.size() == previous.size()) {
      return List.of();
    }
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    // revision 만 올린다(상태·노드·context 는 그대로) — 이슈 행을 잠근 뒤라 실패하지 않아야 한다.
    if (!runRepository.compareAndAdvance(
        run.id(), run.revision(), run.status(), run.currentNode(), run.contextJson(), null)) {
      throw new IllegalStateException("이슈 행을 잠근 뒤인데 실행 revision 이 바뀌었다: run=" + run.id());
    }
    if (!runRepository.replaceNodeRunAssignees(visit.id(), next)) {
      throw new IllegalStateException("이슈 행을 잠근 뒤인데 방문 담당을 바꾸지 못했다: nodeRun=" + visit.id());
    }
    runRepository.insertEvent(
        run.id(),
        WorkflowRunWriter.NODE_ASSIGNEES_CHANGED,
        objectMapper.writeValueAsString(
            WorkflowRunWriter.map(
                "node", run.currentNode(),
                "nodeRunId", visit.id(),
                "previous", List.copyOf(previous),
                "assignees", List.copyOf(next),
                "actor", actorId,
                "reason", WorkflowRunWriter.REASON_ISSUE_ASSIGNEE_REMOVED)),
        actorId,
        now);
    runChangeNotifier.changed(run.id());
    // 빠진 AI 이름 — 호출자가 나중에 「담당 없음」 멈춤(suspendIfUnassigned) 문구에 쓴다(방문 담당 순서대로).
    return previous.stream().filter(removedAgents::contains).map(removedNamesById::get).toList();
  }

  /**
   * 채우기 단계가 없는 호출자(탈퇴 정리 등)용(WP-3243) — 담당 빼기({@link #onIssueAssigneesRemoved})와 0명 판정({@link
   * #suspendIfUnassigned})을 이어서 한다. 빼고 채우는 교체가 있는 호출자는 둘 사이에 채우기가 끼어야 하므로 이 메서드를 쓰지 않고 나눠 부른다.
   */
  public void removeAgentsAndSuspendIfUnassigned(
      long issueId, Collection<Long> removedIds, Long actorId) {
    suspendIfUnassigned(issueId, onIssueAssigneesRemoved(issueId, removedIds, actorId), actorId);
  }

  /**
   * 담당 빼기·채우기가 모두 끝난 뒤(WP-3243) AI 작업 단계 방문 담당이 0명으로 남았으면 실행을 「담당 없음」으로 멈추고 알린다. 담당을 빼는 {@link
   * #onIssueAssigneesRemoved} 가 바로 멈추지 않는 까닭: 한 번의 저장이 AI-A 를 빼고 AI-B 를 넣는 교체면 빈 노드
   * 채우기(fillEmptyNode)가 B 를 채워 주므로, 0명 판정은 그 뒤에 해야 교체가 멈춤으로 번지지 않는다. 실행 RUNNING·노드 agent_task·방문
   * ACTIVE·방문 담당 빔일 때만 멈춘다 — 이미 멈춘 실행(차단·실패·반응 없음)·사람 작업 단계·ACTIVE 가 아닌 방문은 건드리지 않아 두 번째 멈춤 이벤트·알림이
   * 겹치지 않는다. 부르는 쪽이 이슈 행을 잠근 트랜잭션 안에서 부른다.
   *
   * @param removedNames {@link #onIssueAssigneesRemoved} 가 돌려준 빠진 AI 이름들(비면 아무것도 하지 않는다)
   * @param actorId 담당을 바꾼 사람(시스템이면 null)
   */
  public void suspendIfUnassigned(long issueId, List<String> removedNames, Long actorId) {
    if (removedNames == null || removedNames.isEmpty()) {
      return;
    }
    RunRow run = runRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null || !RunState.RUNNING.equals(run.status()) || !isAgentTaskNode(run)) {
      return;
    }
    // 닫힌 이슈에는 활성 실행이 남아 있을 수 있다 — 멈추거나 알리지 않는다(fillEmptyNode 와 같은 기준).
    IssueRow issue = issueRepository.findById(issueId).orElse(null);
    if (issue == null || IssueStatuses.isClosed(issue.status())) {
      return;
    }
    NodeRunRow visit = currentVisit(run);
    if (visit == null
        || visit.leftAt() != null
        || !RunState.NODE_ACTIVE.equals(visit.status())
        || !visit.assigneeIds().isEmpty()) {
      return;
    }
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    if (!suspendUnassigned(run, visit, removedNames, actorId, now)) {
      // 사용자의 담당 저장을 되돌리지 않는다 — 반응 없음 감시가 빼기 이력을 보고 다음 회차에 다시 멈춘다.
      log.warn("[workflow] 담당 없음 멈춤을 쓰지 못함(revision 경합) — 감시가 다시 시도한다: run={}", run.id());
    }
  }

  /** 지금 노드가 AI 작업(agent_task) 단계인지 — 사람 작업 단계는 담당 없음 멈춤 대상이 아니다(WP-3243). */
  private boolean isAgentTaskNode(RunRow run) {
    return isAgentTask(
        run.currentNode() == null ? null : modelOf(run.versionId()).nodes().get(run.currentNode()));
  }

  /** 노드가 AI 작업(agent_task) 단계인지(null 이면 false) — 담당 없음 멈춤을 가리는 곳이 모두 이 판정을 쓴다(WP-3243). */
  static boolean isAgentTask(Node node) {
    return node != null && NodeTypes.AGENT_TASK.equals(node.type());
  }

  /**
   * AI 작업 단계 방문 담당이 0명이 되어 실행을 「담당 없음」(NODE_UNRESPONSIVE, rule UNASSIGNED)으로 멈추고 알림 이벤트를
   * 낸다(WP-3243). 담당 빼기({@link #onIssueAssigneesRemoved})와 반응 없음 감시가 같은 모양을 남기게 한곳에 둔다. 부르는 쪽이 이슈 행을
   * 잠그고 실행 RUNNING·방문 ACTIVE·노드 agent_task 를 확인한 뒤 부른다.
   *
   * @param removedNames 이번에 빠진 AI 이름들(감시 경로는 빈 목록 — 감시 문구를 쓴다)
   * @param actorId 담당을 뺀 사람(시스템·감시면 null)
   * @return 멈췄으면 true, revision 비교 실패로 아무것도 쓰지 않았으면 false
   */
  public boolean suspendUnassigned(
      RunRow run, NodeRunRow visit, List<String> removedNames, Long actorId, Instant now) {
    // null 은 한 번만 빈 목록으로 맞춘다 — 문구·payload 가 같은 값을 본다.
    List<String> removed = removedNames == null ? List.of() : List.copyOf(removedNames);
    // 행위자 이름은 빠진 AI 가 있을 때만 문구에 쓰므로 그때만 조회한다.
    String actorName = "시스템";
    if (!removed.isEmpty() && actorId != null) {
      actorName = userRepository.findById(actorId).map(u -> u.name()).orElse("시스템");
    }
    String message = UnresponsiveRules.unassignedMessage(removed, actorName, now);
    Map<String, Object> payload =
        WorkflowRunWriter.map(
            "node",
            visit.nodeKey(),
            "nodeRunId",
            visit.id(),
            "rule",
            UnresponsiveRules.UNASSIGNED,
            "message",
            message,
            "removed",
            removed,
            "actor",
            actorId);
    if (!suspendVisit(
        run, visit, WorkflowRunWriter.NODE_UNRESPONSIVE, payload, message, actorId, now)) {
      return false;
    }
    // 테넌트 문맥이 없는 스레드면 알림 이벤트만 건너뛴다 — 이미 쓴 멈춤이 되돌아가지 않게(WP-2427).
    TenantEvents.publishIfTenant(
        publisher,
        WorkflowNodeUnresponsive.class,
        "runId",
        run.id(),
        tenantId ->
            new WorkflowNodeUnresponsive(
                tenantId,
                run.id(),
                run.issueId(),
                visit.nodeKey(),
                message,
                WorkflowNodeUnresponsive.CAUSE_UNASSIGNED));
    return true;
  }

  /**
   * AI 의 작업 보고를 실행 상태에 맞물린다(설계 §5-2). 보고 서비스가 이슈·담당 확인 뒤, 무엇이든 저장하기 전에 부른다 — 거절이면 보고 전체가 아무것도 남기지
   * 않고, 반영은 agent_work 저장과 같은 트랜잭션이다.
   *
   * <p>활성 실행이 있고, 지금 노드가 agent_task 이며, 보고자가 지금 노드 담당(이동 권한과 같은 기준 — {@link MoveActor#isAssignee})일
   * 때만 본다. 그 밖(워크플로우 없음·사람 노드·손으로 넣은 담당)은 아무것도 하지 않는다 — 보고는 지금처럼 agent_work 만 바꾼다.
   *
   * <ul>
   *   <li>INPUT_REQUIRED·REVIEW·COMPLETED·CANCELED·REJECTED → 409 {@code WORKFLOW_USE_MOVE}.
   *       워크플로우에서 질문·검토·노드 끝내기는 노드 이동으로만 한다(원장 R9 — 작업만 끝내면 실행이 RUNNING 인 채 멈춘다). 실행이 멈췄으면 반응 없음
   *       멈춤의 담당 AI 에게만 같은 안내(이동이 멈춤을 풀어 준다), 그 밖의 멈춤에는 409 {@code WORKFLOW_NODE_SUSPENDED}
   *   <li>BLOCKED·AUTH_REQUIRED → 지금 node_run BLOCKED(waiting_reason = 보고 상태, error = note) + 실행
   *       SUSPENDED + 이벤트 NODE_BLOCKED
   *   <li>FAILED → node_run FAILED(error = note) + 실행 SUSPENDED + 이벤트 NODE_FAILED
   *   <li>그 밖(WORKING·WAITING 등) → 그대로. 차단 뒤 WORKING 보고도 노드를 풀지 않는다(조치로만 푼다)
   * </ul>
   *
   * 이미 멈춘 실행(노드가 ACTIVE 가 아니거나 실행 SUSPENDED)에 다시 차단·실패를 보고하면 실행은 그대로 둔다 — revision·이벤트가 겹치지 않고 처음
   * 사유가 남는다.
   *
   * <p>잠금: 실행이 있으면 이슈 행을 먼저 잠근다 — 이동·조치와 같은 순서(이슈 → 구성원 → 실행)로 줄 세워, 보고가 본 노드를 그사이 이동이 옮기지 못하게 한다.
   *
   * @param note 보고에 저장될 note(없으면 null) — 막힘·실패 사유로 node_run.error 에 남긴다
   * @return 보고자가 지금 agent_task 노드의 담당이라 실행 규칙을 적용했으면 true(부르는 쪽이 보고 상태 바꾸기를 건너뛰는 데 쓴다)
   */
  public boolean onAgentReport(long issueId, long agentId, String state, String note) {
    NodeAssignment at = currentNodeAssignment(issueId, agentId);
    if (at == null) {
      return false;
    }
    RunRow run = at.run();
    NodeRunRow visit = at.visit();
    RunState runState = at.runState();
    // 진행만 알리는 보고(state 없음)는 상태를 바꾸지 않으므로 이동 규칙과 상관없다 — Set.of 는 null 을 물으면 NPE 라 먼저 거른다(코드 리뷰 I1).
    if (state != null && USE_MOVE_STATES.contains(state)) {
      // 멈춘 노드는 대개 이동을 받지 않으므로(WORKFLOW_NODE_SUSPENDED) 「이동을 쓰라」는 따를 수 없는 안내다.
      // 이동 거절과 같은 code 로 조치를 먼저 하라고 알리고(코드 리뷰 nit), 실행·작업은 그대로 둔 채 사람의 조치(/recover)를 기다린다.
      // 예외: 반응 없음(NODE_UNRESPONSIVE)으로 멈춘 방문의 담당 AI 는 이동으로 스스로 풀 수 있으므로(WP-2347) 풀지 않은 채 이동을 쓰라고
      // 안내한다 — NODE_SUSPENDED 를 받으면 AI 가 사람의 다시 시도를 하염없이 기다린다(이슈 배경, PR #2116 리뷰).
      if (runState.isSuspended() && !resumableByAgent(run, visit, runState, agentId)) {
        throw WorkflowException.fromViolation(MoveViolation.nodeSuspended());
      }
      throw WorkflowException.useMove();
    }
    boolean blocked =
        AgentWorkState.BLOCKED.equals(state) || AgentWorkState.AUTH_REQUIRED.equals(state);
    boolean failed = AgentWorkState.FAILED.equals(state);
    if (!blocked && !failed) {
      return true;
    }
    if (runState.isSuspended()) {
      return true;
    }
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Map<String, Object> payload =
        WorkflowRunWriter.map(
            "node", run.currentNode(), "nodeRunId", visit.id(), "state", state, "note", note);
    boolean suspended =
        blocked
            ? suspend(
                run,
                visit,
                RunState.NODE_BLOCKED,
                state,
                WorkflowRunWriter.NODE_BLOCKED,
                payload,
                note,
                agentId,
                now)
            : suspendVisit(run, visit, WorkflowRunWriter.NODE_FAILED, payload, note, agentId, now);
    if (!suspended) {
      // 이슈 행을 잠근 뒤라 일어나지 않아야 한다 — 일어나면 반쯤 반영하지 않게 보고 전체를 되돌린다.
      RunRow latest = runRepository.findRun(run.id()).orElse(run);
      throw WorkflowException.fromViolation(
          MoveViolation.stale(latest.currentNode(), latest.revision()));
    }
    return true;
  }

  /**
   * 실행이 「담당 없음」(NODE_UNRESPONSIVE, rule UNASSIGNED)으로 멈춰 있는지 본다(WP-3243) — 담당 바꾸기·담당 다시 넣기가 이 멈춤만
   * 곧바로 풀게 가르는 판정이다. 쓰기는 하지 않는다. 조건: 실행 SUSPENDED · 방문 FAILED · 그 방문의 가장 최근 멈춤 이벤트가 rule UNASSIGNED
   * 인 NODE_UNRESPONSIVE. 다른 까닭(소식 없음·오프라인·차단·실패)으로 멈춘 실행은 거짓이라 지금처럼 사람 조치가 푼다.
   */
  public boolean unassignedSuspended(RunRow run, NodeRunRow visit) {
    if (run == null
        || visit == null
        || !RunState.SUSPENDED.equals(run.status())
        || !RunState.NODE_FAILED.equals(visit.status())) {
      return false;
    }
    return runRepository
        .findLatestVisitEvent(run.id(), WorkflowRunWriter.SUSPEND_EVENTS, visit.id())
        .filter(e -> WorkflowRunWriter.NODE_UNRESPONSIVE.equals(e.type()))
        .filter(
            e ->
                UnresponsiveRules.UNASSIGNED.equals(
                    WorkflowRunWriter.payloadRule(objectMapper, e.payloadJson())))
        .isPresent();
  }

  /**
   * 「담당 없음」 멈춤을 푼다(WP-3243) — 담당 바꾸기·담당 다시 넣기가 새 담당을 채우기 전에 먼저 부른다. 같은 방문을 다시 연다: 방문 FAILED→ACTIVE,
   * 실행 SUSPENDED→RUNNING(노드·context 그대로, revision+1), 이벤트 NODE_RESUMED(푼 조작을 via 로), 멈출 때 보낸 알림 정리.
   * 부르는 쪽이 이슈 행을 잠그고 {@link #unassignedSuspended} 를 확인한 뒤 부른다. 푸는 쪽은 담당 AI 가 아니라 사람(또는 담당을 넣은 쪽)이라
   * 행위자를 그대로 남긴다.
   *
   * @return 푼 뒤 다시 읽은 실행(revision+1)과 그 노드의 지금 방문(ACTIVE) — 부르는 쪽이 이어서 쓸 때 낡은 값을 쓰지 않게 한다
   * @throws WorkflowException 그사이 실행·방문이 바뀌었으면 409 STALE(호출 전체를 되돌린다)
   */
  Resumed resumeUnassigned(RunRow run, NodeRunRow visit, ResumeVia via, long actorId, Instant now) {
    if (!runRepository.compareAndAdvance(
        run.id(), run.revision(), RunState.RUNNING, run.currentNode(), run.contextJson(), null)) {
      throw WorkflowException.fromViolation(MoveViolation.stale(run.currentNode(), run.revision()));
    }
    if (!runRepository.reopenNodeRun(visit.id())) {
      throw WorkflowException.fromViolation(
          MoveViolation.stale(run.currentNode(), run.revision() + 1));
    }
    runRepository.insertEvent(
        run.id(),
        WorkflowRunWriter.NODE_RESUMED,
        objectMapper.writeValueAsString(
            WorkflowRunWriter.map(
                "node",
                run.currentNode(),
                "nodeRunId",
                visit.id(),
                "reason",
                via.reason(),
                "via",
                via.name())),
        actorId,
        now);
    runChangeNotifier.changed(run.id());
    publishNodeResumed(run.id(), run.issueId(), run.currentNode());
    RunRow refreshed = runRepository.findRun(run.id()).orElseThrow();
    return new Resumed(
        refreshed, NodeRunRow.latestVisit(runRepository.findNodeRuns(run.id()), run.currentNode()));
  }

  /** {@link #resumeUnassigned} 가 돌려주는 푼 뒤의 실행·지금 방문. */
  public record Resumed(RunRow run, NodeRunRow visit) {}

  /**
   * 멈춤을 푼 요청 종류 — 이벤트 via(이름)와 reason(문구)이 여기서 나온다(WP-2347). REPORT·MOVE 는 담당 AI 가 살아나 자동으로 푼 것,
   * REASSIGN·ISSUE_ASSIGN 은 「담당 없음」 멈춤을 사람이 담당을 채워 푼 것이다(WP-3243).
   */
  enum ResumeVia {
    REPORT("담당 AI 보고로 자동 재개"),
    MOVE("담당 AI 이동으로 자동 재개"),
    REASSIGN("단계 담당을 바꿈"),
    ISSUE_ASSIGN("이슈 담당에 AI 를 넣음");

    private final String reason;

    ResumeVia(String reason) {
      this.reason = reason;
    }

    /** 이벤트 reason 에 남길 문구. */
    String reason() {
      return reason;
    }
  }

  /**
   * {@code report_agent_work} 보고 경로(AgentWorkReportService)가 {@link #onAgentReport} 직전에 부르는 자동 재개
   * 다리(WP-2347) — 반응 없음(NODE_UNRESPONSIVE)으로 멈춘 방문의 담당 AI 가 보고했다면 살아 있다는 직접 증거라 멈춤이 근거를 잃으므로 먼저 푼다.
   * 이어 부르는 {@link #onAgentReport} 는 풀린 모습(실행 RUNNING·방문 ACTIVE)으로 규칙을 그대로 적용한다(풀린 뒤 거절은 일어나지 않아야 할
   * STALE 뿐이고, 그때는 같은 트랜잭션이 풀림까지 되돌린다). 담당 판정용 호출(서버 실행 끝)이나 서버 실행 실패의 BLOCKED 보고는 AI 가 살아 있다는 증거가
   * 아니라 이 다리를 거치지 않는다.
   *
   * <p>잠금: {@link #currentNodeAssignment} 가 이슈 행을 먼저 잠근다 — {@link #onAgentReport} 와 같은 순서.
   *
   * <p>상태 없는(note·progress 만) 보고로 풀어도 곧바로 다시 멈추지 않는다 — 보고 경로가 같은 트랜잭션에서 시작 전(SUBMITTED) 행을 작업
   * 중(WORKING)으로 바꾸고(AgentWorkService.startOrUpdateTracked) 행 갱신 시각을 지금으로 적어, 감시는 「시작 안 함」이 아니라 「소식
   * 없음」 기준(마지막 소식 = 이 보고 시각)으로 다시 센다. 보고할 수 있는 상태에 SUBMITTED 는 없다.
   *
   * <p>이동 전용 상태({@link #USE_MOVE_STATES})는 풀지 않는다 — 이어 부르는 {@link #onAgentReport} 가 반응 없음 멈춤의 담당 AI
   * 에게는 WORKFLOW_USE_MOVE(이동이 풀어 준다), 그 밖의 멈춤에는 WORKFLOW_NODE_SUSPENDED 로 거절하므로, 풀었다 되돌리는 쓰기에 기대지
   * 않는다. 실패(FAILED)는 풀린 뒤 실패 사유로 다시 멈춘다.
   *
   * @param state 보고 상태(진행만 알리면 null)
   * @return 풀었으면 true
   */
  public boolean resumeOnAgentReport(long issueId, long agentId, String state) {
    if (state != null && USE_MOVE_STATES.contains(state)) {
      return false;
    }
    NodeAssignment at = currentNodeAssignment(issueId, agentId);
    if (at == null) {
      return false;
    }
    return resumeIfUnresponsive(
        at.run(),
        at.visit(),
        at.runState(),
        agentId,
        ResumeVia.REPORT,
        Instant.now().truncatedTo(ChronoUnit.MICROS));
  }

  /**
   * 반응 없음(NODE_UNRESPONSIVE)으로 멈춘 실행을 그 방문의 담당 AI 가 보고·이동했을 때 스스로 푼다(WP-2347). 같은 방문을 다시 연다 — 방문
   * FAILED→ACTIVE(error· waiting_reason 비움), 실행 SUSPENDED→RUNNING(노드·context 그대로, revision+1), 이벤트
   * NODE_RESUMED. 새 방문 진입이 아니라 일하던 AI 의 진행 행을 되돌리거나 다시 깨우지 않고 방문 수도 늘지 않는다. 부르는 쪽이 이슈 행을 먼저 잠근다.
   *
   * <p>풀 조건은 {@link #resumableByAgent} 다. 안 맞거나 revision 비교 갱신이 실패하면 아무것도 쓰지 않고 false.
   *
   * @param via 풀게 한 요청 종류 — 이벤트에 이름(via)과 문구(reason)를 남긴다
   * @return 풀었으면 true
   */
  private boolean resumeIfUnresponsive(
      RunRow run, NodeRunRow visit, RunState state, long agentId, ResumeVia via, Instant now) {
    if (!resumableByAgent(run, visit, state, agentId)) {
      return false;
    }
    if (!runRepository.compareAndAdvance(
        run.id(), run.revision(), RunState.RUNNING, run.currentNode(), run.contextJson(), null)) {
      return false;
    }
    if (!runRepository.reopenNodeRun(visit.id())) {
      // 방문을 읽은 뒤 바뀌었다 — 이슈 행을 잠근 뒤라 일어나지 않아야 한다. 반쯤 반영하지 않게 호출 전체를 되돌린다.
      throw WorkflowException.fromViolation(
          MoveViolation.stale(run.currentNode(), run.revision() + 1));
    }
    runRepository.insertEvent(
        run.id(),
        WorkflowRunWriter.NODE_RESUMED,
        objectMapper.writeValueAsString(
            WorkflowRunWriter.map(
                "node",
                run.currentNode(),
                "nodeRunId",
                visit.id(),
                "reason",
                via.reason(),
                "via",
                via.name())),
        agentId,
        now);
    runChangeNotifier.changed(run.id()); // WP-2289: 실행 화면 실시간 갱신
    publishNodeResumed(run.id(), run.issueId(), run.currentNode());
    return true;
  }

  /**
   * 멈춘 실행이 다시 움직였음을 알림 모듈에 알린다(재개 트랜잭션 안에서 정리할 알림을 잡고 커밋 뒤 정리) — 멈출 때 보낸 반응
   * 없음(WORKFLOW_UNRESPONSIVE) 알림을 읽음으로 정리하게 한다. 담당 AI 자동 재개(WP-2351)와 사람 조치(RETRY·ON_ERROR·MOVE_TO
   * — WP-2405)가 같이 쓴다. 정리는 그 종류만 하고 멱등이라 멈춤 까닭과 상관없이 내도 안전하다. 테넌트가 없는 스레드면 알림 정리만 건너뛴다(WP-2427 헬퍼)
   * — null 을 풀다 예외가 나면 이미 쓴 재개까지 되돌아가므로.
   */
  void publishNodeResumed(long runId, long issueId, String nodeKey) {
    TenantEvents.publishIfTenant(
        publisher,
        WorkflowNodeResumed.class,
        "runId",
        runId,
        tenantId -> new WorkflowNodeResumed(tenantId, runId, issueId, nodeKey));
  }

  /**
   * 이 실행이 반응 없음(NODE_UNRESPONSIVE)으로 멈췄고 요청자가 그 방문의 담당 AI 라, 그 AI 의 보고·이동으로 스스로 풀 수 있는지
   * 본다(WP-2347). 쓰기는 하지 않는다 — 자동 재개({@link #resumeIfUnresponsive})와, 풀지 않고 이동을 쓰라고 안내할지 가르는 보고
   * 판정({@link #onAgentReport})이 같은 조건을 쓰게 한 곳에 둔다.
   *
   * <p>조건: 실행 SUSPENDED · 지금 노드 agent_task · 지금 방문 FAILED · 그 방문의 가장 최근 멈춤 이벤트가
   * NODE_UNRESPONSIVE(차단·실패 보고·방문 한도로 멈춘 실행은 조치로만 푼다) · 요청자가 노드 담당 AI.
   */
  private boolean resumableByAgent(RunRow run, NodeRunRow visit, RunState state, long agentId) {
    if (!RunState.SUSPENDED.equals(run.status())
        || visit == null
        || !RunState.NODE_FAILED.equals(visit.status())
        || run.currentNode() == null) {
      return false;
    }
    Node node = state.model().nodes().get(run.currentNode());
    if (node == null || !NodeTypes.AGENT_TASK.equals(node.type())) {
      return false;
    }
    // 담당 AI 만 — 사람 담당의 이동·보고는 AI 가 살아 있다는 증거가 아니다. 메모리 판정을 먼저 하고 DB 조회(멈춤 이벤트·AI 여부)는 맨 끝에 한다.
    if (!new MoveActor(agentId, false).isAssignee(state)) {
      return false;
    }
    boolean unresponsive =
        runRepository
            .findLatestVisitEvent(run.id(), WorkflowRunWriter.SUSPEND_EVENTS, visit.id())
            .filter(e -> WorkflowRunWriter.NODE_UNRESPONSIVE.equals(e.type()))
            .isPresent();
    return unresponsive && !agentsOf(List.of(agentId)).isEmpty();
  }

  /** 반응 없음 판정이 건너뛰는 뒤따르는 담당 제거 이벤트의 상한(WP-2407) — 노드 담당이 이만큼보다 많이 연달아 빠지는 일은 없다. */
  private static final int MAX_TRAILING_REMOVALS = 8;

  /**
   * 최신순 이벤트 목록 맨 앞에서부터 이어지는, 이 방문의 「이슈 담당 제거로 노드 담당에서 자동으로 빠짐」 이벤트 수(WP-2407). 그 쓰기는 상태·노드를 건드리지 않고
   * revision 만 올려서, 반응 없음 자동 재개 판정이 revision 창과 마지막 이벤트를 볼 때 건너뛰어야 한다.
   */
  private int trailingRemovals(List<RunEventRow> latestFirst, long visitId) {
    int n = 0;
    while (n < latestFirst.size()
        && WorkflowRunWriter.isIssueAssigneeRemoval(objectMapper, latestFirst.get(n), visitId)) {
      n++;
    }
    return n;
  }

  /**
   * 이동 요청이 반응 없음 자동 재개와 얽히는지 보고 이어 갈 revision 을 돌려준다(WP-2347) — 요청을 그대로 두면 되는 경우 null(이동 판정이 지금처럼
   * 판단한다). 부르는 쪽(WorkflowRunService.move)이 이슈 행을 잠근 뒤, 실행이 SUSPENDED 이거나 RUNNING 이면서 요청 revision 이
   * 낡았을 때만 부른다.
   *
   * <ul>
   *   <li>실행 SUSPENDED: 요청 revision 이 멈춘 뒤 값(R)이거나, 마지막 실행 이벤트가 그 방문의 NODE_UNRESPONSIVE 일 때 멈추기 전
   *       값(R-1)이면 멈춤을 풀고 푼 뒤 revision(R+1)을 돌려준다 — 일하던 AI 는 멈추기 전 revision 을 들고 있어서다. 못 풀면 null.
   *   <li>실행 RUNNING: 보고가 먼저 실행을 풀어(R→R+1) 일하던 AI 가 들고 있던 값(R-1·R)이 낡아 보이는 경우를 좁게 받아 지금 revision 을
   *       돌려준다 — 요청 revision 이 지금-2 또는 지금-1 · 마지막 두 이벤트가 차례로 NODE_UNRESPONSIVE, NODE_RESUMED 이고 둘 다
   *       지금 방문에 묶이고 그 NODE_RESUMED 를 일으킨 AI 가 요청자일 때만. 아니면 null.
   * </ul>
   *
   * 어느 쪽이든 요청자는 지금 노드 담당 AI 여야 한다. 부르는 쪽은 돌려받은 값을 요청의 expectedRevision 으로 바꿔 판정한다.
   */
  public Integer prepareMove(
      long issueId, RunRow run, String fromNode, int expectedRevision, long agentId) {
    if (!Objects.equals(fromNode, run.currentNode())) {
      return null;
    }
    boolean suspended = RunState.SUSPENDED.equals(run.status());
    if (!suspended && !RunState.RUNNING.equals(run.status())) {
      return null;
    }
    NodeAssignment at = currentNodeAssignment(issueId, agentId);
    if (at == null) {
      return null;
    }
    long visitId = at.visit().id();
    if (suspended) {
      boolean current = expectedRevision == run.revision();
      boolean afterRemovals = false;
      boolean preSuspend = false;
      if (!current && expectedRevision >= run.revision() - 1 - MAX_TRAILING_REMOVALS) {
        // WP-2407: 멈춘 뒤 이슈 담당에서 공동 담당이 빠져 revision 이 올랐으면(뒤따르는 제거 이벤트 skipped 개) 일하던 AI 가 든 값은 그만큼
        // 낡아 있다 — 제거 이벤트를 건너뛰고 원래 규칙(멈춘 뒤 값 R, 멈추기 전 값 R-1)으로 본다.
        List<RunEventRow> latest =
            runRepository.findLatestEvents(run.id(), MAX_TRAILING_REMOVALS + 1);
        int skipped = trailingRemovals(latest, visitId);
        afterRemovals = skipped > 0 && expectedRevision == run.revision() - skipped;
        if (expectedRevision == run.revision() - skipped - 1) {
          preSuspend =
              latest.stream()
                  .skip(skipped)
                  .findFirst()
                  .filter(e -> WorkflowRunWriter.NODE_UNRESPONSIVE.equals(e.type()))
                  .map(e -> Objects.equals(WorkflowRunWriter.visitIdOf(objectMapper, e), visitId))
                  .orElse(false);
        }
      }
      if (!current && !afterRemovals && !preSuspend) {
        return null;
      }
      Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
      if (!resumeIfUnresponsive(run, at.visit(), at.runState(), agentId, ResumeVia.MOVE, now)) {
        return null;
      }
      return run.revision() + 1;
    }
    // WP-2407: 재개 뒤 이슈 담당에서 공동 담당이 빠져 revision 이 올랐으면(제거 이벤트 skipped 개) 허용 창을 그만큼 넓히고, 제거 이벤트는 건너뛰고
    // 마지막 두 이벤트를 본다 — 제거는 노드 담당만 바꾸는 쓰기라 일하던 AI 의 낡은 revision 을 받는 판정을 깨뜨리면 안 된다.
    if (expectedRevision < run.revision() - 2 - MAX_TRAILING_REMOVALS) {
      return null;
    }
    List<RunEventRow> latest = runRepository.findLatestEvents(run.id(), MAX_TRAILING_REMOVALS + 2);
    int skipped = trailingRemovals(latest, visitId);
    if (expectedRevision != run.revision() - 1 - skipped
        && expectedRevision != run.revision() - 2 - skipped) {
      return null;
    }
    List<RunEventRow> last = latest.subList(skipped, Math.min(latest.size(), skipped + 2));
    if (last.size() != 2
        || !WorkflowRunWriter.NODE_RESUMED.equals(last.get(0).type())
        || !WorkflowRunWriter.NODE_UNRESPONSIVE.equals(last.get(1).type())) {
      return null;
    }
    for (RunEventRow e : last) {
      if (!Objects.equals(WorkflowRunWriter.visitIdOf(objectMapper, e), visitId)) {
        return null;
      }
    }
    // 풀어 준 그 AI 만 받는다 — 함께 노드 담당인 사람·다른 AI 의 옛 revision 은 STALE. 재개는 담당 AI 만 일으키므로 행위자 일치가 곧
    // 「요청자가 AI」다.
    if (!Objects.equals(last.get(0).actorId(), agentId)) {
      return null;
    }
    return run.revision();
  }

  /**
   * 실행을 멈추고(SUSPENDED) 지금 방문을 FAILED(error) 로 막은 뒤 이벤트 하나를 쌓는다 — 실패 보고({@link #onAgentReport})와 반응
   * 없음 감시(WP-2249 {@code WorkflowUnresponsiveService})가 같은 모양을 남기게 한곳에 둔다. 부르는 쪽이 이슈 행을 먼저 잠그고
   * 실행·방문을 다시 읽어 RUNNING·같은 방문 ACTIVE 를 확인한 뒤 부른다.
   *
   * <p>실행 revision 비교 갱신이 실패하면(그사이 이동·조치가 실행을 바꿈) 아무것도 쓰지 않고 false 를 돌려준다 — 방문·이벤트를 겹쳐 쓰지 않는다.
   *
   * @param eventType 쌓을 이벤트 종류(NODE_FAILED·NODE_UNRESPONSIVE)
   * @param payload 이벤트 payload(JSON 으로 적는다)
   * @param error 방문 error 에 남길 사유(화면·MCP 의 멈춘 까닭 message)
   * @param actorId 이벤트 행위자(시스템이면 null)
   * @return 멈췄으면 true, revision 비교 실패로 아무것도 쓰지 않았으면 false
   */
  public boolean suspendVisit(
      RunRow run,
      NodeRunRow visit,
      String eventType,
      Map<String, Object> payload,
      String error,
      Long actorId,
      Instant now) {
    return suspend(run, visit, RunState.NODE_FAILED, null, eventType, payload, error, actorId, now);
  }

  /** 멈춤 쓰기 본체 — 방문 상태(FAILED·BLOCKED)와 waiting_reason 만 {@link #suspendVisit} 과 다르다(차단 보고가 쓴다). */
  private boolean suspend(
      RunRow run,
      NodeRunRow visit,
      String nodeStatus,
      String waitingReason,
      String eventType,
      Map<String, Object> payload,
      String error,
      Long actorId,
      Instant now) {
    if (!runRepository.compareAndAdvance(
        run.id(), run.revision(), RunState.SUSPENDED, run.currentNode(), run.contextJson(), null)) {
      return false;
    }
    runRepository.blockNodeRun(visit.id(), nodeStatus, waitingReason, error);
    runRepository.insertEvent(
        run.id(), eventType, objectMapper.writeValueAsString(payload), actorId, now);
    runChangeNotifier.changed(run.id()); // WP-2289: 실행 화면 실시간 갱신
    return true;
  }

  /** 보고자가 지금 agent_task 노드 담당일 때의 활성 실행·지금 방문·판정용 실행 모습. */
  private record NodeAssignment(RunRow run, NodeRunRow visit, RunState runState) {}

  /**
   * 그 AI 가 활성 실행의 지금 agent_task 노드 담당인지 가린다 — 아니면 null. 이동 권한과 같은 기준({@link MoveActor#isAssignee})을
   * 쓴다. 실행이 있으면 이슈 행을 먼저 잠근다(이동·조치와 같은 순서 — {@link #onAgentReport} Javadoc).
   */
  private NodeAssignment currentNodeAssignment(long issueId, long agentId) {
    if (runRepository.findActiveByIssue(issueId).isEmpty()) {
      return null;
    }
    issueRepository.findActiveByIdForNoKeyUpdate(issueId);
    RunRow run = runRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null) {
      return null;
    }
    WorkflowModel model = modelOf(run.versionId());
    Node node = run.currentNode() == null ? null : model.nodes().get(run.currentNode());
    NodeRunRow visit = currentVisit(run);
    if (node == null || visit == null || !NodeTypes.AGENT_TASK.equals(node.type())) {
      return null;
    }
    // 이동 권한과 같은 판정을 쓰려고 판정에 필요한 칸만 채운 실행 모습을 만든다(노드 담당 ∩ 지금 이슈 담당).
    Set<Long> issueAssignees = new LinkedHashSet<>(assigneeRepository.findUserIdsByIssue(issueId));
    RunState runState =
        new RunState(
            model,
            run.status(),
            run.revision(),
            false,
            run.currentNode(),
            visit.status(),
            visit.assigneeIds(),
            issueAssignees,
            null,
            null);
    if (!new MoveActor(agentId, false).isAssignee(runState)) {
      return null;
    }
    return new NodeAssignment(run, visit, runState);
  }

  /**
   * 이슈가 닫힘(완료·취소 상태로 바뀜)·삭제됐다(설계 §5-4). 그 이슈들의 활성 실행을 CANCELED(ended_at)로 끝내고, 열린 방문을 CANCELED 로
   * 닫고, 실행마다 이벤트 {@code RUN_CANCELED} 를 쌓고 {@link WorkflowRunEnded}(CANCELED) 를 발행한다. 활성 실행이 없으면
   * 아무것도 하지 않는다.
   *
   * <p>(질문 대기 행 외의) agent_work 는 건드리지 않는다 — 닫힘 경로가 곁에서 부르는 기존 종료({@code endAllOnIssueDone}·{@code
   * cancelAllForIssues})가 지금 규칙대로 닫는다. 다시 열어도 되살리지 않는다(옛 실행은 CANCELED 로 남고 새로 시작한다). 닫기는 아무도 깨우지
   * 않는다.
   *
   * <p>이벤트 행위자는 null(시스템) — 닫은 사람은 이슈 이력에 남고, 이 메서드는 여러 닫힘 경로(상태 삭제 일괄 이동 포함)가 공유한다.
   *
   * <p>예외(WP-2422): 테넌트 문맥이 없으면 {@link WorkflowRunEnded} 이벤트만 건너뛰고, 질문 대기 행 닫기({@link
   * #onRunEnded(long, long, boolean)})는 직접 한다.
   */
  public void onIssuesClosed(Collection<Long> issueIds) {
    if (issueIds == null || issueIds.isEmpty()) {
      return;
    }
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    List<RunRow> canceled = runRepository.cancelActiveRunsOfIssues(issueIds, now);
    if (canceled.isEmpty()) {
      return;
    }
    runRepository.cancelOpenNodeRuns(canceled.stream().map(RunRow::id).toList(), now);
    for (RunRow run : canceled) {
      appendRunCanceled(run.id(), run.issueId(), run.currentNode(), "ISSUE_CLOSED", null, now);
    }
    // WP-2289: 일괄 닫힘은 실행마다 조회·이벤트를 내지 않고 프로젝트당 한 번에 알린다.
    runChangeNotifier.changedAll(canceled);
  }

  /**
   * 취소로 끝난 실행 하나의 기록 — 이벤트 {@code RUN_CANCELED} 를 쌓고 {@link WorkflowRunEnded}(CANCELED) 를 발행한다. 이슈
   * 닫힘과 조치 CANCEL 이 같은 모양을 남기게 한곳에 둔다(실행 행·방문 상태는 부르는 쪽이 이미 바꿨다). 테넌트 문맥이 없으면 이벤트만 건너뛰고 질문 대기 행 닫기는
   * 직접 한다(WP-2422).
   *
   * @param reason 취소 사유(ISSUE_CLOSED·RECOVER)
   * @param actorId 취소한 사람(시스템이면 null)
   */
  void recordRunCanceled(
      long runId, long issueId, String node, String reason, Long actorId, Instant now) {
    appendRunCanceled(runId, issueId, node, reason, actorId, now);
    runChangeNotifier.changed(runId); // WP-2289: 실행 화면 실시간 갱신
  }

  /** {@link #recordRunCanceled} 에서 실시간 알림만 뺀 것 — 일괄 경로가 알림을 모아 한 번에 내려고 쓴다. */
  private void appendRunCanceled(
      long runId, long issueId, String node, String reason, Long actorId, Instant now) {
    runRepository.insertEvent(
        runId,
        WorkflowRunWriter.RUN_CANCELED,
        objectMapper.writeValueAsString(WorkflowRunWriter.map("node", node, "reason", reason)),
        actorId,
        now);
    // WP-2422: 테넌트 문맥이 없는 시스템·백그라운드 스레드가 닫아도 NPE(null → long 언박싱)로 닫기 전체가 되돌아가지 않게,
    // 바깥 이벤트(WorkflowRunEnded)는 테넌트가 없으면 건너뛴다. 다만 그 이벤트의 동기 리스너인 onRunEnded 가
    // 질문 대기(INPUT_REQUIRED) 행을 닫으므로, 이벤트를 건너뛰는 갈래에서는 본체를 직접 불러 행이 남지 않게 한다.
    // (정상 경로는 이벤트를 발행해 리스너가 한 번만 부른다 — 이중 호출 방지)
    Long tenantId = TenantContext.get();
    if (tenantId == null) {
      TenantEvents.warnSkipped(WorkflowRunEnded.class.getSimpleName(), "runId", runId);
      onRunEnded(issueId, runId, true);
      return;
    }
    publisher.publishEvent(new WorkflowRunEnded(tenantId, runId, issueId, RunState.CANCELED));
  }

  /**
   * 조치 CANCEL 로 끝난 실행의 AI 작업을 거둔다(설계 §5-5). 진행 중 실행 취소(WP-2408)는 AI 가 아직 일하는 중일 수 있어, 이 실행이 깨운 서버
   * 실행(질문하고 사람 단계를 기다리는 AI 의 것 포함)을 끝난 것으로 표시한다 — 그 실행의 늦은 끝(실패 포함)은 {@link
   * com.workplace.issue.service.ServerAgentRunService} 가 버려, 취소 뒤 다시 시작한 실행의 노드를 멈추거나 미룬 실패로 남지
   * 않는다. 지금 노드 담당 AI 의 진행 행은 {@link #handOffNodeAgents} 로 미룬 실패를 비우고 CANCELED 로 닫는다 — 지금 방문을 찾지 못한
   * 실행은 마지막 방문의 담당으로 본다. 질문 대기(INPUT_REQUIRED) 행은 실행 종료 이벤트({@link #onRunEnded})가 닫는다. 이슈 닫힘과 달리
   * 곁에서 agent_work 를 닫아 줄 경로가 없어 여기서 닫는다. 취소는 아무도 깨우지 않는다.
   *
   * @param nodeAssigneeIds 지금 방문의 담당(그중 AI 만 본다) — 지금 방문을 찾지 못했으면 null
   */
  void cancelRunAgents(long issueId, long runId, List<Long> nodeAssigneeIds) {
    List<NodeRunRow> visits = runRepository.findNodeRuns(runId);
    // 이 워크플로우 실행이 깨운 서버 실행만 끝내고 그 몫의 미룬 실패를 비운다 — 댓글·챗으로 깨운 실행의 끝 보고·미룬 실패는 그대로 둔다.
    serverRunRepository.finishLiveRuns(issueId, runId);
    List<Long> current =
        nodeAssigneeIds != null
            ? nodeAssigneeIds
            : visits.isEmpty() ? List.of() : visits.getLast().assigneeIds();
    handOffNodeAgents(issueId, current);
  }

  /**
   * 그 워크플로우 실행이 취소됐는지(WP-2408) — 서버 AI 실행 보고가 실은 노드 깨우기 표지로, 취소된 실행이 깨운 실행의 늦은 STARTED·FINISHED 를
   * 버리는 데 쓴다. 없는 실행(다른 테넌트·지워짐)이나 다른 이슈의 실행(잘못 실린 표지)은 false — 남의 취소로 이 이슈의 보고를 버리지 않게.
   */
  public boolean isRunCanceled(long workflowRunId, long issueId) {
    return runRepository
        .findRun(workflowRunId)
        .filter(r -> r.issueId() == issueId)
        .map(r -> RunState.CANCELED.equals(r.status()))
        .orElse(false);
  }

  /** 담당 중 AI 의 진행 중 작업을 모두 지정 상태로 바꾼다(노드 떠남·조치 취소가 같이 쓴다). 담당이 없으면 아무것도 하지 않는다. */
  private void markAgents(long issueId, List<Long> assigneeIds, String state) {
    if (assigneeIds == null || assigneeIds.isEmpty()) {
      return;
    }
    for (AssigneeInfo agent : agentsOf(assigneeIds)) {
      agentWorkService.markState(issueId, agent.id(), state);
    }
  }

  /** 실행의 지금 방문 — 지금 노드 키의 가장 최근 node_run(실행 view 의 판정과 같다). 없으면 null. */
  private NodeRunRow currentVisit(RunRow run) {
    return NodeRunRow.latestVisit(runRepository.findNodeRuns(run.id()), run.currentNode());
  }

  /** 서버 실행기의 정상 끝을 워크플로우가 어떻게 받았는지 — 부르는 쪽이 작업 기록을 어떻게 남길지 정한다. */
  public enum ServerRunSuccess {
    /** 워크플로우와 상관없다 — 지금처럼 검토 대기를 쓴다. */
    NOT_OWNED,
    /** 워크플로우가 맡았고 작업 기록은 그대로 둔다(검토 대기를 쓰지 않는다). */
    OWNED,
    /** 노드 담당이 이동 없이 끝났고 진행 중 행이 작업 중이다 — 쉬는 중으로 내릴지는 부르는 쪽이 정한다({@link #onServerRunSuccess}). */
    FINISHED_WITHOUT_MOVE
  }

  /**
   * 서버 실행기(내부 AI)의 정상 끝(FINISHED ok)을 워크플로우가 어떻게 받는지(코드 리뷰 I2·WP-1986 판정 F4). 어느 경우든 검토 대기는 쓰지 않는다
   * — 워크플로우에서 검토·노드 끝내기는 이동으로만 한다(원장 R9).
   *
   * <ul>
   *   <li>활성 실행의 지금 agent_task 노드 담당이고 진행 중 행이 WORKING 이면 {@link
   *       ServerRunSuccess#FINISHED_WITHOUT_MOVE}. 노드를 멈추지 않는다 — 사람 댓글에 답만 한 실행의 끝도 잘 가던 노드를 멈추면 안
   *       된다. 작업을 쉬는 중으로 내릴지는 실행 id 로 마지막 도는 실행인지 가리는 부르는 쪽({@code ServerAgentRunService})이 정한다 — 이
   *       다리는 어느 실행인지 모른다
   *   <li>노드 담당인데 진행 중 행이 시작 전(SUBMITTED)이거나 없으면 {@link ServerRunSuccess#OWNED} — 손대지 않는다. 끝난 실행의
   *       STARTED 가 행을 WORKING 으로 올렸으니, 지금 SUBMITTED 면 그 뒤에 노드 진입·다시 시도가 다시 쓴 것이고, 없으면 그 뒤에 노드를 떠나며
   *       닫힌 것이다(내부 AI 가 스스로 자기 다음 노드로 넘기면 떠난 행은 COMPLETED 이고 새 방문에는 행이 없다). 어느 쪽이든 끝난 실행은 지금 방문보다
   *       앞선 것이라, 쉬는 중으로 내리거나 행을 새로 열면 막 깨운 일이 「이동 없이 끝남」으로 보인다
   *   <li>노드 담당인데 행이 기다림·끼어듦(WAITING·INPUT_REQUIRED·AUTH_REQUIRED·BLOCKED)이면 {@link
   *       ServerRunSuccess#OWNED} — 이미 다른 사람 차례·멈춤이 보이니 손대지 않는다. 앞선 끝이 남긴 「이동 없이 끝나 쉬는 중」(WAITING)도
   *       이미 쉬는 중이라 그대로 두면 된다(새 실행이면 STARTED 가 먼저 작업 중으로 올린다)
   *   <li>이미 노드를 떠난 AI 면 {@link ServerRunSuccess#OWNED} — 떠날 때 {@link #onNodeLeft} 가 행을 COMPLETED 로
   *       닫았는데, 실행 끝 보고가 그 뒤에 오면 진행 중 행이 없어 새 「검토 대기」 행이 생겨 끝낸 일을 다시 검토 대기로 되돌린다. 판정: 진행 중 행이 없거나
   *       (WP-2364) review 칸 이동이 남긴 REVIEW 행이고, 이 이슈의 지금 실행(활성, 없으면 가장 최근 — end 로 옮겨 끝난 실행 포함)에서 떠난
   *       방문의 담당이었다 — REVIEW 행의 note(「머지됨」 등)를 「처리를 마쳤습니다」 로 덮어쓰지 않게 OWNED 로 둔다
   *   <li>그 밖(진행 중 행이 REVIEW 가 아닌 채 떠난 방문이 없는 경우·워크플로우 없음·손으로 넣은 담당 등)은 {@link
   *       ServerRunSuccess#NOT_OWNED} — 지금처럼 검토 대기를 쓴다
   * </ul>
   *
   * 노드 담당 판정은 {@link #onAgentReport} 에 상태 없이(진행만 알리는 보고처럼) 물어 같은 기준·같은 잠금을 쓴다 — 상태가 없으니 아무것도 바꾸지
   * 않는다.
   */
  public ServerRunSuccess onServerRunSuccess(long issueId, long agentId) {
    if (onAgentReport(issueId, agentId, null, null)) {
      // 위 호출이 이슈 행을 잠근 뒤라 그사이 이동이 행을 바꾸지 못한다.
      String rowState =
          agentWorkRepository.findActive(issueId, agentId).map(AgentWorkRow::state).orElse(null);
      // 작업 중일 때만 이 실행의 끝이 지금 방문의 일일 수 있다 — 시작 전·없음은 끝난 실행보다 뒤의 진입·떠남이 행을 바꾼 것(위 Javadoc).
      return AgentWorkState.WORKING.equals(rowState)
          ? ServerRunSuccess.FINISHED_WITHOUT_MOVE
          : ServerRunSuccess.OWNED;
    }
    String activeState =
        agentWorkRepository.findActive(issueId, agentId).map(AgentWorkRow::state).orElse(null);
    // 진행 중 행이 있는데 REVIEW 가 아니면 손으로 넣은 담당 등 — 지금처럼 검토 대기를 쓴다.
    // REVIEW 면 review 칸 이동(markReview)이 남긴 행일 수 있어 아래 「떠난 방문」 판정으로 넘긴다.
    if (activeState != null && !AgentWorkState.REVIEW.equals(activeState)) {
      return ServerRunSuccess.NOT_OWNED;
    }
    RunRow run = runRepository.findCurrentByIssue(issueId).orElse(null);
    if (run == null) {
      return ServerRunSuccess.NOT_OWNED;
    }
    boolean leftNode =
        runRepository.findNodeRuns(run.id()).stream()
            .anyMatch(v -> v.leftAt() != null && v.assigneeIds().contains(agentId));
    return leftNode ? ServerRunSuccess.OWNED : ServerRunSuccess.NOT_OWNED;
  }

  /**
   * 그 AI 가 활성 실행의 지금 agent_task 노드 담당이면 지금 방문(node_run)에 들어간 시각, 아니면 empty — {@link
   * #onServerRunSuccess} 와 같은 판정·같은 잠금. 서버 실행의 실패 끝·미룬 실패가 지금 방문의 것인지(그 실행의 시작이 이 시각 뒤인지) 가르는 데 쓴다.
   * 다시 시도도 새 방문이라 시각이 바뀐다.
   */
  public Optional<Instant> currentVisitEnteredAt(long issueId, long agentId) {
    return Optional.ofNullable(currentNodeAssignment(issueId, agentId))
        .map(at -> at.visit().enteredAt());
  }

  /** 워크플로우 이슈인지 — 그 이슈에 활성 실행이 있다. */
  @Transactional(readOnly = true)
  public boolean isWorkflowIssue(long issueId) {
    return runRepository.findActiveByIssue(issueId).isPresent();
  }

  /**
   * 이 담당 지정에서 AI 깨우기를 미룰지(코드 리뷰 I4, WP-2182) — 프로젝트의 켜져 있고 게시된 정의 중 하나라도 (a) 이 지정으로 자동 시작되거나(자동 시작
   * 고르기 {@code WorkflowAutoStartService.pick} 과 같은 판정) (b) 수동 시작 트리거가 있고 지금 담당·이슈 유형으로 시작 단계가 맞으면
   * 참이다. 담당 지정의 깨우기 억제(설계 §5-3·§9-4)를 워크플로우가 맡을 이슈로 좁힌다 — 시작될 수 있으면 AI 를 깨우는 것은 노드 진입(시작·이동)이고, 그
   * 밖(담당 지정 트리거·수동 시작이 없거나, 담당 역할 거르기에 맞지 않고 수동 시작도 없거나, 닫힌 이슈)은 지금처럼 담당 지정이 깨운다.
   *
   * <p>판정은 {@link AssignedStartRule#defersWake}(= 고르기의 {@link AssignedStartRule#match} || 수동 시작 가능)
   * 한 함수·같은 구성원 표·같은 이슈 유형·라벨 이름을 쓴다 — 고르기와 어긋나 AI 가 깨워지지도 실행이 생기지도 않는 일이 없게. 활성 실행 여부는 부르는 쪽이
   * {@link #isWorkflowIssue} 로 따로 본다. 모델은 RLS 로 보인 정의 행의 활성 버전 id 로만 캐시에서 꺼낸다(캐시 규칙).
   *
   * @param issue 담당을 바꾼 이슈
   * @param assigneesAfter 판정할 이슈 담당(담당 교체 뒤의 값)
   * @param added 이번 교체로 새로 더한 사람
   */
  @Transactional(readOnly = true)
  public boolean couldStartFor(
      long projectId, IssueRow issue, Collection<Long> assigneesAfter, Set<Long> added) {
    if (assigneesAfter == null
        || assigneesAfter.isEmpty()
        || added == null
        || added.isEmpty()
        || IssueStatuses.isClosed(issue.status())) {
      return false;
    }
    List<Long> versionIds = workflowRepository.findEnabledPublishedVersionIds(projectId);
    if (versionIds.isEmpty()) {
      return false;
    }
    List<ActiveMember> active = memberLookup.activeMembersOf(projectId);
    List<String> typeNames = vocabularyLookup.issueTypeNames(issue);
    Map<Long, String> issueLabels = null;
    for (Long versionId : versionIds) {
      WorkflowModel model = modelOf(versionId);
      if (issueLabels == null && model.hasLabelStart()) {
        issueLabels = vocabularyLookup.issueLabels(issue);
      }
      // 지정표는 정의(workflow) 단위라 버전의 정의 id 로 읽는다.
      WorkflowVersionRef version = workflowRepository.findVersionRefById(versionId).orElse(null);
      if (version == null) {
        continue;
      }
      RunRoleMembers members = assignmentLookup.membersOf(model, active, version.workflowId());
      if (AssignedStartRule.defersWake(
          model, members, assigneesAfter, added, typeNames, issueLabels)) {
        return true;
      }
    }
    return false;
  }

  /** 버전의 모델 — RLS 로 보인 실행·정의 행의 버전 id 로만 부른다(캐시 규칙). */
  private WorkflowModel modelOf(long versionId) {
    return modelLoader.get(versionId);
  }

  /**
   * 담당 id 중 AI 에게 「시작 전」 작업을 연다(외부 AI 만 행이 생긴다 — {@code submitForAssignees} 규칙) — 트리거 서비스의 미룬 AI
   * 깨우기(WP-2182)가 생성 경로가 건너뛴 것을 돌려줄 때 쓴다. AI 고르기를 이 다리의 {@link #agentsOf} 한 곳에 둔다.
   *
   * @return 고른 AI(없으면 빈 목록 — 아무것도 열지 않았다)
   */
  List<AssigneeInfo> submitForAgents(
      long issueId, String issueStatus, Collection<Long> assigneeIds) {
    List<AssigneeInfo> agents = agentsOf(assigneeIds);
    if (!agents.isEmpty()) {
      agentWorkService.submitForAssignees(issueId, issueStatus, agents);
    }
    return agents;
  }

  /**
   * id 들 중 AI(AGENT) 구성원 — 사용자 정보를 한 번에 읽어 종류·실행 방식을 함께 본다. 입력 순서를 지킨다(반응 없음 문구의 「첫 AI」). 비었거나 null
   * 이면 읽지 않고 빈 목록. 반응 없음 감시(WP-2246)도 같은 규칙을 쓰도록 패키지에 연다.
   */
  List<AssigneeInfo> agentsOf(Collection<Long> ids) {
    if (ids == null || ids.isEmpty()) {
      return List.of();
    }
    List<AssigneeInfo> infos = userRepository.findAssigneeInfos(ids, TenantContext.get());
    return ids.stream()
        .distinct()
        .flatMap(id -> infos.stream().filter(i -> id.equals(i.id())).limit(1))
        .filter(AssigneeInfo::isAgent)
        .toList();
  }
}
