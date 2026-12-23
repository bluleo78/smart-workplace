package com.workplace.board.repository;

import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_POST_DRAFT;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * 글 초안 저장소(WP-3169). 읽기·지우기는 모두 확인할 사람(reviewer)으로 거른다 — 게시판 권한은 보지 않는다(초안 내용은 이미 그 사람에게 온 것). 다른
 * 워크스페이스의 초안은 RLS 로 보이지 않는다.
 */
@Repository
@RequiredArgsConstructor
public class BoardPostDraftRepository {

  private final DSLContext dsl;

  /** 목록 한 줄의 저장 값 — 만든 쪽은 id 만. */
  public record ListRow(
      long id,
      long boardId,
      String boardName,
      String title,
      Long createdBy,
      OffsetDateTime createdAt) {}

  /** 상세의 저장 값. */
  public record DetailRow(ListRow row, String body) {}

  /** 초안을 넣고 id 를 돌려준다. */
  public long insert(long boardId, long reviewerId, long createdBy, String title, String body) {
    return dsl.insertInto(BOARD_POST_DRAFT)
        .set(BOARD_POST_DRAFT.BOARD_ID, boardId)
        .set(BOARD_POST_DRAFT.REVIEWER_ID, reviewerId)
        .set(BOARD_POST_DRAFT.CREATED_BY, createdBy)
        .set(BOARD_POST_DRAFT.TITLE, title)
        .set(BOARD_POST_DRAFT.BODY, body)
        .returning(BOARD_POST_DRAFT.ID)
        .fetchOne()
        .getId();
  }

  /** 내가 확인할 초안 한 쪽, 새것 먼저. 본문은 읽지 않는다. */
  public List<ListRow> findByReviewer(long reviewerId, long offset, int limit) {
    return dsl.select(
            BOARD_POST_DRAFT.ID,
            BOARD_POST_DRAFT.BOARD_ID,
            BOARD.NAME,
            BOARD_POST_DRAFT.TITLE,
            BOARD_POST_DRAFT.CREATED_BY,
            BOARD_POST_DRAFT.CREATED_AT)
        .from(BOARD_POST_DRAFT)
        .join(BOARD)
        .on(BOARD.ID.eq(BOARD_POST_DRAFT.BOARD_ID))
        .where(BOARD_POST_DRAFT.REVIEWER_ID.eq(reviewerId))
        .orderBy(BOARD_POST_DRAFT.CREATED_AT.desc(), BOARD_POST_DRAFT.ID.desc())
        .offset(offset)
        .limit(limit)
        .fetch(
            r ->
                new ListRow(
                    r.value1(), r.value2(), r.value3(), r.value4(), r.value5(), r.value6()));
  }

  /** 내가 확인할 초안 수. */
  public long countByReviewer(long reviewerId) {
    return dsl.fetchCount(BOARD_POST_DRAFT, BOARD_POST_DRAFT.REVIEWER_ID.eq(reviewerId));
  }

  /** 내가 확인할 초안 한 건. */
  public Optional<DetailRow> find(long draftId, long reviewerId) {
    return dsl.select(
            BOARD_POST_DRAFT.ID,
            BOARD_POST_DRAFT.BOARD_ID,
            BOARD.NAME,
            BOARD_POST_DRAFT.TITLE,
            BOARD_POST_DRAFT.CREATED_BY,
            BOARD_POST_DRAFT.CREATED_AT,
            BOARD_POST_DRAFT.BODY)
        .from(BOARD_POST_DRAFT)
        .join(BOARD)
        .on(BOARD.ID.eq(BOARD_POST_DRAFT.BOARD_ID))
        .where(BOARD_POST_DRAFT.ID.eq(draftId))
        .and(BOARD_POST_DRAFT.REVIEWER_ID.eq(reviewerId))
        .fetchOptional(
            r ->
                new DetailRow(
                    new ListRow(
                        r.value1(), r.value2(), r.value3(), r.value4(), r.value5(), r.value6()),
                    r.value7()));
  }

  /** 게시하며 지운다 — 내 것이고 그 게시판의 초안이 아직 있었으면 true. */
  public boolean deleteForPublish(long draftId, long boardId, long reviewerId) {
    return dsl.deleteFrom(BOARD_POST_DRAFT)
            .where(BOARD_POST_DRAFT.ID.eq(draftId))
            .and(BOARD_POST_DRAFT.BOARD_ID.eq(boardId))
            .and(BOARD_POST_DRAFT.REVIEWER_ID.eq(reviewerId))
            .execute()
        == 1;
  }

  /** 내가 확인할 초안을 지운다. 지웠으면 true. */
  public boolean delete(long draftId, long reviewerId) {
    return dsl.deleteFrom(BOARD_POST_DRAFT)
            .where(BOARD_POST_DRAFT.ID.eq(draftId))
            .and(BOARD_POST_DRAFT.REVIEWER_ID.eq(reviewerId))
            .execute()
        == 1;
  }
}
