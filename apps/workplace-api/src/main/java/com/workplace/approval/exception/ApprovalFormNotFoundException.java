package com.workplace.approval.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 찾는 결재 양식이 없음(다른 워크스페이스의 양식·사용 안 함 양식의 구성원 조회 포함, WP-3189) — 404. */
@ResponseStatus(HttpStatus.NOT_FOUND)
public class ApprovalFormNotFoundException extends RuntimeException {
  public ApprovalFormNotFoundException() {
    super("양식을 찾을 수 없습니다");
  }
}
