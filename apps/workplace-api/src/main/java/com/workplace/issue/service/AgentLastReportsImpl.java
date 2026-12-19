package com.workplace.issue.service;

import com.workplace.global.ai.AgentLastReports;
import com.workplace.issue.repository.AgentWorkRepository;
import java.time.Instant;
import java.util.Collection;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AgentLastReports} 구현(WP-3006) — 작업 행 조회는 {@link AgentWorkRepository} 가 하고, 이 서비스는 모듈 경계의
 * 어댑터일 뿐이다. 읽기만 한다.
 */
@Service
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AgentLastReportsImpl implements AgentLastReports {

  private final AgentWorkRepository agentWorkRepository;

  @Override
  public Map<Long, Instant> lastReportAt(Collection<Long> agentIds) {
    return agentWorkRepository.lastReportAt(agentIds);
  }
}
