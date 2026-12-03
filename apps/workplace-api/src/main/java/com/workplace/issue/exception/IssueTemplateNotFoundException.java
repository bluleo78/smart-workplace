package com.workplace.issue.exception;

/** 이슈 템플릿을 찾을 수 없는 경우 — 404. */
public class IssueTemplateNotFoundException extends RuntimeException {
  public IssueTemplateNotFoundException() {
    super("템플릿을 찾을 수 없습니다");
  }
}
