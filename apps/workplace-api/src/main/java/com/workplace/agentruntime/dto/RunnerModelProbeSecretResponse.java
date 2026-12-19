package com.workplace.agentruntime.dto;

/**
 * runner 가 받은 모델 목록 받기용 로그인 정보 원문(WP-3014).
 *
 * @param id 받기 행 id
 * @param provider 계정 종류({@code gemini})
 * @param payload 계정에 저장된 로그인 정보 JSON 원문(복호화한 것)
 */
public record RunnerModelProbeSecretResponse(long id, String provider, String payload) {

  /** 로그에 원문이 새지 않게 toString 에서 뺀다. */
  @Override
  public String toString() {
    return "RunnerModelProbeSecretResponse[id=" + id + ", provider=" + provider + "]";
  }
}
