package com.workplace.devlink.dto;

import java.time.Instant;

/**
 * 프로젝트 개발 연동 설정과 조회 상태(WP-2343).
 *
 * @param connected 저장소 주소가 GitLab 으로 읽히는가 — 자동 연결 켬 여부와 무관(꺼 둔 프로젝트도 영역이 보여야 다시 켤 수 있다)
 * @param autoLink 이슈 키가 든 브랜치·커밋·MR 을 이슈에 자동 연결(주기 조회)할지
 * @param autoStatus MR 상태로 이슈 상태를 자동 변경할지
 * @param lastSyncedAt 마지막 성공 시각(없으면 null)
 * @param lastAttemptAt 마지막 시도 시각(없으면 null)
 * @param lastError 마지막 실패 문구(성공이면 null) — 토큰은 담기지 않는다
 */
public record DevSyncSettingsResponse(
    boolean connected,
    boolean autoLink,
    boolean autoStatus,
    Instant lastSyncedAt,
    Instant lastAttemptAt,
    String lastError) {}
