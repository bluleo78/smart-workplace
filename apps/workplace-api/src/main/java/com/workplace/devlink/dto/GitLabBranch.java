package com.workplace.devlink.dto;

import java.time.Instant;

/**
 * GitLab 브랜치 조회 결과(WP-2340).
 *
 * @param committedAt 브랜치 끝 커밋 시각
 */
public record GitLabBranch(String name, String webUrl, Instant committedAt) {}
