package com.workplace.mail.dto;

import java.time.LocalDate;

/**
 * 메일 개인 분석(④)이 한 메일에서 뽑은 할 일 제안 한 건(WP-2391) — 저장 전 값.
 *
 * @param kind MY_TASK(내가 할 일) 또는 AWAITING_REPLY(답을 기다리는 일)
 * @param title 제목(저장소가 쓰기 전에 호출자가 120자로 자른다)
 * @param dueDate 마감일(없으면 null)
 * @param evidence 근거 인용(없으면 null)
 */
public record MailTodoExtracted(String kind, String title, LocalDate dueDate, String evidence) {}
