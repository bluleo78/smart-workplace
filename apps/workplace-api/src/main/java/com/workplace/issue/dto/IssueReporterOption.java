package com.workplace.issue.dto;

/**
 * 보고자 필터 후보 한 명(WP-2493) — 프로젝트 이슈의 보고자(사람·AI). 프로젝트 멤버 여부와 무관하다(OPEN 프로젝트는 비멤버도 이슈를 올린다).
 *
 * @param kind HUMAN 또는 AGENT
 */
public record IssueReporterOption(Long userId, String username, String name, String kind) {}
