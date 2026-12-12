package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.Desired;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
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
      boolean paneBlocked = paneBlocked(r);
      boolean running = isRunning(r, paneBlocked);
      OffsetDateTime since = r.notRunningSince();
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
              r.agentIssueKeys(),
              // 살아 있으면 칸에 남은 값이 있어도 없는 것으로 본다(다음 recordLiveness 가 비우기 전의 틈).
              running || since == null ? null : since.toInstant()));
    }
    return result;
  }

  /**
   * 모든 설정 행의 running 을 {@link #summariesOf} 와 같은 식으로 계산해 「살아 있지 않게 된 시각」 칸을 맞춘다(WP-2753). 살아 있는데 값이
   * 있으면 비우고, 살아 있지 않은데 값이 없으면 {@code now} 로 기록한다. 이미 값이 있으면 처음 본 시각을 지키고, 바뀐 행만 UPDATE 한다.
   */
  @Override
  @Transactional
  public void recordLiveness(Instant now) {
    OffsetDateTime at = OffsetDateTime.ofInstant(now, ZoneOffset.UTC);
    List<Row> rows = settings.findAll();
    for (Row r : rows) {
      boolean running = isRunning(r, paneBlocked(r));
      boolean hasSince = r.notRunningSince() != null;
      if (running && hasSince) {
        settings.setNotRunningSince(r.agentUserId(), null);
      } else if (!running && !hasSince) {
        settings.setNotRunningSince(r.agentUserId(), at);
      }
    }
  }

  /** 칸 막힘 = 화면 규칙 또는 적용 판정 규칙(지금 도는 Pod 기준) — 즉시 적용 중 화면 규칙이 못 보는 옛 Pod 막힘도 멈춤으로 본다. */
  private static boolean paneBlocked(Row r) {
    return AgentRuntimeStatusResolver.currentPaneBlocked(r) != null
        || AgentRuntimeStatusResolver.blocksRunningPod(r);
  }

  /**
   * 실제로 돌고 있는지 — 원하는 상태가 RUN 이고 단계가 RUNNING 이며 칸이 막히지 않음. summariesOf·recordLiveness 가 같은 식을 쓴다.
   */
  private static boolean isRunning(Row r, boolean paneBlocked) {
    return r.desired() == Desired.RUN
        && AgentRuntimeStatusResolver.PHASE_RUNNING.equals(r.phase())
        && !paneBlocked;
  }
}
