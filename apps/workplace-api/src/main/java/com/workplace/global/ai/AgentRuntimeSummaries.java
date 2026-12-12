package com.workplace.global.ai;

import java.time.Instant;
import java.util.Collection;
import java.util.Map;

/**
 * AI 실행 설정 요약 조회 포트(WP-2247) — 이슈 모듈의 가용성 조회가 agentruntime 을 직접 import 하지 않게 뒤집은 의존이다(모듈 경계,
 * AgentSlotLimits 와 같은 방식). 구현은 agentruntime 모듈이 한다.
 */
public interface AgentRuntimeSummaries {

  /**
   * AI 들의 실행 설정 요약. 실행 설정 행이 없는 AI(Works 가 띄우지 않는 AI)는 결과에 없다.
   *
   * @param agentIds AI 사용자 id 들
   */
  Map<Long, AgentRuntimeSummary> summariesOf(Collection<Long> agentIds);

  /**
   * 모든 설정 행의 running 을 계산해 「살아 있지 않게 된 시각」 칸을 맞춘다(WP-2753·WP-2756). 감시 회차 시작에 한 번 부른다. 값이 바뀌는 행만
   * 쓰며, 읽은 값과 같을 때만 쓰는 조건부 쓰기라 그 사이 다른 경로가 바꾼 값은 덮지 않는다.
   *
   * <ul>
   *   <li>살아 있지 않은데 값이 없으면 {@code now} 로 기록한다(값이 있으면 처음 본 시각을 지킨다).
   *   <li>살아 있는데 값이 있으면, 지금 Pod 시작 시각을 모르거나 시작 후 구현이 정한 유예(10분) 이상 계속 살아 있을 때만 비운다 — 짧은 복귀 뒤 곧 다시
   *       죽는 Pod 가 처음 멈춘 시각을 지우지 않게 한다. 한계는 구현({@code AgentRuntimeSummariesImpl}) 주석 참고.
   *   <li>살아 있지 않고 값이 있어도, 값 이후 시작한 Pod 가 유예 이상 살다 꺼진 흔적이 있으면 샘플 사이의 재장애로 보고 {@code now} 로 다시 센다.
   * </ul>
   *
   * @param now 이번 회차의 시각
   */
  void recordLiveness(Instant now);
}
