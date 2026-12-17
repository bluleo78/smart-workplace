package com.workplace.issue.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/**
 * 브라우저 세션(JWT)·Internal 요청이 AI 작업 보고를 불렀다 → 403 (WP-2454).
 *
 * <p>수행 도구(X-Agent-Tool)는 PAT·AI 키 인증 필터만 읽는다. 이 인증 방식에서는 헤더를 보내도 무시되므로, 「헤더가 없다」는 400 대신 원인(인증
 * 방식)을 밝힌다.
 *
 * <p>WP-2968: 거절 문구를 한국어로 바꾼다(상태 코드 403 은 그대로).
 */
@ResponseStatus(HttpStatus.FORBIDDEN)
public class AgentWorkAuthMethodException extends RuntimeException {
  public AgentWorkAuthMethodException() {
    // 브라우저 세션(JWT)은 수행 도구 헤더를 읽지 않으므로, 보낼 수 있는 인증 방식과 그 이유를 한국어로 밝힌다.
    super("AI 작업 보고는 PAT(swp_) 또는 AI 키(ak_)로만 보낼 수 있습니다 — 브라우저 세션에서는 X-Agent-Tool 헤더를 읽지 않습니다.");
  }
}
