package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.CYCLE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_CYCLE;

import com.workplace.cycle.dto.CycleSummary;
import com.workplace.issue.dto.CycleProgress;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueStatuses;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** issue ↔ cycle N:M jOOQ 리포지토리 + 사이클 진행 집계 (issue 도메인 소유). */
@Repository
@RequiredArgsConstructor
public class IssueCycleRepository {

  private final DSLContext dsl;
  private final IssueWorklogRepository worklogRepository;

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
   * 프로젝트의 모든 사이클 진행 집계. issue_cycle ⨝ issue (비삭제)를 한 번 읽어 사이클별 상태 카운트와 시간 합을 함께 만든다. 이슈가 N개 사이클에
   * 걸치면 N개 모두에 카운트(Jira 멀티-스프린트). 이슈 0건 사이클도 0 으로 포함.
   *
   * <p>시간 합(WP-2308)은 읽은 이슈의 예상·저장 남은 값·상태에 쓴 시간(작업 기록 GROUP BY 한 번)을 붙여 자바에서 더한다 — 남은 시간이 이슈 응답과
   * 같은 계산({@link IssueResponse#rollupRemaining})을 써야 해서 SQL 합으로 옮기지 않는다. 쿼리 수는 사이클·이슈 수와 무관하게 일정하다.
   */
  public List<CycleProgress> progressByProject(Long projectId) {
    // 1) 프로젝트의 모든 사이클 id (이슈 0건도 결과에 포함하기 위해 선조회)
    List<Long> cycleIds =
        dsl.select(CYCLE.ID).from(CYCLE).where(CYCLE.PROJECT_ID.eq(projectId)).fetch(CYCLE.ID);

    // 2) 사이클에 붙은 비삭제 이슈 — 상태 카운트와 시간 합이 같은 행을 쓴다
    var issueRows =
        dsl.select(
                ISSUE_CYCLE.CYCLE_ID,
                ISSUE.ID,
                ISSUE.ESTIMATE_MINUTES,
                ISSUE.REMAINING_MINUTES,
                ISSUE.STATUS)
            .from(ISSUE_CYCLE)
            .join(ISSUE)
            .on(ISSUE.ID.eq(ISSUE_CYCLE.ISSUE_ID))
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .and(ISSUE.DELETED_AT.isNull())
            .fetch();

    // 3) 쓴 시간 — 사이클에 붙은 이슈의 작업 기록 합 (한 쿼리)
    Map<Long, Integer> spentByIssue = worklogRepository.sumMinutesForCycleIssues(projectId);

    Map<Long, Map<String, Integer>> byCycle = new LinkedHashMap<>();
    for (Long id : cycleIds) byCycle.put(id, new LinkedHashMap<>());
    Map<Long, TimeSums> timeByCycle = new LinkedHashMap<>();
    for (var r : issueRows) {
      Long cycleId = r.get(ISSUE_CYCLE.CYCLE_ID);
      byCycle
          .computeIfAbsent(cycleId, k -> new LinkedHashMap<>())
          .merge(r.get(ISSUE.STATUS), 1, Integer::sum);
      timeByCycle
          .computeIfAbsent(cycleId, k -> new TimeSums())
          .add(
              r.get(ISSUE.ESTIMATE_MINUTES),
              r.get(ISSUE.REMAINING_MINUTES),
              spentByIssue.getOrDefault(r.get(ISSUE.ID), 0),
              r.get(ISSUE.STATUS));
    }

    List<CycleProgress> result = new ArrayList<>();
    for (Long id : cycleIds) {
      Map<String, Integer> byStatus = byCycle.getOrDefault(id, Map.of());
      int total = byStatus.values().stream().mapToInt(Integer::intValue).sum();
      int done = IssueStatuses.CLOSED.stream().mapToInt(s -> byStatus.getOrDefault(s, 0)).sum();
      TimeSums t = timeByCycle.getOrDefault(id, new TimeSums());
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

  /** long 합을 int 범위로 자른다(CycleProgress 가 int 라서). */
  private static int clampInt(long v) {
    return (int) Math.min(v, Integer.MAX_VALUE);
  }

  /** 한 사이클의 시간 합(분)을 이슈 하나씩 더해 가는 그릇(WP-2308). */
  private static final class TimeSums {
    // 이슈가 많아도 넘치지 않게 long 으로 더하고, CycleProgress 에 넣을 때 Integer.MAX_VALUE 로 자른다
    private long estimate;
    private long spent;
    private long remaining;

    /**
     * 이슈 하나를 더한다. 담은 양은 완료·취소 이슈도 예상이 있으면 더하고, 남은 시간은 {@link IssueResponse#rollupRemaining} 값을
     * 더한다(없으면 더하지 않는다).
     */
    void add(Integer estimateMinutes, Integer storedRemaining, int spentMinutes, String status) {
      if (estimateMinutes != null) estimate += estimateMinutes;
      spent += spentMinutes;
      Integer shown =
          IssueResponse.rollupRemaining(estimateMinutes, storedRemaining, spentMinutes, status);
      if (shown != null) remaining += shown;
    }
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
