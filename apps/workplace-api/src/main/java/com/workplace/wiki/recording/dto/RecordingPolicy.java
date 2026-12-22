package com.workplace.wiki.recording.dto;

/**
 * 워크스페이스의 녹음 설정.
 *
 * @param enabled 녹음 기능 켬
 * @param retentionDays 소리 보관 일수(30·90·365), null 이면 계속 보관
 */
public record RecordingPolicy(boolean enabled, Integer retentionDays) {}
