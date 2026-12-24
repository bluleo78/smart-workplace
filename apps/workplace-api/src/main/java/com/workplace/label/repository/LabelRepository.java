package com.workplace.label.repository;

import static com.workplace.jooq.Tables.LABEL;

import com.workplace.global.share.ProjectMembership;
import com.workplace.global.share.ProjectVisibility;
import com.workplace.global.util.NameOrder;
import com.workplace.label.dto.LabelRow;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.impl.DSL;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

/** label 테이블 jOOQ 리포지토리. UNIQUE(project_id, name) 위반은 DuplicateKeyException 으로 변환. */
@Repository
@RequiredArgsConstructor
public class LabelRepository {

  private final DSLContext dsl;

  /** SELECT 결과 → LabelRow 매핑. */
  private LabelRow mapToRow(Record r) {
    OffsetDateTime created = r.get(LABEL.CREATED_AT);
    OffsetDateTime updated = r.get(LABEL.UPDATED_AT);
    return new LabelRow(
        r.get(LABEL.ID),
        r.get(LABEL.PROJECT_ID),
        r.get(LABEL.NAME),
        r.get(LABEL.COLOR_TOKEN),
        r.get(LABEL.CREATED_BY),
        created != null ? created.toInstant() : null,
        updated != null ? updated.toInstant() : null);
  }

  /** id 로 단건 조회. */
  public Optional<LabelRow> findById(Long id) {
    return dsl.selectFrom(LABEL).where(LABEL.ID.eq(id)).fetchOptional(this::mapToRow);
  }

  /** 프로젝트 내 전체 라벨 (name asc). */
  public List<LabelRow> findByProject(Long projectId) {
    return dsl.selectFrom(LABEL)
        .where(LABEL.PROJECT_ID.eq(projectId))
        .orderBy(NameOrder.key(LABEL.NAME).asc(), LABEL.ID.asc())
        .fetch(this::mapToRow);
  }

  /**
   * 사용자가 멤버인 모든 프로젝트의 라벨 (name asc). 프로젝트 횡단 이슈 검색에서 라벨 이름 필터를 id 로 해석할 때 쓴다(#841). 스코프를 멤버 프로젝트로
   * 제한해야 해석 실패 메시지의 "사용 가능 목록"에 비멤버 프로젝트 라벨명이 새지 않는다.
   */
  public List<LabelRow> findByMemberProjects(Long userId) {
    return dsl.selectFrom(LABEL)
        .where(
            LABEL.PROJECT_ID.in(
                // 직접 멤버 + 멤버로 둔 조직도 부서로 들어온 프로젝트(WP-1057)
                ProjectMembership.projectIdsOf(DSL.val(userId))))
        .orderBy(NameOrder.key(LABEL.NAME).asc(), LABEL.ID.asc())
        .fetch(this::mapToRow);
  }

  /**
   * 「/me/issues 에서 볼 수 있는 프로젝트」({@link ProjectVisibility} — 멤버 + OPEN 프로젝트에 내가 올린 이슈가 있는 프로젝트)의 라벨
   * (name asc). 「모든 이슈」 이름 필터 해석 후보 — 이름 선택지와 같은 범위라 선택지의 이름은 항상 풀린다(WP-2317).
   */
  public List<LabelRow> findByVisibleProjects(Long userId) {
    return dsl.selectFrom(LABEL)
        .where(LABEL.PROJECT_ID.in(ProjectVisibility.visibleProjectIds(userId, null)))
        .orderBy(NameOrder.key(LABEL.NAME).asc(), LABEL.ID.asc())
        .fetch(this::mapToRow);
  }

  /** id 집합으로 일괄 조회. */
  public List<LabelRow> findByIds(List<Long> ids) {
    if (ids == null || ids.isEmpty()) return List.of();
    return dsl.selectFrom(LABEL).where(LABEL.ID.in(ids)).fetch(this::mapToRow);
  }

  /** 신규 라벨 삽입(createdBy = 만든 사람). UNIQUE(project_id, name) 위반은 DuplicateKeyException 으로 전파. */
  public LabelRow insert(Long projectId, String name, String colorToken, Long createdBy) {
    try {
      return dsl.insertInto(LABEL)
          .set(LABEL.PROJECT_ID, projectId)
          .set(LABEL.NAME, name)
          .set(LABEL.COLOR_TOKEN, colorToken)
          .set(LABEL.CREATED_BY, createdBy)
          .returning()
          .fetchOptional()
          .map(this::mapToRow)
          .orElseThrow(() -> new IllegalStateException("INSERT RETURNING 결과 없음"));
    } catch (org.jooq.exception.IntegrityConstraintViolationException e) {
      throw new DuplicateKeyException("label name duplicated", e);
    }
  }

  /** 프로젝트 안에서 이름이 같은(대소문자 무시 — 유니크 인덱스 lower(name) 과 같은 기준, WP-911) 라벨들. */
  public List<LabelRow> findByProjectAndNames(Long projectId, List<String> names) {
    if (names.isEmpty()) return List.of();
    return dsl.selectFrom(LABEL)
        .where(
            LABEL
                .PROJECT_ID
                .eq(projectId)
                .and(DSL.lower(LABEL.NAME).in(names.stream().map(DSL::lower).toList())))
        .fetch(this::mapToRow);
  }

  /**
   * 같은 이름이 없을 때만 삽입(WP-394). 이미 있으면(동시 생성 포함) 아무것도 쓰지 않고 empty — UNIQUE 위반 예외로 트랜잭션이 깨지지 않게 ON
   * CONFLICT DO NOTHING 을 쓴다. 호출자는 empty 면 다시 읽어 기존 라벨을 쓴다. 유니크가 식 인덱스(project_id, lower(name),
   * WP-911)라 충돌 대상 열을 적지 않는다.
   */
  public Optional<LabelRow> insertIfAbsent(
      Long projectId, String name, String colorToken, Long createdBy) {
    return dsl.insertInto(LABEL)
        .set(LABEL.PROJECT_ID, projectId)
        .set(LABEL.NAME, name)
        .set(LABEL.COLOR_TOKEN, colorToken)
        .set(LABEL.CREATED_BY, createdBy)
        .onConflictDoNothing()
        .returning()
        .fetchOptional()
        .map(this::mapToRow);
  }

  /** 이름/색상 갱신. */
  public void update(Long id, String name, String colorToken) {
    try {
      dsl.update(LABEL)
          .set(LABEL.NAME, name)
          .set(LABEL.COLOR_TOKEN, colorToken)
          .set(LABEL.UPDATED_AT, OffsetDateTime.now())
          .where(LABEL.ID.eq(id))
          .execute();
    } catch (org.jooq.exception.IntegrityConstraintViolationException e) {
      throw new DuplicateKeyException("label name duplicated", e);
    }
  }

  /** 라벨 hard-delete (cascade). */
  public void delete(Long id) {
    dsl.deleteFrom(LABEL).where(LABEL.ID.eq(id)).execute();
  }
}
