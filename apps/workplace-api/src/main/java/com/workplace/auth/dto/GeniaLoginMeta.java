package com.workplace.auth.dto;

import jakarta.validation.constraints.Size;

/**
 * 개인 비서 Gen:iA 로그인 메타(WP-2174) — 웹이 로그인 성공 응답에서 받은 계정 이메일·토큰 만료를 등록 PUT 에 함께 보낸다. 비밀 아닌 메타만 담는다(액세스
 * 토큰은 providerConfig.options.apiKey 안에서만 다룬다). 요청에 없으면(null) 서버는 메타 3칸을 NULL 로 기록한다 — 기존
 * anthropic·opencode 등록 payload 는 무변경.
 *
 * @param email 로그인으로 확인한 계정 이메일(연결됨 화면 표시용)
 * @param expiresAt 토큰 만료 시각(ISO-8601, 오프셋 필수) — 웹이 로그인 성공 응답의 expiresAt 을 그대로 보낸다
 */
public record GeniaLoginMeta(@Size(max = 320) String email, @Size(max = 64) String expiresAt) {}
