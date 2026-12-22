package com.workplace.board.repository;

import static com.workplace.jooq.Tables.BOARD_COMMENT;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.springframework.stereotype.Repository;

/** 게시글 댓글 저장소. 읽기 권한은 호출부가 글을 거쳐 확인한다. */
@Repository
@RequiredArgsConstructor
public class BoardCommentRepository {

  private final DSLContext dsl;

  /** 댓글의 저장 값 — 글쓴이는 id 만 두고 호출부가 사람 표시를 붙인다. */
  public record Row(
      long id,
      long postId,
      Long authorId,
      String body,
      OffsetDateTime createdAt,
      OffsetDateTime updatedAt,
      boolean edited) {}

  /** 글의 댓글 전체, 오래된 순(같은 시각이면 id 순). */
  public List<Row> findByPost(long postId) {
    return dsl.selectFrom(BOARD_COMMENT)
        .where(BOARD_COMMENT.POST_ID.eq(postId))
        .orderBy(BOARD_COMMENT.CREATED_AT.asc(), BOARD_COMMENT.ID.asc())
        .fetch(BoardCommentRepository::row);
  }

  /** 댓글 한 건. */
  public Optional<Row> find(long commentId) {
    return dsl.selectFrom(BOARD_COMMENT)
        .where(BOARD_COMMENT.ID.eq(commentId))
        .fetchOptional(BoardCommentRepository::row);
  }

  /** 새 댓글을 넣고 저장된 행을 돌려준다. */
  public Row insert(long postId, long authorId, String body) {
    return row(
        dsl.insertInto(BOARD_COMMENT)
            .set(BOARD_COMMENT.POST_ID, postId)
            .set(BOARD_COMMENT.AUTHOR_ID, authorId)
            .set(BOARD_COMMENT.BODY, body)
            .returning()
            .fetchOne());
  }

  /** 본문이 실제로 달라질 때만 고친다 — 같으면 수정 시각과 「수정됨」을 그대로 둔다. */
  public void updateIfChanged(long commentId, String body) {
    dsl.update(BOARD_COMMENT)
        .set(BOARD_COMMENT.BODY, body)
        .set(BOARD_COMMENT.EDITED, true)
        .set(BOARD_COMMENT.UPDATED_AT, OffsetDateTime.now())
        .where(BOARD_COMMENT.ID.eq(commentId))
        .and(BOARD_COMMENT.BODY.ne(body))
        .execute();
  }

  /** 댓글 지우기. */
  public void delete(long commentId) {
    dsl.deleteFrom(BOARD_COMMENT).where(BOARD_COMMENT.ID.eq(commentId)).execute();
  }

  private static Row row(Record r) {
    return new Row(
        r.get(BOARD_COMMENT.ID),
        r.get(BOARD_COMMENT.POST_ID),
        r.get(BOARD_COMMENT.AUTHOR_ID),
        r.get(BOARD_COMMENT.BODY),
        r.get(BOARD_COMMENT.CREATED_AT),
        r.get(BOARD_COMMENT.UPDATED_AT),
        r.get(BOARD_COMMENT.EDITED));
  }
}
