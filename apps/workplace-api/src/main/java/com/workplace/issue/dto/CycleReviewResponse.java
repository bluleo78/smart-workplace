package com.workplace.issue.dto;

import com.workplace.cycle.dto.CycleResponse;
import com.workplace.cycle.dto.CycleSummary;
import com.workplace.global.dto.UserSummary;
import java.time.Instant;
import java.util.List;

/**
 * 사이클 결과(완료·이월·남은) 조회 응답(WP-2503). 서버가 한 번 갈라 웹·MCP 가 같은 수·목록을 쓰게 한다.
 *
 * <p>끝난 사이클(상태 COMPLETED)이면 {@code ended=true} 이고 {@code cutoff} 가 기준 시각이다 — 그 시각까지 끝난 이슈는 {@code
 * completed}, 나머지는 {@code rest}(이월)다. 진행 중·예정 사이클은 {@code cutoff} 가 null 이고 끝난 이슈 = {@code
 * completed}, 나머지 = {@code rest}(남은)로 카드 집계와 같은 수를 낸다.
 *
 * @param completed 끝낸 이슈(번호 오름차순)
 * @param rest 끝난 사이클이면 이월 이슈, 아니면 남은 이슈(번호 오름차순)
 */
public record CycleReviewResponse(
    CycleResponse cycle,
    boolean ended,
    Instant cutoff,
    Summary summary,
    List<Item> completed,
    List<Item> rest) {

  /**
   * 수 요약. {@code notCarried} = 넘기지 않은 이월 수, {@code carriedTo} = 다른 사이클로 넘긴 수(넘긴 뒤 끝난 것 포함)를 대상
   * 사이클별로 많은 순 (같으면 이름 순).
   */
  public record Summary(
      int total, int completed, int rest, int notCarried, List<CarriedCount> carriedTo) {}

  /** 대상 사이클별 이월 수. */
  public record CarriedCount(CycleSummary cycle, int count) {}

  /**
   * 결과 목록의 이슈 한 줄. {@code outcome} 은 끝난 사이클의 이월 행에만 있다 — {@code CARRIED}(더 늦은 사이클로 넘기고 아직 안 끝남),
   * {@code DONE_LATER}(넘긴 뒤 끝남), {@code NOT_CARRIED}(넘기지 않음). 그 밖의 행은 null. {@code targetCycle} 은
   * CARRIED 면 넘긴 곳, DONE_LATER 면 끝낸 곳이고 NOT_CARRIED 면 null.
   */
  public record Item(
      String key,
      int number,
      String title,
      IssueTypeSummary type,
      String status,
      Long statusId,
      String statusName,
      String statusColor,
      Instant closedAt,
      List<UserSummary> assignees,
      ParentRef parent,
      String outcome,
      CycleSummary targetCycle) {}
}
