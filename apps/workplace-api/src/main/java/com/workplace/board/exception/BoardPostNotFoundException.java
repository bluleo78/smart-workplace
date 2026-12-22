package com.workplace.board.exception;

/** 글이 없을 때(404). 다른 워크스페이스의 글도 RLS 로 보이지 않아 여기에 든다. */
public class BoardPostNotFoundException extends RuntimeException {
  public BoardPostNotFoundException() {
    // 문구는 화면 토스트에 그대로 뜨므로 id 를 싣지 않는다
    super("글을 찾을 수 없습니다");
  }
}
