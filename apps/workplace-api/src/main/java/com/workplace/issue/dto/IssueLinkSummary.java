package com.workplace.issue.dto;

import java.time.LocalDate;

/**
 * 의존성 응답에 임베드되는 이슈 요약. (Phase 4b) — IssueResponse.blockedBy/blocks 의 원소 타입.
 *
 * <p>{@code dueDate} 는 #669 에서 추가 — 프론트가 blockedBy 선행 이슈의 마감일을 알아야 "선행보다 이른 날짜" 모순을 클라이언트에서 판정할 수
 * 있다(정책: soft 경고, 서버 검증/차단 없음).
 *
 * <p>{@code statusId}·{@code statusName}·{@code statusColor} 는 WP-869 — 범주 코드({@code status}) 대신
 * 프로젝트 사용자 정의 상태 이름·색을 보여 주기 위해 싣는다. 예전 클라이언트는 무시하므로 끝에 덧붙인다(롤링 배포 호환).
 */
public record IssueLinkSummary(
    int number,
    String title,
    String status,
    IssueTypeSummary type,
    LocalDate dueDate,
    Long statusId,
    String statusName,
    String statusColor,
    String projectKey,
    boolean hidden) {

  /** 볼 수 없는 프로젝트 이슈의 자리표시 — 분류({@code status})만 남기고 번호·키·제목 등은 비운다. */
  public static IssueLinkSummary hidden(String status) {
    return new IssueLinkSummary(0, null, status, null, null, null, null, null, null, true);
  }
}
