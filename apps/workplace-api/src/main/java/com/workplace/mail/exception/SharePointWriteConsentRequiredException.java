package com.workplace.mail.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * SharePoint 쓰기 범위(Files.ReadWrite.All)에 대한 동의가 아직 없음 — 409 와 사유 코드
 * SHAREPOINT_WRITE_CONSENT_REQUIRED(WP-3310). 읽기 동의 없음({@link SharePointConsentRequiredException})과
 * 나눠, 웹이 탐색은 그대로 두고 쓰기 권한 안내만 띄우게 한다(업로드·정리 WP-3356 공용).
 */
public class SharePointWriteConsentRequiredException extends RuntimeException
    implements CodedException {

  /** 응답 errors.code — 웹이 쓰기 권한 안내를 띄우는 기준. */
  public static final String CODE = "SHAREPOINT_WRITE_CONSENT_REQUIRED";

  public SharePointWriteConsentRequiredException() {
    super("쓰기 권한이 아직 없습니다 — 관리자 동의 뒤 올리거나 정리할 수 있습니다");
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
