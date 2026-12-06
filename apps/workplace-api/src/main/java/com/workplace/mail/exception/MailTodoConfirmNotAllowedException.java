package com.workplace.mail.exception;

/**
 * 「완료된 듯」 확정(WP-2395)에서 열린 이슈를 닫지 못함 → 409 + errors.code=TODO_CONFIRM_NOT_ALLOWED. 그 사이 상태가 바뀐 경합과
 * 프로젝트에 닫을 범주 상태가 없는 설정 문제를 문구로 가른다. 표시는 그대로 두어 사람이 목록을 새로 받아 다시 판단하게 한다.
 */
public class MailTodoConfirmNotAllowedException extends RuntimeException {

  public static final String CODE = "TODO_CONFIRM_NOT_ALLOWED";

  private MailTodoConfirmNotAllowedException(String message) {
    super(message);
  }

  /** 그 사이 이슈 상태가 바뀌어 닫지 못함(완료·취소 어느 쪽이든 맞는 중립 문구). */
  public static MailTodoConfirmNotAllowedException changed() {
    return new MailTodoConfirmNotAllowedException("그 사이 이슈 상태가 바뀌어 확정하지 못했습니다");
  }

  /**
   * 프로젝트에 닫을 범주 상태가 없어 닫지 못함 — 원인에 맞게 설정 확인을 안내한다.
   *
   * @param categoryLabel 없는 범주의 이름(「완료」·「취소」)
   */
  public static MailTodoConfirmNotAllowedException noTargetStatus(String categoryLabel) {
    return new MailTodoConfirmNotAllowedException(
        "이 프로젝트에 " + categoryLabel + " 상태가 없어 닫지 못했습니다 — 프로젝트 상태 설정을 확인해 주세요");
  }
}
