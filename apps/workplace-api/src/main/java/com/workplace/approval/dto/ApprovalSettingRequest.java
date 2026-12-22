package com.workplace.approval.dto;

/**
 * 결재 회사 설정 저장 요청(WP-3190).
 *
 * @param docPrefix 문서 번호 접두 — 1~20자 영문·숫자·한글·하이픈, 빈 값·null 이면 설정을 지워 기본 접두로 되돌린다
 */
public record ApprovalSettingRequest(String docPrefix) {}
