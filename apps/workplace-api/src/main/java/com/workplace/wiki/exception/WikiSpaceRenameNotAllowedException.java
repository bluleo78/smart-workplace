package com.workplace.wiki.exception;

/**
 * 이름을 바꿀 수 없는 노트 스페이스(WP-2271) — 개인 스페이스와 프로젝트 노트 공간. 400 매핑. 멤버 편집 가드의 409 와 달리 요청 자체가 이 공간에 맞지 않는
 * 것이라 400 으로 답한다.
 */
public class WikiSpaceRenameNotAllowedException extends RuntimeException {
  private WikiSpaceRenameNotAllowedException(String message) {
    super(message);
  }

  /** 개인 스페이스 — 이름이 「내 노트」로 고정돼 있다. */
  public static WikiSpaceRenameNotAllowedException personal() {
    return new WikiSpaceRenameNotAllowedException("개인 스페이스는 이름을 바꿀 수 없습니다");
  }

  /** 프로젝트 노트 공간 — 이름은 프로젝트 이름을 따라가므로 프로젝트 설정에서 바꾼다(WP-1480). */
  public static WikiSpaceRenameNotAllowedException projectSpace() {
    return new WikiSpaceRenameNotAllowedException(
        "프로젝트 노트 공간의 이름은 프로젝트 이름을 따라갑니다 — 프로젝트 설정에서 바꾸세요");
  }
}
