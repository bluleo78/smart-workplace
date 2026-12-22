package com.workplace.board.exception;

/** 게시판이 없을 때(404). 다른 워크스페이스의 게시판도 RLS 로 보이지 않아 여기에 든다. */
public class BoardNotFoundException extends RuntimeException {
  public BoardNotFoundException() {
    // 문구는 화면 토스트에 그대로 뜨므로 id 를 싣지 않는다
    super("게시판을 찾을 수 없습니다");
  }
}
