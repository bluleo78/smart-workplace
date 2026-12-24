package com.workplace.auth.dto;

/**
 * 로그아웃의 선택 본문(WP-3461). 모르는 주소·빈 값이어도 로그아웃은 돼야 하므로 검증 애너테이션을 달지 않는다(깨진 JSON 은 400).
 *
 * @param pushEndpoint 이 기기의 푸시 구독 endpoint(없으면 null)
 */
public record LogoutRequest(String pushEndpoint) {}
