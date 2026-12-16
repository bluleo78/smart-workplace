package com.workplace.user.dto;

/** 에이전트 소속 그룹 변경 요청(WP-2916) — groupId 가 null 이면 「그룹 없음」 으로 옮긴다. */
public record SetAgentGroupRequest(Long groupId) {}
