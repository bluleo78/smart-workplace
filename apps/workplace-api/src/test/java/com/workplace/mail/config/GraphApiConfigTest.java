package com.workplace.mail.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import org.junit.jupiter.api.Test;

/** Graph HttpClient 구성(WP-3441). */
class GraphApiConfigTest {

  /** 연결이 맺어지지 않는 서버를 끝없이 기다리지 않는다. */
  @Test
  void httpClient_has_connect_timeout() {
    assertThat(GraphApiConfig.httpClient().connectTimeout()).contains(Duration.ofSeconds(10));
  }
}
