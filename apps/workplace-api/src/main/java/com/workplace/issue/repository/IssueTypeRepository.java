package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static org.jooq.impl.DSL.count;

import com.workplace.global.share.ProjectMembership;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.dto.IssueTypeSummary;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.impl.DSL;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

/** 이슈 유형 정의 jOOQ 리포지토리. 시스템/CUSTOM 양쪽 CRUD + 응답 임베딩용 batch 조회 제공. */
@Repository
@RequiredArgsConstructor
public class IssueTypeRepository {

  private final DSLContext dsl;

  /** SELECT 결과를 {@link IssueTypeRow} 로 매핑. */
  private IssueTypeRow mapToRow(Record r) {
    OffsetDateTime c = r.get(ISSUE_TYPE_DEF.CREATED_AT);
    OffsetDateTime u = r.get(ISSUE_TYPE_DEF.UPDATED_AT);
    return new IssueTypeRow(
        r.get(ISSUE_TYPE_DEF.ID),
        r.get(ISSUE_TYPE_DEF.PROJECT_ID),
        r.get(ISSUE_TYPE_DEF.NAME),
        r.get(ISSUE_TYPE_DEF.COLOR_TOKEN),
        r.get(ISSUE_TYPE_DEF.ICON),
        r.get(ISSUE_TYPE_DEF.IS_SYSTEM),
        r.get(ISSUE_TYPE_DEF.POSITION),
        c != null ? c.toInstant() : null,
        u != null ? u.toInstant() : null);
  }

  /** id 로 단건 조회. */
  public Optional<IssueTypeRow> findById(Long id) {
    return dsl.selectFrom(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.ID.eq(id))
        .fetchOptional(this::mapToRow);
  }

  /**
   * 유형 행을 잠근다(FOR NO KEY UPDATE) — 같은 유형에 딸린 템플릿의 동시 추가·기본 변경을 줄 세울 때 쓴다(WP-2310). FOR UPDATE 는 이슈
   * 생성·유형 변경의 FK 검사(FOR KEY SHARE)까지 막으므로, 템플릿 쓰기끼리만 겹치게 키를 안 건드리는 잠금을 쓴다.
   *
   * @return 잠근 행이 있으면 true — 기다리는 사이 유형이 지워졌으면 false(호출 쪽이 404 로 바꾼다)
   */
  public boolean lockById(Long id) {
    return dsl.select(ISSUE_TYPE_DEF.ID)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.ID.eq(id))
        .forNoKeyUpdate()
        .fetchOptional()
        .isPresent();
  }

  /** (project, name) 으로 조회. 시스템 유형 fallback 등에서 사용. */
  public Optional<IssueTypeRow> findByProjectAndName(Long projectId, String name) {
    return dsl.selectFrom(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId).and(ISSUE_TYPE_DEF.NAME.eq(name)))
        .fetchOptional(this::mapToRow);
  }

  /** 프로젝트 내 모든 유형을 position, id 순으로 반환. */
  public List<IssueTypeRow> findByProject(Long projectId) {
    return dsl.selectFrom(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId))
        .orderBy(ISSUE_TYPE_DEF.POSITION.asc(), ISSUE_TYPE_DEF.ID.asc())
        .fetch(this::mapToRow);
  }

  /**
   * 사용자가 멤버인 모든 프로젝트의 유형. 프로젝트 횡단 이슈 검색에서 유형 이름 필터를 id 로 해석할 때 쓴다(#841). 스코프를 멤버 프로젝트로 제한해 해석 실패
   * 메시지에 비멤버 프로젝트 유형명이 새지 않게 한다.
   */
  public List<IssueTypeRow> findByMemberProjects(Long userId) {
    return dsl.selectFrom(ISSUE_TYPE_DEF)
        .where(
            ISSUE_TYPE_DEF.PROJECT_ID.in(
                // 직접 멤버 + 멤버로 둔 조직도 부서로 들어온 프로젝트(WP-1057)
                ProjectMembership.projectIdsOf(DSL.val(userId))))
        .orderBy(ISSUE_TYPE_DEF.POSITION.asc(), ISSUE_TYPE_DEF.ID.asc())
        .fetch(this::mapToRow);
  }

  /** N+1 회피용 batch — id 집합 → Map&lt;id, summary&gt;. 빈 입력은 빈 맵. */
  public Map<Long, IssueTypeSummary> findByIds(List<Long> ids) {
    if (ids == null || ids.isEmpty()) return Map.of();
    Map<Long, IssueTypeSummary> result = new HashMap<>();
    dsl.select(
            ISSUE_TYPE_DEF.ID, ISSUE_TYPE_DEF.NAME, ISSUE_TYPE_DEF.COLOR_TOKEN, ISSUE_TYPE_DEF.ICON)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.ID.in(ids))
        .fetch()
        .forEach(
            r ->
                result.put(
                    r.value1(),
                    new IssueTypeSummary(r.value1(), r.value2(), r.value3(), r.value4())));
    return result;
  }

  /** 사용 중 이슈 카운트 — CUSTOM 유형 삭제 가드용. soft-delete 된 이슈는 제외. */
  public int countIssuesByType(Long typeId) {
    Integer c =
        dsl.select(count())
            .from(ISSUE)
            .where(ISSUE.TYPE_ID.eq(typeId).and(ISSUE.DELETED_AT.isNull()))
            .fetchOne(0, Integer.class);
    return c == null ? 0 : c;
  }

  /** INSERT. UNIQUE 위반은 {@link DuplicateKeyException} 으로 변환하여 서비스 계층에서 일관 처리. */
  public IssueTypeRow insert(
      Long projectId, String name, String colorToken, String icon, boolean isSystem, int position) {
    try {
      return dsl.insertInto(ISSUE_TYPE_DEF)
          .set(ISSUE_TYPE_DEF.PROJECT_ID, projectId)
          .set(ISSUE_TYPE_DEF.NAME, name)
          .set(ISSUE_TYPE_DEF.COLOR_TOKEN, colorToken)
          .set(ISSUE_TYPE_DEF.ICON, icon)
          .set(ISSUE_TYPE_DEF.IS_SYSTEM, isSystem)
          .set(ISSUE_TYPE_DEF.POSITION, position)
          .returning()
          .fetchOptional()
          .map(this::mapToRow)
          .orElseThrow(() -> new IllegalStateException("INSERT RETURNING 결과 없음"));
    } catch (org.jooq.exception.IntegrityConstraintViolationException e) {
      throw new DuplicateKeyException("type name duplicated", e);
    }
  }

  /** 이름/색상/아이콘 갱신. updated_at = now(). */
  public void update(Long id, String name, String colorToken, String icon) {
    try {
      dsl.update(ISSUE_TYPE_DEF)
          .set(ISSUE_TYPE_DEF.NAME, name)
          .set(ISSUE_TYPE_DEF.COLOR_TOKEN, colorToken)
          .set(ISSUE_TYPE_DEF.ICON, icon)
          .set(ISSUE_TYPE_DEF.UPDATED_AT, OffsetDateTime.now())
          .where(ISSUE_TYPE_DEF.ID.eq(id))
          .execute();
    } catch (org.jooq.exception.IntegrityConstraintViolationException e) {
      throw new DuplicateKeyException("type name duplicated", e);
    }
  }

  /**
   * 소프트 삭제된(휴지통) 이슈의 유형을 옮긴다 — 활성 이슈가 없는 유형을 지우기 전에 부른다(WP-1396). issue.type_id 는 NOT NULL +
   * RESTRICT 라 휴지통 행이 남아 있으면 유형 삭제가 FK 로 막힌다. 다른 프로젝트 행은 where 의 project_id 로 제외하고,
   * updated_at·version 은 건드리지 않는다(시스템 정리라 이슈 수정으로 보이지 않게).
   *
   * @return 옮긴 행 수
   */
  public int reassignDeletedIssues(long projectId, long fromTypeId, long toTypeId) {
    return dsl.update(ISSUE)
        .set(ISSUE.TYPE_ID, toTypeId)
        .where(
            ISSUE
                .PROJECT_ID
                .eq(projectId)
                .and(ISSUE.TYPE_ID.eq(fromTypeId))
                .and(ISSUE.DELETED_AT.isNotNull()))
        .execute();
  }

  /**
   * 유형 삭제. issue.type_id 가 RESTRICT 이므로 사용 중이면 RDB 가 막는다 (서비스에서 사전 가드). 휴지통 이슈는 호출 전에 TASK 로 옮겨 둔다
   * — {@link #reassignDeletedIssues}(WP-1396).
   */
  public void delete(Long id) {
    dsl.deleteFrom(ISSUE_TYPE_DEF).where(ISSUE_TYPE_DEF.ID.eq(id)).execute();
  }
}
