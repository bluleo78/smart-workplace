package com.workplace.user.dto;

import jakarta.validation.constraints.NotBlank;

/** 에이전트 그룹 이름 바꾸기 요청(WP-2916) — 1~40자(다듬은 뒤 길이는 서비스가 검사한다). */
public record RenameAgentGroupRequest(@NotBlank String name) {}
