package com.workplace.agentaccount.dto;

import jakarta.validation.constraints.NotBlank;

/**
 * AI 계정 그룹 만들기 요청(WP-2905). name 은 1~40자(앞뒤 공백을 다듬은 뒤 길이는 서비스가 검사한다). accountId 는 새 그룹에 바로 넣을
 * 계정(선택) — 있으면 그 계정을 새 그룹의 맨 끝으로 같은 트랜잭션에서 옮긴다. 없는 계정은 404.
 */
public record CreateAgentAccountGroupRequest(@NotBlank String name, Long accountId) {}
