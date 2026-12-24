package com.workplace.issue.repository;

import static com.workplace.issue.repository.KeysetSeek.after;
import static com.workplace.issue.repository.KeysetSeek.utc;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.jooq.Tables.WORKFLOW_VERSION;
import static org.jooq.impl.DSL.coalesce;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.exists;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.firstValue;
import static org.jooq.impl.DSL.inline;
import static org.jooq.impl.DSL.max;
import static org.jooq.impl.DSL.min;
import static org.jooq.impl.DSL.noCondition;
import static org.jooq.impl.DSL.partitionBy;
import static org.jooq.impl.DSL.select;
import static org.jooq.impl.DSL.selectOne;
import static org.jooq.impl.DSL.when;

import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.dto.AiTaskCounts;
import com.workplace.issue.dto.AiTaskCursor;
import com.workplace.issue.dto.AiTaskPageCursor;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.KeysetSeek.SeekKey;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.jooq.tables.NodeRun;
import com.workplace.jooq.tables.WorkflowRun;
import com.workplace.jooq.tables.WorkflowRunEvent;
import com.workplace.jooq.tables.WorkflowVersion;
import com.workplace.user.dto.UserKind;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.jooq.CaseWhenStep;
import org.jooq.CommonTableExpression;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record1;
import org.jooq.Select;
import org.jooq.SelectConditionStep;
import org.jooq.SelectField;
import org.jooq.SortField;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * AI 위임 작업 목록·건수 조회(WP-377 §5.2). 범위는 /me/issues 와 같은 접근 범위({@link
 * IssueRepository#memberScopeCondition}) 안에서 "AI 에게 맡긴 이슈(DELEGATED) 또는 살아 있는 작업 기록이 있는 이슈(담당과 무관,
 * WP-3456)" 로 좁히고, 사람이 할 일이 먼저 보이도록 급한 순(진행 중 작업 상태) → 마지막 보고 최근순 → id 로 정렬한다. WP-375 부터 이 정렬을 에픽
 * 묶음 단위로 감싸 한 에픽의 행이 연속으로 나오고, WP-426 부터 다시 프로젝트 단위로 감싸 한 프로젝트의 행이 페이지를 넘어서도 연속으로 나온다(가장 급한 행을 가진
 * 프로젝트가 먼저 — 그래서 뒤 프로젝트의 답변 필요 행은 앞 프로젝트의 작업 중 행 뒤에 온다). WP-1800 부터 묶음 안을 다시 「가족」(같은 묶음 결과에 든 가장 윗
 * 조상, 두 단계까지 — 에픽 머리 제외) 단위로 감싸 부모 바로 뒤에 진행 중인 하위가 온다 — 정렬 키 14개(프로젝트 순위, 프로젝트 최근 시각, 프로젝트 id, 묶음
 * 순위, 묶음 최근 시각, 묶음 키, 머리 순서, 가족 순위, 가족 최근 시각, 가족 키, 가족 머리, rank, sortAt, id)를 같은 14개로 된 복합
 * 커서({@link AiTaskCursor})로 담는다. 순위는 요청마다 살아 있는 작업 상태로 다시 계산되므로 다음 페이지는 커서에 덧붙인 준 id 목록을 빼서 잇고, id
 * 목록이 없을 때만 이 14개 키로 seek 한다({@link AiTaskPageCursor}, WP-3363).
 *
 * <p><b>미완료(live) 보기에서만</b> 최근 시각보다 id 를 먼저 비교해, 같은 순위 안에서는 불변 id 로 동률을 깬다(WP-690) — 미완료 보기의 최근
 * 시각(진행 중 작업의 마지막 보고 시각)은 보고가 올 때마다 바뀌어, 같은 순위 프로젝트/에픽/행 순서가 조회마다 흔들리는 원인이었다. 완료(done) 보기의 최근 시각(종료
 * 시각)은 작업이 끝난 뒤 바뀌지 않는 안정적인 값이고 "최근 종료가 있는 프로젝트가 먼저" 라는 의도된 기능이라 그대로 최근 시각을 id 보다 먼저 둔다. 어느 쪽인지는
 * 요청이 종료 상태만 묻는지(terminal states 만 있고 active 가 없음 — 화면이 미완료/완료 두 보기를 배타적으로 요청)로 판정한다({@link
 * #search} 의 {@code liveTieBreak}).
 *
 * <p>WP-396 부터 보기가 둘로 나뉜다 — 미완료(기본: 진행 중 작업·사람 차례·멈춘 실행이 있거나, 착수 전 열린 AI 담당 이슈)와 완료(진행 중 작업 없이 종료
 * 작업이 있는 이슈, 최근 종료순).
 */
@Repository
@RequiredArgsConstructor
public class AiTaskRepository {

  private final DSLContext dsl;
  private final IssueRepository issueRepository;

  /**
   * 목록·건수 조회 조건. all=false 면 "나와 관련"(내가 보고자·담당자인 이슈의 AI 위임·진행 중 작업 + 내가 AI 도구로 작업 중인 이슈), true 면 접근
   * 가능한 전체. agentStates·statuses·priorities 는 비어 있으면 미적용. cursor 가 null 이면 첫 페이지.
   */
  public record AiTaskQuery(
      boolean all,
      List<String> agentStates,
      List<String> statuses,
      List<String> priorities,
      AiTaskPageCursor cursor,
      int size) {}

  /**
   * 목록 행 — 다음 커서를 만들 수 있게 정렬 키 14개와 묶음·가족 정보를 함께 싣는다. epicNumber 는 묶음 키가 에픽일 때만(그 밖은 null),
   * groupSize 는 필터 적용 후 묶음 행 수, projectSize 는 필터 적용 후 그 프로젝트의 행 수(WP-426 — 페이지와 무관하게 같은 값).
   * endedWorkId 는 완료 보기를 요청했을 때만 — 행의 대표 종료 작업 id(WP-396), 그 밖은 null.
   *
   * <p>가족 값(WP-1800) — familyKey 는 가족 머리 id(자기가 머리면 자기 id), familyHead 는 머리면 0·하위면 1,
   * familyRank·familySortAt 은 가족 안 최소 순위·최근 정렬 시각, familySize 는 필터 적용 후 가족 행 수(1 이면 하위 없음),
   * familyHeadNumber 는 가족 머리 이슈 번호, familyLiveAt 은 가족 안 각 이슈의 마지막 보고 시각(보고가 끊기지 않은 기록이 있으면 그 기록들,
   * 없으면 살아 있는 기록 전체 — WP-2689) 최댓값(없으면 null), familyStale 은 머리 자신이 무소식이고 familyLiveAt 도 무소식
   * 기준({@link AgentWorkRepository#STALE_AFTER})보다 오래됐을 때만 참.
   */
  public record AiTaskRow(
      IssueRow row,
      int projectRank,
      Instant projectSortAt,
      long projectId,
      int projectSize,
      int rank,
      Instant sortAt,
      long groupKey,
      int groupRank,
      Instant groupSortAt,
      int headOrder,
      int groupSize,
      Integer epicNumber,
      Long endedWorkId,
      int familyRank,
      Instant familySortAt,
      long familyKey,
      int familyHead,
      int familySize,
      Integer familyHeadNumber,
      Instant familyLiveAt,
      boolean familyStale) {

    /** 이 행의 정렬 키 커서 — 정렬 키 14개를 그대로 옮긴다(WP-1800 가족 4키 포함). */
    public AiTaskCursor toCursor() {
      return new AiTaskCursor(
          projectRank,
          projectSortAt,
          projectId,
          groupRank,
          groupSortAt,
          groupKey,
          headOrder,
          familyRank,
          familySortAt,
          familyKey,
          familyHead,
          rank,
          sortAt,
          row.id());
    }
  }

  /**
   * agentState 필터 값 「조치 필요」(WP-2362) — 작업 상태가 아니라 멈춘 워크플로우 실행(SUSPENDED)에서 판정하므로 {@link
   * AgentWorkState} 에 없고, 목록 필터·서비스 파라미터 거름이 이 값을 따로 통과시킨다.
   */
  public static final String ACTION_REQUIRED = "ACTION_REQUIRED";

  /** 에픽 유형 이름 — 묶음 키 판정에 쓴다(ISSUE_TYPE_DEF.NAME). */
  private static final String EPIC = "EPIC";

  /**
   * 작업 상태 → 급한 순위 CASE. 순서는 {@link AgentWorkState#ACTIVE} 에서 만든다 — 상태 목록을 SQL 에 따로 적으면 자바 쪽 순위와 어긋날
   * 수 있어서. 모르는 값은 ELSE 없이 NULL(→ MIN 에서 무시).
   */
  private static Field<Integer> stateRankCase() {
    CaseWhenStep<String, Integer> c = null;
    for (String state : AgentWorkState.ACTIVE) {
      Field<Integer> rank = inline(AgentWorkState.rank(state));
      c =
          c == null
              ? DSL.choose(AGENT_WORK.STATE).when(inline(state), rank)
              : c.when(inline(state), rank);
    }
    return c;
  }

  /** 같은 종료 시각(이슈 완료가 한 문장으로 닫음)이면 착수 전이라 취소된 행을 뒤로 — 대표 종료 작업 선택의 동률 깨기. */
  private static final Field<Integer> CANCELED_LAST =
      when(AGENT_WORK.STATE.eq(AgentWorkState.CANCELED), inline(1)).otherwise(inline(0));

  /**
   * 이슈 1건의 AI 작업 요약(WP-396) — 바깥 ISSUE 행마다 LATERAL 로 agent_work 를 <b>한 번만</b> 훑어(issue_id 인덱스)
   * 미완료·완료 판정, 정렬 키, 대표 종료 작업까지 모두 집계한다. 이슈 단위 "나와 관련" 조건(EXISTS)도 이 안에서 한 번만 계산해 컬럼으로 쓴다 — 바깥에서
   * 조건마다 되풀이하지 않게. 작업 기록이 없어도 집계할 수 있도록 한 행에서 작업 기록을 왼쪽 조인한다. AI 담당·사람 차례·멈춘 실행이 모두 없는 무작업 이슈는 요약
   * 행을 남기지 않는다.
   *
   * <p>"진행 중"은 {@link AgentWorkRepository#liveWork} 와 같은 정의 — ended_at IS NULL 이면 상태와 무관하게 진행 중이고,
   * 이슈가 종료(DONE·CANCELED)되면 아니다. 급한 순위(ACTIVE 목록)는 정렬·칩에만 쓴다.
   *
   * <p>완료 판정의 근거는 셋이고(WP-395), 후보 작업이 좁아지는 순서로 포개진다: AI 담당(delegated → 모든 작업) ⊇ 내 이슈(issueMine:
   * 보고자·담당자, AI 담당 없음 → 사람 작업 + AI 작업, WP-3456) ⊇ 내 작업(작업자가 나인 사람 작업). 내 이슈의 AI 취소를 세는 조건은 아래
   * undelegated 에 적었다. 근거별 대표 종료 작업(가장 최근 종료, 취소는 동률에서 뒤)과 그 종료 시각을 여기서 한 번 구하고, 완료 판정({@link
   * #done})·정렬 시각({@link #sortAt})·배지용 id({@link #endedWorkId})가 모두 이 하나({@link #tier})를 쓴다 — 걸린
   * 이유와 배지가 어긋나지 않게. 전체 범위면 issueMine 이 항상 참이라 내 작업 근거(my*)는 만들지 않는다.
   */
  private static final class WorkSummary {
    final Table<?> table;
    final boolean all;
    final Condition delegated;

    /** {@link #hasActiveWorkflowRun()} 결과 컬럼(WP-2833). */
    final Condition hasRun;

    final Condition issueMine;
    final Field<Integer> workCount;
    final Field<Boolean> hasLiveCol;
    final Field<Integer> liveRank;

    /** 살아 있는 작업의 마지막 보고 시각 — 보고가 끊기지 않은 기록이 있으면 그 기록들만, 없을 때만 끊긴 기록까지(WP-2689, 순위와 같은 집합). */
    final Field<OffsetDateTime> liveAt;

    /** 살아 있는 작업의 마지막 소식(보고·하트비트 중 늦은 쪽, WP-2352) — 가족 무소식 판정 전용. */
    final Field<OffsetDateTime> liveNewsAt;

    final Field<Boolean> myLive;

    /** 살아 있는 작업 중 무소식이 있는지(WP-1800) — 목록에서만 집계, 건수 쿼리에서는 null. */
    final Field<Boolean> liveStale;

    final Field<OffsetDateTime> allDoneAt;
    final Field<OffsetDateTime> undelegatedDoneAt;
    final Field<OffsetDateTime> myDoneAt;
    final Field<Long> allDoneId;
    final Field<Long> undelegatedDoneId;
    final Field<Long> myDoneId;

    /**
     * 사람 차례(WP-2265) — 활성 실행의 지금 노드가 human_task 이고 <b>이 범위에서 보이는</b> 이슈의 그 방문 진입 시각(없으면 NULL).
     * agent_work 행이 없어도 목록·건수에 「답변 필요」로 싣기 위해 실행 위치로 계산한다. 보이는 범위 = 전체 범위이거나, 나와 관련(내 이슈 또는 내가 그 방문
     * 담당) — 범위 판정을 서브쿼리 안에 두어 한 번만 계산하고, open·done·정렬이 같은 값을 쓴다(보이지 않는 차례 때문에 이슈가 어느 보기에도 안 걸리는 일이
     * 없게).
     */
    final Field<OffsetDateTime> turnAt;

    /** 사람 차례가 이 범위에서 보이는지 — turnAt 이 있으면 참. */
    final Condition liveTurn;

    /**
     * AI 작업은 없고 사람 차례만 있는지 — 살아 있는 AI 행이 있으면 웹은 그 AI 상태를 보이므로(humanTurnOnly), 「답변 필요」 가중·정렬 시각은 이때만
     * 준다(서버 칩·정렬과 화면 배지가 어긋나지 않게). 살아 있는 작업 불리언이 NULL(작업 행 없음)이어도 참이 되도록 IS DISTINCT FROM.
     */
    final Condition turnOnly;

    /**
     * 조치 필요(WP-2362) — 활성 실행이 SUSPENDED(멈춤)이고 이 범위에서 보이는 이슈의 멈춘 시각(없으면 NULL). 멈춘 시각 = 지금 노드 가장 최근
     * 방문의 멈춤 이벤트 시각(없으면 방문 진입 시각). 사람 차례와 같은 이유로 agent_work 행이 없어도 목록·건수에 싣도록 실행 위치로 계산하고, 범위 판정을
     * 서브쿼리 안에 두어 open·done·정렬이 같은 값을 쓴다.
     */
    final Field<OffsetDateTime> suspAt;

    /** 조치 필요가 이 범위에서 보이는지 — suspAt 이 있으면 참. 살아 있는 AI 작업·사람 차례보다 우선해 모든 상태 칩에서 빠진다. */
    final Condition liveSusp;

    /** 진행 중 상태 묶음 키 → 그 상태들 중 하나인 진행 중 작업이 있는지. */
    final Map<String, Field<Boolean>> liveIn = new LinkedHashMap<>();

    /**
     * @param terminal 완료 판정에 쓰는 종료 상태 집합(요청한 것, 없으면 넷 모두)
     * @param liveStateSets 진행 중 상태 필터 묶음 — 키로 찾는다(목록은 요청 하나, 건수는 칩별)
     * @param withDoneIds 대표 종료 작업 id 를 집계할지 — 완료 보기 목록에서만(건수·미완료 목록은 정렬된 배열 집계가 필요 없다)
     * @param withLiveStale 살아 있는 작업 중 무소식 여부를 집계할지 — 목록(가족 머리 무소식, WP-1800)에서만(건수는 쓰지 않는다)
     */
    WorkSummary(
        long callerId,
        boolean all,
        Collection<String> terminal,
        Map<String, List<String>> liveStateSets,
        boolean withDoneIds,
        boolean withLiveStale) {
      this.all = all;
      // 왼쪽 조인으로 만든 빈 행도 ended_at 이 NULL 이므로 실제 작업 id 가 있는지 확인한다.
      Condition live = AGENT_WORK.ID.isNotNull().and(AgentWorkRepository.liveRow());
      Condition ended = AGENT_WORK.ENDED_AT.isNotNull().and(AGENT_WORK.STATE.in(terminal));
      Condition human = USER.KIND.eq(UserKind.HUMAN);
      Condition mine = human.and(AGENT_WORK.WORKER_ID.eq(callerId));
      List<SelectField<?>> cols = new ArrayList<>();
      // 이슈 단위 조건 — 바깥 ISSUE 만 참조해 집계와 무관하게 LATERAL 실행당 한 번 계산된다.
      cols.add(field(agentAssigned()).as("w_agent_assigned"));
      cols.add(field(hasActiveWorkflowRun()).as("w_has_run"));
      if (!all) cols.add(field(issueMine(callerId)).as("w_issue_mine"));
      // 살아 있는 작업 — 진행 중 행이 있고 이슈 미종료(AgentWorkRepository.liveWork 와 같은 정의). 한 번만 계산해 판정·정렬이 컬럼으로
      // 쓴다.
      cols.add(
          field(DSL.condition(DSL.boolOr(live)).and(AgentWorkRepository.issueOpen()))
              .as("w_has_live"));
      // 보고가 끊긴 기록은 순위·칩에서 뒤로(WP-2689) — 살아 있고 stale 이 아닌 기록(fresh)이 있으면 그쪽만 보고, fresh 가 하나도 없을 때만
      // 끊긴 기록으로 되돌아간다(끊긴 WORKING 하나뿐이면 여전히 WORKING 으로 잡힌다).
      Condition fresh = live.andNot(AgentWorkRepository.stale());
      Condition anyFresh = DSL.condition(DSL.boolOr(fresh)); // 칩마다 다시 만들지 않고 한 번만 만든다
      cols.add(freshFirst(c -> min(stateRankCase()).filterWhere(c), fresh, live).as("w_live_rank"));
      // 정렬·마지막 보고 시각도 순위와 같은 기록 집합으로(WP-2689 리뷰 후속) — 끊긴 기록의 더 늦은 보고 시각이 대표(fresh) 기록 대신
      // 정렬·화면 시각을 잡지 않게 한다.
      cols.add(
          freshFirst(c -> max(AGENT_WORK.UPDATED_AT).filterWhere(c), fresh, live).as("w_live_at"));
      // 마지막 소식(WP-2352) — 보고(updated_at)와 하트비트(heartbeat_at) 중 늦은 쪽. 가족 무소식 판정이 stale() 과 같은 기준으로
      // 읽는다.
      // 정렬·화면의 마지막 보고 시각(w_live_at)은 하트비트마다 흔들리면 안 되므로 따로 둔다.
      // 이 값은 fresh 집합으로 좁히지 않는다 — 끊긴 기록의 소식은 늘 무소식 기준보다 오래돼, 모든 살아 있는 기록의 최댓값이 기준을 넘는지와
      // fresh 기록의 최댓값이 넘는지가 같은 답이다(WP-2689 리뷰 후속에서 확인).
      cols.add(
          max(DSL.greatest(
                  AGENT_WORK.UPDATED_AT,
                  DSL.coalesce(AGENT_WORK.HEARTBEAT_AT, AGENT_WORK.UPDATED_AT)))
              .filterWhere(live)
              .as("w_live_news_at"));
      if (!all) cols.add(DSL.boolOr(live.and(mine)).as("w_my_live"));
      // 살아 있는 작업 중 무소식(작업 중인데 마지막 보고가 2시간 넘게 지남)이 있는지 — 가족 머리의 무소식 판정에 쓴다(WP-1800).
      // 순위·시각과 같은 집합 규칙(WP-2689) — 보고가 끊기지 않은 기록이 하나라도 있으면 그 기록이 대표라 무소식이 아니다.
      if (withLiveStale) {
        cols.add(
            field(
                    anyFresh
                        .not()
                        .and(DSL.condition(DSL.boolOr(live.and(AgentWorkRepository.stale())))))
                .as("w_live_stale"));
      }
      // 사람 차례(WP-2265) — 바깥 ISSUE 만 참조하는 스칼라 서브쿼리(범위 조건 포함).
      Condition turnScope =
          all
              ? DSL.trueCondition()
              : issueMine(callerId).or(DSL.val(callerId).eq(DSL.any(HT_NODE.ASSIGNEE_IDS)));
      cols.add(humanTurn(HT_NODE.ENTERED_AT, turnScope).asField("w_turn_at"));
      // 조치 필요(WP-2362) — 멈춘 실행도 같은 범위로 한 번만 계산한다.
      cols.add(suspendedAt(turnScope).asField("w_susp_at"));
      addDone(cols, "all", ended, withDoneIds);
      // AI 담당이 없는 이슈의 후보 — 사람 작업과 AI 작업(WP-3456). AI 취소는 이슈 자체가 취소됐을 때만 센다: 담당에서 AI 를 빼도 진행 작업이
      // CANCELED 로 끝나므로, 늘 세면 맡기기를 거둔 열린 이슈가 완료 보기에 뜬다.
      Condition undelegated =
          ended.and(
              human
                  .or(AGENT_WORK.STATE.ne(AgentWorkState.CANCELED))
                  .or(ISSUE.STATUS.eq(IssueStatuses.CANCELED)));
      addDone(cols, "undelegated", undelegated, withDoneIds);
      if (!all) addDone(cols, "my", ended.and(mine), withDoneIds);
      liveStateSets.forEach(
          (key, states) -> cols.add(liveChip(fresh, live, anyFresh, states).as("w_live_" + key)));
      Field<Integer> workCountColumn = count(AGENT_WORK.ID).as("w_cnt");
      cols.add(workCountColumn);
      Table<?> inner =
          select(cols)
              .from(selectOne().asTable("aw_seed"))
              .leftJoin(AGENT_WORK.join(USER).on(USER.ID.eq(AGENT_WORK.WORKER_ID)))
              .on(AGENT_WORK.ISSUE_ID.eq(ISSUE.ID))
              .asTable("aw_in");
      // AI 담당과 워크플로우 상태를 재사용해 작업 기록이 없는 이슈의 요약 행도 남긴다.
      Condition keepSummary =
          inner
              .field(workCountColumn)
              .gt(0)
              .or(DSL.condition(inner.field("w_agent_assigned", Boolean.class)))
              .or(inner.field("w_turn_at", OffsetDateTime.class).isNotNull())
              .or(inner.field("w_susp_at", OffsetDateTime.class).isNotNull());
      table = DSL.lateral(select(inner.asterisk()).from(inner).where(keepSummary)).as("aw");
      Condition agentAssignedCol = DSL.condition(table.field("w_agent_assigned", Boolean.class));
      issueMine =
          all ? DSL.trueCondition() : DSL.condition(table.field("w_issue_mine", Boolean.class));
      delegated = all ? agentAssignedCol : agentAssignedCol.and(issueMine);
      hasRun = DSL.condition(table.field("w_has_run", Boolean.class));
      workCount = table.field(workCountColumn);
      hasLiveCol = table.field("w_has_live", Boolean.class);
      liveRank = table.field("w_live_rank", Integer.class);
      liveAt = table.field("w_live_at", OffsetDateTime.class);
      liveNewsAt = table.field("w_live_news_at", OffsetDateTime.class);
      myLive = all ? null : table.field("w_my_live", Boolean.class);
      turnAt = table.field("w_turn_at", OffsetDateTime.class);
      liveTurn = turnAt.isNotNull();
      turnOnly = liveTurn.and(hasLiveCol.isDistinctFrom(true));
      suspAt = table.field("w_susp_at", OffsetDateTime.class);
      liveSusp = suspAt.isNotNull();
      liveStale = withLiveStale ? table.field("w_live_stale", Boolean.class) : null;
      allDoneAt = table.field("w_all_done_at", OffsetDateTime.class);
      undelegatedDoneAt = table.field("w_undelegated_done_at", OffsetDateTime.class);
      myDoneAt = all ? null : table.field("w_my_done_at", OffsetDateTime.class);
      allDoneId = withDoneIds ? table.field("w_all_done_id", Long.class) : null;
      undelegatedDoneId = withDoneIds ? table.field("w_undelegated_done_id", Long.class) : null;
      myDoneId = withDoneIds && !all ? table.field("w_my_done_id", Long.class) : null;
      liveStateSets
          .keySet()
          .forEach(
              key -> {
                Field<Boolean> col = table.field("w_live_" + key, Boolean.class);
                // 「답변 필요」 묶음에는 사람 차례도 든다 — AI 행 INPUT_REQUIRED 와 겹쳐도 이슈 단위 불리언이라 한 번만 센다.
                boolean withTurn = liveStateSets.get(key).contains(AgentWorkState.INPUT_REQUIRED);
                // 조치 필요 이슈는 어느 상태 칩에도 들지 않는다 — 「조치 필요」 칩 하나로만 센다(WP-2362).
                Condition inChip = withTurn ? DSL.condition(col).or(turnOnly) : DSL.condition(col);
                liveIn.put(key, field(inChip.and(DSL.not(liveSusp))));
              });
    }

    /** 근거 하나의 대표 종료 작업 — 최근 종료 시각과, 같은 순서(종료 시각 DESC → 취소 뒤 → id DESC)의 첫 id. */
    private static void addDone(
        List<SelectField<?>> cols, String tier, Condition rows, boolean withId) {
      cols.add(max(AGENT_WORK.ENDED_AT).filterWhere(rows).as("w_" + tier + "_done_at"));
      if (!withId) return;
      cols.add(
          DSL.arrayGet(
                  DSL.arrayAgg(AGENT_WORK.ID)
                      .orderBy(AGENT_WORK.ENDED_AT.desc(), CANCELED_LAST, AGENT_WORK.ID.desc())
                      .filterWhere(rows),
                  1)
              .as("w_" + tier + "_done_id"));
    }

    /** 근거별 값 고르기 — AI 담당이면 모든 작업, 내 이슈면 사람 작업과 거둔 것이 아닌 AI 작업(WP-3456), 그 밖은 내 사람 작업(전체 범위엔 없음). */
    private <T> Field<T> tier(Field<T> allV, Field<T> undelegatedV, Field<T> myV) {
      var c = when(delegated, allV);
      return all ? c.otherwise(undelegatedV) : c.when(issueMine, undelegatedV).otherwise(myV);
    }

    /** 살아 있는 작업이 있는지 — 진행 중 행(ended_at IS NULL, 상태 무관)이 있고 이슈가 종료(DONE·CANCELED)되지 않음. */
    Condition hasLive() {
      return DSL.condition(hasLiveCol);
    }

    /**
     * 미완료 보기 — 범위에 맞는 진행 중 작업·사람 차례·멈춘 실행과, 작업 기록은 없지만 워크플로우 실행이 있는 열린 AI 담당 이슈.
     *
     * <p>WP-3456: 살아 있는 작업은 담당과 무관하게 남긴다 — 담당에 AI 가 없어도 작업 기록이 끝나지 않았으면 일은 남아 있다(담당에서 AI 를 직접 빼면 그
     * AI 의 작업은 CANCELED 로 끝나 여기에 들지 않는다). 전체 범위는 살아 있는 작업 모두, 「나와 관련」은 내 이슈(보고자·담당자)이거나 내 작업이 있는 것.
     *
     * <p>WP-2833: 담당만 AI 로 지정되고 아무것도 시작되지 않은 이슈(작업 기록도 진행 중 실행도 없음)는 위임 작업이 아니므로 뺀다. 작업 기록 0건 분기는
     * 진행 중인 실행만 인정한다 — 끝나거나 취소된 실행만 남은 이슈는 돌고 있는 일이 없어 「시작 전」으로 영영 남기 때문이다. 끝난 실행 뒤 검토·출시를 기다리는 이슈는
     * 작업 기록(종료 작업)이 있어 이 분기와 무관하게 완료 판정을 따른다.
     */
    Condition open() {
      // 종료 작업이 있는 이슈는 기존 완료 판정을 따르므로 착수 전 분기는 작업 기록이 0건인 경우에만 적용한다.
      Condition unstarted =
          delegated.and(workCount.eq(0)).and(hasRun).and(AgentWorkRepository.issueOpen());
      Condition live = all ? hasLive() : hasLive().and(issueMine.or(DSL.condition(myLive)));
      return live.or(unstarted).or(liveTurn).or(liveSusp);
    }

    /** 완료 보기 — 살아 있는 작업이 없고(미완료와 배타), 근거별 후보 안에 요청한 종료 상태의 종료 작업이 있음. */
    Condition done() {
      // 사람 차례인 이슈는 아직 끝난 게 아니므로 완료 보기에서 뺀다(WP-2265).
      return DSL.not(hasLive())
          .and(DSL.not(liveTurn))
          // 멈춘 실행도 아직 끝난 게 아니다(WP-2362).
          .and(DSL.not(liveSusp))
          .and(tier(allDoneAt, undelegatedDoneAt, myDoneAt).isNotNull());
    }

    /** 대표 종료 작업 id — 살아 있는 작업이 없을 때만(완료 보기 행), 그 밖은 NULL. */
    Field<Long> endedWorkId() {
      return when(hasLive().or(liveTurn).or(liveSusp), inline((Long) null, Long.class))
          .otherwise(tier(allDoneId, undelegatedDoneId, myDoneId));
    }

    /** 가족 최근 보고 재료 — 살아 있는 작업의 마지막 보고 시각, 없고 사람 차례만 있으면 그 방문 진입 시각(sortAt 과 같은 기준). */
    Field<OffsetDateTime> liveOrTurnAt() {
      return when(liveSusp, suspAt).when(hasLive(), liveAt).when(turnOnly, turnAt);
    }

    /**
     * 가족 무소식 판정 재료 — 살아 있는 작업의 마지막 소식(보고·하트비트 중 늦은 쪽, WP-2352), 없고 사람 차례만 있으면 그 방문 진입 시각. 하트비트로만 살아
     * 있는 하위 행의 가족이 무소식으로 보이지 않게 한다. 화면에 보이는 시각은 liveOrTurnAt 이다.
     */
    Field<OffsetDateTime> liveOrTurnNewsAt() {
      return when(hasLive(), liveNewsAt).when(turnOnly, turnAt);
    }

    /** 정렬 키 1 — 살아 있는 작업 중 가장 급한 상태의 순위, 없거나 모르는 상태뿐이면 맨 뒤(NO_WORK_RANK). */
    Field<Integer> rank() {
      Field<Integer> last = inline(AgentWorkState.NO_WORK_RANK);
      Field<Integer> base = coalesce(when(hasLive(), liveRank), last);
      // 사람 차례는 「답변 필요」 순위로 끌어올린다(AI 행이 더 급하면 그대로) — 사람이 할 일이 먼저 보이게.
      // 조치 필요(멈춘 실행)도 같은 순위로 끌어올린다(WP-2362) — 사람이 풀어 줘야 하는 일이라 답변 필요와 같은 급이다. 살아 있는 AI 작업이 있어도
      // 적용한다.
      Field<Integer> asked =
          DSL.least(base, inline(AgentWorkState.rank(AgentWorkState.INPUT_REQUIRED)));
      return when(liveSusp.or(turnOnly), asked).otherwise(base);
    }

    /** 정렬 키 2 — 살아 있는 작업의 마지막 보고 시각, 없으면(완료 보기) 대표 종료 작업의 종료 시각, 그것도 없으면 이슈 수정 시각. */
    Field<OffsetDateTime> sortAt() {
      // AI 작업 없이 사람 차례면 그 방문에 들어온 시각이 마지막 보고 시각이다(AI 행이 있으면 그 보고 시각 — 화면 배지와 같은 쪽).
      // 조치 필요는 멈춘 시각이 최우선(WP-2362) — 살아 있는 AI 작업 보고보다 앞선다.
      return when(liveSusp, suspAt)
          .when(turnOnly, turnAt)
          .otherwise(
              coalesce(
                  when(hasLive(), liveAt),
                  tier(allDoneAt, undelegatedDoneAt, myDoneAt),
                  ISSUE.UPDATED_AT));
    }
  }

  /** 사람 차례 판정용 별칭 — 바깥 쿼리의 워크플로우 표와 겹치지 않게 접두를 둔다. */
  private static final WorkflowRun HT_RUN = WORKFLOW_RUN.as("ht_run");

  private static final NodeRun HT_NODE = NODE_RUN.as("ht_node");
  private static final WorkflowVersion HT_VER = WORKFLOW_VERSION.as("ht_ver");

  /**
   * 사람 차례(WP-2265) 서브쿼리 — 바깥 이슈의 활성 실행(RUNNING·WAITING)에서 ACTIVE 방문이 지금 노드이고, 그 노드가 게시본 모델의
   * human_task 인 한 건에서 {@code value} 를 읽는다. 이슈가 종료(DONE·CANCELED)면 없다. 이슈당 활성 실행·진행 방문은 각각 하나(부분 유일
   * 색인)라 최대 한 행. 판정을 SQL 안에 두어 복합 커서와 건수가 같은 정의를 쓴다.
   */
  private static <T> SelectConditionStep<Record1<T>> humanTurn(
      SelectField<T> value, Condition scope) {
    return select(value)
        .from(HT_RUN)
        .join(HT_NODE)
        .on(HT_NODE.RUN_ID.eq(HT_RUN.ID))
        .join(HT_VER)
        .on(HT_VER.ID.eq(HT_RUN.WORKFLOW_VERSION_ID))
        .where(HT_RUN.ISSUE_ID.eq(ISSUE.ID))
        .and(HT_RUN.STATUS.in("RUNNING", "WAITING"))
        .and(HT_NODE.STATUS.eq("ACTIVE"))
        .and(HT_NODE.NODE_KEY.eq(HT_RUN.CURRENT_NODE))
        .and(AgentWorkRepository.issueOpen())
        .and(scope)
        .and(
            DSL.condition(
                "exists (select 1 from jsonb_array_elements({0} -> 'nodes') as nd(v)"
                    + " where nd.v ->> 'key' = {1} and nd.v ->> 'type' = 'human_task')",
                HT_VER.MODEL, HT_RUN.CURRENT_NODE));
  }

  private static final WorkflowRunEvent HT_EV = WORKFLOW_RUN_EVENT.as("ht_ev");

  /** 지금 노드의 가장 최근 방문 번호를 고르는 서브쿼리용 별칭(WP-2362). */
  private static final NodeRun HT_LATEST = NODE_RUN.as("ht_latest");

  /**
   * 조치 필요(WP-2362) 서브쿼리 — 바깥 이슈의 실행이 SUSPENDED 이고 이슈가 열려 있으면, 지금 노드의 가장 최근 방문(visit_no 큰 쪽)의 멈춘 시각을
   * 읽는다: 그 방문에 묶인 멈춤 이벤트(NODE_UNRESPONSIVE·NODE_BLOCKED·NODE_FAILED)의 최근 시각, 없으면(연쇄 한도로 멈춤) 방문 진입
   * 시각. 활성 실행은 이슈당 하나라 최대 한 행이다. 범위({@code scope})는 사람 차례와 같다. 판정을 SQL 안에 두어 복합 커서·건수가 같은 정의를 쓴다.
   */
  private static SelectConditionStep<Record1<OffsetDateTime>> suspendedAtQuery(Condition scope) {
    Field<OffsetDateTime> lastEventAt =
        DSL.field(
            select(max(HT_EV.AT))
                .from(HT_EV)
                .where(HT_EV.RUN_ID.eq(HT_RUN.ID))
                .and(HT_EV.TYPE.in(WorkflowRunRepository.SUSPEND_RULES.keySet()))
                .and(
                    DSL.field("{0}->>'nodeRunId'", String.class, HT_EV.PAYLOAD)
                        .eq(HT_NODE.ID.cast(String.class))));
    return select(coalesce(lastEventAt, HT_NODE.ENTERED_AT))
        .from(HT_RUN)
        .join(HT_NODE)
        .on(HT_NODE.RUN_ID.eq(HT_RUN.ID))
        .where(HT_RUN.ISSUE_ID.eq(ISSUE.ID))
        .and(HT_RUN.STATUS.eq(RunState.SUSPENDED))
        .and(HT_NODE.NODE_KEY.eq(HT_RUN.CURRENT_NODE))
        // 가장 최근 방문을 먼저 고른 뒤 그 방문에 범위를 건다 — 범위를 먼저 걸면 내가 옛 방문의 담당이었다는 이유로 범위 밖 멈춤이 새고, 서비스(최근 방문 기준
        // inCallerScope)와 어긋난다.
        .and(
            HT_NODE.VISIT_NO.eq(
                select(max(HT_LATEST.VISIT_NO))
                    .from(HT_LATEST)
                    .where(HT_LATEST.RUN_ID.eq(HT_RUN.ID))
                    .and(HT_LATEST.NODE_KEY.eq(HT_RUN.CURRENT_NODE))))
        .and(AgentWorkRepository.issueOpen())
        .and(scope);
  }

  /** 멈춘 실행의 최근 방문 한 건만 읽도록 방문 번호 큰 순으로 한 행 — {@link #suspendedAtQuery} 를 스칼라 서브쿼리로 감싼다. */
  private static Select<Record1<OffsetDateTime>> suspendedAt(Condition scope) {
    return suspendedAtQuery(scope).orderBy(HT_NODE.VISIT_NO.desc(), HT_NODE.ID.desc()).limit(1);
  }

  /** AI 구성원이 담당자인 이슈(바깥 ISSUE). */
  private static Condition agentAssigned() {
    return exists(
        selectOne()
            .from(ISSUE_ASSIGNEE)
            .join(USER)
            .on(USER.ID.eq(ISSUE_ASSIGNEE.USER_ID))
            .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(ISSUE.ID))
            .and(USER.KIND.eq(UserKind.AGENT)));
  }

  /**
   * 진행 중인 워크플로우 실행(RUNNING·WAITING·SUSPENDED)이 있는 이슈(바깥 ISSUE, WP-2833).
   *
   * <p>작업 기록이 없는 AI 담당 이슈 중 지금 워크플로우가 돌고 있는 이슈만 AI 위임 작업으로 보려는 판정이다. 끝나거나(COMPLETED) 취소된(CANCELED)
   * 실행만 남은 이슈는 돌고 있는 일이 없으므로 넣지 않는다 — 넣으면 「시작 전」으로 목록·건수에 계속 남는다.
   */
  private static Condition hasActiveWorkflowRun() {
    return exists(
        selectOne()
            .from(WORKFLOW_RUN)
            .where(WORKFLOW_RUN.ISSUE_ID.eq(ISSUE.ID))
            .and(WORKFLOW_RUN.STATUS.in(WorkflowRunRepository.ACTIVE_STATUSES)));
  }

  /** "나와 관련" 이슈 단위 조건(WP-395) — 내가 보고자이거나 담당자. AI별 보기({@link AiAgentRepository})도 같은 기준을 쓴다. */
  static Condition issueMine(long callerId) {
    return ISSUE
        .REPORTER_ID
        .eq(callerId)
        .or(
            exists(
                selectOne()
                    .from(ISSUE_ASSIGNEE)
                    .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(ISSUE.ID))
                    .and(ISSUE_ASSIGNEE.USER_ID.eq(callerId))));
  }

  /**
   * 프로젝트·에픽 묶음 단위 급한 순 한 페이지(WP-375 §3.6, WP-426 §4.1). 묶음 키 = 에픽이면 자기 id, 부모가 같은 프로젝트 에픽이면 부모 id,
   * 부모가 에픽이 아니고 조부모가 같은 프로젝트 에픽이면 조부모 id(WP-1692), 그 밖은 음수 프로젝트 id(프로젝트마다 하나인 「에픽 없음」 묶음 — WP-1211,
   * 이슈 id 가 아니다). 정렬: 프로젝트 순위 ASC → (최근 시각, id) 두 키(미완료면 id 가 먼저 — WP-690) → 묶음 안 최소 순위 ASC → (묶음
   * 최근 보고, 묶음 키) 두 키(미완료면 묶음 키가 먼저) → 머리(에픽 행) 먼저 → 가족 순위 ASC → (가족 최근 시각, 가족 키) 두 키(미완료면 가족 키가 먼저)
   * → 가족 머리 먼저(WP-1800) → 순위 ASC, (정렬 시각, id) 두 키(미완료면 id 가 먼저). 미완료 보기는 최근 시각이 보고마다 바뀌는 휘발성 값이라 id
   * 를 먼저 비교해 같은 순위 동률을 고정하고, 완료 보기는 최근 시각(종료 시각)이 안정적이고 "최근 종료가 있는 프로젝트가 위"가 의도된 동작이라 그대로 최근 시각을 먼저
   * 둔다(어느 쪽인지는 {@link #search} 의 {@code liveTieBreak}).
   *
   * <p>프로젝트 자리는 "그 프로젝트의 첫 행이 프로젝트 키 없는 정렬에서 서는 자리"다 — 프로젝트 순위 = 프로젝트 안 최소 묶음 순위, 프로젝트 최근 시각 = 그
   * 순위인 묶음들의 최근 시각 중 가장 최근((묶음 순위 ASC, 묶음 최근 시각 DESC) 첫 값). 프로젝트 전체의 최근 시각을 쓰면 덜 급한 최근 행이 프로젝트를 위로
   * 끌어올린다. 완료 보기는 순위가 모두 같아 "가장 최근 종료가 있는 프로젝트가 위"가 된다. 에픽 묶음은 프로젝트를 넘지 않는다(부모는 같은 프로젝트에서만 지정).
   *
   * <p>단 넷(1단: 필터 통과 행의 기본 키·묶음 키·프로젝트 — 공통 테이블 식, 가족 단: 1단을 부모·조부모로 자기 조인해 가족 키(WP-1800), 2단:
   * 묶음·가족 창 함수, 3단: 프로젝트 순위·크기·최근 시각 창 함수 — 2단의 묶음 값에 기대므로 같은 단에서 못 구한다)으로 계산하고 바깥에서 seek 한다. 창 함수는
   * 필터를 적용한 행만으로 커서 조건 <b>전</b>에 계산한다 — 빠른 필터를 켜면 걸러진 행끼리 묶이고, 페이지가 달라도 묶음·프로젝트 값이 같아 묶음·프로젝트가 페이지
   * 경계를 넘어도 이어진다. 1단 안의 범위 조건·작업 요약(LATERAL)은 1단 FROM 의 ISSUE 를 참조한다(파생 테이블은 바깥 ISSUE 를 볼 수 없다).
   */
  public List<AiTaskRow> search(long callerId, AiTaskQuery q) {
    List<String> active = activeStates(q.agentStates());
    List<String> terminal = terminalStates(q.agentStates());
    WorkSummary w =
        new WorkSummary(
            callerId,
            q.all(),
            terminal.isEmpty() ? AgentWorkState.TERMINAL : terminal,
            active.isEmpty() ? Map.of() : Map.of(FILTER, active),
            !terminal.isEmpty(),
            true);
    boolean actionRequired = q.agentStates() != null && q.agentStates().contains(ACTION_REQUIRED);
    Condition where =
        facetCondition(callerId, q).and(viewCondition(w, active, terminal, actionRequired));

    var selfType = ISSUE_TYPE_DEF.as("ai_self_type");
    var parent = ISSUE.as("ai_parent");
    var parentType = ISSUE_TYPE_DEF.as("ai_parent_type");
    var grand = ISSUE.as("ai_grand");
    var grandType = ISSUE_TYPE_DEF.as("ai_grand_type");
    // 묶음 키·에픽 번호 — 자기가 에픽이면 자기, 부모가 에픽이면 부모, 부모가 에픽이 아니고 조부모가 에픽이면 조부모(WP-1692 — 에픽 › 스토리 ›
    // 하위 태스크의 하위 태스크를 에픽 묶음에 둔다, 스토리가 목록에 없어도 같다), 그 밖은 프로젝트마다 하나인 「에픽 없음」 묶음(WP-1211 — 에픽 번호
    // 없음 → ELSE 생략으로 NULL). 「에픽 없음」 키는 음수 프로젝트 id 라 이슈 id(양수)와 겹치지 않고 머리 순서(묶음 키 = 자기 id)에도 걸리지
    // 않는다. 묶음은 프로젝트 머리 아래에 그려지고 에픽 번호를 같은 프로젝트로 읽으므로, 다른 프로젝트 에픽(WP-1038)의 하위는 에픽 묶음에 넣지
    // 않고 「에픽 없음」 묶음에 둔다(화면은 부모 칩을 남긴다).
    var sameProjectEpicParent =
        parentType.NAME.eq(EPIC).and(parent.PROJECT_ID.eq(ISSUE.PROJECT_ID));
    // 조부모 갈래는 부모 갈래 뒤에 온다(CASE 순서). 부모가 (다른 프로젝트) 에픽이면 조부모로 넘어가지 않게 「부모가 에픽 아님」을 명시하고,
    // 조부모도 같은 프로젝트 에픽만 받는다.
    var sameProjectEpicGrand =
        parentType
            .NAME
            .ne(EPIC)
            .and(grandType.NAME.eq(EPIC))
            .and(grand.PROJECT_ID.eq(ISSUE.PROJECT_ID));
    Field<Long> groupKey =
        when(selfType.NAME.eq(EPIC), ISSUE.ID)
            .when(sameProjectEpicParent, ISSUE.PARENT_ISSUE_ID)
            .when(sameProjectEpicGrand, grand.ID)
            .otherwise(ISSUE.PROJECT_ID.neg());
    Field<Integer> epicNumber =
        when(selfType.NAME.eq(EPIC), ISSUE.NUMBER)
            .when(sameProjectEpicParent, parent.NUMBER)
            .when(sameProjectEpicGrand, grand.NUMBER);

    // 1단: 필터를 통과한 행의 기본 정렬 키·묶음 키·프로젝트. WP-1800 부터 공통 테이블 식(ai_base)이다 — 가족 단에서 이 결과를 부모·조부모로
    // 두 번 더 참조해야 해서(파생 테이블은 한 번만 쓸 수 있다). 가족 판정에 쓸 번호·부모·조부모·살아 있는 작업 보고 시각·무소식도 여기서 꺼낸다.
    CommonTableExpression<?> base =
        DSL.name("ai_base")
            .as(
                select(
                        ISSUE.ID.as("b_id"),
                        ISSUE.PROJECT_ID.as("b_project"),
                        w.rank().as("b_rank"),
                        w.sortAt().as("b_sort_at"),
                        groupKey.as("b_group"),
                        epicNumber.as("b_epic"),
                        // 완료 보기를 요청했을 때만 대표 종료 작업 id — 미완료 행은 어차피 NULL 이고, 요청 안 하면 계산·조회하지 않는다.
                        (terminal.isEmpty() ? inline((Long) null, Long.class) : w.endedWorkId())
                            .as("b_ended_work"),
                        ISSUE.NUMBER.as("b_number"),
                        ISSUE.PARENT_ISSUE_ID.as("b_parent"),
                        parent.PARENT_ISSUE_ID.as("b_grand"),
                        // 살아 있는 작업의 마지막 보고 시각(가족 최근 보고). sortAt()·rank() 처럼 hasLive() 로 감싼다 —
                        // 완료 보기의 닫힌 하위에 종료되지 않은 작업 행이 남아 있어도 가족 lastReportAt 에 섞이지 않게.
                        w.liveOrTurnAt().as("b_live_at"),
                        // 무소식 판정 전용 — 보고·하트비트 중 늦은 쪽. 화면의 마지막 보고 시각(b_live_at)은 하트비트로 흔들리지 않게 따로
                        // 둔다.
                        w.liveOrTurnNewsAt().as("b_live_news_at"),
                        // 이 행의 살아 있는 작업 중 무소식이 있는지(가족 머리 무소식 판정) — 같은 이유로 살아 있을 때만.
                        when(w.hasLive(), w.liveStale).as("b_stale_self"))
                    .from(ISSUE)
                    .crossJoin(w.table)
                    .join(selfType)
                    .on(selfType.ID.eq(ISSUE.TYPE_ID))
                    .leftJoin(parent)
                    .on(parent.ID.eq(ISSUE.PARENT_ISSUE_ID))
                    .leftJoin(parentType)
                    .on(parentType.ID.eq(parent.TYPE_ID))
                    // 조부모·조부모 유형 — 부모와 같이 id 1:1 left join 이라 행 수가 늘지 않는다(부모가 없으면 NULL).
                    .leftJoin(grand)
                    .on(grand.ID.eq(parent.PARENT_ISSUE_ID))
                    .leftJoin(grandType)
                    .on(grandType.ID.eq(grand.TYPE_ID))
                    .where(where));
    Field<Long> bId = base.field("b_id", Long.class);
    Field<Long> bParent = base.field("b_parent", Long.class);
    Field<Long> bGrand = base.field("b_grand", Long.class);
    Field<Long> bGroup0 = base.field("b_group", Long.class);

    // 가족 단(WP-1800): 같은 묶음 결과에 든 가장 윗 조상(두 단계까지, 묶음 머리인 에픽 자신은 제외)을 가족 머리로 — 가족 키 = 조부모 → 부모 →
    // 자기 id. 부모·조부모가 필터에 안 걸려 결과에 없으면 left join 이 NULL 이라 자기가 머리(단독 행). 에픽 머리 아래 직접 하위는 이미 묶음
    // 머리 아래라 가족으로 묶지 않는다(b_id <> b_group). 결과 행 하나당 부모·조부모는 id 로 하나뿐이라 행 수가 늘지 않는다.
    Table<?> fp = base.as("ai_fp");
    Table<?> fg = base.as("ai_fg");
    Field<Long> fpId = fp.field("b_id", Long.class);
    Field<Long> fgId = fg.field("b_id", Long.class);
    List<SelectField<?>> familyCols = new ArrayList<>(Arrays.asList(base.fields()));
    familyCols.add(coalesce(fgId, fpId, bId).as("f_key"));
    Table<?> family =
        select(familyCols)
            .from(base)
            .leftJoin(fp)
            .on(
                fpId.eq(bParent)
                    .and(fp.field("b_group", Long.class).eq(bGroup0))
                    .and(fpId.ne(bGroup0)))
            .leftJoin(fg)
            .on(
                fgId.eq(bGrand)
                    .and(fg.field("b_group", Long.class).eq(bGroup0))
                    .and(fgId.ne(bGroup0)))
            .asTable("ai_family");
    Field<Long> fId = family.field("b_id", Long.class);
    Field<Long> fProject = family.field("b_project", Long.class);
    Field<Integer> fRank = family.field("b_rank", Integer.class);
    Field<OffsetDateTime> fSortAt = family.field("b_sort_at", OffsetDateTime.class);
    Field<Long> fGroup = family.field("b_group", Long.class);
    Field<Integer> fEpic = family.field("b_epic", Integer.class);
    Field<Long> fEndedWork = family.field("b_ended_work", Long.class);
    Field<Integer> fNumber = family.field("b_number", Integer.class);
    Field<OffsetDateTime> fLiveAt = family.field("b_live_at", OffsetDateTime.class);
    Field<OffsetDateTime> fLiveNewsAt = family.field("b_live_news_at", OffsetDateTime.class);
    Field<Boolean> fStaleSelf = family.field("b_stale_self", Boolean.class);
    Field<Long> fKey = family.field("f_key", Long.class);
    Condition isFamilyHead = fKey.eq(fId);

    // 2단: 묶음 창 함수(묶음 순위·최근 시각·크기)와 머리 순서(에픽 자신 행이면 0). WP-1800 부터 가족 창 함수도 — 가족 순위(최소 순위)·최근
    // 시각(최대 정렬 시각)·최근 보고(최대 살아 있는 작업 보고 시각)·크기·머리 번호·머리 무소식과 가족 머리 순서(머리면 0). 가족 키는 이슈 id 라
    // 가족 키 하나로 나눠도 묶음을 넘지 않는다(가족 단의 같은 묶음 조건).
    Table<?> ranked =
        select(
                fId.as("r_id"),
                fProject.as("r_project"),
                fRank.as("r_rank"),
                fSortAt.as("r_sort_at"),
                fGroup.as("r_group"),
                fEpic.as("r_epic"),
                fEndedWork.as("r_ended_work"),
                min(fRank).over(partitionBy(fGroup)).as("r_group_rank"),
                max(fSortAt).over(partitionBy(fGroup)).as("r_group_sort_at"),
                count().over(partitionBy(fGroup)).as("r_group_size"),
                when(fGroup.eq(fId), inline(0)).otherwise(inline(1)).as("r_head"),
                fKey.as("f_key"),
                min(fRank).over(partitionBy(fKey)).as("f_rank"),
                max(fSortAt).over(partitionBy(fKey)).as("f_sort_at"),
                max(fLiveAt).over(partitionBy(fKey)).as("f_live_at"),
                max(fLiveNewsAt).over(partitionBy(fKey)).as("f_live_news_at"),
                count().over(partitionBy(fKey)).as("f_size"),
                max(when(isFamilyHead, fNumber)).over(partitionBy(fKey)).as("f_head_number"),
                DSL.boolOr(DSL.condition(when(isFamilyHead, fStaleSelf)))
                    .over(partitionBy(fKey))
                    .as("f_head_stale"),
                when(isFamilyHead, inline(0)).otherwise(inline(1)).as("f_head"))
            .from(family)
            .asTable("ai_ranked");
    Field<Long> rProject0 = ranked.field("r_project", Long.class);

    // 3단(WP-426): 프로젝트 순위(프로젝트 안 최소 묶음 순위)·크기(필터 적용 후 행 수)·최근 시각. 2단 열은 그대로 넘긴다.
    // 최근 시각은 (묶음 순위 ASC, 묶음 최근 시각 DESC) 첫 값 — 최소 순위 묶음들 중 가장 최근(그 프로젝트 첫 행의 자리)이다. 프로젝트 전체 max 가
    // 아니다(덜 급한 최근 행이 프로젝트를 끌어올리면 안 된다). 묶음 최근 시각은 coalesce(…, updated_at) 의 max 라 NULL 이 아니다.
    Field<Integer> rGroupRank0 = ranked.field("r_group_rank", Integer.class);
    Field<OffsetDateTime> rGroupSortAt0 = ranked.field("r_group_sort_at", OffsetDateTime.class);
    List<SelectField<?>> projCols = new ArrayList<>(Arrays.asList(ranked.fields()));
    projCols.add(min(rGroupRank0).over(partitionBy(rProject0)).as("p_rank"));
    projCols.add(count().over(partitionBy(rProject0)).as("p_size"));
    projCols.add(
        firstValue(rGroupSortAt0)
            .over(partitionBy(rProject0).orderBy(rGroupRank0.asc(), rGroupSortAt0.desc()))
            .as("p_sort_at"));
    Table<?> sorted = select(projCols).from(ranked).asTable("ai_project");

    // 바깥 select·seek·ORDER BY 는 가장 바깥 단(3단)의 열만 볼 수 있다.
    Field<Long> rId = sorted.field("r_id", Long.class);
    Field<Long> rProject = sorted.field("r_project", Long.class);
    Field<Integer> rRank = sorted.field("r_rank", Integer.class);
    Field<OffsetDateTime> rSortAt = sorted.field("r_sort_at", OffsetDateTime.class);
    Field<Long> rGroup = sorted.field("r_group", Long.class);
    Field<Integer> rEpic = sorted.field("r_epic", Integer.class);
    Field<Integer> rGroupRank = sorted.field("r_group_rank", Integer.class);
    Field<OffsetDateTime> rGroupSortAt = sorted.field("r_group_sort_at", OffsetDateTime.class);
    Field<Integer> rGroupSize = sorted.field("r_group_size", Integer.class);
    Field<Integer> rHead = sorted.field("r_head", Integer.class);
    Field<Long> rEndedWork = sorted.field("r_ended_work", Long.class);
    Field<Long> rFamilyKey = sorted.field("f_key", Long.class);
    Field<Integer> rFamilyRank = sorted.field("f_rank", Integer.class);
    Field<OffsetDateTime> rFamilySortAt = sorted.field("f_sort_at", OffsetDateTime.class);
    Field<OffsetDateTime> rFamilyLiveAt = sorted.field("f_live_at", OffsetDateTime.class);
    Field<OffsetDateTime> rFamilyLiveNewsAt = sorted.field("f_live_news_at", OffsetDateTime.class);
    Field<Integer> rFamilySize = sorted.field("f_size", Integer.class);
    Field<Integer> rFamilyHeadNumber = sorted.field("f_head_number", Integer.class);
    Field<Boolean> rFamilyHeadStale = sorted.field("f_head_stale", Boolean.class);
    Field<Integer> rFamilyHead = sorted.field("f_head", Integer.class);
    Field<Integer> pRank = sorted.field("p_rank", Integer.class);
    Field<Integer> pSize = sorted.field("p_size", Integer.class);
    Field<OffsetDateTime> pSortAt = sorted.field("p_sort_at", OffsetDateTime.class);

    // 가족 무소식(WP-1800) — 머리 자신이 무소식이고 가족 최근 보고도 무소식 기준(2시간, DB 시계)보다 오래됐을 때만 참. 하위가 최근에 보고했으면
    // 머리가 멈춘 것처럼 보이지 않게 한다. 살아 있는 작업이 없으면(완료 보기) 거짓.
    Field<Boolean> familyStale =
        field(
                DSL.condition(rFamilyHeadStale)
                    .and(rFamilyLiveNewsAt.le(AgentWorkRepository.staleBefore())))
            .as("f_stale");

    List<SelectField<?>> fields = new ArrayList<>(Arrays.asList(IssueRepository.ROW_FIELDS));
    fields.addAll(
        List.of(
            pRank,
            pSortAt,
            rProject,
            pSize,
            rRank,
            rSortAt,
            rGroup,
            rEpic,
            rGroupRank,
            rGroupSortAt,
            rGroupSize,
            rHead,
            rEndedWork,
            rFamilyRank,
            rFamilySortAt,
            rFamilyKey,
            rFamilyHead,
            rFamilySize,
            rFamilyHeadNumber,
            rFamilyLiveAt,
            familyStale));

    // 미완료(live) 보기인지 — terminal 상태만 요청했으면(active 없음) 완료 보기(WP-396 두 보기는 배타적으로 요청된다).
    // 미완료 보기의 최근 시각은 보고마다 바뀌는 휘발성 값이라 id 를 먼저 비교해 동률을 고정하고(WP-690), 완료 보기의 최근
    // 시각(종료 시각)은 바뀌지 않는 안정적인 값이자 "최근 종료가 있는 프로젝트가 위" 라는 의도된 동작이라 그대로 둔다.
    boolean liveTieBreak = terminal.isEmpty();

    // 커서가 준 id 목록을 담고 있으면 정렬 키로 seek 하지 않고 그 id 만 뺀다(WP-3363) — 순위는 요청마다 다시 계산되므로 급해진 행이 커서
    // 앞으로 넘어가도 빠지지 않는다. 바깥 단에서 거르므로 묶음·프로젝트 창 함수 값은 그대로다. id 는 배열 하나로 바인드한다.
    Condition seek = noCondition();
    if (q.cursor() != null && q.cursor().seenIds() != null) {
      seek = ISSUE.ID.ne(DSL.all(q.cursor().seenIds().toArray(Long[]::new)));
    } else if (q.cursor() != null) {
      // id 목록이 없는 커서(배포 전·상한 초과)는 정렬 키로 잇는다.
      AiTaskCursor c = q.cursor().position();
      SeekKey<?> projectId = SeekKey.desc(rProject, c.projectId());
      SeekKey<?> projectSortAt = SeekKey.desc(pSortAt, utc(c.projectSortAt()));
      SeekKey<?> groupIdKey = SeekKey.desc(rGroup, c.groupKey());
      SeekKey<?> groupSortAt = SeekKey.desc(rGroupSortAt, utc(c.groupSortAt()));
      SeekKey<?> familyIdKey = SeekKey.desc(rFamilyKey, c.familyKey());
      SeekKey<?> familySortAt = SeekKey.desc(rFamilySortAt, utc(c.familySortAt()));
      SeekKey<?> id = SeekKey.desc(ISSUE.ID, c.id());
      SeekKey<?> rowSortAt = SeekKey.desc(rSortAt, utc(c.sortAt()));
      List<SeekKey<?>> keys = new ArrayList<>();
      keys.add(SeekKey.asc(pRank, c.projectRank()));
      keys.addAll(
          liveTieBreak ? List.of(projectId, projectSortAt) : List.of(projectSortAt, projectId));
      keys.add(SeekKey.asc(rGroupRank, c.groupRank()));
      keys.addAll(
          liveTieBreak ? List.of(groupIdKey, groupSortAt) : List.of(groupSortAt, groupIdKey));
      keys.add(SeekKey.asc(rHead, c.headOrder()));
      // 가족 4키(WP-1800) — ORDER BY 와 같은 순서·방향.
      keys.add(SeekKey.asc(rFamilyRank, c.familyRank()));
      keys.addAll(
          liveTieBreak ? List.of(familyIdKey, familySortAt) : List.of(familySortAt, familyIdKey));
      keys.add(SeekKey.asc(rFamilyHead, c.familyHead()));
      keys.add(SeekKey.asc(rRank, c.rank()));
      keys.addAll(liveTieBreak ? List.of(id, rowSortAt) : List.of(rowSortAt, id));
      seek = after(keys);
    }

    List<SortField<?>> order = new ArrayList<>();
    order.add(pRank.asc());
    order.addAll(
        liveTieBreak
            ? List.<SortField<?>>of(rProject.desc(), pSortAt.desc())
            : List.<SortField<?>>of(pSortAt.desc(), rProject.desc()));
    order.add(rGroupRank.asc());
    order.addAll(
        liveTieBreak
            ? List.<SortField<?>>of(rGroup.desc(), rGroupSortAt.desc())
            : List.<SortField<?>>of(rGroupSortAt.desc(), rGroup.desc()));
    order.add(rHead.asc());
    // 가족 단계(WP-1800) — 가족 순위 ASC → (가족 키, 가족 최근 시각) 두 키(미완료면 키 먼저 — WP-690 과 같은 이유) → 가족 머리 먼저. 그래서
    // 부모 바로 뒤에 같은 가족의 하위가 연속으로 온다.
    order.add(rFamilyRank.asc());
    order.addAll(
        liveTieBreak
            ? List.<SortField<?>>of(rFamilyKey.desc(), rFamilySortAt.desc())
            : List.<SortField<?>>of(rFamilySortAt.desc(), rFamilyKey.desc()));
    order.add(rFamilyHead.asc());
    order.add(rRank.asc());
    order.addAll(
        liveTieBreak
            ? List.<SortField<?>>of(ISSUE.ID.desc(), rSortAt.desc())
            : List.<SortField<?>>of(rSortAt.desc(), ISSUE.ID.desc()));

    // 이슈 행 컬럼(ROW_FIELDS)의 상태 이름·색은 상태 조인에서 읽는다(WP-870). 1단 공통 테이블 식은 바깥 쿼리의 WITH 로 붙인다.
    return dsl.with(base)
        .select(fields)
        .from(IssueRepository.ISSUE_WITH_STATUS)
        .join(sorted)
        .on(rId.eq(ISSUE.ID))
        .where(seek)
        .orderBy(order)
        .limit(q.size())
        .fetch(
            r ->
                new AiTaskRow(
                    issueRepository.mapToRow(r),
                    r.get(pRank),
                    r.get(pSortAt).toInstant(),
                    r.get(rProject),
                    r.get(pSize),
                    r.get(rRank),
                    r.get(rSortAt).toInstant(),
                    r.get(rGroup),
                    r.get(rGroupRank),
                    r.get(rGroupSortAt).toInstant(),
                    r.get(rHead),
                    r.get(rGroupSize),
                    r.get(rEpic),
                    r.get(rEndedWork),
                    r.get(rFamilyRank),
                    r.get(rFamilySortAt).toInstant(),
                    r.get(rFamilyKey),
                    r.get(rFamilyHead),
                    r.get(rFamilySize),
                    r.get(rFamilyHeadNumber),
                    // 가족 최근 보고 — 살아 있는 작업이 없으면 NULL.
                    r.get(rFamilyLiveAt) == null ? null : r.get(rFamilyLiveAt).toInstant(),
                    Boolean.TRUE.equals(r.get(familyStale))));
  }

  /**
   * 대표 기록 집합 규칙(WP-2689) — 보고가 끊기지 않은 기록(fresh)이 있으면 그 기록들로, 없을 때만 살아 있는 기록 전체로 집계한다. 순위·마지막 보고 시각이
   * 같은 집합을 보게 한 곳에 둔다(집계 안 FILTER 에는 집계 조건을 쓸 수 없어 coalesce 로 고른다).
   */
  private static <T> Field<T> freshFirst(
      java.util.function.Function<Condition, Field<T>> agg, Condition fresh, Condition live) {
    return DSL.coalesce(agg.apply(fresh), agg.apply(live));
  }

  /**
   * 칩 식(WP-2689) — 보고가 끊기지 않은(fresh) 기록 중 해당 상태가 있으면 참, fresh 가 하나도 없을 때만 살아 있는(live) 기록으로 되돌아간다.
   */
  private static Condition liveChip(
      Condition fresh, Condition live, Condition anyFresh, java.util.Collection<?> states) {
    Condition freshHit = DSL.condition(DSL.boolOr(fresh.and(AGENT_WORK.STATE.in(states))));
    Condition liveHit = DSL.condition(DSL.boolOr(live.and(AGENT_WORK.STATE.in(states))));
    return freshHit.or(anyFresh.not().and(liveHit));
  }

  /** 건수 칩별 진행 중 상태 묶음 — 키로 집계 컬럼(w_live_<키>)을 찾는다(위치에 기대지 않게). */
  private static final Map<String, List<String>> CHIP_STATES = chipStates();

  /** 목록 진행 상태 필터 묶음의 키(viewCondition). */
  private static final String FILTER = "filter";

  private static Map<String, List<String>> chipStates() {
    Map<String, List<String>> m = new LinkedHashMap<>();
    m.put("input_required", List.of(AgentWorkState.INPUT_REQUIRED));
    m.put("review", List.of(AgentWorkState.REVIEW));
    // 차단됨 칩은 BLOCKED 와 AUTH_REQUIRED(인증 필요) 를 함께 센다 — 둘 다 사람이 풀어 줘야 진행되는 멈춤.
    m.put("blocked", List.of(AgentWorkState.BLOCKED, AgentWorkState.AUTH_REQUIRED));
    m.put("working", List.of(AgentWorkState.WORKING));
    m.put("waiting", List.of(AgentWorkState.WAITING));
    m.put("scheduled", List.of(AgentWorkState.SCHEDULED));
    return m;
  }

  /**
   * 빠른 필터 칩 건수 — 한 쿼리에서 미완료(all)·상태별·완료(done)를 FILTER WHERE 로 함께 센다. 작업 요약(LATERAL)은 이슈마다 한 번만
   * 계산한다. 범위·이슈 상태·우선순위는 목록과 같고 agentState·커서는 무시한다. 한 이슈에 여러 작업이 있으면 해당 상태 작업이 하나라도 있는 칩마다 센다.
   */
  public AiTaskCounts counts(long callerId, AiTaskQuery q) {
    WorkSummary w =
        new WorkSummary(callerId, q.all(), AgentWorkState.TERMINAL, CHIP_STATES, false, false);
    Condition open = w.open();
    Condition done = w.done();
    var r =
        dsl.select(
                count().filterWhere(open),
                // 조치 필요(WP-2362) — 멈춘 실행. 어느 상태 칩에도 들지 않는다.
                count().filterWhere(open.and(w.liveSusp)),
                count().filterWhere(open.and(DSL.condition(w.liveIn.get("input_required")))),
                count().filterWhere(open.and(DSL.condition(w.liveIn.get("review")))),
                count().filterWhere(open.and(DSL.condition(w.liveIn.get("blocked")))),
                count().filterWhere(open.and(DSL.condition(w.liveIn.get("working")))),
                count().filterWhere(open.and(DSL.condition(w.liveIn.get("waiting")))),
                count().filterWhere(open.and(DSL.condition(w.liveIn.get("scheduled")))),
                count().filterWhere(done))
            .from(ISSUE)
            .crossJoin(w.table)
            .where(facetCondition(callerId, q).and(open.or(done)))
            .fetchOne();
    return new AiTaskCounts(
        r.value1(),
        r.value2(),
        r.value3(),
        r.value4(),
        r.value5(),
        r.value6(),
        r.value7(),
        r.value8(),
        r.value9());
  }

  /** agentState 중 진행 상태. */
  private static List<String> activeStates(List<String> states) {
    return states == null ? List.of() : states.stream().filter(AgentWorkState::isActive).toList();
  }

  /** agentState 중 종료 상태 — 있으면 완료 보기를 요청한 것. */
  private static List<String> terminalStates(List<String> states) {
    return states == null ? List.of() : states.stream().filter(AgentWorkState::isTerminal).toList();
  }

  /**
   * 보기 조건(WP-396). 상태 필터가 없으면 미완료 기본 보기. 진행 상태는 그 상태의 진행 중 작업이 있는 미완료 행(w.liveIn[FILTER]), 종료 상태는
   * 완료 보기이며 둘이 섞이면 OR. 조치 필요(ACTION_REQUIRED, WP-2362)는 멈춘 실행이 있는 미완료 행이고 역시 OR 로 더해진다. 착수 전 AI 담당
   * 이슈는 기본 미완료 보기에만 포함된다(WP-2817).
   */
  private static Condition viewCondition(
      WorkSummary w, List<String> active, List<String> terminal, boolean actionRequired) {
    // 조치 필요만 요청해도(진행·종료 상태 없음) 기본 보기로 떨어지지 않는다(WP-2362).
    if (active.isEmpty() && terminal.isEmpty() && !actionRequired) return w.open();
    Condition c = DSL.falseCondition();
    if (actionRequired) c = c.or(w.open().and(w.liveSusp));
    if (!active.isEmpty()) c = c.or(w.open().and(DSL.condition(w.liveIn.get(FILTER))));
    if (!terminal.isEmpty()) c = c.or(w.done());
    return c;
  }

  /** 목록·건수 공용 조건 — 접근 범위 AND 이슈 상태·우선순위 필터. 작업 기록 사전 필터는 작업 요약 LATERAL 이, AI 작업 범위는 보기 조건이 맡는다. */
  private Condition facetCondition(long callerId, AiTaskQuery q) {
    Condition where = issueRepository.memberScopeCondition(callerId);
    if (q.statuses() != null && !q.statuses().isEmpty()) {
      where = where.and(ISSUE.STATUS.in(q.statuses()));
    }
    if (q.priorities() != null && !q.priorities().isEmpty()) {
      where = where.and(ISSUE.PRIORITY.in(q.priorities()));
    }
    return where;
  }
}
