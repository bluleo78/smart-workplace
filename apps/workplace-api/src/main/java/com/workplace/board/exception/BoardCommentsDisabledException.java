package com.workplace.board.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** 댓글을 끈 게시판에 쓰거나 고치려 함(409). 웹은 {@code errors.code} 로 가린다 — 화면을 연 뒤 설정이 바뀐 경우다. */
public class BoardCommentsDisabledException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "BOARD_COMMENTS_DISABLED";

  public BoardCommentsDisabledException() {
    super("이 게시판은 댓글을 사용하지 않습니다.");
  }

  @Override
  public HttpStatus status() {
    return HttpStatus.CONFLICT;
  }

  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
