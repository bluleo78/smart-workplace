package com.workplace.board.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 글 수정 충돌(409) — 화면이 글을 연 뒤 다른 사람(또는 다른 탭)이 먼저 고쳐 요청의 version 이 지금 값과 다르다. 그대로 저장하면 앞사람의 수정이 조용히
 * 사라지므로 막는다. 웹은 {@code errors.code} 로 가린다.
 */
public class BoardPostConflictException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "BOARD_POST_CONFLICT";

  public BoardPostConflictException() {
    super("다른 사람이 먼저 이 글을 고쳤습니다. 최신 내용을 확인한 뒤 다시 저장해 주세요.");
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
