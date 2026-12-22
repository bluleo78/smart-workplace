package com.workplace.wiki.recording.dto;

/**
 * 보관 기간 미리보기(WP-3232) — 그 기간으로 바꾸면 지금 바로 소리가 지워질 녹음 수.
 *
 * @param expiringNow 지금 지워질 녹음 수(계속 보관이면 0)
 */
public record RecordingExpiringResponse(int expiringNow) {}
