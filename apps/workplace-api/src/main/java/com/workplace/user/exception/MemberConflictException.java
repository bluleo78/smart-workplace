package com.workplace.user.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 구성원 역할·활성 변경 충돌(WP-2919, 409) — 화면이 구성원을 연 뒤 다른 관리자가 먼저 역할이나 활성 상태를 바꿔, 요청이 실어 보낸
 * 기대값(expectedRoleIds · expectedActive)이 서버의 지금 값과 다르다. 그대로 저장하면 앞 관리자의 변경이 조용히 사라지므로 막는다. 웹은
 * {@code errors.code} 로 가려 최신 구성원 정보를 다시 불러온다.
 */
public class MemberConflictException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "MEMBER_CONFLICT";

  private MemberConflictException(String message) {
    super(message);
  }

  /** 역할 저장 충돌 — 화면이 본 역할 집합이 서버의 지금 역할과 다르다. */
  public static MemberConflictException roles() {
    return new MemberConflictException("다른 관리자가 먼저 이 구성원의 역할을 바꿨습니다. 최신 상태를 확인한 뒤 다시 저장해 주세요.");
  }

  /** 활성 상태 변경 충돌 — 화면이 본 활성 여부가 서버의 지금 멤버십 상태와 다르다. */
  public static MemberConflictException active() {
    return new MemberConflictException("다른 관리자가 먼저 이 구성원의 활성 상태를 바꿨습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.");
  }

  @Override
  public HttpStatus status() {
    return HttpStatus.CONFLICT;
  }

  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
