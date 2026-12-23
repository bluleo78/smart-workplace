package com.workplace.issue.service;

import static com.workplace.issue.service.SearchParams.csv;
import static com.workplace.issue.service.SearchParams.trimToNull;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.dto.AiTaskCounts;
import com.workplace.issue.dto.AiTaskFamily;
import com.workplace.issue.dto.AiTaskGroup;
import com.workplace.issue.dto.AiTaskPageCursor;
import com.workplace.issue.dto.AiTaskProject;
import com.workplace.issue.dto.IssueRecurrenceSummary;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueSearchResponse;
import com.workplace.issue.dto.WorkflowSuspendedView;
import com.workplace.issue.dto.WorkflowTurnView;
import com.workplace.issue.repository.AiTaskRepository;
import com.workplace.issue.repository.AiTaskRepository.AiTaskQuery;
import com.workplace.issue.repository.AiTaskRepository.AiTaskRow;
import com.workplace.issue.repository.IssueRecurrenceRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.dto.IssueWorkflowView;
import com.workplace.issue.workflow.repository.HumanTurnRow;
import com.workplace.issue.workflow.repository.SuspendedRunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * AI 위임 작업 목록·건수(WP-377 §5.2). 쿼리 파라미터를 {@link AiTaskQuery} 로 정규화해 {@link AiTaskRepository} 로 조회하고,
 * 항목은 이슈 목록과 같은 응답 모양({@link IssueSearchService#assembleItems})으로 조립한 뒤 에픽 묶음 정보(aiGroup, WP-375)를
 * 붙인다. /me/issues 의 (updated_at, id) 커서로는 묶음 단위 급한 순 정렬을 넘길 수 없어 전용 커서({@link AiTaskPageCursor})를
 * 쓴다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AiTaskSearchService {

  private final AiTaskRepository aiTaskRepository;
  private final IssueSearchService issueSearchService;
  private final ProjectRepository projectRepository;
  private final IssueRepository issueRepository;
  private final AgentWorkService agentWorkService;
  // WP-989 행의 반복 요약 — 페이지 이슈들의 반복 행을 한 번에 읽는다.
  private final IssueRecurrenceRepository recurrenceRepository;
  // WP-2265 사람 차례 — 페이지 이슈들의 활성 실행 위치를 한 번에 읽고, 방문 담당을 사용자 요약으로 푼다.
  private final WorkflowRunRepository workflowRunRepository;
  private final UserRepository userRepository;

  /**
   * 프로젝트 → 에픽 묶음 단위 급한 순 한 페이지(WP-375, WP-426). 다음 커서({@link AiTaskPageCursor})는 마지막 행의 정렬 키와 지금까지
   * 준 id 를 담고, 에픽 묶음 행에는 aiGroup 을, 모든 행에는 프로젝트 머리용 aiProject 를 싣는다.
   */
  public IssueSearchResponse search(long callerId, Map<String, String> params) {
    AiTaskQuery query = parse(params);
    List<AiTaskRow> rows = aiTaskRepository.search(callerId, query);
    List<IssueRow> issueRows = rows.stream().map(AiTaskRow::row).toList();
    // 횡단 조회라 projectId → key 를 한 번에 해석한다.
    List<Long> projectIds = issueRows.stream().map(IssueRow::projectId).distinct().toList();
    var keyById = projectRepository.keysByIds(projectIds);
    // 프로젝트 머리(WP-426)용 이름 — 키와 같은 id 목록으로 한 번에 해석한다.
    var nameById = projectRepository.namesByIds(projectIds);
    // assembleItems 는 입력 순서를 보존한다 — rows 와 같은 인덱스로 묶음 정보를 붙인다.
    var items =
        withEndedWork(
            issueSearchService.assembleItems(
                callerId, issueRows, pid -> keyById.getOrDefault(pid, "")),
            rows);

    // 에픽 묶음의 하위 진행(└ n/m) — 에픽 행이 이 페이지에 없어도 머리에 그릴 수 있게 묶음 키(에픽 id)로 한 번에 센다.
    List<Long> epicIds =
        rows.stream()
            .filter(r -> r.epicNumber() != null)
            .map(AiTaskRow::groupKey)
            .distinct()
            .toList();
    var childCount = issueRepository.countChildrenByParentIds(epicIds);
    var childDone = issueRepository.countDoneChildrenByParentIds(epicIds);
    // WP-989 반복 AI 작업 — 반복 행이 있는 이슈만 키가 있다(없으면 행에 recurrence 를 싣지 않는다).
    var recurrences =
        recurrenceRepository.findByIssueIds(issueRows.stream().map(IssueRow::id).toList());
    var turns = workflowTurns(callerId, query.all(), items);
    // WP-2362 조치 필요 — 멈춘 실행의 지점·까닭을 같은 범위 거름으로 싣는다.
    var suspended = workflowSuspended(callerId, query.all(), items);
    List<IssueResponse> withGroups = new ArrayList<>(items.size());
    for (int i = 0; i < items.size(); i++) {
      AiTaskRow r = rows.get(i);
      // 에픽 번호가 없으면 프로젝트의 「에픽 없음」 묶음(WP-1211) — 모든 행이 머리 줄 하나 아래에 놓인다.
      AiTaskFamily family = familyOf(r);
      AiTaskGroup g =
          r.epicNumber() == null
              ? AiTaskGroup.noEpic(r.groupSize(), family)
              : new AiTaskGroup(
                  r.epicNumber(),
                  r.groupSize(),
                  childCount.getOrDefault(r.groupKey(), 0),
                  childDone.getOrDefault(r.groupKey(), 0),
                  family);
      // 이름이 없으면(이론상 없음 — 활성 프로젝트만 조회됨) 키로 대신한다(웹 밖 소비자도 빈 머리를 받지 않게). size 는 필터 후 그 프로젝트 행 수.
      String pName =
          nameById.getOrDefault(r.row().projectId(), keyById.getOrDefault(r.row().projectId(), ""));
      var rec = recurrences.get(r.row().id());
      withGroups.add(
          items
              .get(i)
              .withWorkflowTurn(turns.get(r.row().id()))
              .withWorkflowSuspended(suspended.get(r.row().id()))
              .withAiGroup(g)
              .withAiProject(new AiTaskProject(pName, r.projectSize()))
              .withRecurrence(
                  rec == null
                      ? null
                      : new IssueRecurrenceSummary(
                          rec.rrule(),
                          IssueRecurrenceRules.formatTime(rec.runTime()),
                          rec.enabled())));
    }

    // 기존 이슈 검색과 같은 규칙 — 꽉 찬 페이지면 다음이 있다고 본다(마지막 페이지가 정확히 size 면 빈 페이지 한 번 더).
    String nextCursor = null;
    boolean hasMore = false;
    if (!rows.isEmpty() && rows.size() >= query.size()) {
      AiTaskRow last = rows.get(rows.size() - 1);
      // 다음 커서에는 지금까지 준 id 를 모두 담는다(WP-3363) — 이어 받는 중 정렬이 바뀌어도 빠짐·중복이 없다.
      List<Long> pageIds = issueRows.stream().map(IssueRow::id).toList();
      nextCursor = AiTaskPageCursor.next(query.cursor(), last.toCursor(), pageIds).encode();
      hasMore = true;
    }
    return new IssueSearchResponse(withGroups, nextCursor, hasMore);
  }

  /**
   * 사람 차례(WP-2265) — 페이지 이슈들 중 활성 실행의 지금 노드가 사람 노드인 이슈의 {@link WorkflowTurnView}. 노드 이름이 없으면 key 로
   * 대신하고, 담당은 한 번에 읽은 사용자 요약이다(없는 사용자는 건너뜀). 목록 쿼리의 사람 차례 범위와 같게 — 전체 범위가 아니면 내 이슈(보고자·담당)이거나 내가 그
   * 노드 담당일 때만 싣는다(범위 밖 차례가 배지로 새지 않게).
   */
  private Map<Long, WorkflowTurnView> workflowTurns(
      long callerId, boolean all, List<IssueResponse> items) {
    Map<Long, IssueResponse> byId = new HashMap<>();
    for (IssueResponse it : items) byId.put(it.id(), it);
    Map<Long, HumanTurnRow> rows =
        new HashMap<>(workflowRunRepository.findHumanTurnsByIssueIds(List.copyOf(byId.keySet())));
    if (!all) {
      rows.entrySet()
          .removeIf(
              e -> !inCallerScope(callerId, byId.get(e.getKey()), e.getValue().assigneeIds()));
    }
    if (rows.isEmpty()) return Map.of();
    List<Long> userIds =
        rows.values().stream().flatMap(t -> t.assigneeIds().stream()).distinct().toList();
    Map<Long, UserSummary> users = new HashMap<>();
    for (UserResponse u : userRepository.findByIds(userIds)) users.put(u.id(), u.toSummary());
    Map<Long, WorkflowTurnView> out = new HashMap<>();
    rows.forEach(
        (issueId, t) ->
            out.put(
                issueId,
                new WorkflowTurnView(
                    t.nodeKey(),
                    t.nodeName() == null ? t.nodeKey() : t.nodeName(),
                    t.assigneeIds().stream().map(users::get).filter(Objects::nonNull).toList(),
                    t.enteredAt(),
                    t.asking())));
    return out;
  }

  /**
   * 「나와 관련」 범위 판정 — 내 이슈(보고자·담당)이거나 내가 그 방문 담당. 사람 차례·조치 필요 모두 목록 쿼리의 범위 조건(issueMine 또는 방문 담당)과 같은
   * 기준이다.
   */
  private static boolean inCallerScope(long callerId, IssueResponse it, List<Long> visitAssignees) {
    boolean mine =
        it.reporterId() != null && it.reporterId() == callerId
            || it.assignees().stream().anyMatch(a -> a.id() == callerId);
    return mine || visitAssignees.contains(callerId);
  }

  /**
   * 조치 필요(WP-2362) — 페이지 이슈들 중 실행이 SUSPENDED 인 이슈의 {@link WorkflowSuspendedView}. 노드 이름이 없으면 key 로
   * 대신하고, 멈춘 방문의 담당 사용자도 싣는다(담당 칸용). 목록 쿼리의 조치 필요 범위와 같게 — 전체 범위가 아니면 내 이슈이거나 내가 그 방문 담당일 때만 싣는다(범위
   * 밖 멈춤이 새지 않게).
   */
  private Map<Long, WorkflowSuspendedView> workflowSuspended(
      long callerId, boolean all, List<IssueResponse> items) {
    Map<Long, IssueResponse> byId = new HashMap<>();
    for (IssueResponse it : items) byId.put(it.id(), it);
    Map<Long, SuspendedRunRow> rows =
        new HashMap<>(workflowRunRepository.findSuspendedByIssueIds(List.copyOf(byId.keySet())));
    if (!all) {
      rows.entrySet()
          .removeIf(
              e -> !inCallerScope(callerId, byId.get(e.getKey()), e.getValue().assigneeIds()));
    }
    if (rows.isEmpty()) return Map.of();
    // 방문 담당 — 사람 차례와 같이 한 번에 읽은 사용자 요약(없는 사용자는 건너뜀).
    List<Long> userIds =
        rows.values().stream().flatMap(s -> s.assigneeIds().stream()).distinct().toList();
    Map<Long, UserSummary> users = new HashMap<>();
    for (UserResponse u : userRepository.findByIds(userIds)) users.put(u.id(), u.toSummary());
    Map<Long, WorkflowSuspendedView> out = new HashMap<>();
    rows.forEach(
        (issueId, s) ->
            out.put(
                issueId,
                new WorkflowSuspendedView(
                    s.nodeKey(),
                    s.nodeName() == null ? s.nodeKey() : s.nodeName(),
                    new IssueWorkflowView.SuspendReason(s.rule(), s.message(), s.cause()),
                    s.suspendedAt(),
                    s.assigneeIds().stream().map(users::get).filter(Objects::nonNull).toList())));
    return out;
  }

  /**
   * 완료 보기 행(WP-396)에 목록 쿼리가 고른 대표 종료 작업을 싣는다 — 행 배지가 실제 결과(완료·실패·취소·반려)를 보이도록. 대표 id 는 종료 상태를 요청했을
   * 때만 오고, 행을 걸리게 한 것과 같은 조건(요청한 종료 상태·나와 관련 범위)으로 골라져 있다. 그 사이 새 작업이 시작돼 진행 중 작업이 실린 행은 그대로 둔다. 이슈
   * 공통 조립(assembleItems)은 진행 중 작업만 싣고 다른 화면도 쓰므로 이 보충은 이 화면에서만 한다. 입력 순서를 보존한다.
   */
  private List<IssueResponse> withEndedWork(List<IssueResponse> items, List<AiTaskRow> rows) {
    List<Long> workIds =
        rows.stream().map(AiTaskRow::endedWorkId).filter(Objects::nonNull).toList();
    if (workIds.isEmpty()) return items;
    var ended = agentWorkService.endedViewsByIds(workIds);
    return items.stream()
        .map(
            it -> {
              var w = ended.get(it.id());
              boolean idle = it.agentWork() == null || it.agentWork().isEmpty();
              return w == null || !idle ? it : it.withAgentWork(List.of(w));
            })
        .toList();
  }

  /** 빠른 필터 칩 건수. agentState·cursor·size 는 무시된다. */
  public AiTaskCounts counts(long callerId, Map<String, String> params) {
    return aiTaskRepository.counts(callerId, parse(params));
  }

  /**
   * 파라미터 정규화. scope 는 대소문자 무시 ALL 만 전체(그 외 "나와 관련"), size 기본 30·최대 100, CSV 는 trim·빈 값 제외,
   * agentState 는 진행 중·종료 상태와 조치 필요(ACTION_REQUIRED, WP-2362)만 남기고(종료 상태 = 완료 보기, WP-396) 모르는 값은
   * 무시한다. 이슈 status·priority 는 이슈 검색과 같이 없는 값이면 400(WP-661). 잘못된 cursor 는
   * InvalidCursorException(400).
   */
  AiTaskQuery parse(Map<String, String> p) {
    boolean all = "ALL".equalsIgnoreCase(trimToNull(p.get("scope")));
    List<String> agentStates =
        csv(p.get("agentState")).stream()
            .filter(
                s ->
                    AgentWorkState.isActive(s)
                        || AgentWorkState.isTerminal(s)
                        || AiTaskRepository.ACTION_REQUIRED.equals(s))
            .toList();

    String cursorStr = trimToNull(p.get("cursor"));
    AiTaskPageCursor cursor = cursorStr == null ? null : AiTaskPageCursor.decode(cursorStr);

    int size = SearchParams.size(p.get("size"));
    return new AiTaskQuery(
        all,
        agentStates,
        SearchParams.statuses(p.get("status")),
        SearchParams.priorities(p.get("priority")),
        cursor,
        size);
  }

  /**
   * 행의 가족 정보(WP-1800) — 머리(familyKey == 자기 id)이면서 하위가 있으면 가족 최근 보고·무소식, 머리가 결과에 있는 하위면 머리 번호, 그
   * 밖(단독 행·머리 없는 깊은 사슬의 하위)은 null — 웹이 단독 행으로 그린다.
   */
  private static AiTaskFamily familyOf(AiTaskRow r) {
    boolean isHead = r.familyKey() == r.row().id();
    if (isHead && r.familySize() > 1) {
      return new AiTaskFamily(null, r.familyLiveAt(), r.familyStale());
    }
    if (!isHead && r.familyHeadNumber() != null) {
      return new AiTaskFamily(r.familyHeadNumber(), null, null);
    }
    return null;
  }
}
