package com.workplace.devlink.dto;

import java.time.Instant;

/**
 * GitLab 커밋 조회 결과(WP-2340).
 *
 * @param sha 커밋 해시
 * @param title 첫 줄 제목
 * @param message 전체 메시지 — 이슈 키 인식 대상
 */
public record GitLabCommit(
    String sha,
    String title,
    String message,
    String authorName,
    String webUrl,
    Instant committedAt) {}
