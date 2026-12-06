package com.workplace.issue.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/**
 * 브라우저 세션(JWT)·Internal 요청이 AI 작업 보고를 불렀다 → 403 (WP-2454).
 *
 * <p>수행 도구(X-Agent-Tool)는 PAT·AI 키 인증 필터만 읽는다. 이 인증 방식에서는 헤더를 보내도 무시되므로, 「헤더가 없다」는 400 대신 원인(인증
 * 방식)을 밝힌다.
 */
@ResponseStatus(HttpStatus.FORBIDDEN)
public class AgentWorkAuthMethodException extends RuntimeException {
  public AgentWorkAuthMethodException() {
    super(
        "AI work reports can only be sent with a PAT (swp_) or AI key (ak_); X-Agent-Tool is ignored for browser sessions");
  }
}
