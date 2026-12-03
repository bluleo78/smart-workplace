package com.workplace.issue.exception;

/** 순서를 저장하는 사이 같은 유형의 템플릿 목록이 달라진 경우(다른 OWNER 가 추가) — 409, 새로고침 뒤 다시 시도하면 된다. */
public class IssueTemplateListChangedException extends RuntimeException {
  public IssueTemplateListChangedException() {
    super("템플릿 목록이 바뀌었습니다 — 새로고침 후 다시 시도해 주세요");
  }
}
