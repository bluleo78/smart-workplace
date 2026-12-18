package com.workplace.issue;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

/**
 * AI 작업 보고(PUT /agent-work)의 인증 방식별 거절 사유(WP-2454).
 *
 * <p>X-Agent-Tool 은 PAT·AI 키 필터만 읽는다. 브라우저 JWT 는 헤더를 보내도 무시되므로 「헤더 필요」 400 이 아니라 인증 방식을 밝히는 403 이어야
 * 하고, 토큰 인증에서 헤더를 빼먹은 경우만 400 을 유지한다.
 *
 * <p>WP-2968: 두 거절 문구를 한국어로 바꾼다. 문구 단언으로 확인한다.
 */
class AgentWorkReportAuthMethodTest extends AgentWorkTestSupport {

  /** 브라우저 세션 거절(403) 문구 — 응답이 이 글자 그대로인지 본다(WP-2968). */
  private static final String AUTH_METHOD_MESSAGE =
      "AI 작업 보고는 PAT(swp_) 또는 AI 키(ak_)로만 보낼 수 있습니다 — 브라우저 세션에서는 X-Agent-Tool 헤더를 읽지 않습니다.";

  /** 토큰 인증에서 헤더를 빠뜨린 거절(400) 문구(WP-2968). */
  private static final String TOOL_REQUIRED_MESSAGE = "X-Agent-Tool 헤더(수행 도구)가 필요합니다.";

  @Test
  void jwt_withHeader_isForbiddenWithAuthMethodMessage() {
    var res = putReport(jwtToken, TOOL, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    assertThat(res.getBody())
        .contains(AUTH_METHOD_MESSAGE)
        .doesNotContain("header is required")
        .doesNotContain("can only be sent");
  }

  @Test
  void jwt_withoutHeader_isAlsoForbidden() {
    var res = putReport(jwtToken, null, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    assertThat(res.getBody()).contains(AUTH_METHOD_MESSAGE);
  }

  @Test
  void pat_withoutHeader_staysBadRequest() {
    var res = putReport(patToken, null, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody()).contains(TOOL_REQUIRED_MESSAGE);
  }

  @Test
  void aiKey_withoutHeader_staysBadRequest() {
    var res = putReport(akToken, null, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody()).contains(TOOL_REQUIRED_MESSAGE);
  }

  @Test
  void pat_withHeader_reports() {
    assertOk(putReport(patToken, TOOL, Map.of("state", "WORKING")));
  }
}
