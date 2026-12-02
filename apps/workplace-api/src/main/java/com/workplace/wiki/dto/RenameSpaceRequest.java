package com.workplace.wiki.dto;

import com.workplace.global.util.SingleLineTitles;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 노트 팀 스페이스 이름 바꾸기 요청(WP-2271) — {@link CreateSpaceRequest} 와 같은 검증·정규화 규칙. */
public record RenameSpaceRequest(
    @NotBlank(message = "스페이스 이름을 입력해 주세요") @Size(max = 255) String name) {
  public RenameSpaceRequest {
    // 만들기와 같게 한 줄로 다듬는다 — 제로폭 문자만 있는 이름이 빈 이름처럼 저장되지 않게(WP-671). 다듬어 비면 위 검증이 거절한다
    name = SingleLineTitles.normalize(name);
  }
}
