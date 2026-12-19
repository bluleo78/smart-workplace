package com.workplace.issue.service;

import com.workplace.global.ai.AgentActivityLookup;
import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.issue.repository.AgentWorkRepository;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AgentActivityLookup} 구현(WP-3034) — 이벤트 연결 시각과 하트비트 최댓값을 각각 한 번에 읽어 AI 마다 늦은 쪽을 고른다. 작업 행
 * 조회는 {@link AgentWorkRepository}, 접속 기록은 {@link AgentConnectionRepository} 가 하고 이 서비스는 합치기만 한다.
 * 읽기만 한다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AgentActivityLookupImpl implements AgentActivityLookup {

  private final AgentWorkRepository agentWorkRepository;
  private final AgentConnectionRepository agentConnectionRepository;

  @Override
  public Map<Long, Instant> lastActivityAt(Collection<Long> agentIds) {
    return merged(agentIds, false);
  }

  @Override
  public Map<Long, Instant> lastWorkingActivityAt(Collection<Long> agentIds) {
    return merged(agentIds, true);
  }

  /** 하트비트(workingOnly 면 작업 중 행만)와 이벤트 연결 시각을 AI 마다 늦은 쪽으로 합친다. */
  private Map<Long, Instant> merged(Collection<Long> agentIds, boolean workingOnly) {
    if (agentIds.isEmpty()) return Map.of();
    Map<Long, Instant> result =
        new HashMap<>(agentWorkRepository.lastHeartbeatAt(agentIds, workingOnly));
    // 이벤트 연결 시각과 합친다 — 같은 AI 면 더 늦은 시각을 남긴다. 시각이 없는 행은 넣지 않는다(키 없음 = 기록 없음).
    agentConnectionRepository
        .findLastSeen(agentIds)
        .forEach(
            (id, seen) -> {
              if (seen.at() != null) result.merge(id, seen.at(), AgentActivityLookupImpl::later);
            });
    return result;
  }

  /** 두 시각 중 늦은 것. */
  private static Instant later(Instant a, Instant b) {
    return a.isAfter(b) ? a : b;
  }
}
