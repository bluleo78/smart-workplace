package com.workplace.project.dto;

import jakarta.validation.constraints.NotBlank;

/**
 * 멤버 부서 행의 역할을 바꾼다(WP-3225).
 *
 * @param role 새 역할 — MEMBER 또는 VIEWER(보기 전용). 그 밖의 값(OWNER 포함)은 400
 */
public record UpdateMemberGroupRoleRequest(@NotBlank String role) {}
