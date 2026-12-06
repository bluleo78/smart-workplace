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
 */
class AgentWorkReportAuthMethodTest extends AgentWorkTestSupport {

  @Test
  void jwt_withHeader_isForbiddenWithAuthMethodMessage() {
    var res = putReport(jwtToken, TOOL, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    assertThat(res.getBody())
        .contains("PAT")
        .contains("AI key")
        .doesNotContain("header is required");
  }

  @Test
  void jwt_withoutHeader_isAlsoForbidden() {
    var res = putReport(jwtToken, null, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
  }

  @Test
  void pat_withoutHeader_staysBadRequest() {
    var res = putReport(patToken, null, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody()).contains("X-Agent-Tool header is required");
  }

  @Test
  void aiKey_withoutHeader_staysBadRequest() {
    var res = putReport(akToken, null, Map.of("state", "WORKING"));

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
  }

  @Test
  void pat_withHeader_reports() {
    assertOk(putReport(patToken, TOOL, Map.of("state", "WORKING")));
  }
}
