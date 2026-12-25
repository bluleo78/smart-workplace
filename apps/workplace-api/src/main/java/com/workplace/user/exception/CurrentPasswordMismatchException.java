package com.workplace.user.exception;

/**
 * 비밀번호 변경의 현재 비밀번호 불일치(400). WP-626: 실패 감사 로그를 남긴 트랜잭션이 이 예외로 롤백되지 않게 따로 구분한다(changePassword 의
 * noRollbackFor) — 이 예외 전에 쓰는 것은 실패 횟수와 감사뿐이다. 확인한 뒤 다른 변경이 먼저 끝난 때(WP-3520)에도 던진다.
 */
public class CurrentPasswordMismatchException extends IllegalArgumentException {
  public CurrentPasswordMismatchException() {
    super("현재 비밀번호가 올바르지 않습니다");
  }
}
