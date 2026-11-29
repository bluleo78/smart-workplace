package com.workplace.auth.dto;

import java.time.Instant;

/**
 * 관리자/조회용 자격증명 메타 응답. **평문/암호화 토큰·apiKey 절대 포함 금지** — toString 도 안전. baseUrl 은 opencode 일 때만
 * payload 의 options.baseURL(추출 실패 시 null), anthropic 이면 null. account 는 로그인 정보(genia·chatgpt)의 계정
 * 이메일 (best-effort, 읽지 못하면 null — WP-1296·1297), 그 밖은 null.
 *
 * <p>loginSource·loginEmail·loginExpiresAt(WP-2174)은 Gen:iA 로그인 메타(비밀 아님) — 직접 붙인 연결은 셋 다 null.
 */
public record OAuthTokenMetaResponse(
    Long id,
    String provider,
    String baseUrl,
    String account,
    String label,
    Instant createdAt,
    Instant lastUsedAt,
    /** 자격증명을 얻은 로그인 출처 — 'genia'. */
    String loginSource,
    /** 로그인으로 확인한 계정 이메일(비밀 아님). */
    String loginEmail,
    /** 로그인 accessToken 만료 시각(비밀 아님) — 없으면 null. */
    Instant loginExpiresAt) {}
