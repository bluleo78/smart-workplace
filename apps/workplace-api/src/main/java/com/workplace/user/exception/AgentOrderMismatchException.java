package com.workplace.user.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 에이전트 순서 저장 요청이 지금 목록 전체와 맞지 않음(409, WP-2915) — 화면을 연 사이 다른 관리자가 에이전트를 만들거나 지웠거나 id 가 빠지거나 겹친 경우.
 * 일부만 저장하면 순서가 어긋나므로 거절하고, 웹이 목록을 다시 불러 새 순서로 다시 하게 한다.
 */
public class AgentOrderMismatchException extends RuntimeException implements CodedException {

  /** 응답 errors.code — 웹이 사유를 가르는 기준. */
  public static final String CODE = "AGENT_ORDER_MISMATCH";

  public AgentOrderMismatchException() {
    super("에이전트 목록이 바뀌었어요 — 새로고침한 뒤 다시 순서를 정해 주세요");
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
