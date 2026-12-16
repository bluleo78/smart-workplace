package com.workplace.agentaccount.dto;

/** AI 계정 소속 그룹 변경 요청(WP-2905) — groupId 가 null 이면 「그룹 없음」 으로 옮긴다. */
public record SetAgentAccountGroupRequest(Long groupId) {}
