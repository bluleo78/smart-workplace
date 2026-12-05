package com.workplace.mail.dto;

/**
 * 「완료된 듯」 확정(confirm-done) 응답(WP-2395).
 *
 * @param closed 이번 확정으로 이슈를 닫았으면 true, 이미 닫혀 있어 표시만 지웠으면 false — 화면이 토스트를 가른다.
 */
public record MailTodoConfirmDoneResponse(boolean closed) {}
