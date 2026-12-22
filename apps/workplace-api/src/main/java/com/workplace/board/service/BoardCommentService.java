package com.workplace.board.service;

import com.workplace.board.dto.CommentResponse;
import com.workplace.board.dto.PersonRef;
import com.workplace.board.exception.BoardCommentNotFoundException;
import com.workplace.board.exception.BoardCommentsDisabledException;
import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.repository.BoardCommentRepository;
import com.workplace.board.repository.BoardRow;
import com.workplace.board.repository.PersonRefs;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 게시글 댓글 목록·쓰기·고치기·지우기. 게시판을 읽을 수 있으면 글쓰기 정책과 상관없이 댓글을 쓴다. 고치기는 쓴 사람만, 지우기는 쓴 사람이나 게시판 관리 권한. 댓글을 끈
 * 게시판은 쓰기·고치기만 409 이고, 권한 판정(404/403)이 먼저다. 댓글은 글의 버전·수정 시각을 건드리지 않는다.
 */
@Service
@RequiredArgsConstructor
public class BoardCommentService {

  private final BoardCommentRepository comments;
  private final BoardPermissions permissions;
  private final PersonRefs people;

  /** 글의 댓글 전체(읽기 권한). 글쓴이 표시는 한 번에 읽는다. */
  @Transactional(readOnly = true)
  public List<CommentResponse> list(long postId, long userId) {
    BoardRow board = readableBoard(postId, userId);
    List<BoardCommentRepository.Row> rows = comments.findByPost(postId);
    Map<Long, PersonRef> authors =
        people.byIds(rows.stream().map(BoardCommentRepository.Row::authorId).toList());
    return rows.stream().map(r -> response(r, authors, board, userId)).toList();
  }

  /** 댓글 쓰기. */
  @Transactional
  public CommentResponse create(long postId, long userId, String body) {
    BoardRow board = readableBoard(postId, userId);
    requireEnabled(board);
    return single(comments.insert(postId, userId, body), board, userId);
  }

  /** 댓글 고치기 — 읽을 수 있는 쓴 사람만. */
  @Transactional
  public CommentResponse update(long commentId, long userId, String body) {
    BoardCommentRepository.Row found = find(commentId);
    BoardRow board = readableBoard(found.postId(), userId);
    if (!isAuthor(found, userId)) {
      throw new BoardForbiddenException();
    }
    requireEnabled(board);
    comments.updateIfChanged(commentId, body);
    return single(find(commentId), board, userId);
  }

  /** 댓글 지우기 — 읽을 수 있는 쓴 사람이나 게시판 관리 권한. 댓글을 끈 게시판에서도 된다. */
  @Transactional
  public void delete(long commentId, long userId) {
    BoardCommentRepository.Row found = find(commentId);
    BoardRow board = readableBoard(found.postId(), userId);
    if (!canDelete(found, board, userId)) {
      throw new BoardForbiddenException();
    }
    comments.delete(commentId);
  }

  private BoardCommentRepository.Row find(long commentId) {
    return comments.find(commentId).orElseThrow(BoardCommentNotFoundException::new);
  }

  /** 읽을 수 있는 글이어야 한다(404/403). 댓글 사용 여부·관리 권한을 보려고 게시판 행을 돌려준다. */
  private BoardRow readableBoard(long postId, long userId) {
    return permissions.requireReadablePost(postId, userId).board();
  }

  private static void requireEnabled(BoardRow board) {
    if (!board.commentsEnabled()) {
      throw new BoardCommentsDisabledException();
    }
  }

  private static boolean isAuthor(BoardCommentRepository.Row row, long userId) {
    return Objects.equals(row.authorId(), userId);
  }

  private static boolean canDelete(BoardCommentRepository.Row row, BoardRow board, long userId) {
    return board.canManage() || isAuthor(row, userId);
  }

  /** 쓰기·고치기 응답 한 건. */
  private CommentResponse single(BoardCommentRepository.Row row, BoardRow board, long userId) {
    return response(row, people.byIds(Collections.singletonList(row.authorId())), board, userId);
  }

  private static CommentResponse response(
      BoardCommentRepository.Row row, Map<Long, PersonRef> authors, BoardRow board, long userId) {
    return new CommentResponse(
        row.id(),
        PersonRefs.of(authors, row.authorId()),
        row.body(),
        row.createdAt(),
        row.updatedAt(),
        row.edited(),
        board.commentsEnabled() && isAuthor(row, userId),
        canDelete(row, board, userId));
  }
}
