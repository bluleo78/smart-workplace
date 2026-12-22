package com.workplace.board.dto;

import com.workplace.global.util.SingleLineTitles;
import jakarta.validation.constraints.NotNull;

/** 게시판 삭제 확인 — 사람이 입력한 게시판 이름. 저장된 이름과 같은 방식으로 다듬어(앞뒤 공백 허용) 비교한다. */
public record DeleteBoardRequest(@NotNull(message = "게시판 이름을 입력해 주세요") String confirmName) {
  public DeleteBoardRequest {
    confirmName = SingleLineTitles.normalize(confirmName);
  }
}
