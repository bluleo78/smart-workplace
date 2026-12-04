package com.workplace.devlink.config;

import com.workplace.global.outbound.InternalHttp;
import java.net.http.HttpClient;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** 이슈 개발 연결(WP-2340) 스프링 빈 구성. */
@Configuration
public class DevLinkConfig {

  /**
   * GitLab 조회용 HTTP 클라이언트.
   *
   * <p>HTTP/1.1 고정(평문 self-hosted GitLab 이 h2c 업그레이드 헤더를 거절하는 것 방지), 연결 5초, 리다이렉트 미추종 — 사용자가 입력한
   * 주소가 내부망으로 우회되거나 토큰 헤더가 다른 호스트로 새는 것을 막는다.
   */
  @Bean
  @Qualifier("gitlabHttpClient")
  public HttpClient devLinkHttpClient() {
    return InternalHttp.httpClientBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  }
}
