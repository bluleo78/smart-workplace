package com.workplace.board.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 게시하려는 초안이 없음(409, WP-3169) — 이미 게시했거나 버렸거나, 내 것이 아니거나 다른 게시판의 초안이다. 두 탭에서 같은 초안이 두 번 게시되지 않게 막는다.
 * 웹은 {@code errors.code} 로 가린다.
 */
public class BoardDraftGoneException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "BOARD_DRAFT_GONE";

  public BoardDraftGoneException() {
    super("이미 게시했거나 버린 초안입니다");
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
