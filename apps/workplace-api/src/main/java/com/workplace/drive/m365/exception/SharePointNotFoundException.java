package com.workplace.drive.m365.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** SharePoint 에 해당 항목이 없음 — 404 와 사유 코드 SHAREPOINT_NOT_FOUND (WP-2991). */
public class SharePointNotFoundException extends RuntimeException implements CodedException {

  /** 응답 errors.code. */
  public static final String CODE = "SHAREPOINT_NOT_FOUND";

  public SharePointNotFoundException() {
    super("SharePoint 항목을 찾을 수 없습니다");
  }

  /** 응답 상태 — 항상 404. */
  @Override
  public HttpStatus status() {
    return HttpStatus.NOT_FOUND;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
