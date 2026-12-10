package com.workplace.audit.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 감사 로그 내보내기 상한 초과(WP-2656, 400) — 조건에 맞는 행이 상한을 넘어 한 파일로 만들 수 없다. 웹은 {@code errors.code} 로 가려 기간을
 * 좁히라는 안내를 보인다.
 */
public class AuditLogExportLimitException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "AUDIT_EXPORT_LIMIT_EXCEEDED";

  public AuditLogExportLimitException() {
    super("내보낼 감사 로그가 50,000건을 넘습니다 — 기간을 좁혀 주세요");
  }

  @Override
  public HttpStatus status() {
    return HttpStatus.BAD_REQUEST;
  }

  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
