package com.workplace.approval.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 찾는 결재 문서가 없거나 볼 수 없음(남의 임시 저장·다른 워크스페이스 문서 포함)(WP-3190) — 404. */
@ResponseStatus(HttpStatus.NOT_FOUND)
public class ApprovalDocumentNotFoundException extends RuntimeException {
  public ApprovalDocumentNotFoundException() {
    super("결재 문서를 찾을 수 없습니다");
  }
}
