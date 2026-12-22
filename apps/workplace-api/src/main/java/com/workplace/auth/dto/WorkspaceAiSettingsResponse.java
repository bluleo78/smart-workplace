package com.workplace.auth.dto;

/** 워크스페이스 AI 설정(WP-3175) — webSearchAllowed: 구성원이 AI 비서 웹 검색을 켤 수 있는지(관리자가 정함, 기본 허용). */
public record WorkspaceAiSettingsResponse(boolean webSearchAllowed) {}
