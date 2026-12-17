package com.workplace.project.exception;

import org.springframework.http.HttpStatus;

/**
 * 설정을 가져올 원본 프로젝트를 쓸 수 없을 때(WP-2975). 원본이 없거나 삭제됐으면 404, 개인 프로젝트이거나 호출자가 원본 멤버도 관리자도 아니면 403 이다.
 * 메시지는 두 경우 모두 같게 고정해 화면이 한 가지 문구를 {@code errors={"sourceKey": 메시지}} 로 받아 키 칸의 409 와 갈라 「설정 가져오기」 칸
 * 아래에 보이게 한다. 응답 상태는 404 와 403 으로 여전히 다르므로 이 문구가 원본의 존재 여부를 숨기는 것은 아니다(비멤버 TEAM 원본은 403 — AC9).
 */
public class ProjectCopySourceException extends RuntimeException {

  /** 응답 메시지 — 404·403 공통. */
  public static final String MESSAGE = "원본 프로젝트를 찾을 수 없습니다";

  private final HttpStatus status;

  public ProjectCopySourceException(HttpStatus status) {
    super(MESSAGE);
    this.status = status;
  }

  /** 응답 상태(404 또는 403). */
  public HttpStatus status() {
    return status;
  }
}
