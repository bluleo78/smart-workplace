package com.workplace.agentaccount.controller;

import com.workplace.agentaccount.dto.AgentUsageReportRequest;
import com.workplace.agentaccount.usage.AgentUsageReportService;
import com.workplace.global.security.RequireAgent;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Pod 사용량 보고 API(WP-3042) — Antigravity(Gemini) AI 의 Pod 가 자기 AI 키({@code ak_})로 5시간·주간 사용률을 올린다.
 * 계약은 docs/integrations/agent-runner-api.md.
 *
 * <ul>
 *   <li>AI 키가 아닌 인증(사람 로그인·개인 토큰)은 403 {@code AGENT_ONLY}({@link RequireAgent}).
 *   <li>본문 검증 실패(loginVersion 없음·사용률이 0~100 밖·두 창 모두 없음)는 400.
 *   <li>그 밖엔 늘 204 — 묶인 Gemini 계정의 현재 버전과 맞을 때만 저장하고, 아니면(옛 로그인의 Pod·Gemini 가 아닌 계정·묶음 없음) 저장 없이
 *       204 로 무시해 Pod 가 계정 교체 중의 어긋남으로 실패 신호를 받지 않게 한다.
 * </ul>
 */
@RestController
@RequireAgent
@RequestMapping("/api/v1/agent-runtime/me")
@RequiredArgsConstructor
public class AgentUsageReportController {

  private final AgentUsageReportService service;

  /** 사용량 보고 — 저장 여부와 관계없이 204. */
  @PutMapping("/usage")
  public ResponseEntity<Void> report(
      @AuthenticationPrincipal Long userId, @Valid @RequestBody AgentUsageReportRequest req) {
    service.report(userId, req);
    return ResponseEntity.noContent().build();
  }
}
