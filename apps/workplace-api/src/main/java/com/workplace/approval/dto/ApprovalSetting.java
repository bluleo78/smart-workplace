package com.workplace.approval.dto;

/**
 * 결재 회사 설정 응답(WP-3190).
 *
 * @param docPrefix 관리자가 정한 문서 번호 접두 — 정하지 않았으면 null
 * @param effectivePrefix 실제로 쓰이는 접두(설정값, 없으면 회사 slug 대문자, 그것도 없으면 DOC)
 */
public record ApprovalSetting(String docPrefix, String effectivePrefix) {}
