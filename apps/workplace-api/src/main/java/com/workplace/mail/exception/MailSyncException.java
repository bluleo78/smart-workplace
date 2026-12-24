package com.workplace.mail.exception;

import java.io.IOException;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 메일 동기화 중 오류 — 502. 자격증명/네트워크/프로토콜 실패 및 미지원 공급자를 포괄한다. */
@ResponseStatus(HttpStatus.BAD_GATEWAY)
public class MailSyncException extends RuntimeException {
  public MailSyncException(String message) {
    super(message);
  }

  public MailSyncException(String message, Throwable cause) {
    super(message, cause);
  }

  /**
   * 다시 하면 풀릴 수 있는 실패인지(WP-3441) — 네트워크 오류(멈춤 포함)나 스레드 중단이면 true. 클라이언트는 이 둘을 원인이
   * IOException·InterruptedException 인 예외로 알린다(주소를 숨기려고 원인을 잇지 않는 SharePoint 항목·업로드 호출은 빼고 — 그쪽은
   * false 다). 이런 실패로 「없음」을 확정하거나 동기화 위치를 버리지 않게 호출부가 가린다.
   */
  public boolean isTransient() {
    return getCause() instanceof IOException || getCause() instanceof InterruptedException;
  }
}
