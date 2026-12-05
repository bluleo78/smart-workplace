package com.workplace.global.ai;

import java.time.Instant;
import java.util.Collection;
import java.util.Map;

/**
 * AI 계정 사용 한도 조회 포트(WP-2401) — 이슈 워크플로우가 agentaccount 를 직접 import 하지 않게 뒤집은 의존이다(모듈 경계,
 * AgentRuntimeSummaries 와 같은 방식). 구현은 agentaccount 모듈이 한다.
 */
public interface AgentAccountLimits {

  /**
   * AI 들의 계정 한도 상태. 계정에 묶이지 않은 AI 와 폐기된 계정은 결과에 없다.
   *
   * @param agentIds AI 사용자 id 들
   * @param now 상태 판정 기준 시각(창이 이미 풀렸는지 가른다)
   */
  Map<Long, AgentAccountLimit> limitsOf(Collection<Long> agentIds, Instant now);

  /**
   * AI 의 계정 사용량을 지금 한 번 조회하도록 요청한다. 조회가 실제로 돌았으면 true(간격 안이라 건너뛰면 false). 네트워크 호출이라 트랜잭션 밖에서 부른다.
   */
  boolean requestCheck(long agentId);
}
