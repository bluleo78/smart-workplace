package com.workplace.wiki.exception;

/**
 * 수정 잠금이 켜진 노트 페이지를 고치려 했다(WP-3210) — 제목·본문·전체 폭·버전 복원·HTML 편집/원본 저장·AI 작성이 모두 이 예외로 거절된다. HTTP 409
 * — 응답 errors.code=PAGE_EDIT_LOCKED 로 화면이 버전 충돌 409 와 가른다. 잠금은 권한이 아니라 쓰기를 막는 표지다.
 */
public class WikiPageEditLockedException extends RuntimeException {
  /** 응답 errors.code 값(도메인 오류 코드). */
  public static final String CODE = "PAGE_EDIT_LOCKED";

  public WikiPageEditLockedException(long pageId) {
    super("잠긴 페이지 — 수정 잠금을 해제해야 고칠 수 있습니다(AI 는 사람에게 해제를 요청하세요)");
  }
}
