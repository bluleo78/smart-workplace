package com.workplace.drive.m365.exception;

import java.io.IOException;

/**
 * SharePoint 내용 중계가 응답을 보내기 시작한 뒤 원본 읽기가 실패해 중단됐음을 알리는 예외(WP-2991 리뷰 후속).
 *
 * <p>응답이 이미 200 으로 커밋돼 상태를 바꿀 수 없다. 이 예외는 {@code GlobalExceptionHandler} 가 JSON 오류 본문을 쓰지 않고 다시 던지게
 * 하는 표지다 — 연결이 끊겨, 길이를 싣지 않는 PDF 변환을 받는 쪽도 잘린 파일을 다 받은 것으로 오해하지 않는다.
 */
public class SharePointContentAbortedException extends IOException {

  public SharePointContentAbortedException(Throwable cause) {
    super("SharePoint 내용 중계가 전송 중에 실패해 중단됐습니다", cause);
  }
}
