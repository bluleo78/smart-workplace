package com.workplace.issue.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 정리하려는 AI 작업 기록이 무소식·지난 예정이 아니다(그새 새 보고가 왔다) → 409. */
@ResponseStatus(HttpStatus.CONFLICT)
public class AgentWorkNotUnresponsiveException extends RuntimeException {
  public AgentWorkNotUnresponsiveException() {
    super("방금 새 보고가 와서 정리하지 않았습니다");
  }
}
