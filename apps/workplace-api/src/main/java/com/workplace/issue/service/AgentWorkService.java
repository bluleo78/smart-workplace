package com.workplace.issue.service;

import com.workplace.auth.outbound.PersonalAssistantDisabled;
import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.AgentWorkPatch;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.dto.AgentWorkTransition;
import com.workplace.issue.dto.AgentWorkView;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.exception.AgentWorkIssueClosedException;
import com.workplace.issue.outbound.AgentToolWriteEvent;
import com.workplace.issue.outbound.AgentWorkNoticeEvent;
import com.workplace.issue.outbound.AgentsResumedByChatReply;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.outbound.IssueHumanReplyPosted;
import com.workplace.issue.repository.AgentServerRunRepository;
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.repository.AgentWorkRepository.AgentWorkWithWorker;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRecurrenceRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.service.WorkflowModelLoader;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.dto.AgentRuntime;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.dto.UserKind;
import com.workplace.user.outbound.AgentRuntimeChanged;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * AI 작업 기록(agent_work) 서비스(WP-377). 이슈별 진행 중 작업의 조회(급한 순)·시작/갱신·종료와 변경 알림을 맡는다.
 * IssueService·IssueSearchService 가 이 서비스를 쓰므로(응답 조립) 이쪽은 그들에 의존하지 않는다 — 순환 의존 방지.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class AgentWorkService {

  /** 수정 버전이 붙은 검토 대기 보고의 note 꼬리(WP-2364) — 「&lt;버전&gt; 반영 대기」. */
  public static final String REVIEW_WAIT_SUFFIX = " 반영 대기";

  /** 수정 버전이 모두 떨어졌을 때 반영 대기 note 를 되돌리는 기본 문구(WP-2364 리뷰 후속). */
  public static final String REVIEW_DEFAULT_NOTE = "검토 필요";

  /**
   * 대표 순서 — 보고가 끊긴(stale) 기록은 살아 있는 기록 뒤로(WP-2689: 멈춘 작업이 대표를 차지해 예정·검토 중인 일이 가려지지 않게), 그다음 급한 상태
   * 먼저, 같으면 최근 보고가 먼저.
   */
  private static final Comparator<AgentWorkView> URGENCY_ORDER =
      Comparator.comparing(AgentWorkView::stale)
          .thenComparingInt((AgentWorkView v) -> AgentWorkState.rank(v.state()))
          .thenComparing(AgentWorkView::updatedAt, Comparator.reverseOrder());

  private final AgentWorkRepository repository;
  // 터치 처리에서 담당자 여부를 재확인한다(담당 해제 직후 되살아나지 않게).
  private final IssueAssigneeRepository assigneeRepository;
  // 작업 기록을 닫는 경로(이슈 종료·삭제·담당 해제)에서 반복도 함께 거둔다(WP-1114). 반복을 먼저 잠가 결과 보고(반복 → 작업 기록)와 잠금 순서를
  // 맞춘다.
  private final IssueRecurrenceRepository recurrenceRepository;
  private final AgentServerRunRepository serverRunRepository;
  private final IssueRepository issueRepository;
  // 진행 중 작업 행에 담당 AI 오프라인 여부를 싣는다(WP-3006).
  private final AgentOfflineLookup offlineLookup;
  private final ProjectRepository projectRepository;
  private final IssueChangeNotifier notifier;
  // 진행 상태 알림(AgentWorkNoticeEvent)·챗 답 재개 깨우기(AgentsResumedByChatReply)를 낸다.
  private final ApplicationEventPublisher publisher;
  // 워크플로우 이슈의 챗 답에서 질문 이동으로 물은 AI 를 가린다(WP-1986 — 그 AI 만 재개 생략). 다리 서비스(WorkflowAgentWorkBridge)가 이
  // 서비스를 쓰므로 다리·실행 서비스를 주입하면 생성자 순환이 생긴다 — 같은 판정을 저장소·모델 로더(의존 없는 부품)로 직접 한다.
  private final WorkflowRunRepository workflowRunRepository;
  private final WorkflowModelLoader workflowModelLoader;

  /** 이슈들의 진행 중 작업을 급한 순으로 정렬해 이슈별로 돌려준다. 작업 없는 이슈는 키가 없다. */
  @Transactional(readOnly = true)
  public Map<Long, List<AgentWorkView>> viewsByIssueIds(Collection<Long> issueIds) {
    return viewsByIssueIds(issueIds, true);
  }

  /**
   * {@code withOffline} 가 false 면 담당 AI 오프라인 조회(사용자 종류·연결 시각 두 쿼리)를 건너뛴다 — AI 진행 보고의 응답처럼 보고한 AI 가
   * 막 연결돼 있어 오프라인일 수 없고 화면이 쓰지도 않는 자리에서, 잦은 보고마다 쿼리를 더하지 않으려는 것이다(WP-3006).
   */
  private Map<Long, List<AgentWorkView>> viewsByIssueIds(
      Collection<Long> issueIds, boolean withOffline) {
    var found = repository.findActiveByIssueIds(issueIds);
    if (found.isEmpty()) return Map.of();
    // 담당 AI 오프라인(WP-3006) — AI(AGENT) 작업자 id 만 모아 한 번에 조회해 행마다 조회하지 않는다. 사람 작업자만 있는 이슈 목록·상세는
    // 이미 메모리에 있는 작업자 종류로 걸러 빈 묶음이 되고, 빈 묶음이면 조회가 DB 를 부르지 않는다. 오프라인이 아니면 맵에 없다.
    Map<Long, AgentOfflineLookup.AgentOffline> offlineById =
        withOffline
            ? offlineLookup.of(
                found.values().stream()
                    .flatMap(List::stream)
                    .map(AgentWorkWithWorker::worker)
                    .filter(u -> UserKind.isAgent(u.kind()))
                    .map(UserSummary::id)
                    .collect(Collectors.toSet()))
            : Map.of();
    return found.entrySet().stream()
        .collect(
            Collectors.toMap(
                Map.Entry::getKey,
                e ->
                    e.getValue().stream()
                        .map(w -> withOffline(AgentWorkView.of(w), offlineById))
                        .sorted(URGENCY_ORDER)
                        .toList()));
  }

  /** 뷰에 작업자의 오프라인 판정을 얹는다 — 맵에 없으면(온라인·외부 AI 아님) 그대로. */
  private static AgentWorkView withOffline(
      AgentWorkView v, Map<Long, AgentOfflineLookup.AgentOffline> offline) {
    var o = offline.get(v.worker().id());
    return o == null ? v : v.withWorkerOffline(o.offline(), o.since());
  }

  /** 지정한 종료 작업들의 뷰를 이슈 id 로(WP-396 — AI 위임 작업 「완료」 보기의 대표 배지, 고르는 건 목록 쿼리). */
  @Transactional(readOnly = true)
  public Map<Long, AgentWorkView> endedViewsByIds(Collection<Long> workIds) {
    return repository.findEndedByIds(workIds).entrySet().stream()
        .collect(Collectors.toMap(Map.Entry::getKey, e -> AgentWorkView.of(e.getValue())));
  }

  /**
   * 보고 — (이슈, 작업자)의 진행 중 작업이 없으면 만들고(상태 미지정 시 WORKING) 있으면 보낸 필드만 갱신한다. tool 은 항상 최신 값으로 덮는다. 변경
   * 알림을 낸다.
   */
  public AgentWorkView startOrUpdate(
      long issueId, long workerId, String tool, AgentWorkPatch patch) {
    return startOrUpdateTracked(issueId, workerId, tool, patch).view();
  }

  /**
   * {@link #startOrUpdate} 와 같고 갱신 전 상태를 함께 돌려준다(새 행이면 null) — 보고 쪽이 「상태가 바뀐 순간」에만 알림을 내려고
   * 비교한다(WP-913).
   */
  public AgentWorkTransition startOrUpdateTracked(
      long issueId, long workerId, String tool, AgentWorkPatch patch) {
    String initial =
        AgentWorkState.isActive(patch.state()) ? patch.state() : AgentWorkState.WORKING;
    // 충돌로 기존 행을 돌려받았는데 그 사이 다른 트랜잭션이 종료해 진행 중 행이 없으면(조회가 비면) 500 이 아니라 409 로 답한다.
    var outcome =
        repository
            .insertOutcome(
                issueId,
                workerId,
                tool,
                initial,
                patch.clearNote() ? null : patch.note(),
                patch.progress(),
                patch.stepsDone(),
                patch.stepsTotal(),
                patch.nextRunAt())
            .orElseThrow(AgentWorkIssueClosedException::new);
    var row = outcome.row();
    // 첫 보고는 위 insert 가 값(도구·상태·note·진행률)을 이미 담았으므로 같은 값을 다시 쓰지 않는다 — 이력도 보고당 한 번만 남는다.
    // 이미 있던 행이면 아래 규칙으로 보낸 필드만 갱신한다. 읽은 뒤 다른 트랜잭션이 행을 종료했다면 update 는 0행 — 종료 행에 진행 값을 쓰지 않고 409 로
    // 답한다.
    if (!outcome.inserted()) {
      // 답변 필요·인증 필요에서 다른 상태로 바뀌는데 새 note 가 없으면 질문·요청 note 를 지운다 — 남기면 "작업 중 · 질문" 으로 아직 묻는 것처럼 보인다.
      boolean leavingInterrupt =
          AgentWorkState.isInterrupt(row.state())
              && patch.state() != null
              && !row.state().equals(patch.state())
              && patch.note() == null;
      // tool 은 항상 요청 값으로 덮는다(비어 있던 SUBMITTED 행의 tool 도 이때 채워진다).
      var effective = patch.withTool(tool);
      // 담당자 추가로 미리 만들어 둔 "시작 전"(SUBMITTED) 행에 첫 보고가 상태 없이 왔으면 작업 중으로 — 새 행을 만들지 않고 같은 행을 이어 쓴다.
      if (AgentWorkState.SUBMITTED.equals(row.state()) && effective.state() == null) {
        effective = effective.withState(AgentWorkState.WORKING);
      }
      // 작업 예정(SUBMITTED)에 남은 「넘어온 경로」 note 는 첫 보고·상태 전환 전까지만 보인다 — 새 note 없이 SUBMITTED 를 떠나면 지운다.
      // (WORKING 보정 뒤의 상태로 비교해 상태 없는 첫 보고도 포함한다.)
      boolean leavingSubmitted =
          AgentWorkState.SUBMITTED.equals(row.state())
              && !AgentWorkState.SUBMITTED.equals(effective.state())
              && patch.note() == null;
      if (leavingInterrupt || leavingSubmitted) effective = effective.withClearedNote();
      if (repository.update(row.id(), effective) == 0) throw new AgentWorkIssueClosedException();
    }
    notifyChanged(issueId, workerId);
    // 동시 종료로 조회에서 이슈가 빠지면(종료 이슈 제외) NPE 대신 409 로 답한다.
    var view =
        viewsByIssueIds(List.of(issueId), false).getOrDefault(issueId, List.of()).stream()
            .filter(v -> v.worker().id() == workerId)
            .findFirst()
            .orElseThrow(AgentWorkIssueClosedException::new);
    // row 는 갱신 전에 읽은 행이다 — 새로 만든 행이면 직전 상태가 없다.
    return new AgentWorkTransition(view, outcome.inserted() ? null : row.state());
  }

  /**
   * 담당자로 새로 들어간 구성원 중 외부 실행 AI 에이전트에게 "시작 전"(SUBMITTED) 작업을 미리 만든다(A2A submitted). 이슈가 이미
   * 종료(DONE·CANCELED) 상태면 만들지 않는다. 내부 AI·사람은 대상이 아니다. 호출자가 이미 읽어 둔 사용자 정보로 실행 방식을 메모리에서 가려 추가 사용자
   * 쿼리가 없다. 이미 진행 중 작업이 있으면 삽입이 충돌로 아무것도 넣지 않아 멱등이다(이벤트도 없다). tool 은 아직 모르므로 null — 첫 보고·터치가 채운다.
   * 알림은 호출자(이슈 생성·담당자 변경 알림)가 이미 낸다.
   */
  public void submitForAssignees(
      long issueId, String issueStatus, Collection<AssigneeInfo> addedUsers) {
    submitForAssignees(issueId, issueStatus, addedUsers, null);
  }

  /**
   * {@link #submitForAssignees(long, String, Collection)} 와 같되 새 행의 note 를 함께 쓴다(WP-2711) — 워크플로우가
   * 노드를 넘겨 연 행에 「앞 노드(결과) → 지금 노드」를 남기는 데 쓴다. note 가 null 이면 비워 둔다(담당자 추가 등 워크플로우 밖).
   */
  public void submitForAssignees(
      long issueId, String issueStatus, Collection<AssigneeInfo> addedUsers, String note) {
    if (addedUsers == null || addedUsers.isEmpty()) return;
    if (IssueStatuses.CLOSED.contains(issueStatus)) return;
    // 대상 전원을 한 문장으로 만든다(담당자 여럿이어도 쿼리 1회).
    repository.insertSubmitted(
        issueId,
        addedUsers.stream().filter(AssigneeInfo::isExternalAgent).map(AssigneeInfo::id).toList(),
        note);
  }

  /**
   * 종료 — 진행 중이면 지정한 종료 상태(COMPLETED·FAILED·CANCELED·REJECTED)로 끝내고 알림, 없으면 false. values 의 tool 은
   * 행의 tool 이 비어 있을 때(시작 전 SUBMITTED 에서 곧바로 종료 보고) 채우고, note·진행률·단계 수는 보낸 것만 같은 문장에서 덮어 종료 이벤트에 마지막
   * 보고 값이 담긴다.
   */
  public boolean end(long issueId, long workerId, String terminalState, AgentWorkPatch values) {
    if (repository.endActiveForWorker(issueId, workerId, terminalState, values) == 0) {
      return false;
    }
    notifyChanged(issueId, workerId);
    return true;
  }

  /**
   * 끊긴 작업 정리(WP-2690) — 이슈에서 이 작업자의 진행 중 행이 무소식·지난 예정이면 CANCELED 로 닫고 화면 갱신 알림을 낸다. 행이 그새 새 보고로
   * 살아났거나 이미 닫혔으면 아무것도 하지 않고 false(호출자가 409 로 답한다). 닫기는 행만 — 워크플로우 실행·이슈 상태는 건드리지 않는다. actorId 는
   * 정리한 사람이라 알림이 그 사람을 행위자로 싣는다.
   */
  public boolean cancelUnresponsive(IssueRow issue, long workerId, long actorId) {
    if (repository.endActiveForWorkerIfUnresponsive(issue.id(), workerId) == 0) return false;
    notifyChanged(issue, actorId);
    return true;
  }

  /**
   * 서버가 대신 기록하는 작업을 끝낸다 — 이슈가 열려 있고 그 AI 가 아직 담당일 때만({@link #isLiveFor}). 끝났거나 담당에서 빠졌으면 종료·담당 해제가
   * 이미 기록을 닫았으므로 건드리지 않는다(WP-1315 — 한 번만 예약의 질문 기한 정리가 쓴다).
   */
  public boolean endIfLive(
      IssueRow issue, long workerId, String terminalState, AgentWorkPatch values) {
    return isLiveFor(issue, workerId) && end(issue.id(), workerId, terminalState, values);
  }

  /**
   * 서버가 대신 기록하는 작업(반복·서버 AI 실행 — WP-989·WP-1219)을 바꿔도 되는지 — 이슈가 열려 있고 그 AI 가 아직 담당이다. 끝났거나 담당에서
   * 빠졌으면 종료·담당 해제가 이미 기록을 닫았으므로 되살리지 않는다.
   */
  public boolean isLiveFor(IssueRow issue, long agentId) {
    return !IssueStatuses.CLOSED.contains(issue.status())
        && assigneeRepository.findUserIdsByIssue(issue.id()).contains(agentId);
  }

  /**
   * 서버가 대신 기록하는 작업이 알릴 상태({@link AgentWorkNoticeEvent#ON_ENTER} — 검토 대기·차단됨 등)로 들어섰을 때, 명시 보고와 같은
   * AI 작업 알림 경로로 알린다. 수신 후보도 보고 경로와 같은 [이 작업자 담당 행을 만든 사람, 보고자] 순서이고, 사람인지·이슈를 볼 수 있는지는 notify 가
   * 판정한다.
   */
  public void publishEnteredNotice(IssueRow issue, long agentId, String state) {
    if (!AgentWorkNoticeEvent.ON_ENTER.contains(state)) return;
    List<Long> candidates = new ArrayList<>(2);
    assigneeRepository.findAssignedBy(issue.id(), agentId).ifPresent(candidates::add);
    if (issue.reporterId() != null) candidates.add(issue.reporterId());
    publisher.publishEvent(
        new AgentWorkNoticeEvent(issue.id(), agentId, state, candidates, List.of()));
  }

  /**
   * 이슈 완료(DONE)로 진행 중 작업을 모두 닫는다 — 일하던 작업은 COMPLETED, 아직 착수 전(SUBMITTED)이던 작업은 한 번도 일하지 않았으니
   * CANCELED. 그 이슈의 반복도 거둔다(WP-1114 — 상세에 「다음 실행 …」이 남지 않게). 알림은 호출자(이슈 updated 알림)가 이미 낸다.
   */
  public void endAllOnIssueDone(Collection<Long> issueIds) {
    recurrenceRepository.retire(issueIds, null);
    // 그 이슈의 서버 AI 도는 실행 기록도 지운다(WP-1986) — 끝난 이슈에 남으면 쓸 데가 없고, 뒤늦은 끝 보고는 끝난 이슈라 어차피 넘어간다.
    serverRunRepository.deleteByIssues(issueIds);
    repository.endActiveOnIssueDone(issueIds);
  }

  /**
   * 이슈들의 진행 중 작업을 모두 취소한다 — 이슈 취소(CANCELED) 진입·이슈 삭제(부모와 함께 지워진 자식 포함). 그 이슈들의 반복도 거둔다(WP-1114).
   * 알림은 호출자(이슈 updated·deleted 알림)가 이미 낸다.
   */
  public void cancelAllForIssues(Collection<Long> issueIds) {
    recurrenceRepository.retire(issueIds, null);
    // 서버 AI 도는 실행 기록도 지운다(WP-1986, 완료와 같은 이유). 이슈는 소프트 삭제라 FK CASCADE 는 영구 삭제 때만 돈다.
    serverRunRepository.deleteByIssues(issueIds);
    repository.endActive(issueIds, AgentWorkState.CANCELED);
  }

  /**
   * 서버가 쓰는 상태 전환(WP-1986 — 워크플로우 노드 진입·떠남). 진행 중 행을 지정 상태로 바꾸고 화면 갱신 알림만 낸다 — 보고 경로가 아니라 진행 상태
   * 알림(AgentWorkNoticeEvent)·챗 글은 내지 않는다(질문은 이동 의견 댓글과 답변 노드 진입이 알린다). 끝 상태면 {@link #end} 로 닫는다. 답변
   * 필요·인증 필요·차단됨·이동 없이 끝나 쉬는 중에서 다른 상태로 바뀌면 그 질문·막힘 note 를 지운다 — 다시 시도·재진입으로 SUBMITTED 가 된 행에 옛 사유가
   * 남지 않게. 「작업 예정」(SUBMITTED)을 note 없이 떠날 때도 워크플로우가 남긴 넘어온 경로 note 를 지운다(WP-2711). 보고 경로({@link
   * #startOrUpdateTracked})는 새 note 가 없을 때 답변 필요·인증 필요·작업 예정을 떠날 때만 지우므로 규칙이 다르다.
   *
   * @return 바꿨으면 true. 진행 중 행이 없거나 이미 그 상태면 false
   */
  public boolean markState(long issueId, long workerId, String state) {
    if (AgentWorkState.isTerminal(state)) {
      return end(issueId, workerId, state, AgentWorkPatch.empty());
    }
    return markState(issueId, repository.findActive(issueId, workerId).orElse(null), state);
  }

  /**
   * 노드 재진입 — 진행 중 행을 SUBMITTED 로 되돌리며 note 를 지운다(WP-2364). 결과의 review 칸으로 REVIEW 에 남은 행을 같은 AI 가 다음
   * 노드에서 다시 맡을 때 옛 review 라벨이 시작 전 행에 남지 않게 한다. {@link #markState} 의 note 규칙은 다른 호출부가 REVIEW note 를
   * 기대하므로 건드리지 않는다.
   */
  public boolean reenter(long issueId, AgentWorkRepository.AgentWorkRow row) {
    return reenter(issueId, row, null);
  }

  /**
   * {@link #reenter(long, AgentWorkRepository.AgentWorkRow)} 와 같되 note 가 null 이 아니면 지우지 않고 그 note 로
   * 쓴다(WP-2711) — 워크플로우가 넘겨 준 「앞 노드(결과) → 지금 노드」 경로가 옛 review 라벨 자리에 남는다.
   */
  public boolean reenter(long issueId, AgentWorkRepository.AgentWorkRow row, String note) {
    if (row == null || AgentWorkState.SUBMITTED.equals(row.state())) return false;
    var patch =
        new AgentWorkPatch(null, AgentWorkState.SUBMITTED, note, note == null, null, null, null);
    return patchAndNotify(issueId, row.id(), patch);
  }

  /**
   * 진행 중 행을 검토 대기(REVIEW)로 두고 note 를 함께 쓴다(WP-2364) — 워크플로우 결과의 review 칸으로 이동할 때 「무엇을 검토해야 하는지」 한
   * 줄을 사람 목록에 보이게 한다. 보고 경로({@link #startOrUpdateTracked})를 타지 않아 검토 요청 알림(AgentWorkNoticeEvent)·챗
   * 글을 내지 않는다 (이동 의견 댓글·다음 노드 진입이 알린다). 진행 중 행이 없으면 아무것도 하지 않는다.
   *
   * @return 바꿨으면 true
   */
  public boolean markReview(long issueId, long workerId, String note) {
    var row = repository.findActive(issueId, workerId).orElse(null);
    if (row == null) return false;
    // 기존 COMPLETED 닫기처럼 어떤 진행 상태에서든 덮어쓴다(상태 가드 없음).
    var patch = new AgentWorkPatch(null, AgentWorkState.REVIEW, note, false, null, null, null);
    return patchAndNotify(issueId, row.id(), patch);
  }

  /**
   * 이슈의 REVIEW 인 진행 중 행들의 note 만 바꾼다(WP-2364) — 수정 버전이 붙으면 「<버전> 반영 대기」 로 보여 준다. 상태·알림·챗 글은 건드리지
   * 않고(markReview 와 같은 직접 갱신), 같은 note 면 저장소가 이력을 남기지 않는다. REVIEW 가 아닌 행(작업 중 등)은 그대로 둔다.
   *
   * @return 바꾼 행 수
   */
  public int refreshReviewNote(long issueId, String note) {
    return updateReviewNotes(issueId, note, false);
  }

  /**
   * 수정 버전을 뗐을 때(WP-2364 리뷰 후속) 이미 「&lt;버전&gt; 반영 대기」 인 REVIEW 행의 note 만 바꾼다 — 남은 수정 버전 기준으로 다시 쓰거나,
   * 하나도 안 남았으면 {@link #REVIEW_DEFAULT_NOTE} 로 되돌린다. 반영 대기 문구가 아닌 행(검토 요청 원문 등)은 건드리지 않는다.
   *
   * @return 바꾼 행 수
   */
  public int refreshWaitingNote(long issueId, String note) {
    return updateReviewNotes(issueId, note, true);
  }

  /**
   * 사람·AI 가 직접 고른 새 문구로 REVIEW 행의 note 를 바꾼다(WP-2444) — 이미 같은 note 이거나 「… 반영 대기」 로 끝나는 행(수정 버전이 붙어
   * 시스템이 쓴 문구)은 건드리지 않는다. 상태·알림 이벤트는 그대로, 목록 갱신만 알린다. 부르는 쪽이 이미 읽은 REVIEW 행을 넘겨 다시 읽지 않는다.
   *
   * @param rows 그 이슈의 REVIEW 진행 중 행({@code findActiveReview} 결과)
   * @return 바꾼 행 수
   */
  public int replaceReviewNote(
      long issueId, List<AgentWorkRepository.AgentWorkRow> rows, String note) {
    return patchReviewNotes(
        issueId, rows, note, current -> current == null || !current.endsWith(REVIEW_WAIT_SUFFIX));
  }

  /** REVIEW 행 note 갱신 공통 본체 — onlyWaiting 이면 note 가 「… 반영 대기」 로 끝나는 행만 바꾼다. */
  private int updateReviewNotes(long issueId, String note, boolean onlyWaiting) {
    return patchReviewNotes(
        issueId,
        repository.findActiveReview(issueId),
        note,
        current -> !onlyWaiting || (current != null && current.endsWith(REVIEW_WAIT_SUFFIX)));
  }

  /**
   * 주어진 REVIEW 행 중 note 가 새 문구와 다르고 keep 을 통과한 행만 note 를 바꾸고, 바뀐 게 있으면 목록 갱신을 알린다.
   *
   * @param keep 행의 현재 note(null 가능)를 받아 바꿔도 되면 true
   */
  private int patchReviewNotes(
      long issueId,
      List<AgentWorkRepository.AgentWorkRow> rows,
      String note,
      java.util.function.Predicate<String> keep) {
    int changed = 0;
    for (var row : rows) {
      if (note.equals(row.note()) || !keep.test(row.note())) continue;
      var patch = new AgentWorkPatch(null, null, note, false, null, null, null);
      if (repository.update(row.id(), patch) > 0) changed++;
    }
    if (changed > 0) notifyChanged(issueId, null);
    return changed;
  }

  /** 행 하나를 직접 갱신하고 바뀌었으면 목록 갱신만 알린다(AgentWorkNoticeEvent 는 내지 않음). 바뀐 행이 없으면 false. */
  private boolean patchAndNotify(long issueId, long rowId, AgentWorkPatch patch) {
    if (repository.update(rowId, patch) == 0) return false;
    notifyChanged(issueId, null);
    return true;
  }

  /**
   * {@link #markState(long, long, String)} 와 같되 이미 읽은 진행 중 행을 받는다 — 부르는 쪽(워크플로우 노드 진입)이 방금 읽은 행을 다시
   * 읽지 않게 한다. 끝 상태면 행의 작업자로 {@link #end} 에 넘긴다. note 를 주지 않고 「작업 예정」(SUBMITTED)을 떠나면 넘어온 경로 note 도
   * 지운다(WP-2711).
   *
   * @param row 그 이슈의 진행 중 행(없으면 null — 아무것도 하지 않는다)
   */
  public boolean markState(long issueId, AgentWorkRepository.AgentWorkRow row, String state) {
    return markState(issueId, row, state, null);
  }

  /**
   * {@link #markState(long, AgentWorkRepository.AgentWorkRow, String)} 와 같되 note 를 함께 쓴다(WP-2711).
   *
   * <p>note 가 null 이 아니면 기존 「떠나는 상태의 note 지우기」 대신 그 note 를 쓴다. 이미 그 상태인 행이어도 note 만 다르면 note 만 갱신한다
   * — 이미 「작업 예정」(SUBMITTED)인 행에 워크플로우가 다시 넘겨 와도 넘어온 경로가 낡은 채 남지 않게 한다. 같은 note 면 아무것도 하지 않는다.
   *
   * @param note 쓸 note(null 이면 기존 규칙 그대로)
   */
  public boolean markState(
      long issueId, AgentWorkRepository.AgentWorkRow row, String state, String note) {
    if (row != null && AgentWorkState.isTerminal(state)) {
      return end(issueId, row.workerId(), state, AgentWorkPatch.empty());
    }
    if (row == null) return false;
    boolean sameState = state.equals(row.state());
    if (sameState && (note == null || note.equals(row.note()))) return false;
    if (note != null) {
      // 같은 상태면 note 만 갱신 — state 를 비워 다음 실행 시각 등 상태 규칙을 건드리지 않는다. 상태가 바뀌면 그 상태와 note 를 함께 쓴다.
      var patch = new AgentWorkPatch(null, sameState ? null : state, note, false, null, null, null);
      return patchAndNotify(issueId, row.id(), patch);
    }
    // 답변 필요·인증 필요·차단됨·「이동 없이 끝나 쉬는 중」을 떠나면 그 note 를 지운다 — 다시 시도·재진입으로 SUBMITTED 가 된 행에
    // 옛 사유가 남아 아직 막힌 것처럼 보이지 않게(막힌 이유는 node_run 의 waiting_reason·error 와 NODE_BLOCKED 이벤트에 남는다).
    // 작업 예정(SUBMITTED)에 남은 넘어온 경로(WP-2711)도 상태를 떠나면 같이 지운다 — 새 상태에서 낡은 경로가 보이지 않게.
    boolean clearNote =
        AgentWorkState.holdsClearableNote(row.state(), row.note())
            || (AgentWorkState.SUBMITTED.equals(row.state())
                && !AgentWorkState.SUBMITTED.equals(state));
    var patch = new AgentWorkPatch(null, state, null, clearNote, null, null, null);
    return patchAndNotify(issueId, row.id(), patch);
  }

  /**
   * 이슈에서 지정한 AI 들의 반복만 거둔다 — agent_work 는 건드리지 않는다(WP-1986). 워크플로우 이동이 담당에서 뺀 AI 의 작업은 노드 떠남이
   * COMPLETED 로 닫으므로(취소가 아니다) {@link #cancelForWorkers} 를 쓰지 않는다.
   */
  public void retireRecurrence(long issueId, Collection<Long> workerIds) {
    if (workerIds == null || workerIds.isEmpty()) return;
    recurrenceRepository.retire(List.of(issueId), workerIds);
  }

  /** 이슈에서 지정한 작업자들의 진행 중 작업만 취소하고, 그 AI 들이 돌리던 반복도 거둔다(담당 해제, WP-1114). 알림은 호출자가 이미 낸다. */
  public void cancelForWorkers(long issueId, Collection<Long> workerIds) {
    recurrenceRepository.retire(List.of(issueId), workerIds);
    // 그 AI 들의 서버 실행 기록도 지운다(WP-1986) — 빠진 뒤의 끝 보고는 담당 확인에서 넘어가므로,
    // 남은 행이 다시 지정된 뒤의 새 실행 끝을 「아직 도는 실행이 있음」으로 막지 않게.
    serverRunRepository.deleteForWorkers(issueId, workerIds);
    repository.endActiveForWorkers(issueId, workerIds, AgentWorkState.CANCELED);
  }

  /**
   * AI 구성원의 실행 방식이 바뀌면 그 구성원의 AI 작업 기록을 새 방식에 맞춘다. 사용자 모듈 쪽 변경과 같은 트랜잭션의 동기 리스너.
   *
   * <ul>
   *   <li>외부→내부: "시작 전"(SUBMITTED) 작업을 취소한다 — 내부 AI 는 보고·터치를 하지 않아 그대로 두면 영영 "시작 전" 으로 남는다.
   *       일하던(WORKING 등) 작업은 건드리지 않는다.
   *   <li>내부→외부: 이미 담당자로 있는 열린 이슈마다 "시작 전" 작업을 만든다 — 담당자 추가 때는 내부라 만들지 않았던 이슈들이다. 이미 진행 중 작업이 있는
   *       이슈는 건너뛴다.
   * </ul>
   *
   * 바뀐 이슈는 한 번에 읽어(N+1 회피) 열려 있는 레일·AI 작업 목록이 갱신되도록 변경 알림을 낸다(터치는 재발행하지 않는다).
   */
  @EventListener
  public void onAgentRuntimeChanged(AgentRuntimeChanged e) {
    List<Long> changedIssueIds;
    if (AgentRuntime.INTERNAL.equals(e.runtime())) {
      changedIssueIds =
          repository.endActiveForWorkerInStates(
              e.agentUserId(), List.of(AgentWorkState.SUBMITTED), AgentWorkState.CANCELED);
    } else if (AgentRuntime.EXTERNAL.equals(e.runtime())) {
      changedIssueIds = repository.insertSubmittedForAssignedOpenIssues(e.agentUserId());
    } else {
      return;
    }
    if (changedIssueIds.isEmpty()) return;
    notifyChanged(issueRepository.findByIds(changedIssueIds), null);
  }

  /**
   * 개인 비서가 해제되면(WP-1190) 그 비서가 돌리던 반복을 모두 거두고, 반복 때문에 남은 「다음 회차 대기」(SCHEDULED) 작업을 취소한다 — 그대로 두면
   * 상세에 「다음 실행 …」, AI 위임 작업에 「다음 회차 대기」가 남아 비서 없이도 실행될 것처럼 보였다. 담당과 다른 상태의 작업(검토 대기 등 사람이 볼 결과)은
   * 그대로 둔다 — 같은 비서를 다시 등록하면 그 AGENT 를 다시 쓴다. auth 모듈 해제와 같은 트랜잭션의 동기 리스너.
   */
  @EventListener
  public void onPersonalAssistantDisabled(PersonalAssistantDisabled e) {
    recurrenceRepository.retireForAgent(e.agentUserId());
    List<Long> changedIssueIds =
        repository.endActiveForWorkerInStates(
            e.agentUserId(), List.of(AgentWorkState.SCHEDULED), AgentWorkState.CANCELED);
    if (changedIssueIds.isEmpty()) return;
    notifyChanged(issueRepository.findByIds(changedIssueIds), null);
  }

  /**
   * 사람이 챗 글·댓글로 응답하면 답변 필요(INPUT_REQUIRED)로 멈춘 AI 구성원 작업을 작업 중으로 되돌리고, 바뀐 게 있으면 알린다. 챗 글이면 되돌린 AI 중
   * 이 글로 이미 깨우지 않은 AI(멘션·실행 일정 담당 AI 제외)를 {@link AgentsResumedByChatReply} 로 내 알림으로 깨운다(WP-1067 —
   * 멘션 없이 답해도 바로 이어 하게).
   */
  @EventListener
  public void onHumanReply(IssueHumanReplyPosted e) {
    // 워크플로우가 질문 이동으로 물은 AI 는 빼고 되살린다(WP-1986 설계 §9-1) — 그 답은 답변 노드의 answered 이동이고, 그 이동이 원래 노드로
    // 다시 들어가 SUBMITTED + 깨우기를 한다. 챗 답으로도 되살리면 같은 AI 를 두 번 깨운다. 그 밖의 AI(손으로 넣은 담당, decision·질문 아닌
    // 노드에 있을 때 보고로 물은 AI)는 지금처럼 되살린다 — 워크플로우가 그 질문을 맡지 않으므로 빼면 답할 길 없이 「답변 필요」에 갇힌다(최종 리뷰 I1).
    // 되살릴 답변 필요 행이 없으면(챗 답 대부분) 워크플로우 판정(질의 2~3번)을 하지 않는다 — 결과는 어차피 빈 목록이다.
    if (!repository.hasInputRequiredAgents(e.issueId())) return;
    List<Long> resumed =
        repository.resumeInputRequiredAgents(e.issueId(), workflowAskers(e.issueId()));
    if (resumed.isEmpty()) return;
    notifyChanged(e.issueId(), null);
    if (e.chatActorId() == null) return;
    List<Long> toWake =
        resumed.stream().filter(id -> !e.chatWokenAgentIds().contains(id)).distinct().toList();
    if (!toWake.isEmpty()) {
      publisher.publishEvent(new AgentsResumedByChatReply(e.issueId(), e.chatActorId(), toWake));
    }
  }

  /**
   * 워크플로우가 질문 이동으로 물어 답을 기다리는 AI — 활성 실행의 지금 노드가 returnTo 가 있는 human_task(답변 노드)일 때만, returnTo 노드의
   * 가장 최근 방문 담당이다(질문으로 떠날 때 그 담당의 작업이 INPUT_REQUIRED 로 남았다). 실행이 답변 노드를 다른 결과로 떠나면 더는 비우지 않는다 — 남은
   * 답변 필요는 챗 답이 되살린다. 실행이 없거나 다른 노드면 빈 집합.
   *
   * <p>사람도 섞여 있을 수 있지만 되살리기는 AI 행만 보므로 걸러 두지 않는다. 모델은 RLS 로 보인 실행 행의 버전 id 로만 캐시에서 꺼낸다(캐시 규칙).
   */
  private Set<Long> workflowAskers(long issueId) {
    RunRow run = workflowRunRepository.findActiveByIssue(issueId).orElse(null);
    if (run == null || run.currentNode() == null) return Set.of();
    // 버전 행이 없으면(깨진 저장 상태) 묻는 AI 를 모르는 것으로 보고 빈 집합 — 여기서 던지면 사람의 챗 글까지 함께 되돌려진다(코드 리뷰 nit).
    // 로더는 트랜잭션 프록시가 없는 부품이라 그 안에서 삼킨 예외가 트랜잭션을 롤백 전용으로 만들지 않는다.
    WorkflowModel model = workflowModelLoader.find(run.versionId()).orElse(null);
    if (model == null) return Set.of();
    WorkflowModel.Node node = model.nodes().get(run.currentNode());
    if (node == null || !NodeTypes.HUMAN_TASK.equals(node.type()) || node.returnTo() == null) {
      return Set.of();
    }
    NodeRunRow asked =
        NodeRunRow.latestVisit(workflowRunRepository.findNodeRuns(run.id()), node.returnTo());
    return asked == null ? Set.of() : Set.copyOf(asked.assigneeIds());
  }

  /**
   * MCP(수행 도구 헤더) 경유 이슈 쓰기 → 담당자 본인의 이미 있는 AI 작업만 터치한다(스펙 §4.2). 동기 리스너라 쓰기와 같은 트랜잭션에서 돈다.
   *
   * <p>규칙 「MCP 쓰기는 작업을 시작하지 않는다」(WP-1365): 진행 중 작업 행이 없거나 시작 전(SUBMITTED)이면 아무것도 하지 않는다 — 새 행을 만들지
   * 않고, 시작 전 작업을 작업 중으로 잇지 않고, 이슈 상태도 진행 중으로 올리지 않는다. 할 일 이슈의 본문을 고치거나 파일을 붙이거나 상태를 할 일로 되돌리는 쓰기만으로
   * 작업이 시작돼 이슈가 진행 중으로 올라가던 문제를 막는다. 작업 시작은 명시 보고(report_agent_work)로만 한다 — claim_issue 는 담당자만 더해
   * 시작 전 작업을 남기고, 그 뒤 첫 보고가 시작한다. 사람·AI 담당자 모두 같은 규칙이다.
   *
   * <p>이미 일하던 작업(SUBMITTED 밖의 진행 중 행)이면 도구를 갱신하고 updated_at 을 터치하며(무소식 해소), 답변 필요·인증 필요·차단됨·일시 중지에서
   * 다시 쓰기 시작했으면 작업 중으로 되돌린다. 삭제·종료된 이슈와 담당자가 아닌 쓰기는 무시한다 — 완료 처리·담당 해제 직후 작업이 되살아나지 않게.
   */
  @EventListener
  public void onAgentToolWrite(AgentToolWriteEvent e) {
    // 작업이 없거나 아직 시작 전이면 이 쓰기로 시작하지 않는다(WP-1365) — 바뀐 것이 없으니 알림도 내지 않는다.
    // 대부분의 MCP 쓰기가 여기서 끝나므로 이슈·담당자 조회보다 먼저 거른다.
    var existing = repository.findActive(e.issueId(), e.actorId()).orElse(null);
    if (existing == null || AgentWorkState.SUBMITTED.equals(existing.state())) return;
    // findById 는 삭제(deleted_at) 이슈를 돌려주지 않는다 — 비어 있으면 삭제된 이슈.
    var issue = issueRepository.findById(e.issueId()).orElse(null);
    if (issue == null || IssueStatuses.CLOSED.contains(issue.status())) return;
    // 담당에서 빠진 뒤 남은 작업 행은 터치하지 않는다.
    if (!assigneeRepository.findUserIdsByIssue(e.issueId()).contains(e.actorId())) return;
    String state = existing.state();
    // 답변 필요·인증 필요·차단됨·일시 중지에서 다시 쓰기 시작했으면 움직인 것으로 보고 작업 중으로 되돌린다. 검토 필요·작업 중·대기·예약은 그대로 —
    // tool 갱신과 updated_at 터치(무소식 해소)만 한다. SUBMITTED 는 위에서 걸렀다.
    String next = AgentWorkState.RESUMES_TO_WORKING.contains(state) ? AgentWorkState.WORKING : null;
    // 답변 필요·인증 필요에서 복귀하면 질문·요청 note 는 낡았으므로 지운다(차단됨·일시 중지의 사유 note 는 유지).
    boolean clearNote = AgentWorkState.isInterrupt(state);
    repository.update(
        existing.id(), new AgentWorkPatch(e.tool(), next, null, clearNote, null, null, null));
    // 발행 쪽이 이슈 변경 알림을 이미 냈으면(이슈 updated 경유) 같은 알림을 다시 내지 않는다.
    if (!e.issueNotified()) notifyChanged(issue, e.actorId());
  }

  /** 이슈 행을 찾아 변경 알림을 낸다. 이슈가 이미 없으면 조용히 건너뛴다. */
  private void notifyChanged(long issueId, Long actorId) {
    issueRepository.findById(issueId).ifPresent(issue -> notifyChanged(issue, actorId));
  }

  /** 이미 읽은 이슈 행 하나의 변경 알림. */
  private void notifyChanged(IssueRow issue, Long actorId) {
    notifyChanged(List.of(issue), actorId);
  }

  /**
   * 이미 읽은 이슈 행들로 프로젝트만 찾아(프로젝트별 한 번만 조회) 변경 알림을 낸다. 프로젝트가 이미 없으면 그 이슈는 건너뛴다. 터치 알림이므로 AI 작업 터치는
   * 재발행하지 않는다(재귀 방지).
   */
  private void notifyChanged(Collection<IssueRow> issues, Long actorId) {
    Map<Long, Optional<ProjectRow>> projects = new HashMap<>();
    for (var issue : issues) {
      projects
          .computeIfAbsent(issue.projectId(), projectRepository::findById)
          .ifPresent(
              project ->
                  notifier.updatedWithoutTouch(project, issue.number(), issue.id(), actorId));
    }
  }
}
