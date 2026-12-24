package com.workplace.board.exception;

/** 게시판은 있지만 읽기·쓰기·관리 권한이 없을 때(403). */
public class BoardForbiddenException extends RuntimeException {
  public BoardForbiddenException() {
    super("이 게시판에서 이 작업을 할 권한이 없습니다");
  }

  /** 게시판 권한이 아닌 이유로 막을 때 — 상태·오류 코드는 같다. */
  public BoardForbiddenException(String message) {
    super(message);
  }
}
