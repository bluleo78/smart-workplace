package com.workplace.agentaccount.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** AI 계정 그룹을 찾을 수 없음(404, WP-2905) — 없거나 다른 워크스페이스의 그룹(RLS 로 보이지 않음). */
public class AgentAccountGroupNotFoundException extends RuntimeException implements CodedException {

  /** 응답 errors.code — 웹이 사유를 가르는 기준. */
  public static final String CODE = "AGENT_ACCOUNT_GROUP_NOT_FOUND";

  public AgentAccountGroupNotFoundException() {
    super("그룹을 찾을 수 없어요");
  }

  /** 응답 상태 — 항상 404. */
  @Override
  public HttpStatus status() {
    return HttpStatus.NOT_FOUND;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
