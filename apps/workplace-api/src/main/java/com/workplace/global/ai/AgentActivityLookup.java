package com.workplace.global.ai;

import java.time.Instant;
import java.util.Collection;
import java.util.Map;

/**
 * AI 의 마지막 활동 시각 조회 포트(WP-3034) — 「AI 가 살아서 일하는지」의 정의를 WorkflowUnresponsive 와 runner desired 가 같은
 * 정의를 쓰게 한 곳에 둔다(runner 는 하트비트를 작업 중 행으로 좁힌 {@link #lastWorkingActivityAt}). 이벤트 연결(SSE)만 보지 않고 AI
 * 세션의 하트비트도 봐, 이벤트 연결 프로세스만 죽고 Claude 세션은 MCP 로 계속 일하는 AI 를 끊긴 것으로 몰지 않는다. agentruntime 이 이슈 모듈의 작업
 * 행을 직접 import 하지 않게 뒤집은 의존이다({@link AgentLastReports} 와 같은 방식). 구현은 issue 모듈이 한다.
 */
public interface AgentActivityLookup {

  /**
   * AI 들의 마지막 활동 시각 — 아래 둘 중 늦은 것. 둘 다 없는 AI 는 결과에 키가 없다(값은 null 이 아니다). AI 수와 무관하게 정해진 횟수의 쿼리로
   * 읽는다(N+1 없음).
   *
   * <ul>
   *   <li>이벤트 연결의 마지막 확인 시각(agent_connection.last_seen_at)
   *   <li>끝나지 않은 작업 행의 하트비트(heartbeat_at) 최댓값 — AI 세션만 부르는 하트비트 API(PUT
   *       /agent-runtime/me/heartbeat, 도구가 도는 동안 10분마다)가 적는다
   * </ul>
   *
   * <p>일부러 보지 않는 것: 진행 보고(작업 행 updated_at — 사람이 답하면 서버가 WORKING·updated_at=now() 로 되돌리는 등 서버 경로도
   * 갱신해 죽은 AI 가 살아 보인다)·agent_runtime_setting.agent_reported_at(Pod 가 뜰 때 진입점이 보고해, 세션이 죽은 Pod 도
   * 활동으로 보여 재시작이 되풀이된다).
   *
   * @param agentIds AI 사용자 id 들
   */
  Map<Long, Instant> lastActivityAt(Collection<Long> agentIds);

  /**
   * runner 접속 감시용 마지막 활동 시각(PR #3043 리뷰 후속) — {@link #lastActivityAt} 과 같되 하트비트는 작업 중(WORKING) 행의
   * 것만 센다. 쉬는 행(WAITING·REVIEW 등)의 멈춘 하트비트가 이벤트 연결 없는 옛 이미지를 30분 뒤 다시 띄워 「접속 실패」로 보이게 하지 않으려는 것이다.
   * 반응 없음 감시는 쉬는 동안의 하트비트도 살아 있음으로 쳐야 해(작업을 REVIEW 로 넘기자마자 살아 있지 않게 되지 않게) {@link #lastActivityAt}
   * 을 쓴다.
   *
   * @param agentIds AI 사용자 id 들
   */
  Map<Long, Instant> lastWorkingActivityAt(Collection<Long> agentIds);
}
