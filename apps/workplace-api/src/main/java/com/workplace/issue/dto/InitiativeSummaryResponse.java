package com.workplace.issue.dto;

import java.time.LocalDate;
import java.util.List;

/**
 * 이니셔티브가 담은 에픽 요약 응답(WP-2510). 에픽은 다른 팀 프로젝트에 있을 수 있어, 조회자가 못 읽는 프로젝트의 에픽은 epics 에 싣지 않고
 * hiddenEpicCount 로만 센다 — 합계·기간·openCount 에는 숨긴 에픽도 들어간다(숫자만이라 키·제목이 새지 않는다).
 *
 * @param epicCount 담긴 에픽 수(숨긴 것 포함)
 * @param hiddenEpicCount 조회자가 읽을 수 없는 프로젝트의 에픽 수
 * @param childTotal 모든 에픽의 하위 수 합
 * @param childDone 그중 완료·취소 범주 수
 * @param openCount 그중 미완료 수(childTotal − childDone)
 * @param startDate 시작일이 있는 에픽 중 가장 이른 시작일(없으면 null)
 * @param dueDate 마감일이 있는 에픽 중 가장 늦은 마감일(없으면 null)
 * @param epics 읽을 수 있는 에픽 행 — 에픽 created_at, id 순
 */
public record InitiativeSummaryResponse(
    int epicCount,
    int hiddenEpicCount,
    int childTotal,
    int childDone,
    int openCount,
    LocalDate startDate,
    LocalDate dueDate,
    List<Epic> epics) {

  /** 에픽 한 행 — 상태·기간·하위 진척(이 에픽의 하위 기준). */
  public record Epic(
      String key,
      String projectKey,
      int number,
      String title,
      String status,
      String statusName,
      String statusColor,
      LocalDate startDate,
      LocalDate dueDate,
      int childTotal,
      int childDone,
      int openCount) {}
}
