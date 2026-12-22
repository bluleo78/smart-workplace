package com.workplace.board.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 댓글 쓰기·고치기 요청 — 일반 텍스트. 앞뒤 공백을 다듬은 뒤의 길이로 검증하고, 줄바꿈은 그대로 둔다. */
public record SaveCommentRequest(
    @NotBlank(message = "댓글을 입력해 주세요") @Size(max = 2000, message = "댓글은 2000자까지 입력할 수 있습니다")
        String body) {

  public SaveCommentRequest {
    body = body == null ? null : body.strip();
  }
}
