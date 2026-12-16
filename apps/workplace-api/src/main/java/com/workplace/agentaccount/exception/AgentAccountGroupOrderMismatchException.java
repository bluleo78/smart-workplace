package com.workplace.agentaccount.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 계정 그룹 순서 저장 요청이 지금 그룹 전체와 맞지 않음(409, WP-2905) — 화면을 연 사이 다른 관리자가 그룹을 만들거나 지웠거나 id 가 빠지거나 겹친 경우.
 */
public class AgentAccountGroupOrderMismatchException extends RuntimeException
    implements CodedException {

  /** 응답 errors.code — 웹이 사유를 가르는 기준. */
  public static final String CODE = "AGENT_ACCOUNT_GROUP_ORDER_MISMATCH";

  public AgentAccountGroupOrderMismatchException() {
    super("그룹 목록이 바뀌었어요 — 새로고침한 뒤 다시 순서를 정해 주세요");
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
