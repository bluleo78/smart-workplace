package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AGENT_WORK_EVENT;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.dto.UserSummary;
import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.issue.dto.AgentWorkPatch;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.user.dto.AgentRuntime;
import com.workplace.user.dto.UserKind;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.InsertOnDuplicateStep;
import org.jooq.Name;
import org.jooq.Record;
import org.jooq.Result;
import org.jooq.ResultQuery;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * AI 작업 기록 저장소(WP-377). 진행 중 = ended_at IS NULL, 종료 = ended_at 설정 + 종료
 * 상태(COMPLETED·FAILED·CANCELED·REJECTED). 모든 갱신은 updated_at 을 now() 로 올린다.
 *
 * <p>상태 변경 이력(agent_work_event)은 쓰기 경로마다 여기서 남긴다 — 변경 후 행을 {@code RETURNING} 으로 받아 같은 문장 안에서 이벤트로
 * 넣으므로 다시 읽지 않고, 문장 하나라 행 변경과 이벤트가 함께 성공·실패한다(트리거는 쓰지 않는다).
 *
 * <p>시각(updated_at·ended_at)은 JVM 시계가 아니라 DB 시계(current_timestamp)로 찍는다 — insert 의 DEFAULT now() 와
 * 같은 시계를 써야 무소식(2시간) 판정·급한 순 정렬이 앱 서버 간 시계 차이에 흔들리지 않는다.
 */
@Repository
@RequiredArgsConstructor
public class AgentWorkRepository {

  /** 무소식 판정 기준 — WORKING 인데 마지막 보고가 이 시간 이상 지났으면 stale. 다음 회차 예정 시각이 이만큼 지나면 overdue. */
  public static final Duration STALE_AFTER = Duration.ofHours(2);

  private final DSLContext dsl;

  /** 작업 행 조회 결과. 시각은 Instant 로 변환해 돌려준다. */
  public record AgentWorkRow(
      long id,
      long issueId,
      long workerId,
      String tool,
      String state,
      String note,
      Integer progress,
      Integer stepsDone,
      Integer stepsTotal,
      Instant startedAt,
      Instant updatedAt,
      // 종료 시각 — 진행 중이면 null(WP-396 완료 보기의 시간 칸).
      Instant endedAt,
      // 다음 실행 시각 — 다음 회차 대기(SCHEDULED)에서 AI 가 정했을 때만 값이 있다(WP-450).
      Instant nextRunAt) {}

  /** 작업 행 + 작업자 요약(목록·상세 표시용). stale·overdue·unreported 는 DB 시계로 계산한 무소식·예정 지연·시작 보고 없음 여부. */
  public record AgentWorkWithWorker(
      AgentWorkRow work, UserSummary worker, boolean stale, boolean overdue, boolean unreported) {}

  /**
   * "살아 있는 AI 작업" 의 단일 정의 — ISSUE 와 조인된 상태에서 진행 중 행({@link #liveRow})이고 이슈가 종료되지 않은({@link
   * #issueOpen}) 것. 종료 이슈에 남은 진행 중 행은 작업으로 치지 않는다(조회·순위·건수·범위·필터 일관). AI 위임 작업 집계({@code
   * AiTaskRepository})는 두 조각을 따로 쓴다 — 행 조건은 집계 안, 이슈 조건은 집계 밖.
   */
  public static Condition liveWork() {
    return AGENT_WORK.ISSUE_ID.eq(ISSUE.ID).and(liveRow()).and(issueOpen());
  }

  /** 진행 중 작업 행 — ended_at IS NULL 이면 상태와 무관하게 진행 중. */
  public static Condition liveRow() {
    return AGENT_WORK.ENDED_AT.isNull();
  }

  /** 이슈(바깥 ISSUE)가 종료(DONE·CANCELED)되지 않음 — 종료 이슈의 진행 중 행은 살아 있는 작업이 아니다. */
  public static Condition issueOpen() {
    return ISSUE.STATUS.notIn(IssueStatuses.CLOSED);
  }

  /**
   * 무소식(stale) — 작업 중인데 마지막 보고가 {@link #STALE_AFTER} 넘게 지났다. JVM 이 아니라 DB 시계로 판정해 updated_at 을 찍는
   * 시계와 맞춘다.
   */
  public static Condition stale() {
    return AGENT_WORK
        .STATE
        .eq(AgentWorkState.WORKING)
        .and(
            DSL.greatest(
                    AGENT_WORK.UPDATED_AT,
                    DSL.coalesce(AGENT_WORK.HEARTBEAT_AT, AGENT_WORK.UPDATED_AT))
                .le(staleBefore()));
  }

  /** 예정 지연(overdue, WP-450) — 다음 회차 대기인데 예정 시각이 지났다. 시각 없는 양보형(next_run_at null)은 대상이 아니다. */
  public static Condition overdue() {
    return AGENT_WORK
        .STATE
        .eq(AgentWorkState.SCHEDULED)
        .and(AGENT_WORK.NEXT_RUN_AT.le(staleBefore()));
  }

  /**
   * 시작 보고 없음(unreported, WP-3006) — 담당자로 지정돼 작업 예정(SUBMITTED)인데 {@link #STALE_AFTER} 넘게 AI 가 시작 보고를
   * 하지 않았다. SUBMITTED 는 WORKING 으로 넘어가기 전이라 heartbeat 도 없으므로 updated_at 만 본다(stale 과 달리 heartbeat 를
   * 보지 않는다). stale 은 작업 중 무소식이라 둘은 상태로 서로 배타다.
   *
   * <p>외부(EXTERNAL) AI 만 대상이다 — 내부 AI 는 슬롯이 날 때까지 SUBMITTED 로 기다리는 게 정상이고, 「새 작업 받기」 를 끈
   * (agent_runtime_setting.accept_new_work=false) AI 는 일부러 새 일을 시작하지 않으므로, 둘 다 시작 보고가 없어도 경고하지 않는다.
   * 설정 행이 없는 AI(외부 AI 는 대개 없다)는 받는 쪽(기본값 true)으로 본다. USER 와 조인된 쿼리에서만 쓴다.
   */
  public static Condition unreported() {
    return AGENT_WORK
        .STATE
        .eq(AgentWorkState.SUBMITTED)
        .and(AGENT_WORK.UPDATED_AT.le(staleBefore()))
        .and(USER.AGENT_RUNTIME.eq(AgentRuntime.EXTERNAL))
        .andNotExists(
            DSL.selectOne()
                .from(AGENT_RUNTIME_SETTING)
                .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(AGENT_WORK.WORKER_ID))
                .and(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK.isFalse()));
  }

  /**
   * 무소식 기준 시각 — DB 시계의 지금에서 {@link #STALE_AFTER} 를 뺀 값. WP-1800 부터 AI 위임 작업 목록이 가족(부모·하위) 최근 보고의
   * 무소식 판정에 같은 기준을 쓰도록 공개한다.
   */
  public static Field<OffsetDateTime> staleBefore() {
    return staleBefore(STALE_AFTER);
  }

  /** DB 시계의 지금에서 {@code age} 를 뺀 시각 — 서버 시계 하나로 「오래된 행」을 가르는 식(서버 AI 도는 실행 표도 쓴다, WP-1986). */
  public static Field<OffsetDateTime> staleBefore(Duration age) {
    return DSL.field("now() - make_interval(secs => {0})", OffsetDateTime.class, age.toSeconds());
  }

  /**
   * AI 하트비트(WP-2352) — 이슈와 그 조상 이슈의 호출자 작업 중(WORKING) 진행 행에 heartbeat_at 을 now() 로 찍는다(하위 이슈에서 일하면
   * 부모 이슈의 행도 살아 있다). 마지막 하트비트가 1분 안이면 건드리지 않아 잦은 호출이 쓰기를 부풀리지 않는다. updated_at 은 올리지 않고 이벤트도 남기지
   * 않는다 — 하트비트는 상태 보고가 아니라 이력·화면 갱신·무소식 판정(updated_at)과 분리된 신호다. 갱신한 행 수 반환.
   */
  public int touchHeartbeat(long agentUserId, long issueId) {
    return dsl.execute(
        """
        -- 조상 사슬은 deleted_at 을 거르지 않는다(삭제된 조상의 열린 WORKING 행도 살려 둠 — 무해). descendantKeys 와 일부러 다르다.
        WITH RECURSIVE chain(id, parent_issue_id) AS (
          SELECT id, parent_issue_id FROM issue WHERE id = {0}
          UNION
          SELECT i.id, i.parent_issue_id FROM issue i JOIN chain c ON i.id = c.parent_issue_id
        )
        UPDATE agent_work SET heartbeat_at = now()
        WHERE worker_id = {1} AND state = {2} AND ended_at IS NULL
          AND issue_id IN (SELECT id FROM chain)
          AND (heartbeat_at IS NULL OR heartbeat_at < now() - interval '1 minute')
        """,
        DSL.val(issueId), DSL.val(agentUserId), DSL.val(AgentWorkState.WORKING));
  }

  /**
   * AI 들의 마지막 진행 보고 시각(WP-3006) — AI 가 직접 일하는 상태(WORKING·BLOCKED·WAITING·SCHEDULED)의 끝나지 않은({@link
   * #liveRow}) 행 중 열린 이슈({@link #issueOpen})의 것만 updated_at 최댓값을 낸다. 사람
   * 차례(REVIEW·INPUT_REQUIRED·AUTH_REQUIRED· PAUSED)로 멈춘 행은 AI 가 조용한 게 정상이라 빼고(안 빼면 「보고 n시간 전」 경고가
   * 거짓으로 뜬다), SUBMITTED 는 AI 가 아직 시작 보고를 하지 않은 행이라 보고로 치지 않으며, 종료 이슈에 남은 행도 작업이 아니라 뺀다.
   * heartbeat_at 은 상태 보고가 아니라 보지 않는다(무소식 판정의 heartbeat 와 일부러 다르다). 그런 행이 없는 AI 는 결과에 없다. 부분 인덱스
   * agent_work_worker_active_idx(worker_id) WHERE ended_at IS NULL 로 AI 들의 진행 중 행만 읽는다.
   */
  public Map<Long, Instant> lastReportAt(Collection<Long> agentIds) {
    if (agentIds.isEmpty()) return Map.of();
    Field<OffsetDateTime> last = DSL.max(AGENT_WORK.UPDATED_AT);
    Map<Long, Instant> result = new HashMap<>();
    dsl.select(AGENT_WORK.WORKER_ID, last)
        .from(AGENT_WORK)
        .join(ISSUE)
        .on(ISSUE.ID.eq(AGENT_WORK.ISSUE_ID))
        .where(AGENT_WORK.WORKER_ID.in(agentIds))
        .and(liveRow())
        .and(issueOpen())
        .and(
            AGENT_WORK.STATE.in(
                AgentWorkState.WORKING,
                AgentWorkState.BLOCKED,
                AgentWorkState.WAITING,
                AgentWorkState.SCHEDULED))
        .groupBy(AGENT_WORK.WORKER_ID)
        .fetch()
        .forEach(r -> result.put(r.value1(), r.value2().toInstant()));
    return result;
  }

  /**
   * AI 들의 마지막 하트비트 시각(WP-3034) — 끝나지 않은({@link #liveRow}) 행의 heartbeat_at 최댓값. {@code workingOnly}
   * 면 작업 중(WORKING) 행만 센다 — runner 접속 감시용(PR #3043 리뷰 후속): 쉬는 행(WAITING·REVIEW 등)의 멈춘 하트비트로 이벤트 연결
   * 없는 옛 이미지가 30분 뒤 다시 띄워지고 「접속 실패」로 보이지 않게. heartbeat_at 은 AI 세션만 부르는 하트비트 API({@link
   * #touchHeartbeat})가 적으므로 서버의 워크플로우 이동과 섞이지 않는 「세션이 살아 일한다」는 흔적이다. 하트비트가 없는 AI 는 결과에 없다. 부분 인덱스
   * agent_work_worker_active_idx 로 진행 중 행만 읽는다.
   */
  public Map<Long, Instant> lastHeartbeatAt(Collection<Long> agentIds, boolean workingOnly) {
    if (agentIds.isEmpty()) return Map.of();
    Field<OffsetDateTime> last = DSL.max(AGENT_WORK.HEARTBEAT_AT);
    Condition state = workingOnly ? AGENT_WORK.STATE.eq(AgentWorkState.WORKING) : DSL.noCondition();
    Map<Long, Instant> result = new HashMap<>();
    dsl.select(AGENT_WORK.WORKER_ID, last)
        .from(AGENT_WORK)
        .where(AGENT_WORK.WORKER_ID.in(agentIds))
        .and(liveRow())
        .and(state)
        .and(AGENT_WORK.HEARTBEAT_AT.isNotNull())
        .groupBy(AGENT_WORK.WORKER_ID)
        .fetch()
        .forEach(r -> result.put(r.value1(), r.value2().toInstant()));
    return result;
  }

  /** (이슈, 작업자)의 진행 중 작업 1건. */
  public Optional<AgentWorkRow> findActive(long issueId, long workerId) {
    return dsl.selectFrom(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issueId))
        .and(AGENT_WORK.WORKER_ID.eq(workerId))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchOptional()
        .map(AgentWorkRepository::toRow);
  }

  /** 이슈의 진행 중 행 중 REVIEW 인 것들(WP-2364) — 수정 버전이 붙을 때 「반영 대기」 note 를 갱신할 대상. */
  public List<AgentWorkRow> findActiveReview(long issueId) {
    return dsl.selectFrom(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issueId))
        .and(AGENT_WORK.STATE.eq(AgentWorkState.REVIEW))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetch()
        .map(AgentWorkRepository::toRow);
  }

  /**
   * 삽입 시도 결과 — 진행 중 행과 "이번 호출이 그 행을 실제로 넣었는가". inserted 가 true 면 행에는 이미 호출자가 준 값이 들어 있어 같은 값으로 다시
   * 갱신할 필요가 없고, false 면 먼저 있던(또는 경합에서 다른 트랜잭션이 만든) 행이라 호출자가 자기 값을 덮어 써야 한다.
   */
  public record InsertOutcome(AgentWorkRow row, boolean inserted) {}

  /**
   * 진행 중 작업이 없으면 만든다. 부분 유니크(agent_work_active_uq)와 충돌하면 아무것도 넣지 않고 기존 진행 중 행을 돌려준다 — 동시 첫 보고가 멱등이
   * 되도록(예외 대신 재조회). 첫 보고의 상태·note·진행률·단계를 처음부터 함께 넣어 이력이 보고당 한 번만 남게 한다. 새로 들어간 경우에만 이벤트를 남기고, 충돌이면
   * RETURNING 이 비어 이벤트도 없다. tool 은 SUBMITTED 처럼 아직 모르면 null. 실제로 넣었으면 INSERT 의 RETURNING 스냅샷을 그대로
   * 돌려주고(재조회 없음), 충돌일 때만 기존 진행 중 행을 조회한다 — 그 사이 종료돼 행이 없으면 빈 결과.
   */
  public Optional<InsertOutcome> insertOutcome(
      long issueId,
      long workerId,
      String tool,
      String state,
      String note,
      Integer progress,
      Integer stepsDone,
      Integer stepsTotal,
      Instant nextRunAt) {
    var inserted =
        recordEventRows(
            dsl.insertInto(AGENT_WORK)
                .set(AGENT_WORK.ISSUE_ID, issueId)
                .set(AGENT_WORK.WORKER_ID, workerId)
                .set(AGENT_WORK.TOOL, tool)
                .set(AGENT_WORK.STATE, state)
                .set(AGENT_WORK.NOTE, note)
                .set(AGENT_WORK.PROGRESS, progress == null ? null : progress.shortValue())
                .set(AGENT_WORK.STEPS_DONE, stepsDone == null ? null : stepsDone.shortValue())
                .set(AGENT_WORK.STEPS_TOTAL, stepsTotal == null ? null : stepsTotal.shortValue())
                // 다음 회차 대기(SCHEDULED) 첫 보고가 시각을 함께 보낼 수 있다. 그 외 상태는 호출부가 null 을 넘긴다.
                .set(
                    AGENT_WORK.NEXT_RUN_AT,
                    nextRunAt == null ? null : nextRunAt.atOffset(ZoneOffset.UTC))
                .onConflictDoNothing()
                .returning(AGENT_WORK.fields()),
            false,
            List.of(AGENT_WORK.fields()));
    // RETURNING 이 한 행을 돌려줬으면 이번 문장이 넣은 것 — 충돌이면 0행이라 기존 행을 읽는다.
    if (!inserted.isEmpty()) return Optional.of(new InsertOutcome(toRow(inserted.get(0)), true));
    return findActive(issueId, workerId).map(row -> new InsertOutcome(row, false));
  }

  /**
   * 외부 실행으로 바뀐 AI 구성원이 이미 담당자인 열린 이슈(종료·삭제 아님)마다 "시작 전"(SUBMITTED) 작업을 한 문장으로 만든다. 이미 진행 중 작업이 있는
   * 이슈는 충돌로 건너뛴다. 새로 만든 행의 이슈 id 를 돌려준다 — 호출자가 그 이슈들의 화면 갱신 알림을 낸다. tool 은 아직 모르므로 null.
   */
  public List<Long> insertSubmittedForAssignedOpenIssues(long workerId) {
    var openAssigned =
        dsl.select(
                ISSUE_ASSIGNEE.ISSUE_ID,
                DSL.inline(workerId),
                DSL.inline(AgentWorkState.SUBMITTED),
                ISSUE.TENANT_ID)
            .from(ISSUE_ASSIGNEE)
            .join(ISSUE)
            .on(ISSUE.ID.eq(ISSUE_ASSIGNEE.ISSUE_ID))
            .where(ISSUE_ASSIGNEE.USER_ID.eq(workerId))
            .and(ISSUE.DELETED_AT.isNull())
            .and(ISSUE.STATUS.notIn(IssueStatuses.CLOSED));
    // 테넌트는 GUC 기본값에 기대지 않고 이슈의 tenant_id 를 그대로 옮긴다.
    return insertSubmittedReturningIssueIds(
        dsl.insertInto(
                AGENT_WORK,
                AGENT_WORK.ISSUE_ID,
                AGENT_WORK.WORKER_ID,
                AGENT_WORK.STATE,
                AGENT_WORK.TENANT_ID)
            .select(openAssigned));
  }

  /**
   * 한 이슈에 담당자로 들어온 AI 구성원들의 "시작 전"(SUBMITTED) 작업을 한 문장으로 만든다. 이미 진행 중 작업이 있는 (이슈, 작업자)는 충돌로 건너뛰어
   * 멱등이고 이벤트도 남지 않는다. tool 은 아직 모르므로 null. 테넌트는 단일 행 삽입({@link #insertOutcome})과 같이 컬럼 기본값(GUC)을
   * 따른다. 새 행의 note 칸도 채운다(WP-2711 — 워크플로우가 넘겨 연 행의 「넘어온 경로」). note 가 null 이면 비워 둔다.
   */
  public void insertSubmitted(long issueId, Collection<Long> workerIds, String note) {
    if (workerIds == null || workerIds.isEmpty()) return;
    var insert =
        dsl.insertInto(
            AGENT_WORK,
            AGENT_WORK.ISSUE_ID,
            AGENT_WORK.WORKER_ID,
            AGENT_WORK.STATE,
            AGENT_WORK.NOTE);
    for (Long workerId : workerIds) {
      insert = insert.values(issueId, workerId, AgentWorkState.SUBMITTED, note);
    }
    insertSubmittedReturningIssueIds(insert);
  }

  /** 충돌은 건너뛰고(ON CONFLICT DO NOTHING) 새로 만든 SUBMITTED 행마다 이벤트를 남기며, 새 행의 이슈 id 를 돌려준다. */
  private List<Long> insertSubmittedReturningIssueIds(InsertOnDuplicateStep<?> insert) {
    List<Field<?>> returning = new ArrayList<>(EVENT_SOURCE_FIELDS);
    returning.add(AGENT_WORK.ISSUE_ID);
    return recordEvents(
        insert.onConflictDoNothing().returning(returning), false, AGENT_WORK.ISSUE_ID);
  }

  /**
   * 진행 중 행의 부분 갱신 — null 필드는 유지, clearNote 면 note 를 NULL 로. 항상 updated_at 을 now() 로 올린다(터치 겸용). 대상은
   * 진행 중 행(ended_at IS NULL)뿐이라, 동시에 종료된 행에는 아무것도 쓰지 않는다(0행 — 진행 상태 값이 종료 행에 써져 정합 CHECK 가 깨지는 것
   * 방지). 상태·note·진행률·단계가 갱신 전 행과 실제로 달라졌을 때만 이벤트를 남긴다 — 같은 값 재보고·터치·도구 값 갱신은 이력을 부풀리지 않는다. 갱신한 행 수
   * 반환.
   */
  public int update(long id, AgentWorkPatch patch) {
    var step = dsl.update(AGENT_WORK).set(AGENT_WORK.UPDATED_AT, DSL.currentOffsetDateTime());
    if (patch.tool() != null) step = step.set(AGENT_WORK.TOOL, patch.tool());
    if (patch.state() != null) step = step.set(AGENT_WORK.STATE, patch.state());
    if (patch.clearNote()) {
      step = step.setNull(AGENT_WORK.NOTE);
    } else if (patch.note() != null) {
      step = step.set(AGENT_WORK.NOTE, patch.note());
    }
    if (patch.progress() != null)
      step = step.set(AGENT_WORK.PROGRESS, patch.progress().shortValue());
    if (patch.stepsDone() != null)
      step = step.set(AGENT_WORK.STEPS_DONE, patch.stepsDone().shortValue());
    if (patch.stepsTotal() != null)
      step = step.set(AGENT_WORK.STEPS_TOTAL, patch.stepsTotal().shortValue());
    // 다음 실행 시각은 상태와 한 규칙 — 상태를 보내면 SCHEDULED 일 때만 값(없으면 NULL), 그 외는 NULL. 상태가 없으면 유지.
    if (patch.state() != null) {
      boolean scheduled = AgentWorkState.SCHEDULED.equals(patch.state());
      step =
          step.set(
              AGENT_WORK.NEXT_RUN_AT,
              scheduled && patch.nextRunAt() != null
                  ? patch.nextRunAt().atOffset(ZoneOffset.UTC)
                  : null);
    }
    // PostgreSQL 18 의 RETURNING OLD/NEW — 이 문장이 실제로 덮어쓴 갱신 전 행(old)과 갱신 후 행(수식 없는 컬럼 = new)을 비교한다.
    // 자기 조인으로 읽은 사본은 동시 갱신 시 오래된 버전일 수 있어(이벤트 누락·중복) 쓰지 않는다.
    Field<Boolean> changed =
        DSL.field(
            AGENT_WORK
                .STATE
                .isDistinctFrom(old(AGENT_WORK.STATE))
                .or(AGENT_WORK.NOTE.isDistinctFrom(old(AGENT_WORK.NOTE)))
                .or(AGENT_WORK.PROGRESS.isDistinctFrom(old(AGENT_WORK.PROGRESS)))
                .or(AGENT_WORK.STEPS_DONE.isDistinctFrom(old(AGENT_WORK.STEPS_DONE)))
                .or(AGENT_WORK.STEPS_TOTAL.isDistinctFrom(old(AGENT_WORK.STEPS_TOTAL))));
    List<Field<?>> returning = new ArrayList<>(EVENT_SOURCE_FIELDS);
    returning.add(changed.as(CHANGED_COLUMN));
    return recordEvents(
        step.where(AGENT_WORK.ID.eq(id)).and(AGENT_WORK.ENDED_AT.isNull()).returning(returning),
        true);
  }

  /**
   * 이슈들의 진행 중 작업을 한 번에 종료한다(종료 상태 진입은 1건, 이슈 삭제는 부모+자식 등). 행은 지우지 않고 지정한 종료 상태로 닫는다. 종료한 행 수 반환.
   */
  public int endActive(Collection<Long> issueIds, String terminalState) {
    if (issueIds == null || issueIds.isEmpty()) return 0;
    return end(terminalState, null, AGENT_WORK.ISSUE_ID.in(issueIds));
  }

  /**
   * 이슈 완료(DONE)로 이슈들의 진행 중 작업을 한 문장으로 닫는다 — 일하던 작업은 COMPLETED, 아직 착수 전(SUBMITTED)이던 작업은 한 번도 일하지
   * 않았으니 CANCELED. 이벤트에는 행마다 실제로 들어간 종료 상태가 남는다. 종료한 행 수 반환.
   */
  public int endActiveOnIssueDone(Collection<Long> issueIds) {
    if (issueIds == null || issueIds.isEmpty()) return 0;
    Field<String> terminal =
        DSL.when(AGENT_WORK.STATE.eq(AgentWorkState.SUBMITTED), DSL.inline(AgentWorkState.CANCELED))
            .otherwise(DSL.inline(AgentWorkState.COMPLETED));
    return recordEvents(
        endStatement(terminal, null, AGENT_WORK.ISSUE_ID.in(issueIds), EVENT_SOURCE_FIELDS), false);
  }

  /** 이슈에서 지정한 작업자들의 진행 중 작업만 종료한다(담당자에서 빠진 경우, 작업자 본인의 종료 보고 등). */
  public int endActiveForWorkers(long issueId, Collection<Long> workerIds, String terminalState) {
    if (workerIds == null || workerIds.isEmpty()) return 0;
    return end(
        terminalState,
        null,
        AGENT_WORK.ISSUE_ID.eq(issueId).and(AGENT_WORK.WORKER_ID.in(workerIds)));
  }

  /**
   * 작업자 본인의 종료 보고용 — 종료와 같은 문장에서 행의 tool 이 비어 있으면(착수 전 SUBMITTED 에서 곧바로 종료 보고) 패치의 도구 값을 채우고, 보고에
   * 담긴 note·진행률·단계 수가 있으면 함께 덮는다(마지막 보고가 종료 이벤트에 담기도록). 패치의 state 는 쓰지 않는다(종료 상태가 따로 있다). 이벤트는 한 번만
   * 남는다.
   */
  public int endActiveForWorker(
      long issueId, long workerId, String terminalState, AgentWorkPatch values) {
    return end(
        terminalState,
        values,
        AGENT_WORK.ISSUE_ID.eq(issueId).and(AGENT_WORK.WORKER_ID.eq(workerId)));
  }

  /**
   * 끊긴 작업 정리(WP-2690) — 이슈에서 이 작업자의 진행 중 행이 지금도 무소식({@link #stale})이거나 예정 지연({@link #overdue})일 때만
   * CANCELED 로 닫는다. 판정과 종료를 한 문장에 두어, 사람이 정리를 누르는 사이 AI 가 새로 보고한 행(updated_at 갱신)은 조건에서 빠져 닫히지 않는다.
   * 종료 이벤트(CANCELED 스냅샷)는 {@link #end} 가 같은 문장에서 남긴다. 닫은 행 수(0 또는 1)를 돌려준다.
   */
  public int endActiveForWorkerIfUnresponsive(long issueId, long workerId) {
    return end(
        AgentWorkState.CANCELED,
        null,
        AGENT_WORK
            .ISSUE_ID
            .eq(issueId)
            .and(AGENT_WORK.WORKER_ID.eq(workerId))
            .and(stale().or(overdue())));
  }

  /**
   * 작업자의 모든 이슈에서 지정한 상태의 진행 중 작업만 종료한다(외부→내부 실행 방식 전환 시 영영 착수하지 않을 "시작 전" 정리). 종료한 행의 이슈 id 를 돌려준다
   * — 호출자가 그 이슈들의 화면 갱신 알림을 낸다.
   */
  public List<Long> endActiveForWorkerInStates(
      long workerId, Collection<String> fromStates, String terminalState) {
    return endReturningIssueIds(
        terminalState, AGENT_WORK.WORKER_ID.eq(workerId).and(AGENT_WORK.STATE.in(fromStates)));
  }

  /** 프로젝트의 모든 이슈에서 작업자들의 진행 중 작업을 한 문장으로 종료한다(프로젝트 멤버 제거 시 — 담당 매핑이 함께 지워지므로, 여러 명 WP-1129). */
  public int endActiveForWorkersInProject(
      long projectId, Collection<Long> workerIds, String terminalState) {
    if (workerIds.isEmpty()) return 0;
    return end(
        terminalState,
        null,
        AGENT_WORK
            .WORKER_ID
            .in(workerIds)
            .and(
                AGENT_WORK.ISSUE_ID.in(
                    dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)))));
  }

  /**
   * 진행 중 행(조건 + ended_at IS NULL)을 종료 상태로 닫고 이벤트를 남긴다(values 가 있으면 빈 tool 을 채우고 보낸 note·진행률·단계 수를
   * 덮는다). 종료 상태가 아니면 DB 정합 CHECK 가 막기 전에 여기서 거절한다.
   */
  private int end(String terminalState, AgentWorkPatch values, Condition where) {
    return recordEvents(
        endStatement(terminalValue(terminalState), values, where, EVENT_SOURCE_FIELDS), false);
  }

  /** {@link #end} 와 같되 종료한 행의 이슈 id 를 돌려준다(RETURNING 에 issue_id 를 덧붙여 CTE 에서 고른다). */
  private List<Long> endReturningIssueIds(String terminalState, Condition where) {
    return recordEvents(
        endStatement(
            terminalValue(terminalState), null, where, eventFieldsWith(AGENT_WORK.ISSUE_ID)),
        false,
        AGENT_WORK.ISSUE_ID);
  }

  /** 종료 상태 상수를 SET 값으로 — 종료 상태가 아니면 DB 정합 CHECK 가 막기 전에 여기서 거절한다. */
  private static Field<String> terminalValue(String terminalState) {
    if (!AgentWorkState.isTerminal(terminalState)) {
      throw new IllegalArgumentException("종료 상태가 아님: " + terminalState);
    }
    return DSL.inline(terminalState);
  }

  /** 진행 중 행을 종료 상태(상수 또는 행별 식)로 닫는 UPDATE … RETURNING. */
  private ResultQuery<?> endStatement(
      Field<String> terminalState,
      AgentWorkPatch values,
      Condition where,
      List<Field<?>> returning) {
    var step =
        dsl.update(AGENT_WORK)
            .set(AGENT_WORK.STATE, terminalState)
            .set(AGENT_WORK.ENDED_AT, DSL.currentOffsetDateTime())
            // 끝난 행에는 다음 실행 시각이 남지 않는다(WP-450).
            .setNull(AGENT_WORK.NEXT_RUN_AT);
    if (values != null) {
      // 도구를 모르는 행(SUBMITTED)에 요청의 도구를 채운다 — 이미 값이 있으면 유지.
      if (values.tool() != null) {
        step = step.set(AGENT_WORK.TOOL, DSL.coalesce(AGENT_WORK.TOOL, DSL.val(values.tool())));
      }
      // 종료 보고에 담긴 마지막 note·진행률·단계 수는 같은 문장에서 반영해 종료 이벤트가 최종 값을 담게 한다. 보내지 않은 필드는 유지(update 와 같은
      // 규칙).
      if (values.progress() != null)
        step = step.set(AGENT_WORK.PROGRESS, values.progress().shortValue());
      if (values.stepsDone() != null)
        step = step.set(AGENT_WORK.STEPS_DONE, values.stepsDone().shortValue());
      if (values.stepsTotal() != null)
        step = step.set(AGENT_WORK.STEPS_TOTAL, values.stepsTotal().shortValue());
    }
    // note 는 종료 값(values)이 정한다 — 지우라 했으면 NULL, 새 note 가 있으면 그 값. 그 외에는 마지막 보고 note 를 유지하되,
    // 아직 시작하지 않은 작업 예정(SUBMITTED) 행이 note 없이 곧장 닫히면 워크플로우가 남긴 「넘어온 경로」(WP-2711)는 끝난 행에 의미가
    // 없으니 함께 지운다.
    // SET 식의 컬럼은 갱신 전 행의 값이라, 일괄 종료(이슈 완료 등)도 행마다 자기 상태로 판정한다.
    if (values != null && values.clearNote()) {
      step = step.setNull(AGENT_WORK.NOTE);
    } else if (values != null && values.note() != null) {
      step = step.set(AGENT_WORK.NOTE, values.note());
    } else {
      step =
          step.set(
              AGENT_WORK.NOTE,
              DSL.when(
                      AGENT_WORK.STATE.eq(AgentWorkState.SUBMITTED),
                      DSL.inline((String) null, AGENT_WORK.NOTE))
                  .otherwise(AGENT_WORK.NOTE));
    }
    return step.where(where).and(AGENT_WORK.ENDED_AT.isNull()).returning(returning);
  }

  /** RETURNING 안에서 갱신 전 행의 컬럼({@code old.<col>}, PostgreSQL 18). */
  private static <T> Field<T> old(Field<T> column) {
    return DSL.field(DSL.name("old", column.getName()), column.getDataType());
  }

  /**
   * 이벤트로 옮길 변경 후 스냅샷 컬럼. RETURNING 목록과 CTE 의 SELECT 가 이 목록 하나에서 만들어지고, 이벤트 INSERT 의 대상 컬럼({@link
   * #EVENT_TARGET_FIELDS})과 같은 순서여야 한다. 테넌트는 GUC 기본값에 기대지 않고 작업 행의 tenant_id 를 이벤트에 그대로 옮긴다.
   */
  private static final List<Field<?>> EVENT_SOURCE_FIELDS =
      List.of(
          AGENT_WORK.ID,
          AGENT_WORK.TENANT_ID,
          AGENT_WORK.STATE,
          AGENT_WORK.NOTE,
          AGENT_WORK.PROGRESS,
          AGENT_WORK.STEPS_DONE,
          AGENT_WORK.STEPS_TOTAL);

  /** {@link #EVENT_SOURCE_FIELDS} 와 같은 순서로 대응하는 agent_work_event 컬럼. */
  private static final List<Field<?>> EVENT_TARGET_FIELDS =
      List.of(
          AGENT_WORK_EVENT.WORK_ID,
          AGENT_WORK_EVENT.TENANT_ID,
          AGENT_WORK_EVENT.STATE,
          AGENT_WORK_EVENT.NOTE,
          AGENT_WORK_EVENT.PROGRESS,
          AGENT_WORK_EVENT.STEPS_DONE,
          AGENT_WORK_EVENT.STEPS_TOTAL);

  /**
   * 이벤트로 옮기는 컬럼({@link #EVENT_SOURCE_FIELDS})에 project 컬럼을 덧붙인 RETURNING 목록 — 바뀐 행의 그 값을 돌려받을 때(이슈
   * id·작업자 id). 이벤트로 옮기는 컬럼은 그대로다.
   */
  private static List<Field<?>> eventFieldsWith(Field<?> project) {
    List<Field<?>> out = new ArrayList<>(EVENT_SOURCE_FIELDS);
    out.add(project);
    return out;
  }

  /** update 의 RETURNING 에 덧붙이는 "갱신 전과 달라졌는가" 컬럼 이름. */
  private static final String CHANGED_COLUMN = "changed";

  /**
   * 행을 바꾸는 RETURNING 문을 CTE 로 감싸 그 결과를 agent_work_event 로 옮긴다({@code WITH u AS (UPDATE/INSERT …
   * RETURNING …), e AS (INSERT INTO agent_work_event SELECT … FROM u) SELECT count(*) FROM u}). 문장
   * 하나라 행 변경과 이벤트가 함께 성공·실패한다. onlyChanged 면 RETURNING 의 changed 컬럼이 참인 행만 이벤트로 남긴다. 바뀐 행 수(이벤트 수가
   * 아님)를 돌려준다.
   */
  private int recordEvents(ResultQuery<?> changed, boolean onlyChanged) {
    return recordEvents(changed, onlyChanged, AGENT_WORK.ID).size();
  }

  /**
   * {@link #recordEvents(ResultQuery, boolean)} 와 같되 바뀐 행마다 project 컬럼 값을 돌려준다(RETURNING 에 그 컬럼이 들어
   * 있어야 한다). 이벤트로 옮기는 컬럼은 project 와 무관하게 {@link #EVENT_SOURCE_FIELDS} 뿐이다.
   */
  private <T> List<T> recordEvents(ResultQuery<?> changed, boolean onlyChanged, Field<T> project) {
    return recordEventRows(changed, onlyChanged, List.of(project)).getValues(0, project.getType());
  }

  /**
   * {@link #recordEvents(ResultQuery, boolean, Field)} 의 본체 — 바뀐 행마다 project 컬럼들을 레코드로
   * 돌려준다(RETURNING 에 그 컬럼들이 들어 있어야 한다). 값 하나가 아니라 행 전체가 필요한 호출자(삽입 직후 행 반환)가 쓴다.
   */
  private Result<Record> recordEventRows(
      ResultQuery<?> changed, boolean onlyChanged, List<? extends Field<?>> project) {
    Name u = DSL.name("u");
    Name e = DSL.name("e");
    var snapshot = DSL.table(u);
    List<Field<?>> columns = new ArrayList<>();
    for (Field<?> f : EVENT_SOURCE_FIELDS) {
      columns.add(DSL.field(DSL.name("u", f.getName()), f.getType()));
    }
    var source = dsl.select(columns).from(snapshot);
    var events =
        dsl.insertInto(AGENT_WORK_EVENT, EVENT_TARGET_FIELDS)
            .select(
                onlyChanged
                    ? source.where(DSL.field(DSL.name("u", CHANGED_COLUMN), Boolean.class))
                    : source)
            .returning(AGENT_WORK_EVENT.ID);
    List<Field<?>> projected = new ArrayList<>();
    for (Field<?> f : project) {
      projected.add(DSL.field(DSL.name("u", f.getName()), f.getDataType()));
    }
    return dsl.with(u.as(changed), e.as(events)).select(projected).from(snapshot).fetch();
  }

  /**
   * 이슈들의 진행 중 작업을 작업자 요약과 함께 한 번에 조회(N+1 회피). 이슈별 id 오름차순. 작업 없는 이슈는 키가 없다.
   *
   * <p>종료(DONE·CANCELED)된 이슈의 작업은 진행 중 행이 남아 있어도 돌려주지 않는다 — 종료 처리와 자동 종료 사이 롤링 배포 등으로 남은 행이 화면에 "작업
   * 중" 으로 보이지 않게 하는 방어선.
   */
  public Map<Long, List<AgentWorkWithWorker>> findActiveByIssueIds(Collection<Long> issueIds) {
    if (issueIds == null || issueIds.isEmpty()) return Map.of();
    Field<Boolean> staleField = DSL.field(stale()).as("is_stale");
    Field<Boolean> overdueField = DSL.field(overdue()).as("is_overdue");
    Field<Boolean> unreportedField = DSL.field(unreported()).as("is_unreported");
    var rows =
        dsl.select(AGENT_WORK.fields())
            .select(USER.USERNAME, USER.NAME, USER.KIND, WORKER_ACTIVE)
            .select(staleField, overdueField, unreportedField)
            .from(AGENT_WORK)
            .join(USER)
            .on(USER.ID.eq(AGENT_WORK.WORKER_ID))
            // 멤버십은 RLS 밖 전역 테이블이라 작업 행의 테넌트로 붙인다(WorkspaceActive 참조, WP-1160).
            .leftJoin(MEMBERSHIP)
            .on(WorkspaceActive.join(AGENT_WORK.WORKER_ID, AGENT_WORK.TENANT_ID))
            .join(ISSUE)
            .on(ISSUE.ID.eq(AGENT_WORK.ISSUE_ID))
            .where(AGENT_WORK.ISSUE_ID.in(issueIds))
            .and(liveWork())
            .orderBy(AGENT_WORK.ID.asc())
            .fetch();
    Map<Long, List<AgentWorkWithWorker>> result = new LinkedHashMap<>();
    for (Record r : rows) {
      var w =
          withWorker(
              r,
              Boolean.TRUE.equals(r.get(staleField)),
              Boolean.TRUE.equals(r.get(overdueField)),
              Boolean.TRUE.equals(r.get(unreportedField)));
      result.computeIfAbsent(w.work().issueId(), k -> new ArrayList<>()).add(w);
    }
    return result;
  }

  /**
   * 지정한 종료 작업들을 작업자 요약과 함께 조회해 이슈 id 로 돌려준다(WP-396) — AI 위임 작업 「완료」 보기에서 목록 쿼리가 고른 대표 종료 작업. 어떤 행을
   * 고를지는 목록 쿼리가 행을 걸리게 한 조건으로 정하고, 여기서는 그 id 만 읽는다. 끝난 작업이라 stale·overdue·unreported 는 항상 false.
   */
  public Map<Long, AgentWorkWithWorker> findEndedByIds(Collection<Long> workIds) {
    if (workIds == null || workIds.isEmpty()) return Map.of();
    Map<Long, AgentWorkWithWorker> result = new HashMap<>();
    dsl.select(AGENT_WORK.fields())
        .select(USER.USERNAME, USER.NAME, USER.KIND, WORKER_ACTIVE)
        .from(AGENT_WORK)
        .join(USER)
        .on(USER.ID.eq(AGENT_WORK.WORKER_ID))
        .leftJoin(MEMBERSHIP)
        .on(WorkspaceActive.join(AGENT_WORK.WORKER_ID, AGENT_WORK.TENANT_ID))
        .where(AGENT_WORK.ID.in(workIds))
        .and(AGENT_WORK.ENDED_AT.isNotNull())
        .fetch()
        .forEach(
            r -> {
              var w = withWorker(r, false, false, false);
              result.put(w.work().issueId(), w);
            });
    return result;
  }

  /**
   * 작업자가 이 워크스페이스에서 활성인가(WP-1160) — 담당자 요약처럼 작업자 요약에도 싣는다. 담당자가 아닌 작업자(담당에서 빠졌지만 작업 행이 남음)는 화면이 담당자
   * 요약으로 정지 여부를 알 수 없었다.
   */
  private static final Field<Boolean> WORKER_ACTIVE = WorkspaceActive.field();

  /** AGENT_WORK 컬럼 + 작업자(USERNAME·NAME·KIND·활성) 를 가진 Record → 작업 행 + 작업자 요약. */
  private static AgentWorkWithWorker withWorker(
      Record r, boolean stale, boolean overdue, boolean unreported) {
    var row = toRow(r);
    var worker =
        new UserSummary(
            row.workerId(),
            r.get(USER.USERNAME),
            r.get(USER.NAME),
            r.get(USER.KIND),
            r.get(WORKER_ACTIVE));
    return new AgentWorkWithWorker(row, worker, stale, overdue, unreported);
  }

  /**
   * 사람이 이슈에 응답(챗 글·댓글 등)했을 때, 그 이슈에서 "답변 필요(INPUT_REQUIRED)" 로 멈춘 AI 구성원 작업을 작업 중으로 되돌린다. 사람(도구
   * 사용자) 작업은 건드리지 않는다. 인증 필요(AUTH_REQUIRED)는 사람이 글로 답해서 풀리는 게 아니라 권한을 준 뒤 AI 가 다시 쓰면 터치로 복귀하므로 여기서
   * 건드리지 않는다. 되돌린 행의 작업자 id 를 돌려준다(WP-1067 — 그 AI 들에게 알림을 보내 깨운다).
   */
  public List<Long> resumeInputRequiredAgents(long issueId) {
    return resumeInputRequiredAgents(issueId, Set.of());
  }

  /**
   * {@link #resumeInputRequiredAgents(long)} 와 같되 {@code excludedWorkerIds} 의 작업은 그대로 둔다 — 워크플로우가
   * 질문 이동으로 물은 AI 는 답변 노드의 이동이 되살리므로 챗 답이 건드리지 않게 뺀다(WP-1986). 비어 있으면 조건을 더하지 않는다.
   */
  public List<Long> resumeInputRequiredAgents(long issueId, Collection<Long> excludedWorkerIds) {
    Condition notExcluded =
        excludedWorkerIds == null || excludedWorkerIds.isEmpty()
            ? DSL.noCondition()
            : AGENT_WORK.WORKER_ID.notIn(excludedWorkerIds);
    return recordEvents(
        dsl.update(AGENT_WORK)
            .set(AGENT_WORK.STATE, AgentWorkState.WORKING)
            // 응답으로 질문이 해소됐으니 질문 note 를 지운다(남으면 "작업 중 · 질문" 으로 보인다).
            .setNull(AGENT_WORK.NOTE)
            .set(AGENT_WORK.UPDATED_AT, DSL.currentOffsetDateTime())
            .where(inputRequiredAgents(issueId))
            .and(notExcluded)
            .returning(eventFieldsWith(AGENT_WORK.WORKER_ID)),
        false,
        AGENT_WORK.WORKER_ID);
  }

  /**
   * {@link #resumeInputRequiredAgents} 가 되살릴 행(답변 필요로 멈춘 AI 구성원의 진행 중 작업)이 하나라도 있는지(WP-1986). 챗 답마다
   * 워크플로우 판정을 하지 않게 되살리기 앞에서 싸게 거른다.
   */
  public boolean hasInputRequiredAgents(long issueId) {
    return dsl.fetchExists(dsl.selectOne().from(AGENT_WORK).where(inputRequiredAgents(issueId)));
  }

  /** 이슈의 답변 필요(INPUT_REQUIRED)로 멈춘 AI 구성원 진행 중 작업 — 되살리기와 그 앞 확인이 같은 조건을 쓰게 한곳에 둔다. */
  private Condition inputRequiredAgents(long issueId) {
    return AGENT_WORK
        .ISSUE_ID
        .eq(issueId)
        .and(AGENT_WORK.ENDED_AT.isNull())
        .and(AGENT_WORK.STATE.eq(AgentWorkState.INPUT_REQUIRED))
        .and(
            AGENT_WORK.WORKER_ID.in(
                dsl.select(USER.ID).from(USER).where(USER.KIND.eq(UserKind.AGENT))));
  }

  /** AGENT_WORK 컬럼을 가진 Record → AgentWorkRow (OffsetDateTime → Instant). */
  private static AgentWorkRow toRow(Record r) {
    OffsetDateTime started = r.get(AGENT_WORK.STARTED_AT);
    OffsetDateTime updated = r.get(AGENT_WORK.UPDATED_AT);
    OffsetDateTime ended = r.get(AGENT_WORK.ENDED_AT);
    OffsetDateTime nextRun = r.get(AGENT_WORK.NEXT_RUN_AT);
    return new AgentWorkRow(
        r.get(AGENT_WORK.ID),
        r.get(AGENT_WORK.ISSUE_ID),
        r.get(AGENT_WORK.WORKER_ID),
        r.get(AGENT_WORK.TOOL),
        r.get(AGENT_WORK.STATE),
        r.get(AGENT_WORK.NOTE),
        r.get(AGENT_WORK.PROGRESS) == null ? null : r.get(AGENT_WORK.PROGRESS).intValue(),
        r.get(AGENT_WORK.STEPS_DONE) == null ? null : r.get(AGENT_WORK.STEPS_DONE).intValue(),
        r.get(AGENT_WORK.STEPS_TOTAL) == null ? null : r.get(AGENT_WORK.STEPS_TOTAL).intValue(),
        started != null ? started.toInstant() : null,
        updated != null ? updated.toInstant() : null,
        ended != null ? ended.toInstant() : null,
        nextRun != null ? nextRun.toInstant() : null);
  }
}
