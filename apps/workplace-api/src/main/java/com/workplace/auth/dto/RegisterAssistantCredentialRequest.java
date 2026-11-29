package com.workplace.auth.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;

/**
 * 개인 비서 자격증명 등록/교체 요청 — provider 생략 시 anthropic(하위호환 기본). 형태는 {@link
 * ProviderCredentialRegisterRequest} 와 동일(관리자/개인 엔드포인트 분리 컨벤션 유지).
 */
public record RegisterAssistantCredentialRequest(
    String provider,
    @Size(min = 32, max = 2048) String token,
    @Valid ProviderConfig providerConfig,
    // assistant_config.model 에 저장된다 — 폭(64)을 넘으면 409 대신 400(WP-823).
    @Size(max = 64) String model,
    @Size(max = 80) String label,
    // WP-1496: Anthropic 워크스페이스 ID(선택, 모든 Claude 토큰) — 형식 검증은 서비스(AnthropicKeys).
    String workspaceId,
    // WP-2174: Gen:iA 로그인 메타(선택) — 있으면 자격증명 행에 기록하고 상태에 노출, 없으면 NULL.
    @Valid GeniaLoginMeta geniaLogin) {

  /**
   * geniaLogin 없는 기존 등록 payload(하위호환) — 로그인 메타를 보내지 않는 기존 호출부·테스트가 그대로 쓴다. geniaLogin 은 선택 필드라 생략하면
   * 메타 셋이 NULL 로 기록된다.
   */
  public RegisterAssistantCredentialRequest(
      String provider,
      String token,
      ProviderConfig providerConfig,
      String model,
      String label,
      String workspaceId) {
    this(provider, token, providerConfig, model, label, workspaceId, null);
  }

  /** 토큰·provider config 원문이 로그에 새지 않게 provider·label 만 싣는다. */
  @Override
  public String toString() {
    return "RegisterAssistantCredentialRequest[provider=" + provider + ", label=" + label + "]";
  }
}
