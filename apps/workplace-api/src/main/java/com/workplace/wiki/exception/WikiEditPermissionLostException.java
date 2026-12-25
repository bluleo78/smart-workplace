package com.workplace.wiki.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 동기화 서버가 저장을 확정할 때, 그 저장을 요청한 사용자가 더는 편집 권한이 없다(WP-3524) — 403. 응답
 * errors.code=EDIT_PERMISSION_LOST 로 동기화 서버가 내부 토큰 오류 같은 다른 403 과 가른다. 아무것도 저장하지 않는다.
 */
public class WikiEditPermissionLostException extends RuntimeException implements CodedException {
  /** 응답 errors.code 값(도메인 오류 코드). */
  public static final String CODE = "EDIT_PERMISSION_LOST";

  public WikiEditPermissionLostException() {
    super("이 노트를 편집할 권한이 없어 저장하지 않았습니다");
  }

  /** 응답 상태 — 항상 403. */
  @Override
  public HttpStatus status() {
    return HttpStatus.FORBIDDEN;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
