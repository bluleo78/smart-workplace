package com.workplace.calendar.dto;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * 참석자 바쁨 조회(free-busy) 응답 — 사용자별로 [from,to) 안의 바쁜 구간만 담는다.
 *
 * <p>남의 일정 제목·장소·설명·일정 id·참석자는 절대 싣지 않는다(구간·kind·사용자 식별만).
 */
public record FreeBusyResponse(List<UserFreeBusy> users) {

  /** 한 사용자의 바쁜 구간 — busy 는 시작순이며 서로 겹치지 않는다. */
  public record UserFreeBusy(long userId, String username, String name, List<BusySlot> busy) {}

  /** 바쁜 구간 하나 — kind 는 {@code BUSY} 또는 {@code TENTATIVE}. */
  public record BusySlot(OffsetDateTime start, OffsetDateTime end, String kind) {}
}
