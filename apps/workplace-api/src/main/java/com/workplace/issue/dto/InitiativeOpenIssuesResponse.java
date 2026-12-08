package com.workplace.issue.dto;

import java.util.List;

/**
 * 이니셔티브가 담은 에픽 아래의 미완료 이슈 한 페이지(WP-2510). 읽을 수 없는 프로젝트의 에픽 하위는 쿼리에서 빠진다.
 *
 * @param items (created_at, id) 순 한 페이지
 * @param nextCursor 다음 페이지 커서(불투명). 마지막 페이지면 null
 */
public record InitiativeOpenIssuesResponse(List<Item> items, String nextCursor) {

  /** 미완료 이슈 한 건 — epicKey 는 소속 에픽(읽을 수 있는 에픽만 담기므로 항상 채워진다). */
  public record Item(
      String key,
      String projectKey,
      int number,
      String title,
      String status,
      String statusName,
      String statusColor,
      String epicKey) {}
}
