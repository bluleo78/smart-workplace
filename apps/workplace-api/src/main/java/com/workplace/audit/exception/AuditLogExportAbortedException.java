package com.workplace.audit.exception;

import java.io.IOException;

/**
 * 감사 로그 CSV 스트림을 쓰던 중 서버 쪽 오류로 중단됐음을 알리는 예외(WP-2666 리뷰 후속).
 *
 * <p>응답이 이미 200(text/csv)으로 시작돼 상태를 바꿀 수 없다. 이 예외는 {@code GlobalExceptionHandler} 가 JSON 오류 본문을 쓰지
 * 않고 다시 던지게 하는 표지다 — 연결이 끊겨 받는 쪽이 잘린 파일을 정상 완료로 오해하지 않는다.
 */
public class AuditLogExportAbortedException extends IOException {

  public AuditLogExportAbortedException(Throwable cause) {
    super("감사 로그 CSV 내보내기가 중간에 실패해 중단됐습니다", cause);
  }
}
