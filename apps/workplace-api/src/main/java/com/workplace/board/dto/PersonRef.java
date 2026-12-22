package com.workplace.board.dto;

/**
 * 게시판 응답의 사람 표시. department 는 직접 속한 조직도 부서 중 이름순 첫 번째(없으면 null), avatarUrl 은 기본 아바타면 null. 지워진 사용자는
 * {@link #unknown()}.
 */
public record PersonRef(
    Long userId, String name, String kind, String department, String avatarUrl) {

  /** 지워진 사용자 — userId 없이 「알 수 없음」. */
  public static PersonRef unknown() {
    return new PersonRef(null, "알 수 없음", null, null, null);
  }
}
