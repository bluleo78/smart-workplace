package com.workplace.mail.dto;

/**
 * 내 메일 사용자 설정(WP-1744·WP-2981). 설정이 아직 없으면 {@link #defaults()}(우측 하단·메일 단위 목록).
 *
 * @param composeMode 새 작성을 열 곳
 * @param listView 메일 목록을 보는 방식(메일 단위·대화 단위)
 */
public record MailUserSettingResponse(MailComposePlacement composeMode, MailListView listView) {

  /** 한 번도 고르지 않은 사람의 기본값 — 지금까지처럼 우측 하단(DOCK)·메일마다 한 줄(MESSAGE). */
  public static MailUserSettingResponse defaults() {
    return new MailUserSettingResponse(MailComposePlacement.DOCK, MailListView.MESSAGE);
  }
}
