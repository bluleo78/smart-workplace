package com.workplace.global.ai;

/**
 * AI 하트비트(WP-2352) 반영 포트 — 일하는 AI 가 「살아 있다」고 알리면 그 이슈(와 상위 이슈)의 내 작업 중(WORKING) 행에 시각을 찍는다. 구현은
 * issue 모듈에 있고 agentruntime 이 issue 를 직접 import 하지 않게 뒤집은 의존이다({@link AgentWakeSnapshotSource} 와 같은
 * 방식).
 */
public interface AgentHeartbeatSink {

  /**
   * 하트비트 반영. 이슈가 없거나 키 꼴이 아니거나 반영할 행이 없으면 아무 일도 하지 않는다(204 로 조용히 — 존재 여부를 흘리지 않고 AI 도 실패로 보지 않게).
   *
   * @return 시각을 갱신한 행 수
   */
  int touch(long agentUserId, String issueKey);
}
