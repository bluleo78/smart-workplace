package com.workplace.agentaccount.dto;

import jakarta.validation.constraints.NotBlank;

/** AI 계정 그룹 이름 바꾸기 요청(WP-2905) — 1~40자(다듬은 뒤 길이는 서비스가 검사한다). */
public record RenameAgentAccountGroupRequest(@NotBlank String name) {}
