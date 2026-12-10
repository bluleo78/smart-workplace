package com.workplace.issue.exception;

/**
 * 개인 작업의 담당으로 개인 비서·공용 비서가 아닌 AI 를 새로 넣으려 함(WP-2639) — 400.
 *
 * <p>개인 작업은 주인 혼자 쓰는 비공개 작업이라, 담당 AI 는 주인을 대신해 일하는 비서(그 주인의 개인 비서, 공용 비서)만 둘 수 있다. 자기 권한으로 일하는 일반
 * AI 구성원(AI 팀장·AI 개발자 등)은 둘 수 없다. 담당 지정 거절은 프로젝트 멤버가 아닌 사람과 같은 400 매핑을 쓴다.
 */
public class PersonalAssigneeNotAssistantException extends InvalidAssigneeForProjectException {
  public PersonalAssigneeNotAssistantException() {
    super("개인 작업에는 개인 비서나 공용 비서만 담당으로 둘 수 있습니다");
  }
}
