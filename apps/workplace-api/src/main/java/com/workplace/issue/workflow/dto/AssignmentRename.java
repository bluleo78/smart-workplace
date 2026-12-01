package com.workplace.issue.workflow.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;

/**
 * 초안 저장 때 함께 보내는 키 옮기기(WP-2230) — YAML 에서 역할·노드 키 이름을 바꿀 때 옛 키의 지정을 새 키로 넘긴다.
 *
 * @param kind ROLE | NODE
 * @param from 옛 키
 * @param to 새 키(이미 지정이 있으면 거절)
 */
public record AssignmentRename(
    @NotNull(message = "kind 를 보내 주세요")
        @Pattern(regexp = "ROLE|NODE", message = "kind 는 ROLE 또는 NODE 입니다")
        String kind,
    @NotBlank(message = "from 을 보내 주세요") String from,
    @NotBlank(message = "to 를 보내 주세요") String to) {}
