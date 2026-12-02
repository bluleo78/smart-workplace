package com.workplace.issue.service;

import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import com.workplace.global.ai.AgentToolLookup;
import com.workplace.issue.repository.AiAgentRepository;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AgentToolLookup} 구현(WP-2245) — 실행 설정 요약을 한 번, 설정이 없는 AI 의 최근 보고 도구를 한 번 읽어 {@link
 * AgentToolLookup#toolOf} 규칙으로 합친다. 작업 보고 표(agent_work)를 아는 issue 모듈이 맡는다.
 */
@Service
@RequiredArgsConstructor
public class AgentToolLookupImpl implements AgentToolLookup {

  private final AgentRuntimeSummaries agentRuntimeSummaries;
  private final AiAgentRepository aiAgentRepository;

  /** 도구를 아는 AI 만 담는다 — 빈 입력이면 아무것도 읽지 않는다. */
  @Override
  @Transactional(readOnly = true)
  public Map<Long, String> toolsOf(Collection<Long> agentIds) {
    if (agentIds.isEmpty()) return Map.of();
    Map<Long, AgentRuntimeSummary> settings = agentRuntimeSummaries.summariesOf(agentIds);
    // managed AI 는 템플릿이 도구라 보고 도구를 읽지 않는다.
    List<Long> unmanaged = agentIds.stream().filter(id -> !settings.containsKey(id)).toList();
    Map<Long, String> latest = aiAgentRepository.findLatestTools(unmanaged);
    Map<Long, String> result = new HashMap<>();
    for (Long id : agentIds) {
      String tool = AgentToolLookup.toolOf(settings.get(id), latest.get(id));
      if (tool != null) result.put(id, tool);
    }
    return result;
  }
}
