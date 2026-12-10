package com.workplace.issue.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 필드 정의를 낡은 기준(version)으로 저장하려 함 — 409 FIELD_DEF_VERSION_CONFLICT (WP-2645). 편집기를 연 뒤 다른 곳에서 같은 필드가
 * 먼저 고쳐졌는데 그대로 저장하면 그 변경을 경고 없이 덮어쓰므로 막고, 다시 열어 최신 내용을 보게 한다.
 */
public class FieldDefConflictException extends RuntimeException implements CodedException {

  /** 응답 errors.code — 웹이 충돌 안내로 가르는 기준. */
  public static final String CODE = "FIELD_DEF_VERSION_CONFLICT";

  public FieldDefConflictException() {
    super("다른 곳에서 이 필드를 먼저 고쳤습니다. 다이얼로그를 닫고 다시 열어 최신 내용을 확인한 뒤 고쳐 주세요");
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
