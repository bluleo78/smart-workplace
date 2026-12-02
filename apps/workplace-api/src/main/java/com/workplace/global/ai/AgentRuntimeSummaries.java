package com.workplace.global.ai;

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
}
