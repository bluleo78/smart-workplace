package com.workplace.approval.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 문서의 지금 상태에서는 할 수 없는 동작(WP-3190) — 409. */
@ResponseStatus(HttpStatus.CONFLICT)
public class ApprovalStateException extends RuntimeException {
  public ApprovalStateException() {
    super("지금 상태에서는 할 수 없습니다");
  }
}
