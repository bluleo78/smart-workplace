package com.workplace.wiki.recording.dto;

/**
 * 관리자 화면의 녹음 정책(WP-3232).
 *
 * @param enabled 녹음 기능 켬
 * @param retentionDays 소리 보관 일수(30·90·365), null 이면 계속 보관
 * @param engineName 음성 변환 엔진 종류(설정값을 정규화한 것). 엔진이 없으면 null
 * @param engineHost 엔진 주소의 호스트 이름만 — 경로·포트·키는 싣지 않는다. 주소가 없거나 엔진이 없으면 null
 */
public record RecordingPolicyResponse(
    boolean enabled, Integer retentionDays, String engineName, String engineHost) {}
