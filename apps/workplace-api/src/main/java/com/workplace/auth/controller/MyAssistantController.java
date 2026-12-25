package com.workplace.auth.controller;

import com.workplace.auth.dto.AssistantStatusResponse;
import com.workplace.auth.dto.RegisterAssistantCredentialRequest;
import com.workplace.auth.dto.UpdateAssistantNameRequest;
import com.workplace.auth.dto.UpdateAssistantSettingsRequest;
import com.workplace.auth.service.PersonalAssistantService;
import com.workplace.global.security.RequireWebSession;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

/**
 * 로그인한 본인의 개인 비서 self-service 엔드포인트. 권한 체크 없음(누구나 자기 비서만 관리, 자격 등록만 웹 로그인 전용) — callerId 는 인증
 * principal(Long) 에서 가져온다.
 */
@RestController
@RequestMapping("/api/v1/users/me/assistant")
@RequiredArgsConstructor
public class MyAssistantController {

  private final PersonalAssistantService service;
  private final ObjectMapper objectMapper;

  /** 개인 비서 상태 조회(미설정이면 configured=false). */
  @GetMapping
  public AssistantStatusResponse status(@AuthenticationPrincipal Long callerId) {
    return service.getStatus(callerId);
  }

  /**
   * 자격증명 등록/교체 — 최초 등록 시 개인 AGENT 자동 생성. provider 생략 시 anthropic(하위호환). anthropic 은 token, opencode
   * 는 providerConfig(+model 필수)를 사용하며 형태 검증은 서비스 계층에서 수행한다.
   *
   * <p>WP-3587: 살아 있는 웹 로그인에서만 — 관리자용 AI 자격 등록과 같은 기준이다. 토큰을 회수해도 그것으로 바꾼 자격은 남으므로 끊긴 로그인은 401, 개인
   * API 토큰·AI 키는 403.
   */
  @RequireWebSession
  @PutMapping("/credential")
  public ResponseEntity<Void> registerCredential(
      @AuthenticationPrincipal Long callerId,
      @Valid @RequestBody RegisterAssistantCredentialRequest req) {
    String provider = ProviderCredentialSecrets.resolveProvider(req.provider());
    // 개인 비서는 기본 실행 방식이라 로그인 정보 계정을 쓸 수 없다 — loginInfo 칸이 없고, genia·chatgpt 로 오면 서비스가 400 으로 막는다.
    String secret =
        ProviderCredentialSecrets.resolveSecret(
            objectMapper, provider, req.token(), req.providerConfig(), null);
    // WP-1496: Anthropic 워크스페이스 ID(선택) — 검증·등록 확인은 서비스가 한다.
    // WP-2174: geniaLogin(선택) — 웹이 Gen:iA 로그인 성공 응답에서 받은 이메일·만료일을 함께 보내면 자격증명 메타로 기록한다.
    service.registerCredential(
        callerId, provider, secret, req.label(), req.model(), req.workspaceId(), req.geniaLogin());
    return ResponseEntity.noContent().build();
  }

  /** 모델/생각 깊이/추천 모델 변경 — 보낸 필드만 바꾸고, 명시적 null 은 디폴트(추천 모델은 자동)로 되돌림(WP-139). */
  @PutMapping("/settings")
  public ResponseEntity<Void> updateSettings(
      @AuthenticationPrincipal Long callerId,
      @Valid @RequestBody UpdateAssistantSettingsRequest req) {
    service.updateSettings(callerId, req);
    return ResponseEntity.noContent().build();
  }

  /** 개인 비서 표시 이름 변경 — 본인만(설정/모델과 분리된 전용 엔드포인트). */
  @PutMapping("/name")
  public ResponseEntity<Void> updateName(
      @AuthenticationPrincipal Long callerId, @Valid @RequestBody UpdateAssistantNameRequest req) {
    service.updateName(callerId, req.name());
    return ResponseEntity.noContent().build();
  }

  /** 개인 비서 해제(토큰 revoke + FK null). */
  @DeleteMapping
  public ResponseEntity<Void> disable(@AuthenticationPrincipal Long callerId) {
    service.disable(callerId);
    return ResponseEntity.noContent().build();
  }
}
