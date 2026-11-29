package com.workplace.auth.dto;

import java.time.Instant;

/**
 * 개인 비서 상태(없으면 configured=false). 토큰 평문/암호문 미포함. name 은 비서의 표시 이름(미설정이면 null). provider/baseUrl 은
 * 활성 자격증명의 프로바이더 메타(미설정/미등록이면 둘 다 null, anthropic 이면 baseUrl=null).
 *
 * <p>loginSource·loginEmail·loginExpiresAt(WP-2174)은 Gen:iA 로그인 메타(비밀 아님) — 직접 붙인 연결이면 셋 다 null 이고,
 * 웹 연결됨 화면이 배지·이메일·만료일 표시에 그대로 읽는다.
 */
public record AssistantStatusResponse(
    boolean configured,
    String tokenLabel,
    Instant tokenLastUsedAt,
    String model,
    String thinkingDepth,
    String name,
    String provider,
    String baseUrl,
    /** 추천 질문 전용 모델(WP-139) — 원시값, null 이면 자동. */
    String suggestionModel,
    /**
     * 자동일 때 실제로 쓸 모델(WP-139) — Anthropic 은 API 기본값, opencode 는 비서 모델, 연결 없음은 null. 웹 "자동 (…)" 라벨.
     */
    String suggestionModelAuto,
    /** 지금 모델의 이미지 입력 수동 지정(WP-250) — true/false, null 이면 자동 감지(opencode 연결이 아니어도 null). */
    Boolean vision,
    /** 사용 한도 대기가 풀리는 시각(WP-2108) — 대기 중이 아니면 null. 웹이 「한도 대기」 배지를 띄운다. */
    Instant limitWaitUntil,
    /** 자격증명을 얻은 로그인 출처(WP-2174) — 'genia', 직접 붙인 연결은 null. */
    String loginSource,
    /** 로그인으로 확인한 계정 이메일(비밀 아님) — 연결됨 화면 표시용. */
    String loginEmail,
    /** 로그인 accessToken 만료 시각(비밀 아님, ISO-8601) — 지난 뒤엔 「다시 로그인」을 권한다. null 이면 만료일 모름. */
    String loginExpiresAt) {}
