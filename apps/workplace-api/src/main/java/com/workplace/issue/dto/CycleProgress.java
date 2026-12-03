package com.workplace.issue.dto;

import java.util.Map;

/**
 * 사이클 진행 집계. total = 연결된 비삭제 이슈 수, done = 종료(DONE·CANCELED) 수(WP-243), byStatus = 상태별 분포. 진행률은
 * 프론트에서 done/total 로 계산.
 *
 * <p>시간 합(WP-2308, 모두 분): estimateMinutes = 담은 양(예상 합, 완료·취소 포함, 예상 없는 이슈 제외), spentMinutes = 작업 기록
 * 합, remainingMinutes = 이슈마다 표시 남은 값 합(완료·취소는 0, 표시 남은 값이 없는 이슈 제외). 사이클 화면이 팀 가용량과 견주는 막대에 쓴다.
 */
public record CycleProgress(
    Long cycleId,
    int total,
    int done,
    Map<String, Integer> byStatus,
    int estimateMinutes,
    int spentMinutes,
    int remainingMinutes) {}
