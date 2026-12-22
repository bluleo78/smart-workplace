package com.workplace.board.exception;

/** 첨부·본문 그림이 없거나 그 글·게시판의 것이 아닐 때(404). */
public class BoardFileNotFoundException extends RuntimeException {
  public BoardFileNotFoundException() {
    // 문구는 화면 토스트에 그대로 뜨므로 id 를 싣지 않는다
    super("파일을 찾을 수 없습니다");
  }
}
