package com.workplace.mail.exception;

/** 자동 완료를 되돌리려 했으나 이미 상태가 바뀌어 되돌릴 수 없음(WP-2394) → 409 + errors.code=TODO_UNDO_NOT_ALLOWED. */
public class MailTodoUndoNotAllowedException extends RuntimeException {

  public static final String CODE = "TODO_UNDO_NOT_ALLOWED";

  public MailTodoUndoNotAllowedException(long id) {
    super("이미 상태가 바뀌어 되돌릴 수 없습니다");
  }
}
