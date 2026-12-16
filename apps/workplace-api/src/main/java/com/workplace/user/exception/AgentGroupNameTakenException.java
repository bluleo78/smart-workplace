package com.workplace.user.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** 에이전트 그룹 이름이 이미 쓰이거나 예약어(409, WP-2916) — 대소문자를 가리지 않고 워크스페이스 안에서 유일해야 한다. */
public class AgentGroupNameTakenException extends RuntimeException implements CodedException {

  /** 응답 errors.code — 웹이 사유를 가르는 기준. */
  public static final String CODE = "AGENT_GROUP_NAME_TAKEN";

  public AgentGroupNameTakenException() {
    super("이미 있는 그룹 이름이에요");
  }

  /** 응답 상태 — 항상 409. */
  @Override
  public HttpStatus status() {
    return HttpStatus.CONFLICT;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
