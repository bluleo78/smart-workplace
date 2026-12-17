package com.workplace.mail.dto;

/**
 * 메일 목록을 보는 방식(WP-2981). DB {@code mail_user_setting.list_view} 의 CHECK 값과 같은 이름이다. 모르는 값은 요청 본문을
 * 읽는 단계에서 400 이 된다.
 */
public enum MailListView {
  /** 메일마다 한 줄 — 설정이 없을 때의 기본값(지금까지의 목록). */
  MESSAGE,
  /** 같은 대화(thread)의 메일을 한 줄로 묶어 보여 준다. */
  CONVERSATION
}
