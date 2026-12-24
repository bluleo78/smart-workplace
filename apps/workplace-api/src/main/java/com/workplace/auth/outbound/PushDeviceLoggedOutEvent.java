package com.workplace.auth.outbound;

/**
 * 사용자가 이 기기에서 로그아웃하며 푸시 endpoint 를 함께 보냈다(WP-3461) — 알림(notify 모듈)이 같은 트랜잭션에서 받아 그 사용자의 등록을 지운다.
 *
 * @param userId 로그아웃한 사용자
 * @param endpoint 이 기기의 푸시 구독 endpoint
 */
public record PushDeviceLoggedOutEvent(long userId, String endpoint) {}
