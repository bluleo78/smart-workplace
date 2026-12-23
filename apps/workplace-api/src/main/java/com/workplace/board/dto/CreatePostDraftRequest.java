package com.workplace.board.dto;

import com.workplace.global.util.SingleLineTitles;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * 글 초안 만들기 요청(WP-3169). 제목·본문 검증은 {@link SavePostRequest} 와 같다. reviewer 는 확인할 사람의 username — AI
 * 계정이 만들 때는 꼭 있어야 하고, 사람은 비우거나 자기 자신만 적을 수 있다.
 */
public record CreatePostDraftRequest(
    @NotBlank(message = "제목을 입력해 주세요") @Size(max = 200, message = "제목은 200자까지 입력할 수 있습니다")
        String title,
    @NotNull(message = "본문을 입력해 주세요")
        @Size(max = SavePostRequest.BODY_MAX, message = "글 본문은 1,000,000자까지 입력할 수 있습니다")
        String body,
    String reviewer) {

  public CreatePostDraftRequest {
    // 글과 같은 규칙으로 제목을 한 줄로 다듬는다 — 게시할 때 제목이 달라지지 않게.
    title = SingleLineTitles.normalize(title);
  }
}
