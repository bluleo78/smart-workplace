package com.workplace.mail.exception;

/**
 * 「완료된 듯」 확정(WP-2395)에서 열린 이슈를 닫지 못함(그 사이 상태가 바뀜·완료 상태 없음) → 409 +
 * errors.code=TODO_CONFIRM_NOT_ALLOWED. 표시는 그대로 두어 사람이 목록을 새로 받아 다시 판단하게 한다.
 */
public class MailTodoConfirmNotAllowedException extends RuntimeException {

  public static final String CODE = "TODO_CONFIRM_NOT_ALLOWED";

  public MailTodoConfirmNotAllowedException() {
    super("이미 이슈 상태가 바뀌어 완료로 확정하지 못했습니다");
  }
}
