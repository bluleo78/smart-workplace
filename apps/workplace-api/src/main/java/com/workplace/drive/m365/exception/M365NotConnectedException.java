package com.workplace.drive.m365.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** 연결된 Microsoft 365 계정이 없음 — 409 와 사유 코드 M365_NOT_CONNECTED (WP-2991). 웹이 「계정 연결」 안내를 띄운다. */
public class M365NotConnectedException extends RuntimeException implements CodedException {

  /** 응답 errors.code. */
  public static final String CODE = "M365_NOT_CONNECTED";

  public M365NotConnectedException() {
    super("연결된 Microsoft 365 계정이 없습니다");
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
