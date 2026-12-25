package com.workplace.wiki.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 노트가 옮겨 간 스페이스의 권한이 마침 바뀌는 중이라 편집 권한을 판정하지 못했다(WP-3498) — 409. 아무도 먼저 저장하지 않았으므로 판 충돌 문구를 쓰지 않고,
 * 응답 errors.code=PAGE_ACCESS_CHANGING 으로 화면이 판 충돌(코드 없는 409)과 가른다. 잠시 뒤 그대로 다시 보내면 된다.
 */
public class WikiAccessChangingException extends WikiConflictException implements CodedException {
  /** 응답 errors.code 값(도메인 오류 코드). */
  public static final String CODE = "PAGE_ACCESS_CHANGING";

  public WikiAccessChangingException() {
    super("노트 권한이 바뀌는 중입니다. 잠시 뒤 다시 시도해 주세요");
  }

  /** 응답 상태 — 항상 409. */
  @Override
  public HttpStatus status() {
    return HttpStatus.CONFLICT;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
