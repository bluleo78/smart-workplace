package com.workplace.approval.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 다른 관리자가 먼저 양식을 고쳐 version 이 낡음(WP-3189) — 409. 화면은 양식을 다시 불러온다. */
@ResponseStatus(HttpStatus.CONFLICT)
public class ApprovalFormConflictException extends RuntimeException {
  public ApprovalFormConflictException() {
    super("양식이 방금 바뀌었습니다 — 새로 불러옵니다");
  }
}
