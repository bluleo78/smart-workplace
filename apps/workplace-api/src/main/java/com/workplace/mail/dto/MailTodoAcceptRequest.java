package com.workplace.mail.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;

/**
 * 제안을 이슈로 담는 요청(WP-2391).
 *
 * @param projectKey 이슈를 만들 프로젝트 키
 * @param title 고친 제목(비우면 제안 제목)
 * @param dueDate 고친 마감일(없으면 제안 마감일)
 * @param clearDueDate true 면 마감 없이 담는다(dueDate 무시)
 */
public record MailTodoAcceptRequest(
    @NotBlank String projectKey,
    @Size(max = 200) String title,
    LocalDate dueDate,
    Boolean clearDueDate) {}
