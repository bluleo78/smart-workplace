package com.workplace.mail.exception;

/** 이미 담았거나 버린 메일 할 일 제안을 다시 결정하려 함(WP-2391) → 409 + errors.code=TODO_ALREADY_DECIDED. */
public class MailTodoAlreadyDecidedException extends RuntimeException {

  public static final String CODE = "TODO_ALREADY_DECIDED";

  public MailTodoAlreadyDecidedException(long id, String status) {
    super("이미 처리한 제안입니다(" + status + "): " + id);
  }
}
