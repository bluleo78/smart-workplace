package com.workplace.project.dto;

/**
 * 프로젝트 멤버 역할 값(project_member.role) 상수(WP-3065 리뷰 후속) — 저장소·서비스가 같은 문자열을 쓰도록 한 곳에 둔다. 저장소가 역할 상수 하나
 * 때문에 service 의 가드를 import 하지 않게 dto 쪽에 둔다.
 */
public final class ProjectRoles {

  /** 보기 전용 멤버 — 프로젝트를 읽기만 하고 데이터를 바꾸지 못한다. */
  public static final String VIEWER = "VIEWER";

  private ProjectRoles() {}
}
