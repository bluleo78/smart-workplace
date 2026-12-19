package com.workplace.issue.exception;

/**
 * 보기 전용(VIEWER) 멤버를 새 담당자로 지정 시도 — 400(WP-3065). 멤버이긴 하지만 일을 맡을 수 없으므로 「프로젝트 멤버만…」 메시지는 원인과 달라 따로
 * 알린다. 상위 예외를 그대로 이어받아 기존 400 매핑·호출측 처리는 바뀌지 않는다.
 */
public class ViewerAssigneeException extends InvalidAssigneeForProjectException {
  public ViewerAssigneeException() {
    super("보기 전용 멤버는 담당자로 지정할 수 없습니다");
  }
}
