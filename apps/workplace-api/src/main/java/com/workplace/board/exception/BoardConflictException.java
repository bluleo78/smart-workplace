package com.workplace.board.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 게시판 설정 수정 충돌(409) — 화면이 설정을 연 뒤 다른 관리자(또는 다른 탭)가 먼저 저장해 요청의 version 이 지금 값과 다르다. 그대로 저장하면 앞사람이 좁힌
 * 범위가 조용히 되살아나므로 막는다. 웹은 {@code errors.code} 로 가린다.
 */
public class BoardConflictException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "BOARD_CONFLICT";

  public BoardConflictException() {
    super("다른 사람이 먼저 이 게시판 설정을 고쳤습니다. 최신 내용을 확인한 뒤 다시 저장해 주세요.");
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
