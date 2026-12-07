package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.CYCLE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_CYCLE;
import static com.workplace.jooq.Tables.ISSUE_WORKLOG;

import com.workplace.cycle.dto.CycleSummary;
import com.workplace.issue.dto.CycleProgress;
import com.workplace.issue.dto.IssueStatuses;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** issue ↔ cycle N:M jOOQ 리포지토리 + 사이클 진행 집계 (issue 도메인 소유). */
@Repository
@RequiredArgsConstructor
public class IssueCycleRepository {

  private final DSLContext dsl;

  /** 이슈에 연결된 사이클 ID 집합. */
  public List<Long> findCycleIdsByIssue(Long issueId) {
    return dsl.select(ISSUE_CYCLE.CYCLE_ID)
        .from(ISSUE_CYCLE)
        .where(ISSUE_CYCLE.ISSUE_ID.eq(issueId))
        .fetch(ISSUE_CYCLE.CYCLE_ID);
  }

  /**
   * 이슈에 연결된 사이클 요약 (name/status 조인). 정렬 규칙을 한 곳({@link #findCyclesByIssueIds})에만 두려고 그 조회에 위임한다 —
   * 상세와 목록의 사이클 순서가 갈라지지 않게. 사이클이 없으면 빈 목록.
   */
  public List<CycleSummary> findCyclesByIssue(Long issueId) {
    return findCyclesByIssueIds(List.of(issueId)).getOrDefault(issueId, List.of());
  }

  /**
   * 여러 이슈의 사이클 요약을 한 번에 조회(목록 N+1 회피, WP-270). 이슈별 정렬은 시작일 최신순, 시작일 없음은 뒤, 같으면 이름순 — 단건 조회 {@link
   * #findCyclesByIssue} 도 이 정렬을 그대로 쓴다. 사이클이 없는 이슈는 맵에 키가 없다.
   */
  public Map<Long, List<CycleSummary>> findCyclesByIssueIds(Collection<Long> issueIds) {
    if (issueIds == null || issueIds.isEmpty()) return Map.of();
    Map<Long, List<CycleSummary>> byIssue = new LinkedHashMap<>();
    dsl.select(ISSUE_CYCLE.ISSUE_ID, CYCLE.ID, CYCLE.NAME, CYCLE.STATUS)
        .from(ISSUE_CYCLE)
        .join(CYCLE)
        .on(CYCLE.ID.eq(ISSUE_CYCLE.CYCLE_ID))
        .where(ISSUE_CYCLE.ISSUE_ID.in(issueIds))
        .orderBy(CYCLE.START_DATE.desc().nullsLast(), CYCLE.NAME.asc())
        .forEach(
            r ->
                byIssue
                    .computeIfAbsent(r.get(ISSUE_CYCLE.ISSUE_ID), k -> new ArrayList<>())
                    .add(
                        new CycleSummary(r.get(CYCLE.ID), r.get(CYCLE.NAME), r.get(CYCLE.STATUS))));
    return byIssue;
  }

  /**
   * 사이클에 붙은 이슈 id 를 번호 오름차순으로(WP-2503 사이클 결과). 삭제되지 않은 이 프로젝트의 이슈만 — {@link #progressByProject} 와
   * 같은 범위라 결과의 수가 카드 집계와 어긋나지 않는다.
   */
  public List<Long> findIssueIdsByCycle(long projectId, long cycleId) {
    return dsl.select(ISSUE.ID)
        .from(ISSUE_CYCLE)
        .join(ISSUE)
        .on(ISSUE.ID.eq(ISSUE_CYCLE.ISSUE_ID))
        .where(ISSUE_CYCLE.CYCLE_ID.eq(cycleId))
        .and(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.DELETED_AT.isNull())
        .orderBy(ISSUE.NUMBER.asc())
        .fetch(ISSUE.ID);
  }

  /** 사이클 1건 연결 — 중복은 무시. 반환값은 삽입된 행 수(0=이미 연결됨). */
  public int add(Long issueId, Long cycleId) {
    return dsl.insertInto(ISSUE_CYCLE)
        .set(ISSUE_CYCLE.ISSUE_ID, issueId)
        .set(ISSUE_CYCLE.CYCLE_ID, cycleId)
        .onConflictDoNothing()
        .execute();
  }

  /** 사이클 1건 연결 해제. 반환값은 삭제된 행 수(0=원래 연결 없음). */
  public int remove(Long issueId, Long cycleId) {
    return dsl.deleteFrom(ISSUE_CYCLE)
        .where(ISSUE_CYCLE.ISSUE_ID.eq(issueId).and(ISSUE_CYCLE.CYCLE_ID.eq(cycleId)))
        .execute();
  }

  /**
   * 프로젝트의 모든 사이클 진행 집계. issue_cycle ⨝ issue (비삭제)를 (cycle_id, status) 로 묶어 SQL 에서 개수와 시간 합을 함께 낸다.
   * 이슈가 N개 사이클에 걸치면 N개 모두에 카운트(Jira 멀티-스프린트). 이슈 0건 사이클도 0 으로 포함.
   *
   * <p>시간 합(WP-2308): 담은 양 = 예상 합(완료·취소 포함), 쓴 = 작업 기록 합, 남은 = 이슈마다 {@link
   * com.workplace.issue.dto.IssueResponse#rollupRemaining} 과 같은 식(끝난 이슈 0, 저장값, 없으면 max(예상 − 쓴, 0),
   * 예상도 없으면 더하지 않음)의 합. 행을 자바로 옮기지 않고 사이클 × 상태 수만큼만 돌려받는다(리뷰 후속 #2092).
   */
  public List<CycleProgress> progressByProject(Long projectId) {
    // 1) 프로젝트의 모든 사이클 id (이슈 0건도 결과에 포함하기 위해 선조회)
    List<Long> cycleIds =
        dsl.select(CYCLE.ID).from(CYCLE).where(CYCLE.PROJECT_ID.eq(projectId)).fetch(CYCLE.ID);

    // 2) 이 프로젝트의 비삭제 이슈별 쓴 시간 — 사이클 행에 왼쪽 조인한다(기록 없는 이슈는 0)
    var spentTable =
        DSL.select(
                ISSUE_WORKLOG.ISSUE_ID.as("ws_issue_id"),
                DSL.sum(ISSUE_WORKLOG.MINUTES).as("ws_spent"))
            .from(ISSUE_WORKLOG)
            .join(ISSUE)
            .on(ISSUE.ID.eq(ISSUE_WORKLOG.ISSUE_ID))
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .and(ISSUE.DELETED_AT.isNull())
            // 사이클에 붙은 이슈의 기록만 합한다 — 사이클 밖 이슈의 기록까지 묶지 않게
            .and(
                DSL.exists(
                    DSL.selectOne().from(ISSUE_CYCLE).where(ISSUE_CYCLE.ISSUE_ID.eq(ISSUE.ID))))
            .groupBy(ISSUE_WORKLOG.ISSUE_ID)
            .asTable("ws");
    Field<Long> wsIssueId = spentTable.field("ws_issue_id", Long.class);
    Field<Integer> spent =
        DSL.coalesce(spentTable.field("ws_spent", BigDecimal.class), BigDecimal.ZERO)
            .cast(Integer.class);

    // 남은 값 — IssueResponse.rollupRemaining 과 같은 규칙: 표시값(정렬과 같은 SQL 식)이 있고 끝난 이슈면 0, 그 밖에는 표시값
    // (예상·저장값이 모두 없으면 NULL 이라 SUM 이 건너뛴다).
    Field<Integer> shown = IssueSortedRepository.displayRemaining(spent);
    Field<Integer> remaining =
        DSL.when(
                ISSUE
                    .STATUS
                    .in(IssueStatuses.CLOSED)
                    .and(
                        ISSUE.ESTIMATE_MINUTES.isNotNull().or(ISSUE.REMAINING_MINUTES.isNotNull())),
                DSL.inline(0))
            .otherwise(shown);

    var count = DSL.count();
    var estSum = DSL.sum(ISSUE.ESTIMATE_MINUTES);
    var spentSum = DSL.sum(spent);
    var remSum = DSL.sum(remaining);
    var rows =
        dsl.select(ISSUE_CYCLE.CYCLE_ID, ISSUE.STATUS, count, estSum, spentSum, remSum)
            .from(ISSUE_CYCLE)
            .join(ISSUE)
            .on(ISSUE.ID.eq(ISSUE_CYCLE.ISSUE_ID))
            .leftJoin(spentTable)
            .on(wsIssueId.eq(ISSUE.ID))
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .and(ISSUE.DELETED_AT.isNull())
            .groupBy(ISSUE_CYCLE.CYCLE_ID, ISSUE.STATUS)
            .fetch();

    // 3) 상태별 행을 사이클별로 모은다 — 시간 합은 long 으로 더하고 CycleProgress 에 넣을 때 int 범위로 자른다
    Map<Long, Map<String, Integer>> byCycle = new LinkedHashMap<>();
    Map<Long, TimeTotals> timeByCycle = new LinkedHashMap<>();
    for (var r : rows) {
      Long cycleId = r.get(ISSUE_CYCLE.CYCLE_ID);
      byCycle
          .computeIfAbsent(cycleId, k -> new LinkedHashMap<>())
          .put(r.get(ISSUE.STATUS), r.get(count));
      TimeTotals t = timeByCycle.computeIfAbsent(cycleId, k -> new TimeTotals());
      t.estimate += longOf(r.get(estSum));
      t.spent += longOf(r.get(spentSum));
      t.remaining += longOf(r.get(remSum));
    }

    List<CycleProgress> result = new ArrayList<>();
    for (Long id : cycleIds) {
      Map<String, Integer> byStatus = byCycle.getOrDefault(id, Map.of());
      int total = byStatus.values().stream().mapToInt(Integer::intValue).sum();
      int done = IssueStatuses.CLOSED.stream().mapToInt(s -> byStatus.getOrDefault(s, 0)).sum();
      TimeTotals t = timeByCycle.getOrDefault(id, new TimeTotals());
      result.add(
          new CycleProgress(
              id,
              total,
              done,
              byStatus,
              clampInt(t.estimate),
              clampInt(t.spent),
              clampInt(t.remaining)));
    }
    return result;
  }

  /** 한 사이클의 시간 합(분) — 상태별 행을 넘치지 않게 long 으로 더한다. */
  private static final class TimeTotals {
    private long estimate;
    private long spent;
    private long remaining;
  }

  /** SUM 결과(NULL 이면 0)를 long 으로. */
  private static long longOf(BigDecimal v) {
    return v == null ? 0L : v.longValue();
  }

  /** long 합을 int 범위로 자른다(CycleProgress 가 int 라서). */
  private static int clampInt(long v) {
    return (int) Math.min(v, Integer.MAX_VALUE);
  }

  /**
   * 사이클 완료(WP-1578) — from 사이클에 붙은 이 프로젝트의 미완료 이슈(삭제되지 않았고 종료 범주 DONE·CANCELED 가 아닌 것)를 to 사이클에 한
   * 번의 INSERT … SELECT 로 붙이고, 실제로 새로 붙은 이슈의 id·번호를 번호순으로 돌려준다.
   *
   * <p>프로젝트 조건은 완료 창의 미완료 수(프로젝트 진행 집계 {@link #progressByProject})와 붙이는 집합을 맞추고, 이슈 변경 알림이 다른 프로젝트
   * 이슈를 이 프로젝트 키로 가리키지 않게 한다. 이미 to 에 붙어 있던 이슈는 ON CONFLICT DO NOTHING 으로 건너뛰어 RETURNING 에 나오지 않는다.
   * 번호는 이슈 변경 알림(projectKey·issueNumber 로 화면 쿼리 키를 만든다)에 필요해 새로 붙은 이슈만 다시 읽는다.
   */
  public List<IssueRef> attachIncompleteIssues(Long projectId, Long fromCycleId, Long toCycleId) {
    List<Long> inserted =
        dsl.insertInto(ISSUE_CYCLE, ISSUE_CYCLE.ISSUE_ID, ISSUE_CYCLE.CYCLE_ID)
            .select(
                DSL.select(ISSUE.ID, DSL.val(toCycleId, ISSUE_CYCLE.CYCLE_ID))
                    .from(ISSUE_CYCLE)
                    .join(ISSUE)
                    .on(ISSUE.ID.eq(ISSUE_CYCLE.ISSUE_ID))
                    .where(ISSUE_CYCLE.CYCLE_ID.eq(fromCycleId))
                    .and(ISSUE.PROJECT_ID.eq(projectId))
                    .and(ISSUE.DELETED_AT.isNull())
                    .and(ISSUE.STATUS.notIn(IssueStatuses.CLOSED)))
            .onConflictDoNothing()
            .returning(ISSUE_CYCLE.ISSUE_ID)
            .fetch(ISSUE_CYCLE.ISSUE_ID);
    if (inserted.isEmpty()) return List.of();
    return dsl.select(ISSUE.ID, ISSUE.NUMBER)
        .from(ISSUE)
        .where(ISSUE.ID.in(inserted))
        .orderBy(ISSUE.NUMBER)
        .fetch(r -> new IssueRef(r.get(ISSUE.ID), r.get(ISSUE.NUMBER)));
  }

  /** 이슈 id 와 프로젝트 안 번호 한 쌍. */
  public record IssueRef(long id, int number) {}
}
