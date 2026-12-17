package com.workplace.mail.dto;

/**
 * 직접 완료 되돌리기 응답(WP-2973).
 *
 * @param status 되돌아간 상태 — 이슈 없는 「이미 완료」는 SUGGESTED, 이슈를 담은 「완료로 담기」는 ACCEPTED
 */
public record MailTodoReopenResponse(String status) {}
