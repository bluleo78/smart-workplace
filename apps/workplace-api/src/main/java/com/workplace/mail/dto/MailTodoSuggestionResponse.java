package com.workplace.mail.dto;

import java.time.LocalDate;
import java.time.OffsetDateTime;

/**
 * 메일 할 일 제안 한 건(WP-2391) — 목록 화면·MCP 가 쓴다.
 *
 * @param kind MY_TASK(내가 할 일) 또는 AWAITING_REPLY(답을 기다리는 일)
 * @param status SUGGESTED·ACCEPTED·DISMISSED·COMPLETED(이미 완료·완료로 담기, WP-2973)
 * @param title 제안 제목
 * @param dueDate 마감일(없으면 null)
 * @param evidence 근거 인용(없으면 null)
 * @param subject 원본 메일 제목(없을 수 있다)
 * @param mailUrl 원본 메일을 여는 앱 내부 경로
 * @param issueKey 담은 이슈 키(담기 전이거나 이슈가 지워졌으면 null)
 * @param delayed 답장 기다리는 일이 기한을 넘겨 지연으로 표시됐는가(WP-2394)
 * @param autoCompletedAt 답장으로 자동 완료된 시각(아니면 null)
 * @param replyExcerpt 자동 완료 근거 답장 인용(없으면 null)
 * @param replyMailUrl 근거 답장을 여는 앱 내부 경로(없으면 null)
 * @param undoable 자동 완료를 되돌릴 수 있는가
 * @param likelyDoneKind 「완료된 듯」 종류 DONE·CANCELED·DONE_BY_OTHER(표시 없거나 이슈가 닫혔으면 null, WP-2395)
 * @param likelyDoneAt 「완료된 듯」 표시 시각(없으면 null)
 * @param likelyDoneExcerpt 「완료된 듯」 근거 인용(없으면 null)
 * @param likelyDoneMailUrl 근거 메일을 여는 앱 내부 경로(없으면 null)
 * @param decidedAt 담기·할 일 아님·완료 처리 시각(처리 전이면 null) — 직접 완료 카드의 「처리 시각」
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
    OffsetDateTime createdAt,
    boolean delayed,
    OffsetDateTime autoCompletedAt,
    String replyExcerpt,
    String replyMailUrl,
    boolean undoable,
    String likelyDoneKind,
    OffsetDateTime likelyDoneAt,
    String likelyDoneExcerpt,
    String likelyDoneMailUrl,
    OffsetDateTime decidedAt) {}
