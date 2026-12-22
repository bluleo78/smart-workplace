package com.workplace.approval.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 다른 요청이 먼저 문서를 바꿔 version 이 낡음(WP-3190) — 409. */
@ResponseStatus(HttpStatus.CONFLICT)
public class ApprovalDocumentConflictException extends RuntimeException {
  public ApprovalDocumentConflictException() {
    super("문서가 방금 바뀌었습니다 — 새로 불러옵니다");
  }
}
