package com.workplace.cycle.repository;

import static com.workplace.jooq.Tables.CYCLE;

import com.workplace.cycle.dto.CycleRow;
import com.workplace.cycle.dto.CycleStatus;
import com.workplace.global.exception.UniqueViolations;
import com.workplace.global.share.ProjectMembership;
import com.workplace.global.util.NameOrder;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.exception.IntegrityConstraintViolationException;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * cycle 테이블 jOOQ 리포지토리. 이름 유니크(project_id, lower(name) — 대소문자 무시, WP-1393) 위반은
 * DuplicateKeyException 으로 변환.
 */
@Repository
@RequiredArgsConstructor
public class CycleRepository {

  private final DSLContext dsl;

  /** SELECT 결과 → CycleRow 매핑. */
  private CycleRow mapToRow(Record r) {
    OffsetDateTime created = r.get(CYCLE.CREATED_AT);
    OffsetDateTime updated = r.get(CYCLE.UPDATED_AT);
    OffsetDateTime completed = r.get(CYCLE.COMPLETED_AT);
    return new CycleRow(
        r.get(CYCLE.ID),
        r.get(CYCLE.PROJECT_ID),
        r.get(CYCLE.NAME),
        r.get(CYCLE.GOAL),
        r.get(CYCLE.START_DATE),
        r.get(CYCLE.END_DATE),
        r.get(CYCLE.STATUS),
        r.get(CYCLE.CAPACITY_MINUTES),
        created != null ? created.toInstant() : null,
        updated != null ? updated.toInstant() : null,
        completed != null ? completed.toInstant() : null);
  }

  /** id 로 단건 조회. */
  public Optional<CycleRow> findById(Long id) {
    return dsl.selectFrom(CYCLE).where(CYCLE.ID.eq(id)).fetchOptional(this::mapToRow);
  }

  /**
   * id 로 단건 조회하며 행을 잠근다(SELECT … FOR UPDATE). 사이클 완료(WP-1578)가 상태 확인과 쓰기 사이에 다른 완료 요청이 끼지 못하게 쓴다 —
   * 트랜잭션 안에서만 의미가 있고, 잠금은 커밋·롤백 때 풀린다.
   */
  public Optional<CycleRow> findByIdForUpdate(Long id) {
    return dsl.selectFrom(CYCLE).where(CYCLE.ID.eq(id)).forUpdate().fetchOptional(this::mapToRow);
  }

  /** 프로젝트 내 전체 사이클 (start_date desc nulls last, name asc). */
  public List<CycleRow> findByProject(Long projectId) {
    return dsl.selectFrom(CYCLE)
        .where(CYCLE.PROJECT_ID.eq(projectId))
        .orderBy(
            CYCLE.START_DATE.desc().nullsLast(), NameOrder.key(CYCLE.NAME).asc(), CYCLE.ID.asc())
        .fetch(this::mapToRow);
  }

  /** 사용자가 멤버인 프로젝트들의 사이클 — 횡단 이슈 검색의 사이클 이름 해석 후보(WP-735). */
  public List<CycleRow> findByMemberProjects(Long userId) {
    return dsl.selectFrom(CYCLE)
        .where(
            CYCLE.PROJECT_ID.in(
                // 직접 멤버 + 멤버로 둔 조직도 부서로 들어온 프로젝트(WP-1057)
                ProjectMembership.projectIdsOf(DSL.val(userId))))
        .orderBy(
            CYCLE.START_DATE.desc().nullsLast(), NameOrder.key(CYCLE.NAME).asc(), CYCLE.ID.asc())
        .fetch(this::mapToRow);
  }

  /** id 집합으로 일괄 조회. */
  public List<CycleRow> findByIds(List<Long> ids) {
    if (ids == null || ids.isEmpty()) return List.of();
    return dsl.selectFrom(CYCLE).where(CYCLE.ID.in(ids)).fetch(this::mapToRow);
  }

  /**
   * 사이클 행을 id 오름차순으로 공유 잠금(FOR SHARE)하며 읽는다(WP-1945) — 이슈에 사이클을 붙이는 경로가 붙이기 전에 잠가, 사이클 완료(작은 id → 큰
   * id 순 FOR UPDATE)와 같은 순서로 줄을 서게 한다(교착 방지). 완료가 먼저 쥐었으면 그 커밋을 기다렸다가 커밋 뒤의 상태(COMPLETED 등)를 읽으므로
   * 완료된 사이클에 붙지 않는다. 공유 잠금끼리는 충돌하지 않아 붙이기끼리는 서로 막지 않는다.
   *
   * <p>이 프로젝트의 사이클만 잠근다 — 다른 프로젝트 id 를 넣은 요청이 그 프로젝트 사이클(완료·수정·삭제)을 붙들지 않게 한다. 돌려받은 행 수가 요청 id 수보다
   * 적으면 없거나 다른 프로젝트 것이 섞인 것이다(호출자가 소속 오류로 거절).
   */
  public List<CycleRow> findInProjectForShare(long projectId, Collection<Long> ids) {
    if (ids == null || ids.isEmpty()) return List.of();
    return dsl.selectFrom(CYCLE)
        .where(CYCLE.ID.in(ids))
        .and(CYCLE.PROJECT_ID.eq(projectId))
        .orderBy(CYCLE.ID)
        .forShare()
        .fetch(this::mapToRow);
  }

  /**
   * 신규 사이클 삽입. 이름 유니크(대소문자 무시) 위반은 DuplicateKeyException 으로 전파. capacityMinutes 는 팀 가용량(분, null
   * 허용).
   */
  public CycleRow insert(
      Long projectId,
      String name,
      String goal,
      java.time.LocalDate startDate,
      java.time.LocalDate endDate,
      String status,
      Integer capacityMinutes) {
    try {
      return dsl.insertInto(CYCLE)
          .set(CYCLE.PROJECT_ID, projectId)
          .set(CYCLE.NAME, name)
          .set(CYCLE.GOAL, goal)
          .set(CYCLE.START_DATE, startDate)
          .set(CYCLE.END_DATE, endDate)
          .set(CYCLE.STATUS, status)
          .set(CYCLE.CAPACITY_MINUTES, capacityMinutes)
          // 완료 상태로 바로 만들면 지금이 완료 시각(WP-2503)
          .set(
              CYCLE.COMPLETED_AT,
              CycleStatus.COMPLETED.equals(status) ? OffsetDateTime.now() : null)
          .returning()
          .fetchOptional()
          .map(this::mapToRow)
          .orElseThrow(() -> new IllegalStateException("INSERT RETURNING 결과 없음"));
    } catch (IntegrityConstraintViolationException e) {
      throw UniqueViolations.asDuplicateOr(e, NAME_UNIQUE_INDEX, "cycle name duplicated");
    }
  }

  /** 사이클 갱신 — 모든 칸을 덮어쓴다(가용량 null 은 지움). 상태만 바꾸는 호출자는 읽은 행의 값을 그대로 넘긴다. */
  public void update(
      Long id,
      String name,
      String goal,
      java.time.LocalDate startDate,
      java.time.LocalDate endDate,
      String status,
      Integer capacityMinutes) {
    OffsetDateTime now = OffsetDateTime.now();
    try {
      dsl.update(CYCLE)
          .set(CYCLE.NAME, name)
          .set(CYCLE.GOAL, goal)
          .set(CYCLE.START_DATE, startDate)
          .set(CYCLE.END_DATE, endDate)
          .set(CYCLE.STATUS, status)
          .set(CYCLE.CAPACITY_MINUTES, capacityMinutes)
          .set(CYCLE.UPDATED_AT, now)
          // 완료로 「바뀌는」 순간에만 채운다(WP-2503). SET 안의 컬럼 참조는 갱신 전 값이라, 이미 COMPLETED 인 행을 다시 저장하면
          // 기존 값을 그대로 둔다 — 마이그레이션 전 옛 완료 사이클(completed_at NULL)을 이름만 고쳐도 지금 시각이 채워져
          // 결과 조회의 기준 시각이 움직이는 것을 막는다. 다른 상태로 되돌리면 비운다.
          .set(
              CYCLE.COMPLETED_AT,
              CycleStatus.COMPLETED.equals(status)
                  ? DSL.when(CYCLE.STATUS.ne(CycleStatus.COMPLETED), DSL.val(now))
                      .otherwise(CYCLE.COMPLETED_AT)
                  : DSL.val((OffsetDateTime) null))
          .where(CYCLE.ID.eq(id))
          .execute();
    } catch (IntegrityConstraintViolationException e) {
      throw UniqueViolations.asDuplicateOr(e, NAME_UNIQUE_INDEX, "cycle name duplicated");
    }
  }

  /** 사이클 이름 유일 인덱스(V270, 대소문자 무시) — 이 위반만 이름 중복(409)으로 옮긴다(WP-1393). */
  private static final String NAME_UNIQUE_INDEX = "uq_cycle_project_lower_name";

  /** 사이클 hard-delete (issue_cycle cascade). */
  public void delete(Long id) {
    dsl.deleteFrom(CYCLE).where(CYCLE.ID.eq(id)).execute();
  }
}
