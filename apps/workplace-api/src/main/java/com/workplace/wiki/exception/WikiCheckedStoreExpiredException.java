package com.workplace.wiki.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 확인 저장이 동기화 서버가 기다리는 시간 안에 커밋하지 못한다(WP-3524) — 503. 동기화 서버는 이미 실패로 답했거나 곧 답하므로, 뒤늦게 커밋하지 않고 모두
 * 되돌린다.
 */
public class WikiCheckedStoreExpiredException extends RuntimeException implements CodedException {
  /** 응답 errors.code 값(도메인 오류 코드). */
  public static final String CODE = "CHECKED_STORE_EXPIRED";

  public WikiCheckedStoreExpiredException() {
    super("저장이 제때 끝나지 않아 반영하지 않았습니다. 잠시 뒤 다시 시도해 주세요");
  }

  /** 응답 상태 — 항상 503. */
  @Override
  public HttpStatus status() {
    return HttpStatus.SERVICE_UNAVAILABLE;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
