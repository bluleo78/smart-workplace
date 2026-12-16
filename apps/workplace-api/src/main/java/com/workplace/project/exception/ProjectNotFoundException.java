package com.workplace.project.exception;

/** 프로젝트(또는 프로젝트 내 리소스)를 찾을 수 없을 때 발생. 404 매핑. */
public class ProjectNotFoundException extends RuntimeException {
  /**
   * 없는 프로젝트와 볼 수 없는 프로젝트에 같이 쓰는 문구(WP-588) — 둘의 응답이 다르면 비공개 TEAM·PERSONAL 프로젝트 키가 있는지 알 수 있다. 사용자가
   * 넣은 키도 되돌려 싣지 않는다.
   */
  public static final String HIDDEN_MESSAGE = "프로젝트를 찾을 수 없거나 볼 수 없습니다";

  /**
   * 없는 프로젝트 멤버(이미 제거됐거나 직접 멤버가 아님)의 404 문구. 웹이 4xx message 를 토스트로 그대로 띄우므로 내부 문구 대신 안내를 싣는다. OWNER
   * 확인을 거친 뒤라 멤버 유무를 알려도 비공개 프로젝트 존재를 숨기는 WP-588 원칙과 무관하다.
   */
  public static final String MEMBER_NOT_FOUND_MESSAGE = "프로젝트 멤버를 찾을 수 없습니다";

  /** 없는 프로젝트 멤버 부서 행(두 번 누르기·동시 제거)의 404 문구 — 사유는 {@link #MEMBER_NOT_FOUND_MESSAGE} 와 같다. */
  public static final String MEMBER_GROUP_NOT_FOUND_MESSAGE = "프로젝트 멤버 부서를 찾을 수 없습니다";

  public ProjectNotFoundException(String message) {
    super(message);
  }

  /** 없는 프로젝트 멤버 — 사용자용 안내 문구를 싣는 404. */
  public static ProjectNotFoundException memberNotFound() {
    return new ProjectNotFoundException(MEMBER_NOT_FOUND_MESSAGE);
  }

  /** 없는 프로젝트 멤버 부서 — 사용자용 안내 문구를 싣는 404. */
  public static ProjectNotFoundException memberGroupNotFound() {
    return new ProjectNotFoundException(MEMBER_GROUP_NOT_FOUND_MESSAGE);
  }

  /** 없거나 볼 수 없는 프로젝트 — 둘을 구별하지 않는 404. */
  public static ProjectNotFoundException hidden() {
    return new ProjectNotFoundException(HIDDEN_MESSAGE);
  }
}
