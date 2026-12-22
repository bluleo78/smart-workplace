package com.workplace.board.exception;

/** 없는 댓글(404). */
public class BoardCommentNotFoundException extends RuntimeException {

  public BoardCommentNotFoundException() {
    super("댓글을 찾을 수 없습니다");
  }
}
