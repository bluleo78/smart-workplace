package com.workplace.approval.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/**
 * 결재 양식 만들기·고치기 요청(WP-3189). 세부 규칙(길이·칸·결재선)은 서비스가 {@code ApprovalFormValidator} 로 검증한다.
 *
 * @param name 이름(필수)
 * @param description 설명(생성은 없으면 빈 문자열, 수정은 없으면 기존 값 유지)
 * @param bodyTemplate 본문 기본 글(생성은 없으면 빈 문자열, 수정은 없으면 기존 값 유지)
 * @param fields 칸 정의(생성은 없으면 빈 목록, 수정은 없으면 기존 값 유지)
 * @param defaultLine 기본 결재선(생성은 없으면 조직도 기본, 수정은 없으면 기존 값 유지)
 * @param enabled 사용 여부(생성은 기본 true, 수정은 없으면 기존 값 유지)
 * @param sortOrder 정렬값(생성은 맨 뒤, 수정은 없으면 기존 값 유지)
 * @param version 수정할 때 읽었던 버전 — PUT 에서 필수(없으면 400), POST 에서는 무시
 */
public record ApprovalFormRequest(
    @NotNull String name,
    String description,
    String bodyTemplate,
    List<FormField> fields,
    DefaultLine defaultLine,
    Boolean enabled,
    Integer sortOrder,
    Integer version) {}
