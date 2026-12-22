package com.workplace.user.dto;

/**
 * 사용자 AI 사용 설정(WP-139·WP-55·WP-3175). suggestionsEnabled — 빈 대화 추천·답 뒤 후속 질문. memoryEnabled — 메모리
 * 저장·대화 반영. webSearchEnabled — 본인이 켜 둔 웹 검색 스위치(관리자가 막아도 저장값 그대로). webSearchAllowed — 관리자 허용(둘 다
 * true 여야 AI 가 웹을 검색한다).
 */
public record AiPreferencesResponse(
    boolean suggestionsEnabled,
    boolean memoryEnabled,
    boolean webSearchEnabled,
    boolean webSearchAllowed) {}
