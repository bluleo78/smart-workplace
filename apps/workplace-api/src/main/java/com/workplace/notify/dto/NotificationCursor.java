package com.workplace.notify.dto;

import java.time.Instant;

/**
 * 알림 목록·보관함의 keyset 커서(WP-2373) — 앞 쪽의 마지막 행 (정렬 시각, id). 다음 쪽은 이보다 뒤(정렬상 아래)인 행만 준다. offset 과 달리 앞
 * 쪽의 행이 목록에서 빠지거나 끼어들어도 경계가 밀리지 않아 경계 행을 건너뛰거나 겹치지 않는다.
 *
 * @param at 정렬 시각 — 목록은 created_at, 보관함은 archived_at
 * @param id 알림 id — 같은 시각 행을 가르는 보조 키(정렬은 id 내림차순)
 */
public record NotificationCursor(Instant at, long id) {}
