package com.workplace.mail.dto;

import java.util.List;

/**
 * 메일 할 일 제안 목록 응답(WP-2391).
 *
 * @param items 요청한 상태의 제안
 * @param suggestedCount 대기 중(SUGGESTED) 제안 총 건수 — 배지용(조회한 상태와 무관)
 * @param defaultProjectKey 마지막으로 담은 프로젝트 키(없거나 프로젝트가 지워졌으면 null)
 */
public record MailTodoListResponse(
    List<MailTodoSuggestionResponse> items, int suggestedCount, String defaultProjectKey) {}
