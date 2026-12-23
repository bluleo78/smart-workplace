package com.workplace.issue.workflow.service;

import com.workplace.global.util.PersonNames;
import com.workplace.issue.dto.CreateCommentRequest;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.outbound.WorkflowRunChangeNotifier;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowAssigneesChanged;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowRunEnded;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowVisitLimitReached;
import com.workplace.issue.service.IssueAssigneeService;
import com.workplace.issue.service.IssueCommentService;
import com.workplace.issue.workflow.domain.NodeTypes;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.domain.WorkflowDisplayNames;
import com.workplace.issue.workflow.domain.WorkflowHandoffNote;
import com.workplace.issue.workflow.domain.WorkflowMigrationCheck;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowRouting.Route;
import com.workplace.issue.workflow.domain.WorkflowRouting.Step;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunEventRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.dto.ProjectRow;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 시작·이동의 후처리(WP-1985, 설계 §9) — 의견 댓글, 이슈 담당, 노드 방문(node_run), 실행 이벤트, 도메인 이벤트를 쓴다. 판정은 하지 않는다(서비스가
 * {@code MoveRules} 로 통과시킨 계획만 받는다).
 *
 * <p>잠금 순서(이슈 → 구성원 → 실행): 담당({@code applyWorkflowChange} 가 구성원 행을 잠근다) → 댓글(워처 등록이 구성원 행을 잠근다)을 실행
 * 행 갱신·node_run·이벤트 쓰기(실행 행 FK 로 실행 행을 잠근다)보다 먼저 부른다. 댓글을 담당 뒤에 쓰는 것은 댓글 알림이 쓸 때의 담당에게 가기 때문이다. 설계
 * §9 의 「실행·node_run → 댓글 → 담당」과 순서는 다르지만 한 트랜잭션이라 저장 결과는 같다.
 *
 * <p>실행 이벤트 actor_id 규칙: 사람의 요청이 직접 일으킨 RUN_STARTED·MOVED 와 사람이 직접 들어간(머무는) 노드의 VISIT_LIMIT 은 요청자를
 * 적고, 요청 안에서 시스템이 이어 만든 자동 단계(AUTO_MOVED·AUTO_LIMIT·자동으로 지난 start·decision 의 VISIT_LIMIT)와 끝
 * 도달(RUN_COMPLETED)은 null 이다. 상세 화면은 null 을 「자동」으로 읽는다. 되돌림 한도 알림({@link
 * WorkflowVisitLimitReached})의 행위자는 어느 경우든 이동을 일으킨 사람이다(알림 문구 「님이 넘긴」에 행위자가 필요하다).
 */
@Component
@RequiredArgsConstructor
class WorkflowRunWriter {

  /** 실행 이벤트 type. */
  static final String RUN_STARTED = "RUN_STARTED";

  static final String MOVED = "MOVED";
  static final String AUTO_MOVED = "AUTO_MOVED";
  static final String VISIT_LIMIT = "VISIT_LIMIT";
  static final String AUTO_LIMIT = "AUTO_LIMIT";
  static final String RUN_COMPLETED = "RUN_COMPLETED";

  /**
   * 노드 담당 AI 의 차단(BLOCKED·AUTH_REQUIRED)·실패 보고로 실행이 멈춤(WP-1986). 쓰는 곳은 {@link
   * WorkflowAgentWorkBridge}.
   */
  static final String NODE_BLOCKED = "NODE_BLOCKED";

  static final String NODE_FAILED = "NODE_FAILED";

  /** 담당 AI 가 설정한 시간 안에 반응하지 않아 서버가 실행을 멈춤(WP-2246) — payload 에 nodeRunId. */
  static final String NODE_UNRESPONSIVE = "NODE_UNRESPONSIVE";

  /** 방문을 멈추는 이벤트 종류 — 방문의 멈춘 까닭을 가릴 때 이 셋 중 가장 최근 것을 본다. */
  static final List<String> SUSPEND_EVENTS = List.of(NODE_UNRESPONSIVE, NODE_BLOCKED, NODE_FAILED);

  /**
   * 반응 없음 이벤트 payload 의 rule(OFFLINE·SILENCE·UNASSIGNED 등) — payload 가 없거나 읽지 못하거나 rule 이 글자가 아니면
   * null. 멈춤 까닭을 읽는 두 곳(화면 cause·담당 없음 판정)이 같은 방식으로 읽게 한곳에 둔다.
   */
  static String payloadRule(ObjectMapper objectMapper, String payloadJson) {
    if (payloadJson == null) {
      return null;
    }
    try {
      JsonNode rule = objectMapper.readTree(payloadJson).path("rule");
      return rule.isTextual() ? rule.asText() : null;
    } catch (Exception ex) {
      return null;
    }
  }

  /** 이벤트 payload 의 nodeRunId(방문 id) — 없거나 숫자가 아니면 null. */
  static Long visitIdOf(ObjectMapper objectMapper, RunEventRow ev) {
    JsonNode id = objectMapper.readTree(ev.payloadJson()).get("nodeRunId");
    return id != null && id.isNumber() ? id.asLong() : null;
  }

  /**
   * 이벤트가 그 방문의 담당 변경 중 「이슈 담당에서 뺀 AI 의 자동 제거」({@link #REASON_ISSUE_ASSIGNEE_REMOVED})인지(WP-2407).
   */
  static boolean isIssueAssigneeRemoval(ObjectMapper objectMapper, RunEventRow ev, long visitId) {
    if (!NODE_ASSIGNEES_CHANGED.equals(ev.type())) {
      return false;
    }
    Long visit = visitIdOf(objectMapper, ev);
    return visit != null
        && visit == visitId
        && REASON_ISSUE_ASSIGNEE_REMOVED.equals(
            objectMapper.readTree(ev.payloadJson()).path("reason").asString(null));
  }

  /**
   * 반응 없음으로 멈춘 방문의 담당 AI 가 보고·이동해 서버가 멈춤을 스스로 풂(WP-2347) — payload
   * node·nodeRunId·reason·via(REPORT|MOVE), 행위자는 그 AI. 쓰는 곳은 {@link WorkflowAgentWorkBridge}.
   */
  static final String NODE_RESUMED = "NODE_RESUMED";

  /**
   * 반응 없는 담당 AI 의 Claude 계정이 사용 한도에 닿아 멈추지 않고 한도 대기로 기록함(WP-2401) — payload
   * node·nodeRunId·agents:[{id,name,accountLabel,resetsAt}]·resetsAt(가장 이른 값, 모르면 null). 실행·방문 상태는
   * 그대로다. 쓰는 곳은 {@code WorkflowUnresponsiveService}.
   */
  static final String NODE_LIMIT_WAIT = "NODE_LIMIT_WAIT";

  /**
   * 한도 대기가 끝남(WP-2401) — payload node·nodeRunId·agents(WAIT payload 의 agents 그대로)·via(reset = 계정 풀림
   * 뒤 다시 깨움, alive = 담당이 일을 시작해 깨우지 않음). 이 이벤트 시각부터 시작 안 함·소식 없음을 다시 센다.
   */
  static final String NODE_LIMIT_CLEARED = "NODE_LIMIT_CLEARED";

  /** WAIT payload 의 대기 AI 한 명 — id 는 숫자가 아니거나 없으면 null. */
  record WaitAgent(Long id, String name) {}

  /**
   * NODE_LIMIT_WAIT payload 를 읽은 결과(WP-2401) — agents 는 배열일 때만 항목을 싣고(아니면 빈 목록), agentsNode 는
   * CLEARED payload 에 그대로 싣는 원본 배열(배열이 아니면 빈 배열), resetsAt 은 없거나 읽을 수 없으면 null.
   */
  record LimitWaitRecord(List<WaitAgent> agents, JsonNode agentsNode, Instant resetsAt) {}

  /**
   * WAIT payload 를 너그럽게 읽는 유일한 곳 — 감시 서비스(풀림 판정)와 실행 화면(대기 표시)이 같이 쓴다. 항목이 깨져도(id 없음·숫자 아님,
   * resetsAt 파싱 불가) 죽지 않고 해당 값만 null 로 둔다. payload 가 JSON 이 아니면 파싱 예외가 그대로 나가므로 호출하는 쪽이 로그·건너뛰기를
   * 정한다.
   */
  static LimitWaitRecord limitWaitOf(ObjectMapper objectMapper, RunEventRow ev) {
    JsonNode payload = objectMapper.readTree(ev.payloadJson());
    JsonNode raw = payload.path("agents");
    JsonNode agentsNode = raw.isArray() ? raw : objectMapper.createArrayNode();
    List<WaitAgent> agents = new ArrayList<>();
    for (JsonNode a : agentsNode) {
      JsonNode id = a.path("id");
      agents.add(new WaitAgent(id.isNumber() ? id.asLong() : null, a.path("name").asString()));
    }
    Instant resetsAt = null;
    JsonNode r = payload.path("resetsAt");
    if (r.isString()) {
      try {
        resetsAt = Instant.parse(r.asString());
      } catch (java.time.format.DateTimeParseException ignored) {
        // 읽을 수 없는 시각은 모르는 것으로 둔다.
      }
    }
    return new LimitWaitRecord(List.copyOf(agents), agentsNode, resetsAt);
  }

  /** 한도 대기 이벤트 종류 — 방문이 대기 중인지 가릴 때 이 둘 중 가장 최근 것을 본다. 멈춤 이벤트(SUSPEND_EVENTS)가 아니다. */
  static final List<String> LIMIT_EVENTS = List.of(NODE_LIMIT_WAIT, NODE_LIMIT_CLEARED);

  /** 이슈 닫기·삭제(WP-1986)나 조치 CANCEL 로 실행이 취소됨. 쓰는 곳은 {@link WorkflowAgentWorkBridge}. */
  static final String RUN_CANCELED = "RUN_CANCELED";

  /**
   * 멈춘 실행의 조치(WP-1986) — 다시 시도(같은 노드 새 방문), onError 로 보냄, 관리자 옮기기(override). 쓰는 곳은 {@link
   * WorkflowRecoveryService}.
   */
  static final String RETRIED = "RETRIED";

  static final String ON_ERROR_MOVED = "ON_ERROR_MOVED";
  static final String OVERRIDE_MOVED = "OVERRIDE_MOVED";

  /** 진행 중 실행을 최신 게시 버전으로 옮김(WP-2490). 쓰는 곳은 {@link WorkflowMigrationService}. */
  static final String VERSION_MIGRATED = "VERSION_MIGRATED";

  /** 기다림 타이머(WP-1987) — 한 방문이 오래 기다려 담당에게 다시 알림 / 관리자에게 알림. 쓰는 곳은 {@link WorkflowTimerService}. */
  static final String TIMER_REMIND = "TIMER_REMIND";

  static final String TIMER_ESCALATE = "TIMER_ESCALATE";

  /** node_run 상태(활성 방문). */
  static final String NODE_COMPLETED = "COMPLETED";

  /**
   * 관리자가 진행 중 노드의 담당을 바꿨다(WP-2242) — 같은 방문(node_run)의 담당만 갱신한다. payload node·nodeRunId·previous(앞
   * 담당 id 목록)·assignees(새 담당 id 목록)·actor(바꾼 사람)·commentId, actor 칸에도 바꾼 사람.
   *
   * <p>선택 칸 reason — {@link #REASON_ISSUE_ASSIGNEE_REMOVED}(WP-2407)는 사람이 바꾼 것이 아니라 이슈 담당에서 뺀 AI 가
   * 노드 담당에서 자동으로 빠졌다는 표시다. 이때 actor 는 이슈 담당을 바꾼 사람이고 commentId 는 없다(자동 제거는 의견을 남기지 않는다).
   */
  static final String NODE_ASSIGNEES_CHANGED = "NODE_ASSIGNEES_CHANGED";

  /** {@link #NODE_ASSIGNEES_CHANGED} payload reason — 이슈 담당에서 뺀 AI 가 노드 담당에서 자동으로 빠짐(WP-2407). */
  static final String REASON_ISSUE_ASSIGNEE_REMOVED = "ISSUE_ASSIGNEE_REMOVED";

  /** 빈 담당 노드 방문을 역할 구성원 담당으로 채웠다(WP-2186) — payload node·nodeRunId·assignees, actor 는 담당을 넣은 사람. */
  static final String NODE_ASSIGNEES_FILLED = "NODE_ASSIGNEES_FILLED";

  private final WorkflowRunRepository runRepository;
  private final IssueAssigneeService assigneeService;
  private final IssueCommentService commentService;
  private final IssueChangeNotifier changeNotifier;
  private final WorkflowRunChangeNotifier runChangeNotifier;
  private final ApplicationEventPublisher publisher;
  private final ObjectMapper objectMapper;

  /**
   * 의견을 이슈 댓글로 남긴다. 그려지는 글자가 없으면 의견이 없는 것으로 보고 만들지 않는다(설계 §7 「공백은 없음」) — 의견이 필요한 결과는 이미 {@code
   * MoveRules} 가 422 로 걸렀다.
   *
   * <p>담당 교체({@link #applyAssignees}) 뒤에 부른다 — 댓글 알림(COMMENTED)은 댓글을 쓸 때의 이슈 담당에게 가므로, 먼저 쓰면 빠지는 옛
   * 담당이 받고 새 담당은 받지 못한다.
   *
   * @return 만든 댓글의 id·저장된 본문(첨부 자리 표시를 바꾼 것). 만들지 않았으면 null
   */
  WrittenComment comment(long actorId, long issueId, String comment) {
    if (comment == null || !PersonNames.hasVisibleChar(comment)) {
      return null;
    }
    var saved =
        commentService.createForWorkflow(actorId, issueId, new CreateCommentRequest(comment));
    return new WrittenComment(saved.id(), saved.body());
  }

  /**
   * 저장된 의견 댓글.
   *
   * @param id 댓글 id(node_run.comment_id 로 잇는다)
   * @param body 저장된 본문 — 요청 원문과 달리 file:N 자리 표시가 실제 주소·첨부 이름으로 바뀌어 있다
   */
  record WrittenComment(long id, String body) {}

  /**
   * 이슈 담당을 바꾼다. 바뀌는 것이 없어도 이슈 갱신 알림(SSE)을 한 번 낸다 — 단계 화면을 새로 그리게(설계 §9). 바뀌면 {@code
   * applyWorkflowChange} 가 같은 알림을 한 번 내므로 여기서 또 내지 않는다(이동 하나에 SSE 한 번).
   *
   * <p>add 는 지금 담당이 아닌 사람, remove 는 지금 담당인 사람만 넘긴다(부르는 쪽이 지금 담당 C 로 계산) — 그래서 이 판정이 {@code
   * applyWorkflowChange} 의 실제 diff 와 같고, 둘은 겹치지 않는다.
   *
   * @param actorId 바꾼 사람 — 시스템 시작(일정 트리거, WP-2185)이면 null 이라 담당 지정자·이력 행위자가 비어 「시스템」으로 남는다
   */
  void applyAssignees(
      Long actorId, ProjectRow project, IssueRow issue, Set<Long> add, Set<Long> remove) {
    if (add.isEmpty() && remove.isEmpty()) {
      changeNotifier.updatedWithoutTouch(project, issue.number(), issue.id(), actorId);
      return;
    }
    assigneeService.applyWorkflowChange(actorId, project, issue, add, remove);
  }

  /**
   * 들어갈 노드들의 계획.
   *
   * @param startKey 시작이면 start 노드 키(COMPLETED 방문으로 먼저 남긴다), 이동이면 null
   * @param returnTo 떠나는 노드의 returnTo — 이 노드로 들어가는 방문은 되돌림(via_return)이다
   * @param stopAssignees 머무는 노드의 담당
   * @param stopWorkflowAssigned 그중 워크플로우가 넣은 사람
   * @param failedAssignees 연쇄 한도를 넘었을 때 FAILED 방문에 옮겨 적을 담당(떠난 노드의 것, 시작이면 매치된 사람)
   * @param failedWorkflowAssigned 위의 workflow_assigned_ids
   * @param notifiedIds 이번 담당 변경({@link #applyAssignees} 의 add)으로 이미 ASSIGNED 알림을 받은 사람 — 진입 이벤트에 실어
   *     깨우기 알림이 겹치지 않게 한다(WP-1986)
   * @param question 질문 글(의견)을 실제로 올린 질문 이동(ask 결과)으로 들어온 진입인가(WP-2267) — 참일 때만 「차례가 됐다」 알림을 그 질문 글의
   *     AI_QUESTION 에 맡기고 건너뛴다. 의견 없는 ask·관리자 옮기기·onError·시작 등은 질문 글이 없으므로 거짓이다. AI_QUESTION 은 「답변
   *     필요」 설정 줄을 따르므로 그 줄만 끈 사람은 이 진입에서 알림을 받지 않는다(받아들인 차이)
   * @param retry 조치 다시 시도(RETRY)의 진입인지 — 참이면 이번 첫 방문(머무는 노드, 연쇄 한도 다시 시도면 첫 자동 노드)을 방문 수에 세지 않는다(설계
   *     §5-5). {@code WorkflowRecoveryService.retry} 만 켠다(코드 리뷰 nit — 방문 순서로 짐작하면 같은 노드로의
   *     onError·옮기기도 다시 시도로 보여 maxVisits 를 피했다)
   * @param viaOnError 멈춘 실행의 조치 「onError 로 보냄」의 진입인지(WP-2267 리뷰 후속) — 들어갈 노드를 행위자가 아니라 정의(onError)가
   *     정해서, 자동 통과처럼 그 노드의 담당이 행위자와 같아도 차례 알림에서 빼지 않는다
   * @param handoff 이 진입을 넘긴 앞 노드·결과의 이름(WP-2711) — 이동({@code WorkflowRunService#move})만 채우고
   *     시작·복구·다시 시도·옮기기 등은 null(앞 노드를 모른다). 넘겨받는 외부 AI 의 작업 행 note 문구({@link WorkflowHandoffNote})를
   *     만드는 재료다
   */
  record Entry(
      long runId,
      long issueId,
      WorkflowModel model,
      List<NodeRunRow> existing,
      String startKey,
      String returnTo,
      Route route,
      List<Long> stopAssignees,
      List<Long> stopWorkflowAssigned,
      List<Long> failedAssignees,
      List<Long> failedWorkflowAssigned,
      Long actorId,
      Instant now,
      Set<Long> notifiedIds,
      boolean retry,
      boolean question,
      boolean viaOnError,
      Handoff handoff) {

    /** 넘긴 경로가 없는 진입(시작·복구·다시 시도·옮기기·onError) — handoff 는 null. 이동만 18개 인자 생성자로 직접 채운다. */
    Entry(
        long runId,
        long issueId,
        WorkflowModel model,
        List<NodeRunRow> existing,
        String startKey,
        String returnTo,
        Route route,
        List<Long> stopAssignees,
        List<Long> stopWorkflowAssigned,
        List<Long> failedAssignees,
        List<Long> failedWorkflowAssigned,
        Long actorId,
        Instant now,
        Set<Long> notifiedIds,
        boolean retry,
        boolean question,
        boolean viaOnError) {
      this(
          runId,
          issueId,
          model,
          existing,
          startKey,
          returnTo,
          route,
          stopAssignees,
          stopWorkflowAssigned,
          failedAssignees,
          failedWorkflowAssigned,
          actorId,
          now,
          notifiedIds,
          retry,
          question,
          viaOnError,
          null);
    }

    /** onError 조치가 아닌 진입(시작·이동·옮기기·다시 시도) — viaOnError 는 거짓. */
    Entry(
        long runId,
        long issueId,
        WorkflowModel model,
        List<NodeRunRow> existing,
        String startKey,
        String returnTo,
        Route route,
        List<Long> stopAssignees,
        List<Long> stopWorkflowAssigned,
        List<Long> failedAssignees,
        List<Long> failedWorkflowAssigned,
        Long actorId,
        Instant now,
        Set<Long> notifiedIds,
        boolean retry,
        boolean question) {
      this(
          runId,
          issueId,
          model,
          existing,
          startKey,
          returnTo,
          route,
          stopAssignees,
          stopWorkflowAssigned,
          failedAssignees,
          failedWorkflowAssigned,
          actorId,
          now,
          notifiedIds,
          retry,
          question,
          false);
    }

    /**
     * 질문 이동 여부가 없는 진입(시작·옮기기·다시 시도) — question·viaOnError 는 거짓. onError 조치는 정식 생성자로 viaOnError 를
     * 켠다.
     */
    Entry(
        long runId,
        long issueId,
        WorkflowModel model,
        List<NodeRunRow> existing,
        String startKey,
        String returnTo,
        Route route,
        List<Long> stopAssignees,
        List<Long> stopWorkflowAssigned,
        List<Long> failedAssignees,
        List<Long> failedWorkflowAssigned,
        Long actorId,
        Instant now,
        Set<Long> notifiedIds,
        boolean retry) {
      this(
          runId,
          issueId,
          model,
          existing,
          startKey,
          returnTo,
          route,
          stopAssignees,
          stopWorkflowAssigned,
          failedAssignees,
          failedWorkflowAssigned,
          actorId,
          now,
          notifiedIds,
          retry,
          false);
    }

    /** 다시 시도가 아닌 진입(시작·이동·옮기기) — onError 조치는 정식 생성자로 viaOnError 를 켠다. */
    Entry(
        long runId,
        long issueId,
        WorkflowModel model,
        List<NodeRunRow> existing,
        String startKey,
        String returnTo,
        Route route,
        List<Long> stopAssignees,
        List<Long> stopWorkflowAssigned,
        List<Long> failedAssignees,
        List<Long> failedWorkflowAssigned,
        Long actorId,
        Instant now,
        Set<Long> notifiedIds) {
      this(
          runId,
          issueId,
          model,
          existing,
          startKey,
          returnTo,
          route,
          stopAssignees,
          stopWorkflowAssigned,
          failedAssignees,
          failedWorkflowAssigned,
          actorId,
          now,
          notifiedIds,
          false);
    }

    /** 이미 알림 받은 사람이 없는 진입(담당 변경 없음) — notifiedIds 가 생기기 전 호출부 호환. */
    Entry(
        long runId,
        long issueId,
        WorkflowModel model,
        List<NodeRunRow> existing,
        String startKey,
        String returnTo,
        Route route,
        List<Long> stopAssignees,
        List<Long> stopWorkflowAssigned,
        List<Long> failedAssignees,
        List<Long> failedWorkflowAssigned,
        Long actorId,
        Instant now) {
      this(
          runId,
          issueId,
          model,
          existing,
          startKey,
          returnTo,
          route,
          stopAssignees,
          stopWorkflowAssigned,
          failedAssignees,
          failedWorkflowAssigned,
          actorId,
          now,
          Set.of());
    }
  }

  /**
   * 이동이 떠난 노드·결과의 이름(WP-2711) — 모르는 쪽은 null. 노드 이름은 정의에 이름이 없으면 호출부가 키로 채우고, 결과 이름은 {@link
   * #outcomeLabel} 이 정한다.
   *
   * @param fromNodeName 떠난 노드 이름
   * @param outcomeName 고른 결과 이름(null 이면 note 에서 괄호 부분을 뺀다)
   */
  record Handoff(String fromNodeName, String outcomeName) {}

  /**
   * 노드에 들어간다 — 지나는 자동 노드는 COMPLETED(entered=left), 머무는 노드는 ACTIVE, end 는 COMPLETED, 한도를 넘었으면 멈춘 자동
   * 노드에 FAILED. 실행 이벤트와 도메인 이벤트도 여기서 낸다(머무는 task 에 NodeEntered, end 에 RunEnded, 방문 한도에
   * VisitLimitReached).
   *
   * @return 머무는 노드에 연 방문 id — 머물지 않으면(연쇄 한도·end) null. 복구 옮기기의 질문 글이 이 방문과 짝지어지게 이벤트에 남긴다(WP-3084
   *     리뷰 후속)
   */
  Long enter(Entry e) {
    Map<String, Integer> visits = new HashMap<>();
    Map<String, Integer> forward = new HashMap<>();
    List<NodeRunRow> existing = e.existing();
    Set<Long> retriedStops = retriedStopVisitIds(e.runId(), existing);
    for (int i = 0; i < existing.size(); i++) {
      NodeRunRow r = existing.get(i);
      visits.merge(r.nodeKey(), 1, Integer::sum);
      if (!r.viaReturn() && !isRetryVisit(r, i == 0 ? null : existing.get(i - 1), retriedStops)) {
        forward.merge(r.nodeKey(), 1, Integer::sum);
      }
    }
    if (e.startKey() != null) {
      passAuto(e, e.startKey(), visits, forward, false);
    }
    // 다시 시도 표시는 이번 첫 방문에만 — 연쇄 한도 다시 시도는 멈춘 decision 부터 다시 지나므로 첫 자동 노드, 그 밖은 머무는 노드다.
    boolean first = true;
    for (Step step : e.route().passed()) {
      passAuto(e, step.nodeKey(), visits, forward, first && e.retry());
      first = false;
      event(e, AUTO_MOVED, map("from", step.nodeKey(), "to", step.to()), null);
    }

    String stop = e.route().stopNode();
    Node node = e.model().nodes().get(stop);
    boolean viaReturn = stop.equals(e.returnTo());
    int visitNo = visits.merge(stop, 1, Integer::sum);
    if (e.route().limitExceeded()) {
      // 연쇄 한도 초과 — 이슈 담당은 그대로 두고, 조치 뒤 뺄 수 있게 떠난 노드의 담당을 FAILED 방문에 옮겨 적는다(설계 §8).
      runRepository.insertClosedNodeRun(
          e.runId(),
          stop,
          visitNo,
          RunState.NODE_FAILED,
          e.failedAssignees(),
          e.failedWorkflowAssigned(),
          viaReturn,
          "자동 이동이 " + e.route().passed().size() + "단계를 넘어 멈췄습니다. 정의의 decision 연결을 확인해 주세요.",
          e.now());
      event(e, AUTO_LIMIT, map("node", stop, "steps", e.route().passed().size()), null);
      return null;
    }
    if ("end".equals(node.type())) {
      runRepository.insertClosedNodeRun(
          e.runId(), stop, visitNo, NODE_COMPLETED, List.of(), List.of(), viaReturn, null, e.now());
      event(e, RUN_COMPLETED, map("node", stop), null);
      TenantEvents.publishIfTenant(
          publisher,
          WorkflowRunEnded.class,
          "runId",
          e.runId(),
          tenantId -> new WorkflowRunEnded(tenantId, e.runId(), e.issueId(), RunState.COMPLETED));
      return null;
    }
    NodeRunRow entered =
        runRepository.insertNodeRun(
            e.runId(),
            stop,
            visitNo,
            RunState.NODE_ACTIVE,
            e.stopAssignees(),
            e.stopWorkflowAssigned(),
            viaReturn,
            e.now());
    boolean retry = e.route().passed().isEmpty() && e.retry();
    if (!retry) {
      checkVisitLimit(e, node, viaReturn, forward, e.actorId());
    }
    nodeEntered(
        e.runId(),
        e.issueId(),
        stop,
        node.type(),
        e.stopAssignees(),
        e.actorId(),
        e.notifiedIds(),
        // 사람 노드이고 질문 글이 올라간 질문 이동으로 들어온 게 아니면 차례 알림 대상(WP-2267) — 그 질문 이동은 AI_QUESTION 이 알린다
        NodeTypes.HUMAN_TASK.equals(node.type()) && !e.question(),
        // 행위자가 곧장 고른 노드만 행위자를 차례 알림에서 뺀다(WP-2267 리뷰 후속) — 자동 노드(decision)를 지났거나 onError 로 보낸 노드는
        // 행위자가 고른 게 아니라서 그 담당이 행위자여도 알린다. 시작이 곧장 닿은 노드는 이동과 같게 행위자가 일으킨 것으로 본다
        e.route().passed().isEmpty() && !e.viaOnError(),
        // WP-2711: 넘겨받는 외부 AI 의 작업 행 note — 「앞 노드(결과) → 지금 노드」. 지금 노드 이름은 정의의 이름(없으면 키)이다.
        // AI 노드만 받는 note 라 다른 노드는 만들지 않는다.
        NodeTypes.AGENT_TASK.equals(node.type()) ? handoffNote(e, node) : null);
    // 저장소가 행을 돌려주지 않는 경우(단위 테스트의 목 등)는 짝지을 방문을 모르는 것으로 본다.
    return entered == null ? null : entered.id();
  }

  /** 진입한 AI 노드에 남길 「앞 노드(결과) → 지금 노드」 문구(WP-2711) — 앞 노드를 모르는 진입(handoff 없음)은 「→ 지금 노드」. */
  private static String handoffNote(Entry e, Node node) {
    String to = WorkflowMigrationCheck.nodeName(node, node.key());
    var h = e.handoff();
    return h == null
        ? WorkflowHandoffNote.arrivedAt(to)
        : WorkflowHandoffNote.of(h.fromNodeName(), h.outcomeName(), to);
  }

  /**
   * 「넘어온 경로」 note 의 괄호 안에 쓸 결과 이름(WP-2711) — 정의의 이름, 이름이 없으면 예약 결과(질문·답변·조치)의 기본 이름, 그 밖은 null.
   *
   * <p>왜 키로 대신하지 않나: 이름 없는 결과의 키는 영문 식별자라(예: {@code answered}) 「질문(answered) → 작업」처럼 사람이 읽는 note 에
   * 그대로 드러난다(WP-2711 리뷰 후속). null 이면 {@link WorkflowHandoffNote#of} 가 괄호 부분을 빼고 「앞 노드 → 지금 노드」로 쓴다.
   */
  static String outcomeLabel(WorkflowModel.Outcome outcome) {
    String name = outcome.name();
    return name == null || name.isBlank()
        ? WorkflowDisplayNames.reservedOutcomeName(outcome.key())
        : name;
  }

  /** 담당 바꾸기로 새로 들어온 사람 노드 담당에게 ASSIGNED 알림을 커밋 뒤에 내도록 도메인 이벤트를 낸다(WP-2242). */
  void assigneesChanged(long issueId, List<Long> recipientIds, Long actorId) {
    TenantEvents.publishIfTenant(
        publisher,
        WorkflowAssigneesChanged.class,
        "issueId",
        issueId,
        tenantId -> new WorkflowAssigneesChanged(tenantId, issueId, recipientIds, actorId));
  }

  /**
   * 머무는 노드의 진입 도메인 이벤트를 낸다 — 노드 진입({@link #enter})과 빈 담당 노드 채우기({@code
   * WorkflowRunService#fillEmptyNode}, WP-2186)가 같은 이벤트 모양으로 깨우게 한 곳에 둔다(필드가 늘어도 두 곳이 어긋나지 않게).
   *
   * @param notifiedIds 이번 담당 변경으로 이미 ASSIGNED 알림을 받은 사람 — 깨우기 알림이 겹치지 않게 한다
   * @param turnNotice 담당 사람에게 「차례가 됐다」 알림을 보낼 진입인가 — 사람 노드이고 질문 글이 올라간 질문 이동이 아닐 때 참(WP-2267). 그 질문
   *     이동은 AI_QUESTION 이 알려서 겹치지 않게 거짓이다
   * @param actorMoved 행위자가 이 노드로 곧장 옮겼는가 — 참일 때만 차례 알림에서 행위자를 뺀다(WP-2267 리뷰 후속)
   * @param handoffNote 넘겨받는 외부 AI 의 작업 행 note 로 쓸 「넘어온 경로」 문구(WP-2711, 없으면 null)
   */
  void nodeEntered(
      long runId,
      long issueId,
      String nodeKey,
      String nodeType,
      List<Long> assigneeIds,
      Long actorId,
      Set<Long> notifiedIds,
      boolean turnNotice,
      boolean actorMoved,
      String handoffNote) {
    TenantEvents.publishIfTenant(
        publisher,
        WorkflowNodeEntered.class,
        "runId",
        runId,
        tenantId ->
            new WorkflowNodeEntered(
                tenantId,
                runId,
                issueId,
                nodeKey,
                nodeType,
                assigneeIds,
                actorId,
                notifiedIds,
                turnNotice,
                actorMoved,
                handoffNote));
  }

  /** 머물지 않는 자동 노드(start·decision) 방문 — COMPLETED 로 들어가고 바로 나온다. */
  private void passAuto(
      Entry e,
      String key,
      Map<String, Integer> visits,
      Map<String, Integer> forward,
      boolean retry) {
    boolean viaReturn = key.equals(e.returnTo());
    int visitNo = visits.merge(key, 1, Integer::sum);
    runRepository.insertClosedNodeRun(
        e.runId(), key, visitNo, NODE_COMPLETED, List.of(), List.of(), viaReturn, null, e.now());
    // 자동 단계라 실행 이벤트의 actor_id 는 null(클래스 Javadoc 규칙). 게시 검증기는 start·decision 에 maxVisits 를 받지 않지만,
    // 저장 모델이 검증을 거치지 않았을 때도 규칙이 어긋나지 않게 둔다.
    if (!retry) {
      checkVisitLimit(e, e.model().nodes().get(key), viaReturn, forward, null);
    }
  }

  /**
   * 지난 방문이 다시 시도(조치 RETRY)로 연 것인지 — 바로 앞 방문이 같은 노드의 멈춘 방문이고, 그 방문이 실행 이벤트 {@code RETRIED} 의
   * nodeRunId 다. 다시 시도는 되돌림이 아니라 방문 수(maxVisits)에 세지 않는다(설계 §5-5). 방문 행에 표시 칸이 없어(마이그레이션 없음) 조치가 남긴
   * 이벤트를 명시 표시로 쓴다 — 방문 순서만으로 짐작하면 같은 노드로의 onError·관리자 옮기기도 다시 시도로 보여 한도를 피했다(코드 리뷰 nit). 조치는 멈춘
   * 방문을 닫자마자 같은 노드의 새 방문을 넣으므로 그 둘은 붙어 있다.
   *
   * @param retriedStops 다시 시도가 닫은 멈춘 방문 id({@link #retriedStopVisitIds})
   */
  static boolean isRetryVisit(NodeRunRow row, NodeRunRow previous, Set<Long> retriedStops) {
    return previous != null
        && retriedStops.contains(previous.id())
        && previous.nodeKey().equals(row.nodeKey());
  }

  /**
   * 담당 바꾸기({@link #NODE_ASSIGNEES_CHANGED})로 그 방문에 새로 들어온 담당 — 이슈 담당이 아니어도 노드 담당으로 맡은 사람이다. 다시 시도가
   * 멈춘 동안 이슈에서 빠진 사람과 가리도록 쓴다(WP-2242). 이벤트마다 바뀐 뒤 담당에서 바꾸기 전 담당(previous)을 뺀 사람만 모은다 — 바꾸기 전부터 있던
   * 담당까지 모으면 멈춘 동안 이슈에서 뺀 기존 담당을 다시 시도가 되살린다. 바뀐 적이 없으면 빈 집합.
   */
  Set<Long> reassignedAssignees(long runId, long nodeRunId) {
    Set<Long> ids = new HashSet<>();
    for (AssigneeDelta d : visitAssigneeDeltas(runId, nodeRunId, null)) {
      d.after().stream().filter(a -> !d.before().contains(a)).forEach(ids::add);
    }
    return ids;
  }

  /**
   * 이슈 담당에서 빠지며 그 방문의 노드 담당에서도 자동으로 빠진 사람(WP-2407) — {@link #NODE_ASSIGNEES_CHANGED} 중 reason 이
   * {@link #REASON_ISSUE_ASSIGNEE_REMOVED} 인 이벤트마다 (바꾸기 전 담당 − 바뀐 뒤 담당)의 합집합. 다시 시도가 「모두 이슈에서 빠져 맡길
   * 사람이 없음」을 알아보는 데 쓴다 — 제거가 방문 담당을 비우면 방문 담당만 봐서는 처음부터 비어 있던 노드와 가려지지 않는다. 그런 이벤트가 없으면 빈 집합.
   */
  Set<Long> removedFromIssue(long runId, long nodeRunId) {
    Set<Long> ids = new HashSet<>();
    for (AssigneeDelta d : visitAssigneeDeltas(runId, nodeRunId, REASON_ISSUE_ASSIGNEE_REMOVED)) {
      d.before().stream().filter(a -> !d.after().contains(a)).forEach(ids::add);
    }
    return ids;
  }

  /** 담당 변경 이벤트 하나의 바꾸기 전 담당(before)과 바뀐 뒤 담당(after) — 칸이 없으면 빈 집합. */
  private record AssigneeDelta(Set<Long> before, Set<Long> after) {}

  /**
   * 그 방문({@code nodeRunId})의 {@link #NODE_ASSIGNEES_CHANGED} 이벤트를 오래된 순으로 (앞 담당, 뒤 담당)으로 푼다. {@code
   * reason} 이 null 이 아니면 payload reason 이 같은 이벤트만. 두 스캐너({@link #reassignedAssignees}·{@link
   * #removedFromIssue})가 같은 파싱을 쓰게 한곳에 둔다.
   */
  private List<AssigneeDelta> visitAssigneeDeltas(long runId, long nodeRunId, String reason) {
    List<AssigneeDelta> out = new ArrayList<>();
    for (RunEventRow ev : runRepository.findEvents(runId, NODE_ASSIGNEES_CHANGED)) {
      JsonNode payload = objectMapper.readTree(ev.payloadJson());
      Long visit = visitIdOf(objectMapper, ev);
      if (visit == null || visit != nodeRunId) {
        continue;
      }
      if (reason != null && !reason.equals(payload.path("reason").asString(null))) {
        continue;
      }
      out.add(new AssigneeDelta(idsOf(payload.get("previous")), idsOf(payload.get("assignees"))));
    }
    return out;
  }

  /**
   * 그 방문({@code nodeRunId})의 담당이 바뀌기 전(previous)에 있던 사람 전부(WP-3028) — 다시 나누기가 「이 방문의 담당 이력」으로 돌아온
   * 방문을 가를 때 쓴다. 바뀐 적이 없으면 빈 집합.
   */
  Set<Long> visitPreviousAssignees(long runId, long nodeRunId) {
    Set<Long> out = new HashSet<>();
    visitAssigneeDeltas(runId, nodeRunId, null).forEach(d -> out.addAll(d.before()));
    return out;
  }

  /** id 배열 노드를 집합으로 — 노드가 없으면 빈 집합. */
  private static Set<Long> idsOf(JsonNode array) {
    Set<Long> ids = new HashSet<>();
    if (array != null) {
      array.forEach(a -> ids.add(a.asLong()));
    }
    return ids;
  }

  /**
   * 다시 시도가 닫은 멈춘 방문 id — 실행 이벤트 {@code RETRIED} 의 nodeRunId. 멈춘(FAILED) 방문이 없으면 다시 시도도 없었으므로 이벤트를
   * 읽지 않고, 읽을 때도 RETRIED 만 SQL 로 걸러 읽는다(이동마다 이벤트 전체를 읽지 않게).
   */
  private Set<Long> retriedStopVisitIds(long runId, List<NodeRunRow> existing) {
    if (existing.stream().noneMatch(r -> RunState.NODE_FAILED.equals(r.status()))) {
      return Set.of();
    }
    Set<Long> ids = new HashSet<>();
    for (RunEventRow ev : runRepository.findEvents(runId, RETRIED)) {
      Long id = visitIdOf(objectMapper, ev);
      if (id != null) {
        ids.add(id);
      }
    }
    return ids;
  }

  /**
   * 되돌림이 아닌 방문 수(이번 포함)가 maxVisits 이상이면 이동은 그대로 하고 알린다(설계 §10 — 「3 이면 세 번째」). 되돌림 방문은 세지 않는다.
   *
   * @param eventActorId 실행 이벤트 actor_id — 머무는 노드면 요청자, 자동으로 지난 노드면 null. 알림 행위자는 늘 이동을 일으킨 사람
   */
  private void checkVisitLimit(
      Entry e, Node node, boolean viaReturn, Map<String, Integer> forward, Long eventActorId) {
    if (node == null || viaReturn) {
      return;
    }
    int count = forward.merge(node.key(), 1, Integer::sum);
    if (node.maxVisits() == null || count < node.maxVisits()) {
      return;
    }
    event(
        e,
        VISIT_LIMIT,
        map("node", node.key(), "visits", count, "maxVisits", node.maxVisits()),
        eventActorId);
    TenantEvents.publishIfTenant(
        publisher,
        WorkflowVisitLimitReached.class,
        "runId",
        e.runId(),
        tenantId ->
            new WorkflowVisitLimitReached(
                tenantId, e.runId(), e.issueId(), node.key(), count, e.actorId()));
  }

  /** 실행 이벤트 한 줄 — 쌓은 이벤트 id 를 돌려준다. */
  long event(long runId, String type, Map<String, Object> payload, Long actorId, Instant at) {
    long id = runRepository.insertEvent(runId, type, json(payload), actorId, at);
    // WP-2289: 실행 화면 실시간 갱신 — 시작은 created, 나머지는 updated. 같은 트랜잭션 여러 줄은 실행당 1건으로 합쳐진다.
    if (RUN_STARTED.equals(type)) {
      runChangeNotifier.created(runId);
    } else {
      runChangeNotifier.changed(runId);
    }
    return id;
  }

  private void event(Entry e, String type, Map<String, Object> payload, Long actorId) {
    event(e.runId(), type, payload, actorId, e.now());
  }

  /** JSON 글로(응답과 같은 매퍼). */
  String json(Object value) {
    return objectMapper.writeValueAsString(value);
  }

  /** 순서를 지킨 이벤트 내용 맵(키·값 번갈아). */
  static Map<String, Object> map(Object... pairs) {
    Map<String, Object> m = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      m.put((String) pairs[i], pairs[i + 1]);
    }
    return m;
  }
}
