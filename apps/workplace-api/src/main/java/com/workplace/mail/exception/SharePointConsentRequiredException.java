package com.workplace.mail.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * SharePoint 범위(Sites.Read.All 등)에 대한 사용자 동의가 아직 없음 — 409 와 사유 코드 SHAREPOINT_CONSENT_REQUIRED
 * (WP-2991). 웹은 이 코드로 「SharePoint 접근 동의」 안내를 띄운다.
 */
public class SharePointConsentRequiredException extends RuntimeException implements CodedException {

  /** 응답 errors.code — 웹이 동의 안내를 띄우는 기준. */
  public static final String CODE = "SHAREPOINT_CONSENT_REQUIRED";

  public SharePointConsentRequiredException() {
    super("SharePoint 접근 동의가 필요합니다");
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
