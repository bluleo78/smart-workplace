package com.workplace.agentaccount.dto;

import java.time.Instant;

/**
 * Gen:iA 브라우저 로그인 진행 상태 응답(WP-1461·WP-2174). code_verifier·state 는 어디에도 싣지 않는다.
 *
 * @param id 진행 id — 상태 조회·취소에 쓴다
 * @param status PENDING(승인 대기)·SUCCEEDED(계정 저장됨)·EXPIRED(시간 지남)·FAILED(실패)
 * @param authorizeUrl 사용자가 새 탭에서 열 로그인 주소 — 대기 중에만 싣는다
 * @param expiresAt 진행 만료 시각 — 같은 필드명에 상태별 의미다. 개인 비서(MY_ASSISTANT) 성공은 토큰이 실린 그 응답에서만 토큰 만료 시각을
 *     싣고(그 뒤부터는 회수된 토큰과 함께 진행 만료), 그 밖은 언제나 진행 만료(WP-2174 리뷰 후속)
 * @param accountId 성공 때 저장된 계정 id(다시 로그인이면 대상 계정 id) — 개인 비서는 없다
 * @param accountEmail 성공 때 로그인한 계정 이메일
 * @param errorMessage 실패 사유(사용자에게 그대로 보일 문구)
 * @param accessToken 개인 비서(MY_ASSISTANT) 성공 때 Gen:iA access token — 첫 응답에 한 번 실려 가고 그 뒤 회수된다. 관리자
 *     진행은 null
 * @param baseURL Gen:iA API 기준 주소(GENIA_SERVER_URL + "/v1") — 웹이 모델 프로브·등록에 그대로 쓴다
 */
public record GeniaLoginResponse(
    String id,
    String status,
    String authorizeUrl,
    Instant expiresAt,
    Long accountId,
    String accountEmail,
    String errorMessage,
    String accessToken,
    String baseURL) {

  /**
   * accessToken 을 마스킹해 로그·예외 메시지에 평문 토큰이 새지 않게 한다(WP-2174 리뷰 Important) — codebase 규약(
   * RegisterAssistantCredentialRequest·AgentAccountRow 등)과 같은 이유다. Jackson 직렬화는 접근자(accessor)를 쓰므로
   * 응답 본문의 accessToken 을 그대로 실어 가는 동작은 바뀌지 않는다.
   *
   * @return accessToken 은 있으면 {@code ***}, 없으면 null — 나머지 필드는 그대로
   */
  @Override
  public String toString() {
    return "GeniaLoginResponse[id="
        + id
        + ", status="
        + status
        + ", authorizeUrl="
        + authorizeUrl
        + ", expiresAt="
        + expiresAt
        + ", accountId="
        + accountId
        + ", accountEmail="
        + accountEmail
        + ", errorMessage="
        + errorMessage
        + ", accessToken="
        + (accessToken == null ? "null" : "***")
        + ", baseURL="
        + baseURL
        + "]";
  }
}
