package com.workplace.auth.outbound;

import java.time.OffsetDateTime;

/**
 * 사용자가 이 기기에서 로그아웃하며 푸시 endpoint 를 함께 보냈다(WP-3461) — 알림(notify 모듈)이 같은 트랜잭션에서 받아 그 사용자의 등록을 지운다.
 *
 * @param userId 로그아웃한 사용자
 * @param endpoint 이 기기의 푸시 구독 endpoint
 * @param registeredBefore 이 시각까지의 등록만 지운다(null 이면 가리지 않는다) — 이미 끝난 세션의 늦은 로그아웃이 그 뒤의 등록을 지우지 않게
 */
public record PushDeviceLoggedOutEvent(
    long userId, String endpoint, OffsetDateTime registeredBefore) {}
