package com.workplace.approval.dto;

/**
 * 결재 문서 처리 요청(WP-3190) — 승인·동의·반대·반려·보류·회수가 같은 모양을 쓴다.
 *
 * @param version 읽은 문서 version(낙관적 잠금 — 없으면 400, 낡으면 409)
 * @param comment 의견(반대·반려·보류는 필수, 나머지는 선택)
 */
public record ActionRequest(Integer version, String comment) {}
