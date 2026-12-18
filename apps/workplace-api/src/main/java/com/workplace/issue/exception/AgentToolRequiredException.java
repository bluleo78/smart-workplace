package com.workplace.issue.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/**
 * 보고 요청에 X-Agent-Tool 헤더(수행 도구)가 없다 → 400.
 *
 * <p>WP-2968: 거절 문구를 한국어로 바꾼다(상태 코드 400 은 그대로).
 */
@ResponseStatus(HttpStatus.BAD_REQUEST)
public class AgentToolRequiredException extends RuntimeException {
  public AgentToolRequiredException() {
    // 토큰 인증(PAT·AI 키)에서 수행 도구 헤더를 빠뜨렸음을 한국어로 알린다.
    super("X-Agent-Tool 헤더(수행 도구)가 필요합니다.");
  }
}
