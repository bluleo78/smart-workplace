package com.workplace.mail.exception;

import java.util.Locale;
import java.util.Set;

/**
 * Graph API 가 2xx 가 아닌 HTTP 상태로 응답했을 때의 동기화 오류(WP-2030). {@link MailSyncException} 의 하위라 기존 처리는
 * 그대로이고, 호출부가 상태 코드(예: delta 의 $expand 거부 400)를 보고 한 번 다시 시도할 수 있게 상태를 싣는다. WP-2625 5회차: 만료된 delta
 * 커서(syncStateNotFound 등)를 가릴 수 있게 Graph 오류 코드(error.code)도 싣는다.
 */
public class GraphHttpException extends MailSyncException {

  /**
   * 만료된 delta 커서를 뜻하는 Graph 오류 코드(소문자로 비교, WP-2625 5회차 /code-review 3) — 410 이 아니라 400 에 이 코드로 알리기도
   * 한다.
   */
  private static final Set<String> EXPIRED_CURSOR_CODES =
      Set.of(
          "syncstatenotfound", "resyncrequired", "syncstateinvalid", "errorinvalidsyncstatedata");

  /**
   * 대상이 없음을 뜻하는 Graph 오류 코드(소문자로 비교, WP-2988). ErrorInvalidIdMalformed 는 우리 쪽 URL·id 문제일 수도 있어
   * "없음"으로 보지 않는다(예상한 없음이 아니라 오류 로그로 남긴다).
   */
  private static final Set<String> NOT_FOUND_CODES = Set.of("erroritemnotfound");

  private final int status;

  /** Graph 응답의 error.code(없으면 null). */
  private final String errorCode;

  public GraphHttpException(int status) {
    this(status, null);
  }

  public GraphHttpException(int status, String errorCode) {
    super("Graph API 호출 실패: " + status);
    this.status = status;
    this.errorCode = errorCode;
  }

  /** Graph 가 돌려준 HTTP 상태 코드. */
  public int status() {
    return status;
  }

  /** Graph 가 돌려준 오류 코드(error.code). 응답에 없거나 읽지 못하면 null. */
  public String errorCode() {
    return errorCode;
  }

  /**
   * 대상이 없다는 응답인지(WP-2988) — 404 이거나, 상태와 상관없이 오류 코드가 ErrorItemNotFound(대소문자 무시)면 true.
   * ErrorInvalidIdMalformed 는 "모름"이라 false 다.
   */
  public boolean isNotFound() {
    return status == 404
        || (errorCode != null && NOT_FOUND_CODES.contains(errorCode.toLowerCase(Locale.ROOT)));
  }

  /**
   * 다시 하면 풀릴 수 있는 응답인지(WP-2988 리뷰 후속) — 5xx(서버 장애)와 408 요청 시간 초과·409 충돌·423 잠김·425 너무 이름·429 호출
   * 제한이면 true. 그 밖의 4xx(400·403·404 등)는 같은 요청을 다시 해도 같은 답이라 false 다.
   */
  @Override
  public boolean isTransient() {
    return status >= 500
        || status == 408
        || status == 409
        || status == 423
        || status == 425
        || status == 429;
  }

  /**
   * 만료된 delta 커서 응답인지(WP-2625 5회차 지적 2·/code-review 3) — 410 Gone 이거나, 상태와 상관없이 오류 코드가 {@link
   * #EXPIRED_CURSOR_CODES} 가운데 하나(대소문자 무시)면 true. 만료면 호출부가 커서를 비우고 처음 범위부터 다시 받는다.
   */
  public boolean isExpiredCursor() {
    return status == 410
        || (errorCode != null && EXPIRED_CURSOR_CODES.contains(errorCode.toLowerCase(Locale.ROOT)));
  }
}
