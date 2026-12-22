package com.workplace.approval.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 볼 수는 있지만 이 동작을 할 사람이 아님(기안자 아님·차례 아님)(WP-3190) — 403. */
@ResponseStatus(HttpStatus.FORBIDDEN)
public class ApprovalForbiddenException extends RuntimeException {
  public ApprovalForbiddenException() {
    super("이 문서에서 할 수 없는 동작입니다");
  }
}
