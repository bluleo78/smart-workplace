package com.workplace.global.ai;

import java.time.Instant;
import java.util.List;

/**
 * AI 실행 설정의 요약(WP-2247) — 가용성 판정에 필요한 값만 담는다. 실행 설정 행·상태 판정 규칙은 agentruntime 모듈이 알고, 이 값은 그 결과다.
 *
 * @param templateName 템플릿 이름
 * @param model 설정의 "model" 값(없으면 null)
 * @param desired 원하는 상태 이름("RUN"/"STOP", 없으면 null)
 * @param phase 관찰된 단계(없으면 null)
 * @param acceptNewWork 새 작업을 받는지
 * @param paneBlocked 지금 세대의 칸이 막혀 못 뜬 상태인지
 * @param running 실제로 돌고 있는지 — 원하는 상태가 RUN 이고 단계가 RUNNING 이며 칸이 막히지 않음
 * @param issueKeys AI 가 보고한 지금 들고 있는 이슈 키(agent_issue_keys, 칸 키 순, 없으면 빈 목록) — 워크플로우 반응 없음
 *     감시(WP-2249)가 바쁨·「이 이슈를 들고 있는지」를 가르는 데 쓴다
 * @param notRunningSince 살아 있음(running)이 아니게 된 것을 감시가 처음 본 시각(WP-2753) — 기록 없으면 null. running 이어도 새
 *     Pod 가 유예 안이면 값이 남을 수 있다. 「시작 안 함」 기준 시각을 꺼진 시간부터 재는 데 쓴다
 * @param observedConnection runner 의 접속 감시 판정(WP-3034) — "RESTARTING"(접속이 없어 다시 띄우는
 *     중)·"CONNECT_FAILED"(다시 띄운 뒤에도 접속 없음), 문제없으면 null. 지금 generation 을 반영한 보고만 싣는다(사람이 다시 시작하면 옛
 *     판정은 null)
 * @param observedConnectionSince 그 판정이 시작된 시각(다시 띄운 때·실패로 정한 때) — 판정이 null 이면 null
 */
public record AgentRuntimeSummary(
    String templateName,
    String model,
    String desired,
    String phase,
    boolean acceptNewWork,
    boolean paneBlocked,
    boolean running,
    List<String> issueKeys,
    Instant notRunningSince,
    String observedConnection,
    Instant observedConnectionSince) {

  /** runner 가 접속 문제(다시 띄우는 중·접속 실패)로 판정했는지(WP-3034) — 반응 없음 감시가 Pod 는 떠도 살아 있지 않다고 볼 근거다. */
  public boolean connectionLost() {
    return observedConnection != null;
  }

  /** runner 가 다시 띄운 뒤에도 접속이 없어 접속 실패(CONNECT_FAILED)로 판정했는지(PR #3043 리뷰 후속). */
  public boolean connectFailed() {
    return "CONNECT_FAILED".equals(observedConnection);
  }

  /** 키 목록을 불변으로(null 은 빈 목록). */
  public AgentRuntimeSummary {
    issueKeys = issueKeys == null ? List.of() : List.copyOf(issueKeys);
  }
}
