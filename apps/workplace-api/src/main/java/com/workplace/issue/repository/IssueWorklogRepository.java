package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_CYCLE;
import static com.workplace.jooq.Tables.ISSUE_WORKLOG;
import static com.workplace.jooq.Tables.USER;
import static org.jooq.impl.DSL.sum;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 이슈 작업 기록(issue_worklog, WP-2306) jOOQ 리포지토리. 쓴 시간은 저장하지 않고 이 표의 합으로 조회 때 계산한다. 모든 조회는 RLS 가 현재
 * 워크스페이스로 한정한다.
 */
@Repository
@RequiredArgsConstructor
public class IssueWorklogRepository {

  private final DSLContext dsl;

  /** 저장된 작업 기록 한 행 + 남긴 사람 요약(이름·아이디·종류). */
  public record WorklogRow(
      long id,
      long issueId,
      long userId,
      String username,
      String name,
      String kind,
      LocalDate workDate,
      int minutes,
      String note,
      OffsetDateTime createdAt) {}

  private static WorklogRow toRow(Record r) {
    return new WorklogRow(
        r.get(ISSUE_WORKLOG.ID),
        r.get(ISSUE_WORKLOG.ISSUE_ID),
        r.get(ISSUE_WORKLOG.USER_ID),
        r.get(USER.USERNAME),
        r.get(USER.NAME),
        r.get(USER.KIND),
        r.get(ISSUE_WORKLOG.WORK_DATE),
        r.get(ISSUE_WORKLOG.MINUTES),
        r.get(ISSUE_WORKLOG.NOTE),
        r.get(ISSUE_WORKLOG.CREATED_AT));
  }

  /**
   * 이슈의 기록 전부 — 최신(일한 날 내림차순, 같은 날이면 나중에 남긴 것) 먼저. 인덱스 (issue_id, work_date DESC, id DESC) 가 받친다.
   */
  public List<WorklogRow> findByIssue(long issueId) {
    return dsl.select(ISSUE_WORKLOG.fields())
        .select(USER.USERNAME, USER.NAME, USER.KIND)
        .from(ISSUE_WORKLOG)
        .join(USER)
        .on(USER.ID.eq(ISSUE_WORKLOG.USER_ID))
        .where(ISSUE_WORKLOG.ISSUE_ID.eq(issueId))
        .orderBy(ISSUE_WORKLOG.WORK_DATE.desc(), ISSUE_WORKLOG.ID.desc())
        .fetch(IssueWorklogRepository::toRow);
  }

  /** 기록 한 행 — 없으면 빈 값(어느 이슈의 기록인지는 호출자가 issueId 로 가른다). */
  public Optional<WorklogRow> findById(long id) {
    return dsl.select(ISSUE_WORKLOG.fields())
        .select(USER.USERNAME, USER.NAME, USER.KIND)
        .from(ISSUE_WORKLOG)
        .join(USER)
        .on(USER.ID.eq(ISSUE_WORKLOG.USER_ID))
        .where(ISSUE_WORKLOG.ID.eq(id))
        .fetchOptional(IssueWorklogRepository::toRow);
  }

  /** 기록 한 줄을 넣고 새 id 를 돌려준다. */
  public long insert(long issueId, long userId, LocalDate workDate, int minutes, String note) {
    return dsl.insertInto(ISSUE_WORKLOG)
        .set(ISSUE_WORKLOG.ISSUE_ID, issueId)
        .set(ISSUE_WORKLOG.USER_ID, userId)
        .set(ISSUE_WORKLOG.WORK_DATE, workDate)
        .set(ISSUE_WORKLOG.MINUTES, minutes)
        .set(ISSUE_WORKLOG.NOTE, note)
        .returning(ISSUE_WORKLOG.ID)
        .fetchOne(ISSUE_WORKLOG.ID);
  }

  /** 날짜·분·메모를 고친다(남긴 사람·이슈는 바꾸지 않는다). 갱신한 행 수(0 이면 이미 지워짐)를 돌려준다. */
  public int update(long id, LocalDate workDate, int minutes, String note) {
    return dsl.update(ISSUE_WORKLOG)
        .set(ISSUE_WORKLOG.WORK_DATE, workDate)
        .set(ISSUE_WORKLOG.MINUTES, minutes)
        .set(ISSUE_WORKLOG.NOTE, note)
        .set(ISSUE_WORKLOG.UPDATED_AT, OffsetDateTime.now())
        .where(ISSUE_WORKLOG.ID.eq(id))
        .execute();
  }

  /** 지운 행 수(0 이면 이미 없음 — 동시에 지운 요청이 먼저 지웠다). */
  public int deleteById(long id) {
    return dsl.deleteFrom(ISSUE_WORKLOG).where(ISSUE_WORKLOG.ID.eq(id)).execute();
  }

  /** 한 이슈의 쓴 시간(분) — 기록이 없으면 0. */
  public int sumMinutes(long issueId) {
    return sumMinutesByIssueIds(List.of(issueId)).getOrDefault(issueId, 0);
  }

  /**
   * 프로젝트에서 어느 사이클에든 붙은 (삭제되지 않은) 이슈의 쓴 시간(분)을 이슈별로 — 사이클 진행 집계용(WP-2308). 이슈 id 목록을 IN 으로 보내지 않고 작업
   * 기록 ⨝ 이슈 를 프로젝트·삭제 여부·사이클 연결로 걸러 한 번에 합한다. 기록 없는 이슈는 맵에 없다.
   */
  public Map<Long, Integer> sumMinutesForCycleIssues(long projectId) {
    Map<Long, Integer> out = new HashMap<>();
    dsl.select(ISSUE_WORKLOG.ISSUE_ID, sum(ISSUE_WORKLOG.MINUTES))
        .from(ISSUE_WORKLOG)
        .join(ISSUE)
        .on(ISSUE.ID.eq(ISSUE_WORKLOG.ISSUE_ID))
        .where(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.DELETED_AT.isNull())
        .and(DSL.exists(DSL.selectOne().from(ISSUE_CYCLE).where(ISSUE_CYCLE.ISSUE_ID.eq(ISSUE.ID))))
        .groupBy(ISSUE_WORKLOG.ISSUE_ID)
        .forEach(r -> out.put(r.value1(), r.value2().intValue()));
    return out;
  }

  /** 여러 이슈의 쓴 시간(분)을 GROUP BY 한 번으로 — 목록 조립의 N+1 을 피한다. 기록 없는 이슈는 맵에 없다(호출자가 0 으로 읽는다). */
  public Map<Long, Integer> sumMinutesByIssueIds(Collection<Long> issueIds) {
    Map<Long, Integer> out = new HashMap<>();
    if (issueIds.isEmpty()) {
      return out;
    }
    var total = sum(ISSUE_WORKLOG.MINUTES);
    dsl.select(ISSUE_WORKLOG.ISSUE_ID, total)
        .from(ISSUE_WORKLOG)
        .where(ISSUE_WORKLOG.ISSUE_ID.in(issueIds))
        .groupBy(ISSUE_WORKLOG.ISSUE_ID)
        .forEach(r -> out.put(r.value1(), r.value2().intValue()));
    return out;
  }
}
