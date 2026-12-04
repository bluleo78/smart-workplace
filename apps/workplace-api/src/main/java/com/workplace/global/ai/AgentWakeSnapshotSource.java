package com.workplace.global.ai;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/**
 * 깨우기 판정 스냅샷(WP-2328)의 서버 쪽 입력 — work-loop 감시 창이 「지난 빈 회차 뒤로 서버 쪽 입력이 바뀌었나 / 시각이 된 일이 있나」를 모델 없이 보게
 * 하는 지문의 재료다. 이슈·글·멘션·내 차례·대기열 줄과 dueAt 을 모은다. 구현은 issue 모듈에 있고, agentruntime 이 자리 수·동작 줄을 더해
 * 정렬·해시한다 — agentruntime 이 issue 를 직접 import 하지 않게 뒤집은 의존이다({@link AgentSlotCounter} 와 같은 방식).
 */
public interface AgentWakeSnapshotSource {

  /**
   * 모은 입력.
   *
   * @param items issue·post·mention·turn·queue 줄(정렬 안 됨 — 호출자가 정렬한다). slots·action 줄은 없다
   * @param dueAt 이 프로젝트의 내 진행 행 중 SCHEDULED 의 next_run_at, WORKING 의 updated_at+30분 의 가장 이른 시각(없으면
   *     null)
   */
  record WakeInputs(List<String> items, Instant dueAt) {}

  /** projectKey 의 프로젝트가 없거나 삭제됐으면 Optional.empty(). queueLabel 은 null·공백이면 대기열 줄 없음. */
  Optional<WakeInputs> collect(long agentId, String projectKey, String queueLabel);
}
