package com.workplace.user.exception;

/**
 * 비밀번호 변경의 현재 비밀번호 불일치(400). WP-626: 실패 감사 로그를 남긴 트랜잭션이 이 예외로 롤백되지 않게 따로 구분한다(changePassword 의
 * noRollbackFor) — 이 예외 전에 쓰는 것은 실패 횟수와 감사뿐이다. 확인한 뒤 다른 변경이 먼저 끝난 때(WP-3520)와, 현재 비밀번호 없이 보냈는데 이미
 * 정해져 있는 때(WP-3542)에도 던진다.
 */
public class CurrentPasswordMismatchException extends IllegalArgumentException {
  public CurrentPasswordMismatchException() {
    this("현재 비밀번호가 올바르지 않습니다");
  }

  private CurrentPasswordMismatchException(String message) {
    super(message);
  }

  /** 현재 비밀번호 없이 보냈는데 이미 정해져 있다(WP-3542) — 묻지 않은 현재 비밀번호가 틀렸다고 하지 않고 새로고침을 안내한다. */
  public static CurrentPasswordMismatchException alreadySet() {
    return new CurrentPasswordMismatchException("비밀번호가 이미 설정되어 있습니다. 새로고침한 뒤 현재 비밀번호로 변경해 주세요.");
  }
}
