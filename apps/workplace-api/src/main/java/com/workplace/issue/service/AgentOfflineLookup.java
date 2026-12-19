package com.workplace.issue.service;

import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.realtime.AgentConnectionRepository.LastSeen;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 작업 행의 담당 AI 가 오프라인인지(WP-3006) — 외부 AI(EXTERNAL)만 판단한다. 서버 안 AI(INTERNAL)·사람은 연결이라는 개념이 없어 결과에 넣지
 * 않는다. 판정 규칙은 「AI별」 화면과 같다({@link AiAgentStatusService#offlineOf}). 사용자 종류·연결 시각을 id 묶음으로 한 번씩만 읽어
 * 행 수와 무관하게 조회가 두 번이다.
 */
@Service
@RequiredArgsConstructor
public class AgentOfflineLookup {

  /** 외부 AI 의 오프라인 판정. {@code since} 는 끊긴 시각 — 한 번도 연결이 없었거나 하루 넘게 지나 모르면 null. */
  public record AgentOffline(boolean offline, Instant since) {}

  private final UserRepository userRepository;
  private final AgentConnectionRepository agentConnectionRepository;

  /** 주어진 사용자 중 오프라인인 외부 AI 만 id 로 돌려준다 — 온라인(유예 안)이거나 외부 AI 가 아니면 키가 없다. 빈 입력이면 DB 를 부르지 않는다. */
  @Transactional(readOnly = true)
  public Map<Long, AgentOffline> of(Collection<Long> userIds) {
    if (userIds.isEmpty()) {
      return Map.of();
    }
    Set<Long> external = userRepository.findExternalAgentIds(userIds);
    if (external.isEmpty()) {
      return Map.of();
    }
    Map<Long, LastSeen> lastSeen = agentConnectionRepository.findLastSeen(external);
    Map<Long, AgentOffline> result = new HashMap<>();
    for (Long id : external) {
      AgentOffline offline = AiAgentStatusService.offlineOf(lastSeen.get(id));
      if (offline.offline()) {
        result.put(id, offline);
      }
    }
    return result;
  }
}
