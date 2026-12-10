package com.workplace.audit.service;

import java.time.LocalDateTime;

/**
 * 내보내기 키셋 페이지의 위치 표지(WP-2666) — 정렬 키 (action_time, id) 한 쌍. 시작 시점의 기준점(anchor)과 페이지 사이 이어 읽기
 * 지점(after)에 쓴다. id 까지 묶어야 같은 시각 행이 페이지 경계에 걸려도 빠짐·중복이 없다.
 */
public record AuditLogExportKey(LocalDateTime actionTime, long id) {}
