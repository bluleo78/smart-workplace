package com.workplace.mail.dto;

import java.time.LocalDate;
import java.time.OffsetDateTime;

/**
 * 메일 할 일 제안 한 건(WP-2391) — 목록 화면·MCP 가 쓴다.
 *
 * @param kind MY_TASK(내가 할 일) 또는 AWAITING_REPLY(답을 기다리는 일)
 * @param status SUGGESTED·ACCEPTED·DISMISSED
 * @param title 제안 제목
 * @param dueDate 마감일(없으면 null)
 * @param evidence 근거 인용(없으면 null)
 * @param subject 원본 메일 제목(없을 수 있다)
 * @param mailUrl 원본 메일을 여는 앱 내부 경로
 * @param issueKey 담은 이슈 키(담기 전이거나 이슈가 지워졌으면 null)
 */
public record MailTodoSuggestionResponse(
    long id,
    String kind,
    String status,
    String title,
    LocalDate dueDate,
    String evidence,
    long messageId,
    long accountId,
    String subject,
    String fromName,
    String fromAddress,
    OffsetDateTime receivedAt,
    String mailUrl,
    String issueKey,
    OffsetDateTime createdAt) {}
