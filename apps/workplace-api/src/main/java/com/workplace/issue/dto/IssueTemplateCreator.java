package com.workplace.issue.dto;

/** 이슈 템플릿을 만든 사람 요약(WP-2355) — 화면에 이름을 보이려는 것이라 숫자 id 는 싣지 않는다. kind 는 HUMAN|AGENT. */
public record IssueTemplateCreator(String username, String name, String kind) {}
