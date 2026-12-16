package com.workplace.user.dto;

/** 에이전트 그룹 한 건(WP-2916) — 화면에 보일 순서대로 목록에 담긴다. */
public record AgentGroupResponse(long id, String name, long sortOrder) {}
