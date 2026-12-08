package com.workplace.cycle.dto;

import java.time.Instant;
import java.util.List;

/**
 * 사이클 완료 후보 응답(WP-2497) — 사이클 기간 안에 완료했지만 이 사이클에 없는 이슈.
 *
 * @param total 후보 전체 수(items 는 상한까지만 담긴다)
 * @param items 완료 시각 최신순 후보
 */
public record CycleCompleteCandidatesResponse(int total, List<Candidate> items) {

  /** 후보 한 건. otherCycles 는 이 이슈가 붙은 다른 진행 중·예정 사이클(없으면 빈 목록). */
  public record Candidate(int number, String title, Instant closedAt, List<CycleRef> otherCycles) {}

  /** 사이클 id·이름 참조. */
  public record CycleRef(long id, String name) {}
}
