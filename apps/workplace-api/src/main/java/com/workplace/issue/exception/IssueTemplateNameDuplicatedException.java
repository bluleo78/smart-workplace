package com.workplace.issue.exception;

/** 같은 유형 안에 같은 이름의 템플릿이 이미 있는 경우 — 409. */
public class IssueTemplateNameDuplicatedException extends RuntimeException {
  public IssueTemplateNameDuplicatedException(String name) {
    super("이 유형에 이미 있는 템플릿 이름입니다: " + name);
  }
}
