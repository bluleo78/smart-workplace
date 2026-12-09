package com.workplace.contacts.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;

/** 즐겨찾기 추가/해제 요청. targetType=MEMBER(→user.id) | EXTERNAL(→contact_entry.id). */
public record FavoriteRequest(
    @NotNull @Pattern(regexp = "MEMBER|EXTERNAL") String targetType,
    @Positive long targetId,
    @Size(max = 100) String originId) {

  /** 내부 호출과 기존 클라이언트 호환을 위해 origin 없는 생성도 유지한다. */
  public FavoriteRequest(String targetType, long targetId) {
    this(targetType, targetId, null);
  }
}
