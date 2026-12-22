package com.workplace.board.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** 다시 알림 하루 한 번(409, WP-3167) — 이 글은 오늘(KST) 이미 알렸다. 웹은 {@code errors.code} 로 가린다. */
public class BoardPostAlreadyRemindedException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "BOARD_POST_ALREADY_REMINDED";

  public BoardPostAlreadyRemindedException() {
    super("오늘 이미 알렸습니다");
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
