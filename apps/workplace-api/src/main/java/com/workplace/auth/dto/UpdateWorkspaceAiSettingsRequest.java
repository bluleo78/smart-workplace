package com.workplace.auth.dto;

import jakarta.validation.constraints.NotNull;

/** 워크스페이스 AI 설정 저장(WP-3175) — 웹 검색 허용 여부. */
public record UpdateWorkspaceAiSettingsRequest(
    @NotNull(message = "웹 검색 허용 여부는 필수입니다") Boolean webSearchAllowed) {}
