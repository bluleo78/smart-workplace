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
 * @param notRunningSince 살아 있음(running)이 아니게 된 것을 감시가 처음 본 시각(WP-2753) — running 이면 null. 「시작 안 함」
 *     기준 시각을 꺼진 시간부터 재는 데 쓴다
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
    Instant notRunningSince) {

  /** 키 목록을 불변으로(null 은 빈 목록). */
  public AgentRuntimeSummary {
    issueKeys = issueKeys == null ? List.of() : List.copyOf(issueKeys);
  }
}
