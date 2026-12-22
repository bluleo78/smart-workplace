package com.workplace.board.exception;

/** 저장하지 않은 본문 그림이 상한에 닿았을 때(409). */
public class BoardImageLimitException extends RuntimeException {
  public BoardImageLimitException() {
    super("저장하지 않은 이미지가 너무 많습니다. 글을 저장한 뒤 다시 시도하세요.");
  }
}
