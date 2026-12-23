package com.workplace.board.service;

import static com.workplace.jooq.Tables.BOARD;

import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.exception.BoardNotFoundException;
import com.workplace.board.exception.BoardPostNotFoundException;
import com.workplace.board.repository.BoardPostRepository;
import com.workplace.board.repository.BoardRepository;
import com.workplace.board.repository.BoardRow;
import com.workplace.board.repository.PostRowRecord;
import com.workplace.global.security.PermissionChecker;
import com.workplace.global.share.BoardAccess;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * 게시판 권한 확인 — 없는 게시판은 404, 있는데 권한이 없으면 403(이 순서로 판정한다). 규칙 자체는 {@link BoardAccess} 에 있고, 여기서는
 * {@code board:manage} 를 구해 넘긴 뒤 예외로 옮긴다. 글·댓글 처리도 이 문을 거친다.
 */
@Component
@RequiredArgsConstructor
public class BoardPermissions {

  /** 게시판 만들기·관리 권한 코드(V418). */
  public static final String MANAGE_PERMISSION = BoardAccess.MANAGE_PERMISSION;

  private final BoardRepository boards;
  private final BoardPostRepository posts;
  private final PermissionChecker permissionChecker;

  /** 그 사람에게 {@code board:manage} 가 있는가. */
  public boolean hasManagePermission(long userId) {
    return permissionChecker.hasPermission(userId, MANAGE_PERMISSION);
  }

  /** 읽을 수 있어야 한다. */
  @Transactional(readOnly = true)
  public BoardRow requireRead(long boardId, long userId) {
    boolean hasManage = hasManagePermission(userId);
    return require(
        boardId, userId, hasManage, BoardAccess.canRead(BOARD.ID, DSL.val(userId), hasManage));
  }

  /** 읽을 수 있는 글과 그 게시판 — 게시판을 다시 읽지 않게 함께 돌려준다. */
  public record ReadablePost(PostRowRecord post, BoardRow board) {}

  /** 읽을 수 있는 글이어야 한다(글이 없으면 404, 게시판 권한이 없으면 403). */
  @Transactional(readOnly = true)
  public ReadablePost requireReadablePost(long postId, long userId) {
    PostRowRecord post = posts.findRow(postId).orElseThrow(BoardPostNotFoundException::new);
    return new ReadablePost(post, requireRead(post.boardId(), userId));
  }

  /** 글을 쓸 수 있어야 한다. */
  @Transactional(readOnly = true)
  public BoardRow requireWrite(long boardId, long userId) {
    boolean hasManage = hasManagePermission(userId);
    return require(
        boardId, userId, hasManage, BoardAccess.canWrite(BOARD.ID, DSL.val(userId), hasManage));
  }

  /**
   * 쓸 수 있는가(WP-3169) — 거절을 예외로 던지지 않는다. {@link #requireWrite} 의 예외를 잡아 쓰면 바깥 트랜잭션이 롤백 전용이 된다. 없는
   * 게시판은 거짓.
   */
  @Transactional(readOnly = true)
  public boolean canWrite(long boardId, long userId) {
    boolean hasManage = hasManagePermission(userId);
    return boards
        .findGuarded(
            boardId, userId, hasManage, BoardAccess.canWrite(BOARD.ID, DSL.val(userId), hasManage))
        .map(BoardRepository.Guarded::allowed)
        .orElse(false);
  }

  /** 관리할 수 있어야 한다. */
  @Transactional(readOnly = true)
  public BoardRow requireManage(long boardId, long userId) {
    boolean hasManage = hasManagePermission(userId);
    return require(
        boardId, userId, hasManage, BoardAccess.canManage(BOARD.ID, DSL.val(userId), hasManage));
  }

  private BoardRow require(long boardId, long userId, boolean hasManage, Condition allowed) {
    BoardRepository.Guarded found =
        boards
            .findGuarded(boardId, userId, hasManage, allowed)
            .orElseThrow(BoardNotFoundException::new);
    if (!found.allowed()) {
      throw new BoardForbiddenException();
    }
    return found.row();
  }
}
