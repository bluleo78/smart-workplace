package com.workplace.issue.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 정리하려는 AI 작업 기록이 진행 중이 아니다(이미 끝났거나 없다) → 404. */
@ResponseStatus(HttpStatus.NOT_FOUND)
public class AgentWorkNotActiveException extends RuntimeException {
  public AgentWorkNotActiveException() {
    super("진행 중인 AI 작업 기록이 없습니다");
  }
}
