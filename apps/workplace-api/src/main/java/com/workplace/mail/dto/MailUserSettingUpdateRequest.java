package com.workplace.mail.dto;

import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.validation.constraints.AssertTrue;

/**
 * 메일 사용자 설정 저장 요청(WP-1744·WP-2981). 부분 갱신이다 — 두 값 모두 선택이고, null(보내지 않음)은 「그대로 둔다」. 옛 웹은 {@code
 * composeMode} 만, 새 웹은 {@code listView} 만 보내므로 서로의 값을 덮어쓰지 않아야 한다. 둘 다 없으면 400, 각 enum 에 없는 값도 400.
 *
 * @param composeMode 새 작성을 열 곳(null 이면 그대로)
 * @param listView 메일 목록을 보는 방식(null 이면 그대로)
 */
public record MailUserSettingUpdateRequest(
    MailComposePlacement composeMode, MailListView listView) {

  /** 바꿀 값이 하나는 있어야 한다 — 빈 요청은 아무것도 저장하지 않으므로 400. */
  @JsonIgnore
  @AssertTrue(message = "composeMode 또는 listView 중 하나는 필요합니다")
  public boolean isAnyPresent() {
    return composeMode != null || listView != null;
  }
}
