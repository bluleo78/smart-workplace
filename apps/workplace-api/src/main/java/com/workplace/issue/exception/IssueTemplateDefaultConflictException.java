package com.workplace.issue.exception;

/** 같은 유형의 기본 템플릿을 동시에 바꿔 충돌한 경우 — 409(다시 시도하면 된다). */
public class IssueTemplateDefaultConflictException extends RuntimeException {
  public IssueTemplateDefaultConflictException() {
    super("다른 사용자가 같은 유형의 기본 템플릿을 동시에 바꿨습니다. 다시 시도해 주세요");
  }
}
