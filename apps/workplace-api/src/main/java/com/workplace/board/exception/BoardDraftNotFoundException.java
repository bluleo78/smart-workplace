package com.workplace.board.exception;

/** 초안이 없거나 확인할 사람이 아닐 때(404, WP-3169) — 둘을 가리지 않아 제목이 새지 않는다. */
public class BoardDraftNotFoundException extends RuntimeException {
  public BoardDraftNotFoundException() {
    super("초안을 찾을 수 없습니다");
  }
}
