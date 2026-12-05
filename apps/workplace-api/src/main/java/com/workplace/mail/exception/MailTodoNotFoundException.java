package com.workplace.mail.exception;

/** 없거나 남의 메일 할 일 제안(WP-2391) → 404 + errors.code=TODO_NOT_FOUND. */
public class MailTodoNotFoundException extends RuntimeException {

  public static final String CODE = "TODO_NOT_FOUND";

  public MailTodoNotFoundException(long id) {
    super("메일 할 일 제안을 찾을 수 없습니다: " + id);
  }
}
