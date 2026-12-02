package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.Desired;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AgentRuntimeSummaries} 구현(WP-2247) — 실행 설정 행을 한 번에 읽어 칸 막힘·실행 중 판정을 {@link
 * AgentRuntimeStatusResolver} 규칙 그대로 계산해 요약으로 내린다. 규칙을 여기서 다시 만들지 않는다.
 */
@Service
@RequiredArgsConstructor
public class AgentRuntimeSummariesImpl implements AgentRuntimeSummaries {

  private final AgentRuntimeSettingRepository settings;

  /** 설정 행이 있는 AI 만 담는다. */
  @Override
  @Transactional(readOnly = true)
  public Map<Long, AgentRuntimeSummary> summariesOf(Collection<Long> agentIds) {
    Map<Long, AgentRuntimeSummary> result = new HashMap<>();
    for (Row r : settings.findByAgentIds(agentIds)) {
      // 칸 막힘 = 화면 규칙 또는 적용 판정 규칙(지금 도는 Pod 기준) — 즉시 적용 중 화면 규칙이 못 보는 옛 Pod 막힘도 멈춤으로 본다.
      boolean paneBlocked =
          AgentRuntimeStatusResolver.currentPaneBlocked(r) != null
              || AgentRuntimeStatusResolver.blocksRunningPod(r);
      boolean running =
          r.desired() == Desired.RUN
              && AgentRuntimeStatusResolver.PHASE_RUNNING.equals(r.phase())
              && !paneBlocked;
      result.put(
          r.agentUserId(),
          new AgentRuntimeSummary(
              r.templateName(),
              r.config() == null ? null : r.config().get("model"),
              r.desired() == null ? null : r.desired().name(),
              r.phase(),
              r.acceptNewWork(),
              paneBlocked,
              running,
              r.agentIssueKeys()));
    }
    return result;
  }
}
