package com.workplace.agentruntime.service;

import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * 노드 디스크 알림(WP-2361)이 재는 「지금」 — 넘음 알림 24시간·압박 알림 1시간 되풀이 판정과 알린 시각 기록에 쓴다. 운영은 시스템 시계다.
 *
 * <p>왜 따로 두나: 통합 테스트가 {@code @MockitoSpyBean} 으로 시각만 앞으로 옮겨 「24시간 뒤」·「1시간 뒤」를 실제 대기 없이 결정적으로
 * 만든다({@code WikiShareClock} 과 같은 방식).
 */
@Component
public class AgentNodeDiskClock {

  /** 지금 시각. */
  public Instant now() {
    return Instant.now();
  }
}
