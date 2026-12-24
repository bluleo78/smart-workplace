package com.workplace.view.repository;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.SAVED_VIEW;

import com.workplace.global.share.ProjectMembership;
import com.workplace.global.util.NameOrder;
import com.workplace.view.dto.AccessibleSavedViewResponse;
import com.workplace.view.dto.PinnedSavedViewResponse;
import com.workplace.view.dto.SavedViewRow;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

/** saved_view jOOQ 리포지토리. UNIQUE(project_id, owner_id, name) 위반은 DuplicateKeyException 으로 변환. */
@Repository
@RequiredArgsConstructor
public class SavedViewRepository {

  private final DSLContext dsl;

  /** SELECT 결과 → SavedViewRow 매핑. */
  private SavedViewRow mapToRow(Record r) {
    OffsetDateTime created = r.get(SAVED_VIEW.CREATED_AT);
    OffsetDateTime updated = r.get(SAVED_VIEW.UPDATED_AT);
    return new SavedViewRow(
        r.get(SAVED_VIEW.ID),
        r.get(SAVED_VIEW.PROJECT_ID),
        r.get(SAVED_VIEW.OWNER_ID),
        r.get(SAVED_VIEW.NAME),
        r.get(SAVED_VIEW.QUERY),
        r.get(SAVED_VIEW.VISIBILITY),
        Boolean.TRUE.equals(r.get(SAVED_VIEW.IS_PINNED)),
        created != null ? created.toInstant() : null,
        updated != null ? updated.toInstant() : null);
  }

  /** 호출자에게 보이는 뷰 — 프로젝트의 SHARED ∪ 내 소유(가시성 무관). 이름 오름차순. */
  public List<SavedViewRow> findVisible(Long projectId, Long userId) {
    return dsl.selectFrom(SAVED_VIEW)
        .where(visibleTo(SAVED_VIEW.PROJECT_ID.eq(projectId), userId))
        .orderBy(NameOrder.key(SAVED_VIEW.NAME).asc(), SAVED_VIEW.ID.asc())
        .fetch(this::mapToRow);
  }

  /** 프로젝트 범위 조건 ∧ (SHARED ∨ 내 소유) — findVisible·findAllIssuesVisible 이 범위 조건만 달리해 공유한다. */
  private static Condition visibleTo(Condition scope, Long userId) {
    return scope.and(SAVED_VIEW.VISIBILITY.eq("SHARED").or(SAVED_VIEW.OWNER_ID.eq(userId)));
  }

  /**
   * 「모든 이슈」 뷰(project_id NULL, WP-2318) 중 내 것 + 남이 SHARED 한 것. 이름 오름차순. 테넌트 격리는 RLS 가 맡고, 공유 뷰 조건의
   * 프로젝트 가시성 판정은 서비스가 이어서 한다.
   */
  public List<SavedViewRow> findAllIssuesVisible(Long userId) {
    return dsl.selectFrom(SAVED_VIEW)
        .where(visibleTo(SAVED_VIEW.PROJECT_ID.isNull(), userId))
        .orderBy(NameOrder.key(SAVED_VIEW.NAME).asc(), SAVED_VIEW.ID.asc())
        .fetch(this::mapToRow);
  }

  /**
   * 호출자가 볼 수 있는 프로젝트 뷰(project_id NOT NULL, WP-2319) — 삭제되지 않은 프로젝트 ∧ 호출자가 멤버(직접 + 조직도 부서, WP-1057)
   * ∧ (내 소유 ∨ SHARED). 프로젝트 정보를 조인해 한 번에 읽는다(행마다 조회하지 않는다). 프로젝트 이름 → 프로젝트 id(이름이 같은 프로젝트의 뷰가 섞이지
   * 않게) → 뷰 이름 → id 순(WP-3449).
   */
  public List<AccessibleSavedViewResponse> findAccessibleProjectViews(Long userId) {
    return dsl.select(
            SAVED_VIEW.ID,
            SAVED_VIEW.NAME,
            SAVED_VIEW.QUERY,
            SAVED_VIEW.VISIBILITY,
            SAVED_VIEW.OWNER_ID,
            PROJECT.ID,
            PROJECT.KEY,
            PROJECT.NAME)
        .from(SAVED_VIEW)
        .join(PROJECT)
        .on(SAVED_VIEW.PROJECT_ID.eq(PROJECT.ID))
        .where(
            visibleTo(SAVED_VIEW.PROJECT_ID.isNotNull(), userId)
                .and(PROJECT.DELETED_AT.isNull())
                .and(ProjectMembership.isMemberOf(SAVED_VIEW.PROJECT_ID, userId)))
        .orderBy(
            NameOrder.key(PROJECT.NAME).asc(),
            PROJECT.ID.asc(),
            NameOrder.key(SAVED_VIEW.NAME).asc(),
            SAVED_VIEW.ID.asc())
        .fetch(
            r ->
                new AccessibleSavedViewResponse(
                    r.get(SAVED_VIEW.ID),
                    r.get(SAVED_VIEW.NAME),
                    r.get(SAVED_VIEW.QUERY),
                    r.get(SAVED_VIEW.VISIBILITY),
                    userId.equals(r.get(SAVED_VIEW.OWNER_ID)),
                    r.get(PROJECT.ID),
                    r.get(PROJECT.KEY),
                    r.get(PROJECT.NAME)));
  }

  /**
   * 프로젝트의 저장된 뷰 전부 — 소유자·공개 범위 무관(WP-809). 상태 삭제가 그 상태를 가리키는 다른 사람의 비공개 뷰까지 고쳐야 하므로 권한 거르기 없이
   * 읽는다(서비스가 OWNER 확인 뒤에만 부른다).
   */
  public List<SavedViewRow> findByProject(Long projectId) {
    return dsl.selectFrom(SAVED_VIEW)
        .where(SAVED_VIEW.PROJECT_ID.eq(projectId))
        .orderBy(SAVED_VIEW.ID.asc())
        .fetch(this::mapToRow);
  }

  /** 쿼리만 바꾼다(WP-809) — 상태 삭제로 필터의 상태 id 를 옮기는 시스템 정리라, 사용자가 뷰를 고친 것이 아니므로 updated_at 은 그대로 둔다. */
  public void updateQuery(Long id, String query) {
    dsl.update(SAVED_VIEW).set(SAVED_VIEW.QUERY, query).where(SAVED_VIEW.ID.eq(id)).execute();
  }

  /** id 로 단건 조회. */
  public Optional<SavedViewRow> findById(Long id) {
    return dsl.selectFrom(SAVED_VIEW).where(SAVED_VIEW.ID.eq(id)).fetchOptional(this::mapToRow);
  }

  /**
   * 신규 뷰 삽입(projectId null = 모든 이슈 뷰). UNIQUE(project_id, owner_id, lower(name)) 위반은
   * DuplicateKeyException 으로 전파.
   */
  public SavedViewRow insert(
      Long projectId, Long ownerId, String name, String query, String visibility) {
    try {
      return dsl.insertInto(SAVED_VIEW)
          .set(SAVED_VIEW.PROJECT_ID, projectId)
          .set(SAVED_VIEW.OWNER_ID, ownerId)
          .set(SAVED_VIEW.NAME, name)
          .set(SAVED_VIEW.QUERY, query)
          .set(SAVED_VIEW.VISIBILITY, visibility)
          .returning()
          .fetchOptional()
          .map(this::mapToRow)
          .orElseThrow(() -> new IllegalStateException("INSERT RETURNING 결과 없음"));
    } catch (org.jooq.exception.IntegrityConstraintViolationException e) {
      throw new DuplicateKeyException("saved_view name duplicated", e);
    }
  }

  /** 이름/쿼리/가시성 갱신. UNIQUE 위반은 DuplicateKeyException 으로 전파. */
  public void update(Long id, String name, String query, String visibility) {
    try {
      dsl.update(SAVED_VIEW)
          .set(SAVED_VIEW.NAME, name)
          .set(SAVED_VIEW.QUERY, query)
          .set(SAVED_VIEW.VISIBILITY, visibility)
          .set(SAVED_VIEW.UPDATED_AT, OffsetDateTime.now())
          .where(SAVED_VIEW.ID.eq(id))
          .execute();
    } catch (org.jooq.exception.IntegrityConstraintViolationException e) {
      throw new DuplicateKeyException("saved_view name duplicated", e);
    }
  }

  /** 뷰 고정/해제. updated_at 갱신. */
  public void setPinned(Long id, boolean pinned) {
    dsl.update(SAVED_VIEW)
        .set(SAVED_VIEW.IS_PINNED, pinned)
        .set(SAVED_VIEW.UPDATED_AT, OffsetDateTime.now())
        .where(SAVED_VIEW.ID.eq(id))
        .execute();
  }

  /**
   * 사용자의 모든 프로젝트 고정뷰 (project 조인, 삭제 프로젝트 제외). 소유자가 해당 프로젝트의 멤버로 여전히 남아 있는 뷰만 반환한다 — 프로젝트를 탈퇴하면 고정뷰
   * 행은 남아 있어 죽은 사이드바 링크가 되므로 프로젝트 멤버십 재확인(직접 멤버 + 조직도 부서, WP-1057)으로 제외한다.
   */
  public List<PinnedSavedViewResponse> findPinnedByUser(Long userId) {
    return dsl.select(
            SAVED_VIEW.ID,
            SAVED_VIEW.PROJECT_ID,
            PROJECT.KEY,
            PROJECT.NAME,
            SAVED_VIEW.NAME,
            SAVED_VIEW.QUERY,
            SAVED_VIEW.CREATED_AT)
        .from(SAVED_VIEW)
        .leftJoin(PROJECT)
        .on(SAVED_VIEW.PROJECT_ID.eq(PROJECT.ID))
        .where(
            SAVED_VIEW
                .OWNER_ID
                .eq(userId)
                .and(SAVED_VIEW.IS_PINNED.isTrue())
                .and(
                    // 모든 이슈 뷰(project_id NULL, WP-2318)는 프로젝트 조건 없이 포함 — 프로젝트 뷰만 삭제·멤버십을 따진다.
                    SAVED_VIEW
                        .PROJECT_ID
                        .isNull()
                        .or(
                            PROJECT
                                .DELETED_AT
                                .isNull()
                                .and(ProjectMembership.isMemberOf(SAVED_VIEW.PROJECT_ID, userId)))))
        .orderBy(SAVED_VIEW.CREATED_AT.desc())
        .fetch(
            r -> {
              OffsetDateTime created = r.get(SAVED_VIEW.CREATED_AT);
              return new PinnedSavedViewResponse(
                  r.get(SAVED_VIEW.ID),
                  r.get(SAVED_VIEW.PROJECT_ID),
                  r.get(PROJECT.KEY),
                  r.get(PROJECT.NAME),
                  r.get(SAVED_VIEW.NAME),
                  r.get(SAVED_VIEW.QUERY),
                  created != null ? created.toInstant() : null);
            });
  }

  /** 뷰 hard-delete. */
  public void delete(Long id) {
    dsl.deleteFrom(SAVED_VIEW).where(SAVED_VIEW.ID.eq(id)).execute();
  }
}
