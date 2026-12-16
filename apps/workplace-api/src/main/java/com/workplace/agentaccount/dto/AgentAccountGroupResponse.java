package com.workplace.agentaccount.dto;

/** AI 계정 그룹 한 건(WP-2905) — 화면에 보일 순서대로 목록에 담긴다. */
public record AgentAccountGroupResponse(long id, String name, long sortOrder) {}
