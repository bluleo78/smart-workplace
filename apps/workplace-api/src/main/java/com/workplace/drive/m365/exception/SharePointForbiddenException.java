package com.workplace.drive.m365.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** SharePoint 가 접근을 거부함 — 403 과 사유 코드 SHAREPOINT_FORBIDDEN (WP-2991). 해당 사이트·라이브러리 권한이 없는 경우. */
public class SharePointForbiddenException extends RuntimeException implements CodedException {

  /** 응답 errors.code. */
  public static final String CODE = "SHAREPOINT_FORBIDDEN";

  public SharePointForbiddenException() {
    super("SharePoint 접근 권한이 없습니다");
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
