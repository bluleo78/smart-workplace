package com.workplace.approval.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 그 결재 문서에 붙은 첨부가 아님(WP-3193) — 404. */
@ResponseStatus(HttpStatus.NOT_FOUND)
public class ApprovalAttachmentNotFoundException extends RuntimeException {
  public ApprovalAttachmentNotFoundException() {
    super("첨부 파일을 찾을 수 없습니다");
  }
}
