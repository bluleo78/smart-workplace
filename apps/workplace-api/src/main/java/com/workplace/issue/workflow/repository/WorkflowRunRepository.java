package com.workplace.issue.workflow.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_MOVE_IDEMPOTENCY;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.jooq.Tables.WORKFLOW_VERSION;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.max;
import static org.jooq.impl.DSL.select;

import com.workplace.global.json.JsonMappers;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.workflow.domain.RunState;
import com.workplace.jooq.tables.NodeRun;
import com.workplace.user.dto.UserKind;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.JSONB;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 워크플로우 실행(workflow_run)·노드 방문(node_run)·이벤트·이동 멱등 응답 저장소(WP-1985). 실행 SQL 은 모두 여기에 둔다.
 *
 * <p>테넌트 격리는 RLS 와 tenant_id GUC 기본값이 맡으므로 tenant_id 를 넣지 않는다. 다만 RLS 는 FK 삽입을 막지 않으므로 부모
 * id(이슈·버전·실행)는 부르는 쪽이 권한 확인·잠금을 지난 값만 넘긴다. 트랜잭션·시각·판정은 부르는 쪽(서비스) 몫이고, 저장소는 넘겨받은 시각을 그대로 쓰며 JSON 의
 * 내용은 검사하지 않는다.
 */
@Repository
@RequiredArgsConstructor
public class WorkflowRunRepository {

  /** 활성 실행 상태 — 이슈당 하나만 허용하는 부분 유일 색인의 조건과 같다. */
  public static final List<String> ACTIVE_STATUSES = List.of("RUNNING", "WAITING", "SUSPENDED");

  /** 실행 상태 다섯 전부(WP-2157) — 상태별 수의 0 채우기·목록 status 허용값이 같은 어휘를 쓴다. */
  public static final List<String> ALL_STATUSES =
      List.of("RUNNING", "WAITING", "SUSPENDED", "COMPLETED", "CANCELED");

  /** 목록 status 로 받는 진행 중 묶음 이름 — 상태 값이 아니라 {@link #ACTIVE_STATUSES} 를 가리킨다(WP-2157). */
  public static final String ACTIVE_GROUP = "ACTIVE";

  private final DSLContext dsl;

  /**
   * 실행을 시작한다(revision 0). 이슈에 이미 활성 실행이 있으면 부분 유일 색인 충돌을 {@code ON CONFLICT DO NOTHING} 으로 삼켜 empty
   * 를 돌려준다 — 동시 시작의 경합을 예외 없이 DB 가 가른다. 충돌 대상은 부분 유일 색인뿐이다(나머지 칸에는 유일 제약이 없다).
   */
  public Optional<RunRow> insertRun(
      long issueId,
      long versionId,
      String status,
      String currentNode,
      String contextJson,
      Long startedBy,
      Instant startedAt) {
    return dsl.insertInto(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.ISSUE_ID, issueId)
        .set(WORKFLOW_RUN.WORKFLOW_VERSION_ID, versionId)
        .set(WORKFLOW_RUN.STATUS, status)
        .set(WORKFLOW_RUN.CURRENT_NODE, currentNode)
        .set(WORKFLOW_RUN.CONTEXT, JSONB.valueOf(contextJson))
        .set(WORKFLOW_RUN.STARTED_BY, startedBy)
        .set(WORKFLOW_RUN.STARTED_AT, utc(startedAt))
        .onConflictDoNothing()
        .returning()
        .fetchOptional()
        .map(WorkflowRunRows::toRun);
  }

  /** 이슈의 활성 실행(RUNNING·WAITING·SUSPENDED). 부분 유일 색인 덕에 많아야 하나다. */
  public Optional<RunRow> findActiveByIssue(long issueId) {
    return dsl.selectFrom(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issueId))
        .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
        .fetchOptional()
        .map(WorkflowRunRows::toRun);
  }

  /**
   * 그 시각 뒤에 이 이슈에서 시작한 실행이 하나라도 있는가 — 활성이든 끝났든(WP-2182 코드 리뷰 수정). 이슈 생성 트리거의 미룬 AI 깨우기가 「생성 뒤 다른
   * 사건(라벨 추가·상태 변경)이 실행을 만들었다가 그 실행이 이미 끝났거나 취소된」 경우에도 다시 깨우지 않게 쓴다.
   *
   * @param since 이 시각 이후(같은 시각 포함)에 시작한 실행만 본다
   */
  public boolean existsRunStartedSince(long issueId, Instant since) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(WORKFLOW_RUN)
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issueId))
            .and(WORKFLOW_RUN.STARTED_AT.ge(since.atOffset(ZoneOffset.UTC))));
  }

  /**
   * 이슈의 지금 실행 — 활성 실행, 없으면 가장 최근 실행(끝난 것)을 한 번의 질의로 읽는다. 활성 실행은 부분 유일 색인 {@code
   * uq_workflow_run_active_issue}(V333) 로 이슈마다 최대 하나라, 활성 우선 → id 내림차순의 첫 줄이 곧 「활성, 없으면 가장 최근」이다.
   */
  public Optional<RunRow> findCurrentByIssue(long issueId) {
    return dsl.selectFrom(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issueId))
        .orderBy(
            DSL.when(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES), 0).otherwise(1).asc(),
            WORKFLOW_RUN.ID.desc())
        .limit(1)
        .fetchOptional()
        .map(WorkflowRunRows::toRun);
  }

  /** id 로 실행을 읽는다. 다른 테넌트의 것은 RLS 로 보이지 않는다. */
  public Optional<RunRow> findRun(long id) {
    return dsl.selectFrom(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ID.eq(id))
        .fetchOptional()
        .map(WorkflowRunRows::toRun);
  }

  /**
   * revision 비교 갱신 — {@code expectedRevision} 과 같을 때만 상태·현재 노드·문맥·끝난 시각을 바꾸고 revision 을 1 올린다. 바뀐
   * 행이 없으면(다른 요청이 먼저 갱신) false 이고 행은 그대로다. 부르는 쪽은 false 를 409 STALE 로 옮긴다.
   */
  public boolean compareAndAdvance(
      long runId,
      int expectedRevision,
      String status,
      String currentNode,
      String contextJson,
      Instant endedAt) {
    return dsl.update(WORKFLOW_RUN)
            .set(WORKFLOW_RUN.STATUS, status)
            .set(WORKFLOW_RUN.CURRENT_NODE, currentNode)
            .set(WORKFLOW_RUN.CONTEXT, JSONB.valueOf(contextJson))
            .set(WORKFLOW_RUN.ENDED_AT, endedAt == null ? null : utc(endedAt))
            .set(WORKFLOW_RUN.REVISION, WORKFLOW_RUN.REVISION.plus(1))
            .where(WORKFLOW_RUN.ID.eq(runId))
            .and(WORKFLOW_RUN.REVISION.eq(expectedRevision))
            .execute()
        == 1;
  }

  /**
   * 실행을 다른 버전으로 옮기는 revision 비교 갱신(WP-2490) — {@code expectedRevision} 과 같고 활성일 때만 버전을 바꾸고 revision
   * 을 1 올린다. 상태·현재 노드·문맥은 건드리지 않는다(멈춘 실행은 멈춘 채 옮겨진다). revision 이 올라 옛 revision 의 이동은 STALE 로 막힌다.
   *
   * @return 바뀌었으면 true(아니면 다른 요청이 먼저 갱신했거나 끝난 실행)
   */
  public boolean compareAndMigrate(long runId, int expectedRevision, long newVersionId) {
    return dsl.update(WORKFLOW_RUN)
            .set(WORKFLOW_RUN.WORKFLOW_VERSION_ID, newVersionId)
            .set(WORKFLOW_RUN.REVISION, WORKFLOW_RUN.REVISION.plus(1))
            .where(WORKFLOW_RUN.ID.eq(runId))
            .and(WORKFLOW_RUN.REVISION.eq(expectedRevision))
            .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
            .execute()
        == 1;
  }

  /**
   * 빈 담당 방문 채우기(WP-2186) — 담당이 빈 배열이고 ACTIVE 인 방문만 담당을 넣는다(조건부 갱신). 이미 담당이 있거나 닫힌 방문은 건드리지 않아 「노드
   * 담당은 이동이 정한다」 규칙을 지킨다. workflow_assigned_ids 는 그대로(빈 채) 둔다 — 담당은 사람이 이슈 담당으로 넣은 것이다.
   *
   * @return 갱신했으면 true
   */
  public boolean fillNodeRunAssignees(long nodeRunId, List<Long> assigneeIds) {
    return dsl.update(NODE_RUN)
            .set(NODE_RUN.ASSIGNEE_IDS, assigneeIds.toArray(Long[]::new))
            .where(NODE_RUN.ID.eq(nodeRunId))
            .and(NODE_RUN.STATUS.eq(RunState.NODE_ACTIVE))
            .and(DSL.cardinality(NODE_RUN.ASSIGNEE_IDS).eq(0))
            .execute()
        == 1;
  }

  /**
   * 열린 방문의 담당 바꾸기(WP-2242) — 아직 나오지 않은(left_at 없음) 방문의 담당만 통째로 바꾼다. 방문 번호·들어간 시각·상태는 그대로라 방문 수에 세지
   * 않는다. workflow_assigned_ids(워크플로우가 이슈 담당에 더한 사람)는 건드리지 않는다 — 이슈 담당은 이 변경과 따로다.
   *
   * @return 갱신했으면 true(이미 닫힌 방문이면 false)
   */
  public boolean replaceNodeRunAssignees(long nodeRunId, List<Long> assigneeIds) {
    return dsl.update(NODE_RUN)
            .set(NODE_RUN.ASSIGNEE_IDS, assigneeIds.toArray(Long[]::new))
            .where(NODE_RUN.ID.eq(nodeRunId))
            .and(NODE_RUN.LEFT_AT.isNull())
            .execute()
        == 1;
  }

  /**
   * 열린 방문의 workflow_assigned_ids(워크플로우가 이슈 담당에 넣은 사람)를 바꾼다(WP-2778 다시 나누기) — 노드를 떠날 때 이 목록의 사람만 이슈
   * 담당에서 빠지므로, 담당을 다른 AI 로 옮길 때 새로 넣은 AI 도 떠날 때 빠지게 맞춘다. 닫힌 방문이면 바꾸지 않는다.
   *
   * @return 바꿨는지
   */
  public boolean replaceNodeRunWorkflowAssigned(long nodeRunId, List<Long> workflowAssignedIds) {
    return dsl.update(NODE_RUN)
            .set(NODE_RUN.WORKFLOW_ASSIGNED_IDS, workflowAssignedIds.toArray(Long[]::new))
            .where(NODE_RUN.ID.eq(nodeRunId))
            .and(NODE_RUN.LEFT_AT.isNull())
            .execute()
        == 1;
  }

  /** 노드 방문을 연다(들어간 시각 = {@code enteredAt}). 같은 (실행, 노드, 방문 번호) 나 열린 방문이 둘이면 DB 제약이 막는다. */
  public NodeRunRow insertNodeRun(
      long runId,
      String nodeKey,
      int visitNo,
      String status,
      List<Long> assigneeIds,
      List<Long> workflowAssignedIds,
      boolean viaReturn,
      Instant enteredAt) {
    return WorkflowRunRows.toNodeRun(
        dsl.insertInto(NODE_RUN)
            .set(NODE_RUN.RUN_ID, runId)
            .set(NODE_RUN.NODE_KEY, nodeKey)
            .set(NODE_RUN.VISIT_NO, visitNo)
            .set(NODE_RUN.STATUS, status)
            .set(NODE_RUN.ASSIGNEE_IDS, assigneeIds.toArray(Long[]::new))
            .set(NODE_RUN.WORKFLOW_ASSIGNED_IDS, workflowAssignedIds.toArray(Long[]::new))
            .set(NODE_RUN.VIA_RETURN, viaReturn)
            .set(NODE_RUN.ENTERED_AT, utc(enteredAt))
            .returning()
            .fetchSingle());
  }

  /**
   * 들어가자마자 닫히는 노드 방문 한 줄(자동 노드 통과·end·연쇄 한도 FAILED) — 들어간 시각과 나온 시각이 같다. {@link #insertNodeRun} 뒤
   * {@link #completeNodeRun} 을 부른 것과 칸 값이 같다(결과·출력·의견·행위자는 null). 방문 id 가 이후에 필요 없는 곳에서 쓴다.
   *
   * @param error FAILED 로 닫을 때의 실패 메시지(그 밖에는 null)
   */
  public void insertClosedNodeRun(
      long runId,
      String nodeKey,
      int visitNo,
      String status,
      List<Long> assigneeIds,
      List<Long> workflowAssignedIds,
      boolean viaReturn,
      String error,
      Instant at) {
    dsl.insertInto(NODE_RUN)
        .set(NODE_RUN.RUN_ID, runId)
        .set(NODE_RUN.NODE_KEY, nodeKey)
        .set(NODE_RUN.VISIT_NO, visitNo)
        .set(NODE_RUN.STATUS, status)
        .set(NODE_RUN.ASSIGNEE_IDS, assigneeIds.toArray(Long[]::new))
        .set(NODE_RUN.WORKFLOW_ASSIGNED_IDS, workflowAssignedIds.toArray(Long[]::new))
        .set(NODE_RUN.VIA_RETURN, viaReturn)
        .set(NODE_RUN.ERROR, error)
        .set(NODE_RUN.ENTERED_AT, utc(at))
        .set(NODE_RUN.LEFT_AT, utc(at))
        .execute();
  }

  /**
   * 노드 방문을 닫는다 — 끝 상태·결과·출력·의견 댓글·실패 메시지·행위자·나온 시각을 채운다. 담당 목록은 건드리지 않는다. {@code
   * outputsJson}·{@code commentId}·{@code error}·{@code actorId} 는 없으면 null({@code error} 는 FAILED
   * 로 닫을 때 — 연쇄 한도 초과 기록).
   */
  public void completeNodeRun(
      long nodeRunId,
      String status,
      String outcome,
      String outputsJson,
      Long commentId,
      String error,
      Long actorId,
      Instant leftAt) {
    dsl.update(NODE_RUN)
        .set(NODE_RUN.STATUS, status)
        .set(NODE_RUN.OUTCOME, outcome)
        .set(NODE_RUN.OUTPUTS, outputsJson == null ? null : JSONB.valueOf(outputsJson))
        .set(NODE_RUN.COMMENT_ID, commentId)
        .set(NODE_RUN.ERROR, error)
        .set(NODE_RUN.ACTOR_ID, actorId)
        .set(NODE_RUN.LEFT_AT, utc(leftAt))
        .where(NODE_RUN.ID.eq(nodeRunId))
        .execute();
  }

  /**
   * 열린 노드 방문을 막힘·실패 상태로 바꾼다(WP-1986 — AI 의 차단·실패 보고). 나온 시각(left_at)은 채우지 않는다 — 막힌 방문이 지금 방문으로 남아야
   * 조치(다시 시도 등)가 그 방문을 닫고 이어 간다.
   *
   * @param status BLOCKED 또는 FAILED
   * @param waitingReason 막힌 사유(보고 상태 — BLOCKED·AUTH_REQUIRED). 실패면 null
   * @param error 보고의 note(없으면 null)
   */
  public void blockNodeRun(long nodeRunId, String status, String waitingReason, String error) {
    dsl.update(NODE_RUN)
        .set(NODE_RUN.STATUS, status)
        .set(NODE_RUN.WAITING_REASON, waitingReason)
        .set(NODE_RUN.ERROR, error)
        .where(NODE_RUN.ID.eq(nodeRunId))
        .execute();
  }

  /**
   * 멈춘(FAILED) 방문을 다시 연다(WP-2347 반응 없음 자동 재개) — ACTIVE 로 되돌리고 error·waiting_reason 을 비운다. FAILED 인
   * 방문만 바꾸는 조건부 갱신이라 그새 다른 상태가 된 방문은 건드리지 않는다.
   *
   * @return 바꿨으면 true
   */
  public boolean reopenNodeRun(long nodeRunId) {
    return dsl.update(NODE_RUN)
            .set(NODE_RUN.STATUS, "ACTIVE")
            .setNull(NODE_RUN.WAITING_REASON)
            .setNull(NODE_RUN.ERROR)
            .where(NODE_RUN.ID.eq(nodeRunId))
            .and(NODE_RUN.STATUS.eq("FAILED"))
            .execute()
        == 1;
  }

  /**
   * 이슈들의 활성 실행을 한 문장으로 CANCELED 로 끝낸다(WP-1986 — 이슈 닫기·삭제). 활성인 것만 바꾸므로 활성 실행이 없는 이슈는 아무 일도 없다.
   * revision 을 1 올린다 — 옛 revision 을 든 이동·조치가 409 STALE 로 걸러지게.
   *
   * <p>잠금: 부르는 쪽(닫힘 경로)이 이미 이슈 행을 갱신한 트랜잭션 안이라 상태 조건부 UPDATE 하나로 충분하다(설계 §9-6).
   *
   * @return 이번에 끝낸 실행(끝난 뒤 모습) — 열린 방문 닫기·이벤트·RunEnded 발행에 쓴다
   */
  public List<RunRow> cancelActiveRunsOfIssues(Collection<Long> issueIds, Instant endedAt) {
    if (issueIds == null || issueIds.isEmpty()) {
      return List.of();
    }
    return dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, RunState.CANCELED)
        .set(WORKFLOW_RUN.ENDED_AT, utc(endedAt))
        .set(WORKFLOW_RUN.REVISION, WORKFLOW_RUN.REVISION.plus(1))
        .where(WORKFLOW_RUN.ISSUE_ID.in(issueIds))
        .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
        .returning()
        .fetch(WorkflowRunRows::toRun);
  }

  /**
   * 실행 하나를 revision 비교로 CANCELED 로 끝낸다(조치 CANCEL 이 쓴다). 활성이 아니거나 revision 이 다르면 false 이고 행은 그대로다.
   * 끝낸 뒤 열린 방문은 {@link #cancelOpenNodeRuns} 로 닫는다.
   */
  public boolean cancelActiveRun(long runId, int expectedRevision, Instant endedAt) {
    return dsl.update(WORKFLOW_RUN)
            .set(WORKFLOW_RUN.STATUS, RunState.CANCELED)
            .set(WORKFLOW_RUN.ENDED_AT, utc(endedAt))
            .set(WORKFLOW_RUN.REVISION, WORKFLOW_RUN.REVISION.plus(1))
            .where(WORKFLOW_RUN.ID.eq(runId))
            .and(WORKFLOW_RUN.REVISION.eq(expectedRevision))
            .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
            .execute()
        == 1;
  }

  /**
   * 실행들의 열린 방문(나온 시각 없음 — ACTIVE·BLOCKED, 그리고 실패 보고로 FAILED 가 된 막힌 방문)을 CANCELED 로 닫는다(나온 시각 =
   * {@code leftAt}). 막힘·실패 사유(waiting_reason·error)는 지우지 않고 남긴다 — 왜 멈춰 있었는지 기록이 보이게.
   */
  public void cancelOpenNodeRuns(Collection<Long> runIds, Instant leftAt) {
    if (runIds == null || runIds.isEmpty()) {
      return;
    }
    dsl.update(NODE_RUN)
        .set(NODE_RUN.STATUS, RunState.CANCELED)
        .set(NODE_RUN.LEFT_AT, utc(leftAt))
        .where(NODE_RUN.RUN_ID.in(runIds))
        .and(NODE_RUN.LEFT_AT.isNull())
        .execute();
  }

  /**
   * 탈퇴 AI 맞추기 대상 한 건(WP-2719) — 이슈와, 그 이슈 지금 방문의 담당 중 이슈 담당에서 빠진 AI.
   *
   * @param agentIds 지금 방문 담당 순서를 지킨 AI id(비어 있지 않다)
   */
  public record DepartureCandidate(long issueId, long projectId, List<Long> agentIds) {}

  /**
   * 노드 담당에 남은 탈퇴 AI 가 있는 이슈를 이슈 id 오름차순으로 {@code limit} 개(이슈 수) 찾는다(WP-2719). 주기 맞추기가 놓친 정리를 메운다.
   * 트랜잭션·테넌트 컨텍스트 안에서 부른다(RLS).
   *
   * <p>조건: 진행 중 실행의 지금 노드에서 아직 떠나지 않은 가장 최근 방문(단건 규칙의 {@code latestVisit} 과 같다 — 같은 노드 키 중 id 가 가장
   * 큰 것이 이미 떠났으면 대상 아님) · 방문 담당 중 AI 이면서 그 이슈 담당도 직접 프로젝트 구성원도 아닌 원소가 있다 · 삭제되지 않은 이슈 · id 가 커서 뒤.
   * 이슈 담당 AI 를 제외하는 까닭: 정리({@code applyOne})는 잠금 뒤 이슈 담당에 없는 AI 만 빼므로, 이슈 담당에 있는 AI 는 고칠 수 없는 대상이라
   * 상한 안에서 자리만 차지하고 같은 이슈가 매번 다시 뽑혀 뒤 이슈가 굶는다. 상한은 방문 행·원소 수가 아니라 이슈 수다(진행 중 실행은 이슈마다 하나).
   */
  public List<DepartureCandidate> findDepartureCandidates(long afterIssueId, int limit) {
    // 지금 노드 키의 가장 최근 방문 id — 실행마다 하나.
    NodeRun latest = NODE_RUN.as("latest");
    Field<Long> latestId =
        DSL.field(
            select(max(latest.ID))
                .from(latest)
                .where(latest.RUN_ID.eq(WORKFLOW_RUN.ID))
                .and(latest.NODE_KEY.eq(WORKFLOW_RUN.CURRENT_NODE)));
    // 방문 담당 원소 중 AI 이면서 이슈 담당도 직접 프로젝트 구성원도 아닌 것.
    // 직접 구성원을 거르는 까닭: 역할로 배정된 구성원 AI(이슈 담당 아님)가 매 회차 후보 자리를 차지해 실제 탈퇴 AI 처리가 늦어지지 않게 한다.
    // 부서 구성원 판정은 Java(findMemberUserIdsByProjects)가 한다 — 부서는 사람만 구성원으로 치므로 AI 는 사실상 직접 행만 본다.
    Table<?> elems =
        DSL.table("unnest({0}) with ordinality as elem(id, ord)", NODE_RUN.ASSIGNEE_IDS);
    Field<Long> elemId = DSL.field(DSL.name("elem", "id"), Long.class);
    Field<Long> elemOrd = DSL.field(DSL.name("elem", "ord"), Long.class);
    Condition gone =
        USER.KIND
            .eq(UserKind.AGENT)
            .andNotExists(
                select(DSL.one())
                    .from(ISSUE_ASSIGNEE)
                    .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(ISSUE.ID))
                    .and(ISSUE_ASSIGNEE.USER_ID.eq(elemId)))
            .andNotExists(
                select(DSL.one())
                    .from(PROJECT_MEMBER)
                    .where(PROJECT_MEMBER.PROJECT_ID.eq(ISSUE.PROJECT_ID))
                    .and(PROJECT_MEMBER.USER_ID.eq(elemId)));
    // 걸러 낼 때는 EXISTS(첫 원소에서 멈춘다), 돌려줄 때만 방문 담당 순서(ord)대로 배열로 모은다 — SQL 에서 바로 원소를 돌려줘 AI 판정·이슈
    // 담당 조회를 Java 에서 다시 하지 않는다.
    Field<Long[]> goneIds =
        DSL.field(
            select(DSL.arrayAgg(elemId).orderBy(elemOrd))
                .from(elems)
                .join(USER)
                .on(USER.ID.eq(elemId))
                .where(gone));
    // 거르기를 WHERE 의 EXISTS 로 두고 배열은 SELECT 목록에만 둔다 — 이슈 id 순 LIMIT 이 상한만큼 찾으면 멈추고, 비싼 배열 모으기는 돌려줄
    // 행에만 한다(PostgreSQL 은 정렬·LIMIT 위로 비싼 목록 식 계산을 미룬다). 예전처럼 파생 테이블에서 배열을 먼저 모은 뒤 바깥에서 자르면 커서 뒤
    // 모든 활성 실행에 배열을 계산해, 활성 실행이 많은 테넌트에서 스케줄러 문장 제한에 걸릴 수 있다(WP-2719 리뷰 후속).
    // 실행이 이슈마다 하나라 상한 = 이슈 수.
    return dsl.select(ISSUE.ID, ISSUE.PROJECT_ID, goneIds)
        .from(WORKFLOW_RUN)
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .join(NODE_RUN)
        .on(NODE_RUN.RUN_ID.eq(WORKFLOW_RUN.ID))
        .where(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
        .and(NODE_RUN.ID.eq(latestId))
        .and(NODE_RUN.LEFT_AT.isNull())
        .and(ISSUE.DELETED_AT.isNull())
        .and(ISSUE.ID.gt(afterIssueId))
        .andExists(select(DSL.one()).from(elems).join(USER).on(USER.ID.eq(elemId)).where(gone))
        .orderBy(ISSUE.ID)
        .limit(limit)
        .fetch(r -> new DepartureCandidate(r.value1(), r.value2(), List.of(r.value3())));
  }

  /** 실행의 노드 방문 전부 — 들어간 순서(id 순). */
  public List<NodeRunRow> findNodeRuns(long runId) {
    return dsl.selectFrom(NODE_RUN)
        .where(NODE_RUN.RUN_ID.eq(runId))
        .orderBy(NODE_RUN.ID)
        .fetch(WorkflowRunRows::toNodeRun);
  }

  /**
   * 열린 실행(RUNNING·WAITING)의 활성 방문(ACTIVE) 전부 — 기다림 타이머(WP-1987)가 오래 머문 방문을 찾는 입력. id 순.
   * SUSPENDED(멈춤) 실행은 사람이 조치할 때까지 기다리는 상태라 타이머 대상이 아니다.
   */
  public List<NodeRunRow> findActiveNodeRunsOfOpenRuns() {
    return dsl.select(NODE_RUN.fields())
        .from(NODE_RUN)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
        .where(NODE_RUN.STATUS.eq("ACTIVE"))
        .and(WORKFLOW_RUN.STATUS.in("RUNNING", "WAITING"))
        // 이미 관리자에게 알린(TIMER_ESCALATE) 방문은 더 할 일이 없어 매 poll 마다 다시 읽지 않는다.
        .andNotExists(
            select(DSL.one())
                .from(WORKFLOW_RUN_EVENT)
                .where(WORKFLOW_RUN_EVENT.RUN_ID.eq(NODE_RUN.RUN_ID))
                .and(WORKFLOW_RUN_EVENT.TYPE.eq("TIMER_ESCALATE"))
                .and(payloadNodeRunId().eq(NODE_RUN.ID.cast(String.class))))
        .orderBy(NODE_RUN.ID)
        .fetchInto(NODE_RUN)
        .map(WorkflowRunRows::toNodeRun);
  }

  /**
   * 실행 중(RUNNING) 실행의 활성 방문(ACTIVE) 전부 — 담당 AI 반응 없음 감시(WP-2246)의 입력. id 순. 타이머 후보({@link
   * #findActiveNodeRunsOfOpenRuns})와 달리 TIMER_ESCALATE 가 남은 방문도 포함한다 — 타이머가 관리자에게 알린 뒤에도 담당 AI 가 끝내
   * 시작하지 않으면 감시가 실행을 멈춰야 하기 때문이다(중복 멈춤은 서비스가 방문 재확인·실행 상태로 막는다).
   */
  public List<NodeRunRow> findActiveNodeRunsOfRunningRuns() {
    return dsl.select(NODE_RUN.fields())
        .from(NODE_RUN)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
        .where(NODE_RUN.STATUS.eq("ACTIVE"))
        .and(WORKFLOW_RUN.STATUS.eq("RUNNING"))
        .orderBy(NODE_RUN.ID)
        .fetchInto(NODE_RUN)
        .map(WorkflowRunRows::toNodeRun);
  }

  /** 타이머 이벤트 payload 의 nodeRunId 글 — SQL 에서 방문과 맞대는 한 곳의 식. */
  private static Field<String> payloadNodeRunId() {
    return DSL.field("{0}->>'nodeRunId'", String.class, WORKFLOW_RUN_EVENT.PAYLOAD);
  }

  /** 실행의 한 종류 이벤트 중 그 방문(nodeRunId)의 것 — 타이머 표시 이벤트 확인용. 없으면 empty. */
  public Optional<RunEventRow> findVisitEvent(long runId, String type, long nodeRunId) {
    return dsl.selectFrom(WORKFLOW_RUN_EVENT)
        .where(WORKFLOW_RUN_EVENT.RUN_ID.eq(runId))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq(type))
        .and(payloadNodeRunId().eq(Long.toString(nodeRunId)))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .limit(1)
        .fetchOptional()
        .map(WorkflowRunRows::toEvent);
  }

  /**
   * 방문(nodeRunId)에 묶인 이벤트 중 types 에 드는 가장 최근 것 하나(id 가 가장 큰 것) — 멈춘 까닭을 이벤트 종류마다 따로 묻지 않고 한 번에 읽는다
   * (WP-2246). 없으면 빈 값.
   */
  public Optional<RunEventRow> findLatestVisitEvent(
      long runId, Collection<String> types, long nodeRunId) {
    return dsl.selectFrom(WORKFLOW_RUN_EVENT)
        .where(WORKFLOW_RUN_EVENT.RUN_ID.eq(runId))
        .and(WORKFLOW_RUN_EVENT.TYPE.in(types))
        .and(payloadNodeRunId().eq(Long.toString(nodeRunId)))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(1)
        .fetchOptional()
        .map(WorkflowRunRows::toEvent);
  }

  /**
   * 열린 실행의 활성 방문을 잠근다 — 타이머가 같은 방문을 동시에 처리하지 않게 하고, 후보 조회 뒤 멈춘(SUSPENDED)·취소·완료된 실행에 알리지 않게
   * 한다(WP-1987 리뷰). 호출자가 아는 runId 로 실행 행을 바로 잠근다. 방문이 그새 ACTIVE 가 아니거나(떠남) 실행이 RUNNING·WAITING 이
   * 아니면 false.
   *
   * <p>두 단계로, 실행 행 → 방문 행 순서로 잠근다(노드 이동·멈춤이 실행 행을 먼저 고치는 순서와 같아 교착이 없다):
   *
   * <ol>
   *   <li>실행 행 FOR SHARE + 상태 조건 — 커밋 안 된 멈춤·취소(실행 행 UPDATE)가 있으면 그 커밋을 기다리고, READ COMMITTED 의
   *       재확인으로 바뀐 상태를 보고 건너뛴다. KEY SHARE 는 키가 아닌 열 UPDATE 와 충돌하지 않아 상태 변경을 기다리지 못하므로 SHARE 를 쓴다.
   *       반대로 이 방문 트랜잭션이 끝날 때까지 그 실행의 이동·멈춤이 기다리지만, 방문 트랜잭션은 이벤트·알림 몇 건이라 짧다.
   *   <li>방문 행 FOR UPDATE + ACTIVE 조건 — 다른 파드의 타이머와 같은 방문을 겹쳐 처리하지 않는다.
   * </ol>
   */
  public boolean lockActiveNodeRunOfOpenRun(long runId, long nodeRunId) {
    boolean runOpen =
        dsl.select(WORKFLOW_RUN.ID)
            .from(WORKFLOW_RUN)
            .where(WORKFLOW_RUN.ID.eq(runId))
            .and(WORKFLOW_RUN.STATUS.in("RUNNING", "WAITING"))
            .forShare()
            .fetchOptional()
            .isPresent();
    if (!runOpen) return false;
    return dsl.select(NODE_RUN.ID)
        .from(NODE_RUN)
        .where(NODE_RUN.ID.eq(nodeRunId))
        .and(NODE_RUN.STATUS.eq("ACTIVE"))
        .forUpdate()
        .fetchOptional()
        .isPresent();
  }

  /** 실행 이벤트를 쌓고 그 id 를 돌려준다. {@code actorId} 는 시스템이 일으킨 것이면 null. */
  public long insertEvent(long runId, String type, String payloadJson, Long actorId, Instant at) {
    return dsl.insertInto(WORKFLOW_RUN_EVENT)
        .set(WORKFLOW_RUN_EVENT.RUN_ID, runId)
        .set(WORKFLOW_RUN_EVENT.TYPE, type)
        .set(WORKFLOW_RUN_EVENT.PAYLOAD, JSONB.valueOf(payloadJson))
        .set(WORKFLOW_RUN_EVENT.ACTOR_ID, actorId)
        .set(WORKFLOW_RUN_EVENT.AT, utc(at))
        .returningResult(WORKFLOW_RUN_EVENT.ID)
        .fetchSingle()
        .value1();
  }

  /**
   * 이미 쌓은 이벤트 내용에 숫자 칸 하나를 더한다(WP-3084 리뷰 후속) — 복구 옮기기가 진입 뒤에야 아는 질문 단계 방문 id 를 싣되, 이벤트는 진입 이벤트보다
   * 먼저 쌓아 id 순서(옮기기 → 진입)를 지키려는 것이다.
   */
  public void putEventPayloadNumber(long eventId, String key, long value) {
    dsl.update(WORKFLOW_RUN_EVENT)
        .set(
            WORKFLOW_RUN_EVENT.PAYLOAD,
            DSL.field(
                "{0} || jsonb_build_object({1}, {2})",
                JSONB.class, WORKFLOW_RUN_EVENT.PAYLOAD, DSL.val(key), DSL.val(value)))
        .where(WORKFLOW_RUN_EVENT.ID.eq(eventId))
        .execute();
  }

  /** 실행의 이벤트 전부 — 일어난 순서(id 순). */
  public List<RunEventRow> findEvents(long runId) {
    return dsl.selectFrom(WORKFLOW_RUN_EVENT)
        .where(WORKFLOW_RUN_EVENT.RUN_ID.eq(runId))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(WorkflowRunRows::toEvent);
  }

  /**
   * 실행의 가장 최근 이벤트 limit 건 — 최신이 앞(id 내림차순) — 하나만 볼 때는 limit 1. 자동 재개(WP-2347)의 이동의 revision
   * 판정(WP-2347)이 쓴다.
   */
  public List<RunEventRow> findLatestEvents(long runId, int limit) {
    return dsl.selectFrom(WORKFLOW_RUN_EVENT)
        .where(WORKFLOW_RUN_EVENT.RUN_ID.eq(runId))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(limit)
        .fetch()
        .map(WorkflowRunRows::toEvent);
  }

  /** 실행의 한 종류 이벤트만 — 일어난 순서(id 순). 종류는 SQL 로 걸러 다른 이벤트를 읽지 않는다(WP-1986). */
  public List<RunEventRow> findEvents(long runId, String type) {
    return dsl.selectFrom(WORKFLOW_RUN_EVENT)
        .where(WORKFLOW_RUN_EVENT.RUN_ID.eq(runId))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq(type))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(WorkflowRunRows::toEvent);
  }

  /**
   * 그 방문에 대한 그 종류·그 까닭의 이벤트가 있는지 — payload 의 nodeRunId·reason 을 SQL 로 걸러 이벤트를 읽어 오지 않는다(WP-3243).
   * 반응 없음 감시가 빈 방문마다 매 회차 부르므로 전부 읽어 파싱하지 않게 한다.
   */
  public boolean existsVisitEvent(long runId, String type, long nodeRunId, String reason) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(WORKFLOW_RUN_EVENT)
            .where(WORKFLOW_RUN_EVENT.RUN_ID.eq(runId))
            .and(WORKFLOW_RUN_EVENT.TYPE.eq(type))
            .and(
                DSL.field("{0}->>'nodeRunId'", String.class, WORKFLOW_RUN_EVENT.PAYLOAD)
                    .eq(String.valueOf(nodeRunId)))
            .and(DSL.field("{0}->>'reason'", String.class, WORKFLOW_RUN_EVENT.PAYLOAD).eq(reason)));
  }

  /** 같은 실행·같은 key 로 저장된 첫 응답(없으면 empty). key 는 실행마다 따로다. */
  public Optional<IdempotentRow> findIdempotent(long runId, String key) {
    return dsl.select(WORKFLOW_MOVE_IDEMPOTENCY.ACTOR_ID, WORKFLOW_MOVE_IDEMPOTENCY.RESPONSE)
        .from(WORKFLOW_MOVE_IDEMPOTENCY)
        .where(WORKFLOW_MOVE_IDEMPOTENCY.RUN_ID.eq(runId))
        .and(WORKFLOW_MOVE_IDEMPOTENCY.KEY.eq(key))
        .fetchOptional(r -> new IdempotentRow(r.value1(), r.value2().data()));
  }

  /** 첫 응답을 저장한다. 같은 (실행, key) 가 이미 있으면 덮지 않고 false — 첫 응답이 이긴다. */
  public boolean insertIdempotent(long runId, String key, Long actorId, String responseJson) {
    return dsl.insertInto(WORKFLOW_MOVE_IDEMPOTENCY)
            .set(WORKFLOW_MOVE_IDEMPOTENCY.RUN_ID, runId)
            .set(WORKFLOW_MOVE_IDEMPOTENCY.KEY, key)
            .set(WORKFLOW_MOVE_IDEMPOTENCY.ACTOR_ID, actorId)
            .set(WORKFLOW_MOVE_IDEMPOTENCY.RESPONSE, JSONB.valueOf(responseJson))
            .onConflictDoNothing()
            .execute()
        == 1;
  }

  /**
   * 정의의 실행 목록 한 쪽 — 최신순(id 내림차순), {@code limit} 개까지(WP-1985 설계 §11). 거르기·cursor 는 모두 SQL 에서 해 쪽 크기와
   * cursor 가 어긋나지 않게 한다.
   *
   * <ul>
   *   <li>삭제된 이슈와 정의의 프로젝트 밖 이슈의 실행은 뺀다(호출자가 읽을 수 있음은 정의의 프로젝트로 확인했다 — 이슈는 프로젝트를 옮기지 않는다)
   *   <li>{@code assigneeId} 는 지금 노드 방문(실행의 가장 최근 node_run)의 담당만 본다 — 앞 노드의 담당은 걸리지 않는다
   *   <li>지금 노드 방문은 LEFT JOIN 이라 방문이 없는 실행도 빠지지 않는다
   * </ul>
   *
   * @param status 실행 상태 하나(null 이면 거르지 않음)
   * @param node 지금 노드 키(null 이면 거르지 않음)
   * @param assigneeId 지금 노드 담당(null 이면 거르지 않음)
   * @param beforeId 이 id 보다 작은 실행만(null 이면 처음부터)
   */
  public List<RunListRow> findRunsOfWorkflow(
      long workflowId,
      long projectId,
      String status,
      String node,
      Long assigneeId,
      Long beforeId,
      int limit) {
    var current = NODE_RUN.as("cur");
    var other = NODE_RUN.as("nr");
    Condition where = workflowRunScope(workflowId, projectId);
    if (status != null) {
      // WP-2157: "ACTIVE" 는 상태 값이 아니라 진행 중 묶음(RUNNING·WAITING·SUSPENDED)이다.
      where =
          ACTIVE_GROUP.equals(status)
              ? where.and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
              : where.and(WORKFLOW_RUN.STATUS.eq(status));
    }
    if (node != null) {
      where = where.and(WORKFLOW_RUN.CURRENT_NODE.eq(node));
    }
    if (assigneeId != null) {
      where = where.and(DSL.val(assigneeId).eq(DSL.any(current.ASSIGNEE_IDS)));
    }
    if (beforeId != null) {
      where = where.and(WORKFLOW_RUN.ID.lt(beforeId));
    }
    return dsl.select(
            WORKFLOW_RUN.ID,
            WORKFLOW_RUN.ISSUE_ID,
            ISSUE.NUMBER,
            ISSUE.TITLE,
            WORKFLOW_RUN.STATUS,
            WORKFLOW_RUN.CURRENT_NODE,
            WORKFLOW_RUN.WORKFLOW_VERSION_ID,
            WORKFLOW_VERSION.VERSION_NO,
            WORKFLOW_RUN.STARTED_AT,
            current.ASSIGNEE_IDS,
            current.ENTERED_AT)
        .from(WORKFLOW_RUN)
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .leftJoin(current)
        .on(
            current.ID.eq(
                select(max(other.ID)).from(other).where(other.RUN_ID.eq(WORKFLOW_RUN.ID))))
        .where(where)
        .orderBy(WORKFLOW_RUN.ID.desc())
        .limit(limit)
        .fetch(
            r ->
                new RunListRow(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    r.value4(),
                    r.value5(),
                    r.value6(),
                    r.value7(),
                    r.value8(),
                    r.value9().toInstant(),
                    r.value10() == null ? List.of() : List.copyOf(Arrays.asList(r.value10())),
                    r.value11() == null ? null : r.value11().toInstant()));
  }

  /**
   * 정의의 한 노드를 결과를 골라 나간 최근 방문(WP-2179) — 나간 시각 내림차순 {@code limit} 건. 열린 방문(left_at 없음)과 결과 없이 닫힌
   * 방문(취소·되돌림)은 뺀다. 실행 범위(모든 버전·정의의 프로젝트·삭제 이슈 제외)는 목록과 같다.
   *
   * @param node 노드 키
   */
  public List<NodeVisitRow> findLeftVisits(
      long workflowId, long projectId, String node, int limit) {
    return dsl.select(
            WORKFLOW_RUN.ID,
            WORKFLOW_RUN.ISSUE_ID,
            ISSUE.NUMBER,
            ISSUE.TITLE,
            WORKFLOW_RUN.WORKFLOW_VERSION_ID,
            NODE_RUN.OUTCOME,
            NODE_RUN.ENTERED_AT,
            NODE_RUN.LEFT_AT)
        .from(NODE_RUN)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .where(workflowRunScope(workflowId, projectId))
        .and(NODE_RUN.NODE_KEY.eq(node))
        .and(NODE_RUN.LEFT_AT.isNotNull())
        .and(NODE_RUN.OUTCOME.isNotNull())
        .orderBy(NODE_RUN.LEFT_AT.desc(), NODE_RUN.ID.desc())
        .limit(limit)
        .fetch(
            r ->
                new NodeVisitRow(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    r.value4(),
                    r.value5(),
                    r.value6(),
                    r.value7(),
                    r.value8()));
  }

  /**
   * 이 정의의 어느 버전으로든 활성(RUNNING·WAITING·SUSPENDED) 실행이 하나라도 있는지 — 정의 삭제 판정 전용(WP-2180 리뷰 후속). {@link
   * #countActiveByVersion} 과 달리 휴지통(삭제된) 이슈의 실행도 센다: 휴지통 이슈는 되살릴 수 있어 그 실행이 다시 돌 수 있으므로, 남은 채 정의를
   * 지우면 안 된다.
   */
  public boolean existsActiveRunForWorkflow(long workflowId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(WORKFLOW_RUN)
            .join(WORKFLOW_VERSION)
            .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
            .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(workflowId))
            .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES)));
  }

  /**
   * 정의의 활성 실행 중 최신 게시 버전이 아닌 것(WP-2490 일괄 옮기기 대상) — 지운 이슈의 실행은 뺀다. id 오름차순.
   *
   * @param activeVersionId 최신 게시 버전 id(이 버전의 실행은 대상이 아니다)
   * @param fromVersionId 이 버전의 실행만(null 이면 최신이 아닌 모든 버전)
   */
  public List<RunRow> findActiveRunsNotOnVersion(
      long workflowId, long activeVersionId, Long fromVersionId, int limit) {
    return dsl.select(WORKFLOW_RUN.fields())
        .from(WORKFLOW_RUN)
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .where(notOnVersion(workflowId, activeVersionId, fromVersionId))
        .orderBy(WORKFLOW_RUN.ID.asc())
        .limit(limit)
        .fetchInto(WORKFLOW_RUN)
        .map(WorkflowRunRows::toRun);
  }

  /** {@link #findActiveRunsNotOnVersion} 와 같은 조건의 전체 수 — 응답의 remaining 계산용. */
  public int countActiveRunsNotOnVersion(
      long workflowId, long activeVersionId, Long fromVersionId) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(WORKFLOW_RUN)
            .join(WORKFLOW_VERSION)
            .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
            .join(ISSUE)
            .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
            .where(notOnVersion(workflowId, activeVersionId, fromVersionId)));
  }

  /** 일괄 옮기기 대상 조건 — 이 정의의 활성 실행, 살아 있는 이슈, 최신 버전이 아님(fromVersionId 가 있으면 그 버전만). */
  private static Condition notOnVersion(long workflowId, long activeVersionId, Long fromVersionId) {
    Condition c =
        WORKFLOW_VERSION
            .WORKFLOW_ID
            .eq(workflowId)
            .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
            .and(ISSUE.DELETED_AT.isNull())
            .and(WORKFLOW_RUN.WORKFLOW_VERSION_ID.ne(activeVersionId));
    return fromVersionId == null ? c : c.and(WORKFLOW_RUN.WORKFLOW_VERSION_ID.eq(fromVersionId));
  }

  /**
   * 이 정의의 활성 실행 중 휴지통에 없는(살아 있는) 이슈의 실행이 있는지 — 삭제가 409 일 때 어떤 안내를 낼지 가르는 데만 쓴다(WP-2180 리뷰 후속). 휴지통
   * 이슈의 실행뿐이면 실행 목록에 보이지 않으므로 「실행 보기」 대신 이슈를 복원·영구 삭제하라고 알려야 한다.
   */
  public boolean existsActiveRunOnLiveIssueForWorkflow(long workflowId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(WORKFLOW_RUN)
            .join(WORKFLOW_VERSION)
            .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
            .join(ISSUE)
            .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
            .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(workflowId))
            .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
            .and(ISSUE.DELETED_AT.isNull()));
  }

  /**
   * 정의의 버전별 활성 실행 수(버전 id → 수). 활성 실행이 없는 버전은 담지 않는다. 버전 응답의 「남은 실행 수」와 게시의 {@code
   * runningRunsOnOlderVersions} 가 쓴다.
   *
   * <p>삭제된 이슈의 실행은 세지 않는다 — 실행 목록·노드 배지({@code countActiveByNode})도 삭제된 이슈를 빼므로, 목록에 안 보이는 실행이 남은
   * 수로 잡히면 안 된다.
   */
  public Map<Long, Integer> countActiveByVersion(long workflowId) {
    Condition active =
        WORKFLOW_VERSION
            .WORKFLOW_ID
            .eq(workflowId)
            .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
            .and(ISSUE.DELETED_AT.isNull());
    Map<Long, Integer> out = new LinkedHashMap<>();
    dsl.select(WORKFLOW_RUN.WORKFLOW_VERSION_ID, count())
        .from(WORKFLOW_RUN)
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .where(active)
        .groupBy(WORKFLOW_RUN.WORKFLOW_VERSION_ID)
        .orderBy(WORKFLOW_RUN.WORKFLOW_VERSION_ID)
        .forEach(r -> out.put(r.value1(), r.value2()));
    return out;
  }

  /**
   * 내가 담당인 활성 노드 방문의 실행들(WP-1991 「내 차례」) — 방문이 ACTIVE 이고 {@code userId} 가 그 담당에 있으며, 실행이 WAITING 이고
   * 지금 노드의 방문이며, 이슈가 삭제되지 않은 것. 들어간 시각 오름차순(오래 기다린 순) {@code offset} 번째부터 {@code limit} 개(서비스가 페이지로
   * 이어 읽는다).
   *
   * <p>사람 노드(human_task) 판정·프로젝트 읽기 권한은 모델·접근 판정이 필요해 부르는 쪽(서비스)이 거른다. 앞 방문의 행위자는 같은 실행에서 id 가 바로
   * 앞인 방문의 actor_id 다.
   *
   * <p>{@code agentNodes} 가 true 면 AI 노드(agent_task)용이다(WP-2255) — AI 노드는 실행이 RUNNING 으로도 머무르므로 실행
   * 상태를 RUNNING·WAITING 으로 넓힌다. {@code projectKey} 가 있으면 그 프로젝트의 이슈만 거른다(없으면 전체).
   */
  public List<MyTurnRow> findMyActiveTurns(
      long userId, boolean agentNodes, String projectKey, int limit, int offset) {
    var cur = NODE_RUN.as("cur");
    var prev = NODE_RUN.as("prv");
    Field<Long> handedBy =
        DSL.field(
            select(prev.ACTOR_ID)
                .from(prev)
                .where(prev.RUN_ID.eq(cur.RUN_ID))
                .and(prev.ID.lt(cur.ID))
                .orderBy(prev.ID.desc())
                .limit(1));
    return dsl.select(
            WORKFLOW_RUN.ID,
            WORKFLOW_RUN.ISSUE_ID,
            ISSUE.NUMBER,
            ISSUE.TITLE,
            ISSUE.PROJECT_ID,
            WORKFLOW_VERSION.ID,
            WORKFLOW_VERSION.VERSION_NO,
            WORKFLOW.ID,
            WORKFLOW.NAME,
            cur.NODE_KEY,
            cur.ENTERED_AT,
            WORKFLOW_RUN.CONTEXT,
            handedBy)
        .from(cur)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(cur.RUN_ID))
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(WORKFLOW)
        .on(WORKFLOW.ID.eq(WORKFLOW_VERSION.WORKFLOW_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .where(cur.STATUS.eq("ACTIVE"))
        .and(DSL.val(userId).eq(DSL.any(cur.ASSIGNEE_IDS)))
        .and(
            agentNodes
                ? WORKFLOW_RUN.STATUS.in("RUNNING", "WAITING")
                : WORKFLOW_RUN.STATUS.eq("WAITING"))
        .and(cur.NODE_KEY.eq(WORKFLOW_RUN.CURRENT_NODE))
        .and(ISSUE.DELETED_AT.isNull())
        .and(
            projectKey == null
                ? DSL.noCondition()
                : ISSUE.PROJECT_ID.in(
                    select(PROJECT.ID)
                        .from(PROJECT)
                        .where(PROJECT.KEY.eq(projectKey.toUpperCase(java.util.Locale.ROOT)))))
        .orderBy(cur.ENTERED_AT.asc(), cur.ID.asc())
        .limit(limit)
        .offset(offset)
        .fetch(
            r ->
                new MyTurnRow(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    r.value4(),
                    r.value5(),
                    r.value6(),
                    r.value7(),
                    r.value8(),
                    r.value9(),
                    r.value10(),
                    r.value11().toInstant(),
                    r.value12().data(),
                    r.value13()));
  }

  /**
   * 이슈들의 사람 차례(WP-2265) — 활성(RUNNING·WAITING) 실행의 지금 노드가 ACTIVE 방문이고 게시본 모델에서 human_task 인 것을 이슈 id
   * 로 모아 읽는다. 종료(DONE·CANCELED) 이슈는 뺀다. 이슈당 활성 실행·진행 방문은 하나(부분 유일 색인)라 이슈마다 최대 한 건이다. 목록
   * 쿼리(AiTaskRepository)가 쓰는 판정과 같은 정의이며, 노드 이름·returnTo 는 모델 JSON 의 해당 노드에서 읽는다.
   */
  public Map<Long, HumanTurnRow> findHumanTurnsByIssueIds(Collection<Long> issueIds) {
    Map<Long, HumanTurnRow> out = new LinkedHashMap<>();
    if (issueIds == null || issueIds.isEmpty()) return out;
    // 모델의 지금 노드 원소(human_task 만) — 없으면 NULL 이라 where 로 거른다.
    Field<JSONB> node =
        DSL.field(
            "(select nd.v from jsonb_array_elements({0} -> 'nodes') as nd(v)"
                + " where nd.v ->> 'key' = {1} and nd.v ->> 'type' = 'human_task' limit 1)",
            JSONB.class, WORKFLOW_VERSION.MODEL, WORKFLOW_RUN.CURRENT_NODE);
    dsl.select(
            WORKFLOW_RUN.ISSUE_ID,
            NODE_RUN.NODE_KEY,
            NODE_RUN.ASSIGNEE_IDS,
            NODE_RUN.ENTERED_AT,
            node)
        .from(WORKFLOW_RUN)
        .join(NODE_RUN)
        .on(NODE_RUN.RUN_ID.eq(WORKFLOW_RUN.ID))
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.in(issueIds))
        .and(WORKFLOW_RUN.STATUS.in("RUNNING", "WAITING"))
        .and(NODE_RUN.STATUS.eq("ACTIVE"))
        .and(NODE_RUN.NODE_KEY.eq(WORKFLOW_RUN.CURRENT_NODE))
        .and(ISSUE.STATUS.notIn(IssueStatuses.CLOSED))
        .and(node.isNotNull())
        .forEach(
            r -> {
              var n = JsonMappers.JACKSON2.readTree(r.value5().data());
              String name = n.path("name").isString() ? n.path("name").asString() : null;
              boolean asking =
                  n.path("returnTo").isString() && !n.path("returnTo").asString().isBlank();
              out.put(
                  r.value1(),
                  new HumanTurnRow(
                      r.value1(),
                      r.value2(),
                      name,
                      Arrays.asList(r.value3()),
                      r.value4().toInstant(),
                      asking));
            });
    return out;
  }

  /** 반응 없음 멈춤 이벤트 종류(WorkflowRunWriter.NODE_UNRESPONSIVE 와 같은 문자열) — 멈춘 까닭 매핑과 cause 읽기가 함께 쓴다. */
  private static final String NODE_UNRESPONSIVE_EVENT = "NODE_UNRESPONSIVE";

  /**
   * 방문을 멈추는 이벤트 종류(WorkflowRunWriter 의 NODE_UNRESPONSIVE·NODE_BLOCKED·NODE_FAILED 와 같은 문자열,
   * WP-2362) — 멈춘 까닭(rule)이 이 종류에서 정해지고, AI 위임 작업 목록(AiTaskRepository)의 「조치 필요」 시각도 이 이벤트 시각을 쓴다.
   */
  public static final Map<String, String> SUSPEND_RULES =
      Map.of(
          NODE_UNRESPONSIVE_EVENT,
          "UNRESPONSIVE",
          "NODE_BLOCKED",
          "BLOCKED",
          "NODE_FAILED",
          "FAILED");

  /** 멈춘 실행에 멈춤 이벤트가 없을 때(연쇄 방문 한도로 멈춤)의 rule — WorkflowRunViews.suspendReason 도 이 값을 쓴다. */
  public static final String VISIT_LIMIT_RULE = "VISIT_LIMIT";

  /**
   * 이슈들의 멈춘 실행(WP-2362) — 실행이 SUSPENDED 이고 이슈가 종료되지 않은 것의 지금 노드 가장 최근 방문을 이슈 id 로 모아 읽는다. 이슈당 활성
   * 실행은 하나(부분 유일 색인)라 이슈마다 최대 한 건이다. 멈춘 까닭(rule)은 그 방문의 가장 최근 멈춤 이벤트 종류(없으면 VISIT_LIMIT — {@code
   * WorkflowRunViews.suspendReason} 과 같은 규칙), 멈춘 시각은 그 이벤트 시각(없으면 방문 진입 시각)이다. 목록
   * 쿼리(AiTaskRepository)의 조치 필요 판정과 같은 정의이며, 이벤트는 페이지 단위로 한 번에 읽는다. 노드 이름은 게시본 모델의 노드에서 읽고(없으면
   * null) message 는 방문 error 다.
   */
  public Map<Long, SuspendedRunRow> findSuspendedByIssueIds(Collection<Long> issueIds) {
    Map<Long, SuspendedRunRow> out = new LinkedHashMap<>();
    if (issueIds == null || issueIds.isEmpty()) return out;
    // 모델의 지금 노드 이름 — 노드가 없거나 이름이 문자열이 아니면 NULL.
    Field<String> nodeName =
        DSL.field(
            "(select nd.v ->> 'name' from jsonb_array_elements({0} -> 'nodes') as nd(v)"
                + " where nd.v ->> 'key' = {1} limit 1)",
            String.class, WORKFLOW_VERSION.MODEL, WORKFLOW_RUN.CURRENT_NODE);
    // 지금 노드의 가장 최근 방문만 읽도록 방문 번호 최댓값을 구하는 서브쿼리용 별칭 — 방문이 많아도 방문·이벤트를 다 읽지 않는다.
    var latest = NODE_RUN.as("latest_visit");
    var rows =
        dsl.select(
                WORKFLOW_RUN.ISSUE_ID,
                WORKFLOW_RUN.ID,
                NODE_RUN.ID,
                NODE_RUN.NODE_KEY,
                NODE_RUN.ASSIGNEE_IDS,
                NODE_RUN.ENTERED_AT,
                NODE_RUN.ERROR,
                nodeName)
            .from(WORKFLOW_RUN)
            .join(NODE_RUN)
            .on(NODE_RUN.RUN_ID.eq(WORKFLOW_RUN.ID))
            .join(WORKFLOW_VERSION)
            .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
            .join(ISSUE)
            .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
            .where(WORKFLOW_RUN.ISSUE_ID.in(issueIds))
            .and(WORKFLOW_RUN.STATUS.eq(RunState.SUSPENDED))
            .and(NODE_RUN.NODE_KEY.eq(WORKFLOW_RUN.CURRENT_NODE))
            // 지금 노드의 가장 최근 방문 — AiTaskRepository.suspendedAtQuery 와 같은 조건. (run, node, visit_no) 가
            // 유일해 이슈당 한 행이다.
            .and(
                NODE_RUN.VISIT_NO.eq(
                    select(max(latest.VISIT_NO))
                        .from(latest)
                        .where(latest.RUN_ID.eq(WORKFLOW_RUN.ID))
                        .and(latest.NODE_KEY.eq(WORKFLOW_RUN.CURRENT_NODE))))
            .and(ISSUE.STATUS.notIn(IssueStatuses.CLOSED))
            .fetch();
    if (rows.isEmpty()) return out;
    // 방문별 멈춤 이벤트를 한 번에 — id 순으로 읽어 마지막 것이 가장 최근(rule), 시각은 가장 늦은 것.
    List<Long> runIds = rows.map(x -> x.value2());
    List<String> visitIds = rows.map(x -> Long.toString(x.value3()));
    Map<String, String> ruleByVisit = new LinkedHashMap<>();
    Map<String, OffsetDateTime> atByVisit = new LinkedHashMap<>();
    // WP-3035: 반응 없음 이벤트의 payload rule(OFFLINE 등) — 가장 최근 멈춤 이벤트가 반응 없음일 때만 cause 로 싣는다.
    Map<String, String> causeByVisit = new LinkedHashMap<>();
    dsl.select(
            payloadNodeRunId(),
            WORKFLOW_RUN_EVENT.TYPE,
            WORKFLOW_RUN_EVENT.AT,
            DSL.field("{0}->>'rule'", String.class, WORKFLOW_RUN_EVENT.PAYLOAD))
        .from(WORKFLOW_RUN_EVENT)
        .where(WORKFLOW_RUN_EVENT.RUN_ID.in(runIds))
        .and(WORKFLOW_RUN_EVENT.TYPE.in(SUSPEND_RULES.keySet()))
        .and(payloadNodeRunId().in(visitIds))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .forEach(
            e -> {
              ruleByVisit.put(e.value1(), SUSPEND_RULES.get(e.value2()));
              if (NODE_UNRESPONSIVE_EVENT.equals(e.value2()))
                causeByVisit.put(e.value1(), e.value4());
              else causeByVisit.remove(e.value1());
              atByVisit.merge(e.value1(), e.value3(), (a, b) -> a.isAfter(b) ? a : b);
            });
    for (var x : rows) {
      long issueId = x.value1();
      String visit = Long.toString(x.value3());
      OffsetDateTime at = atByVisit.getOrDefault(visit, x.value6());
      out.put(
          issueId,
          new SuspendedRunRow(
              issueId,
              x.value4(),
              x.value8(),
              ruleByVisit.getOrDefault(visit, VISIT_LIMIT_RULE),
              x.value7(),
              at.toInstant(),
              Arrays.asList(x.value5()),
              causeByVisit.get(visit)));
    }
    return out;
  }

  /**
   * 정의의 노드별 활성(RUNNING·WAITING·SUSPENDED) 실행 수(노드 키 → 수, WP-1991). 게시(활성) 버전의 실행만 센다 — 옛 버전 실행은 같은
   * 노드 키여도 다른 모델의 노드라 현재 그래프의 배지로 섞으면 안 된다. 삭제된 이슈의 실행은 세지 않고, 지금 노드가 없는 실행·0 인 노드는 담지 않는다. 목록을 끝까지
   * 읽지 않고 DB 에서 센다.
   */
  public Map<String, Integer> countActiveByNode(long workflowId) {
    Map<String, Integer> out = new LinkedHashMap<>();
    dsl.select(WORKFLOW_RUN.CURRENT_NODE, count())
        .from(WORKFLOW_RUN)
        .join(WORKFLOW)
        .on(WORKFLOW.ACTIVE_VERSION_ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .where(WORKFLOW.ID.eq(workflowId))
        .and(WORKFLOW_RUN.STATUS.in(ACTIVE_STATUSES))
        .and(WORKFLOW_RUN.CURRENT_NODE.isNotNull())
        .and(ISSUE.DELETED_AT.isNull())
        .groupBy(WORKFLOW_RUN.CURRENT_NODE)
        .orderBy(WORKFLOW_RUN.CURRENT_NODE)
        .forEach(r -> out.put(r.value1(), r.value2()));
    return out;
  }

  /**
   * 정의의 실행 상태별 수(WP-2157 실행 탭 합계). 목록({@code findRunsOfWorkflow})과 같은 범위 — 모든 버전의 실행을 세되 그 프로젝트의 이슈
   * 실행만 세고 삭제된 이슈의 실행은 뺀다(탭 합계가 목록에 보이는 수와 어긋나지 않게). 다섯 상태 키를 0 포함해 모두 담는다.
   */
  public Map<String, Integer> countByStatus(long workflowId, long projectId) {
    Map<String, Integer> out = new LinkedHashMap<>();
    for (String s : ALL_STATUSES) {
      out.put(s, 0);
    }
    dsl.select(WORKFLOW_RUN.STATUS, count())
        .from(WORKFLOW_RUN)
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW_RUN.WORKFLOW_VERSION_ID))
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_RUN.ISSUE_ID))
        .where(workflowRunScope(workflowId, projectId))
        .groupBy(WORKFLOW_RUN.STATUS)
        .forEach(r -> out.put(r.value1(), r.value2()));
    return out;
  }

  /**
   * 정의의 실행 범위 조건(WP-2157) — 목록과 상태별 수가 함께 쓴다. 모든 버전의 실행이되 정의의 프로젝트 이슈 것만, 삭제된 이슈는 뺀다. 호출하는 쪽 쿼리가
   * WORKFLOW_VERSION·ISSUE 를 조인해 둬야 한다.
   */
  private static Condition workflowRunScope(long workflowId, long projectId) {
    return WORKFLOW_VERSION
        .WORKFLOW_ID
        .eq(workflowId)
        .and(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.DELETED_AT.isNull());
  }

  /** Instant 를 DB 시각 칸에 넣을 UTC OffsetDateTime 으로. */
  private static OffsetDateTime utc(Instant at) {
    return OffsetDateTime.ofInstant(at, ZoneOffset.UTC);
  }
}
