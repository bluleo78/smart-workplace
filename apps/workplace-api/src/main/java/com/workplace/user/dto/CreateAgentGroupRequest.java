package com.workplace.user.dto;

import jakarta.validation.constraints.NotBlank;

/**
 * 에이전트 그룹 만들기 요청(WP-2916). name 은 1~40자(앞뒤 공백을 다듬은 뒤 길이는 서비스가 검사한다). agentId 는 새 그룹에 바로 넣을 에이전트(선택)
 * — 있으면 AgentGroupService.create 가 그룹을 만든 같은 트랜잭션에서 그 에이전트를 새 그룹의 맨 끝으로 옮긴다(목록 「+ 새 그룹…」).
 */
public record CreateAgentGroupRequest(@NotBlank String name, Long agentId) {}
