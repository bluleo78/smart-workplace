package com.workplace.approval.dto;

import java.time.Instant;
import java.util.List;

/**
 * 결재 양식 한 건(WP-3189) — 관리자 목록·단건과 구성원 목록·단건이 같은 모양을 쓴다.
 *
 * @param id 양식 id
 * @param builtInCode 기본 양식 코드(직접 만든 양식은 null)
 * @param name 이름
 * @param description 설명(없으면 빈 문자열)
 * @param bodyTemplate 본문 기본 글
 * @param fields 칸 정의(순서 유지)
 * @param defaultLine 기본 결재선 규칙
 * @param enabled 사용 여부
 * @param sortOrder 목록 정렬값
 * @param version 낙관적 잠금 버전 — 수정 요청에 그대로 되돌려 보낸다
 * @param updatedAt 마지막 수정 시각
 */
public record ApprovalForm(
    long id,
    String builtInCode,
    String name,
    String description,
    String bodyTemplate,
    List<FormField> fields,
    DefaultLine defaultLine,
    boolean enabled,
    int sortOrder,
    int version,
    Instant updatedAt) {}
