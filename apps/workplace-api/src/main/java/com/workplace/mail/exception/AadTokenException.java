package com.workplace.mail.exception;

import java.util.Set;

/**
 * AAD 토큰 엔드포인트가 2xx 가 아닌 응답을 줬을 때의 오류(WP-2991). {@link MailSyncException} 하위라 기존 호출부 처리는 그대로이고,
 * SharePoint 범위 토큰 발급처럼 「동의가 아직 없음」을 가려야 하는 호출부가 상태·오류 코드·하위 오류를 볼 수 있게 싣는다.
 */
public class AadTokenException extends MailSyncException {

  /** 동의·재로그인이 필요함을 뜻하는 AAD 오류 코드. */
  private static final Set<String> CONSENT_CODES =
      Set.of("consent_required", "interaction_required");

  private final int status;
  private final String errorCode;
  private final String subError;

  /** AAD 가 error_codes 배열이나 설명에 65001(동의 없음)을 실었는지. */
  private final boolean consentCodePresent;

  public AadTokenException(
      int status, String errorCode, String subError, boolean consentCodePresent) {
    super("AAD 토큰 요청 실패: " + status);
    this.status = status;
    this.errorCode = errorCode;
    this.subError = subError;
    this.consentCodePresent = consentCodePresent;
  }

  /** AAD 가 돌려준 HTTP 상태. */
  public int status() {
    return status;
  }

  /** AAD 의 error 값(없으면 null). */
  public String errorCode() {
    return errorCode;
  }

  /** AAD 의 suberror 값(없으면 null). */
  public String subError() {
    return subError;
  }

  /**
   * 사용자 동의가 필요한 실패인지 — error/suberror 가 consent_required·interaction_required 이거나 65001 이 실렸을 때만
   * true. 동의와 무관한 평범한 invalid_grant(AADSTS50173·700082 등)는 false 라 「계정 다시 연결」로 안내된다.
   */
  public boolean isConsentRequired() {
    return consentCodePresent
        || (errorCode != null && CONSENT_CODES.contains(errorCode))
        || (subError != null && CONSENT_CODES.contains(subError));
  }
}
