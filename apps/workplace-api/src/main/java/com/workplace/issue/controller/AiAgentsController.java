package com.workplace.issue.controller;

import com.workplace.issue.dto.AgentAvailabilityResponse;
import com.workplace.issue.dto.AiAgentStatusResponse;
import com.workplace.issue.service.AgentAvailabilityService;
import com.workplace.issue.service.AiAgentStatusService;
import java.util.Arrays;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 내 작업 › AI 위임 작업 「AI별」 보기(WP-1201). AI 마다 연결 여부·열린 작업·동시 진행 자리 수. 인증만 필요 — AI 위임 작업 목록과 같이 작업은
 * 호출자가 볼 수 있는 이슈만 싣는다.
 */
@RestController
@RequiredArgsConstructor
public class AiAgentsController {

  private final AiAgentStatusService aiAgentStatusService;
  private final AgentAvailabilityService agentAvailabilityService;

  /** GET /api/v1/me/ai-agents?scope=MINE|ALL — 기본 MINE(나와 관련). */
  @GetMapping("/api/v1/me/ai-agents")
  public ResponseEntity<AiAgentStatusResponse> list(
      Authentication auth, @RequestParam(defaultValue = "MINE") String scope) {
    return ResponseEntity.ok(aiAgentStatusService.list((Long) auth.getPrincipal(), scope));
  }

  /**
   * GET /api/v1/ai-agents/availability?usernames=a,b — 후보 AI 의 접속·런타임·자리·진행 중 작업 수와 배정 가능
   * 판정(WP-2247). 1~50명, 인증만 필요(AI 키·사람 토큰 모두).
   */
  @GetMapping("/api/v1/ai-agents/availability")
  public ResponseEntity<AgentAvailabilityResponse> availability(
      @RequestParam(required = false) String usernames) {
    // 쉼표 뒤 빈 조각까지 살려(limit -1) 서비스가 공백·빈 값을 한 곳에서 걸러내게 한다.
    List<String> names = usernames == null ? List.of() : Arrays.asList(usernames.split(",", -1));
    return ResponseEntity.ok(agentAvailabilityService.get(names));
  }
}
