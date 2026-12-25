package com.workplace.board.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** 작성자·작성일을 정할 수 없는 사람의 요청(403) — 게시판 권한 거절과 가를 수 있게 응답에 코드를 싣는다(WP-3447). */
public class BoardAuthorshipForbiddenException extends BoardForbiddenException
    implements CodedException {

  /** 응답 errors.code 값 — MCP 도구가 문구가 아니라 이 값으로 판정한다. */
  public static final String CODE = "BOARD_AUTHORSHIP_ADMIN_ONLY";

  public BoardAuthorshipForbiddenException() {
    super("작성자와 작성일은 관리자만 바꿀 수 있습니다");
  }

  @Override
  public HttpStatus status() {
    return HttpStatus.FORBIDDEN;
  }

  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
