package com.workplace.global.ai;

import java.time.Instant;
import java.util.Collection;
import java.util.Map;

/**
 * AI 의 마지막 진행 보고 시각 조회 포트(WP-3006) — 관리자 AI 실행 요약(agentruntime)이 이슈 모듈의 작업 행을 직접 import 하지 않게 뒤집은
 * 의존이다 (AgentSlotCounter 와 같은 방식). 구현은 issue 모듈이 한다.
 */
public interface AgentLastReports {

  /**
   * AI 들의 마지막 진행 보고 시각 — 끝나지 않은 작업 행 중 작업 예정(SUBMITTED, 아직 시작 보고 전)이 아닌 행의 updated_at 최댓값. 하트비트는 상태
   * 보고가 아니라 보지 않는다. 그런 행이 없는 AI 는 결과에 없다.
   *
   * @param agentIds AI 사용자 id 들
   */
  Map<Long, Instant> lastReportAt(Collection<Long> agentIds);
}
