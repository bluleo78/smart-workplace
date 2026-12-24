package com.workplace.mail.config;

import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.outbound.GraphCalendarClient;
import java.net.http.HttpClient;
import java.time.Duration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.ObjectMapper;

/**
 * Graph API 관련 스프링 빈 구성.
 *
 * <p>{@link GraphApiClient} 는 {@code java.net.http.HttpClient} 를 사용하므로 Spring의 RestClient 대신 JDK 내장
 * 클라이언트를 직접 구성한다.
 */
@Configuration
public class GraphApiConfig {

  /**
   * Microsoft Graph API / AAD 토큰 엔드포인트 HTTP 클라이언트 빈.
   *
   * <p>연결 제한 10초를 둔 HttpClient(커넥션풀, HTTP/2 지원)로 생성한다. 요청 타임아웃은 클라이언트 전체가 아니라 {@link
   * GraphApiClient} 가 호출마다 정한다. 테스트에서는 {@code @MockBean GraphApiClient} 로 대체된다.
   */
  @Bean
  public GraphApiClient graphApiClient(ObjectMapper objectMapper, M365GraphProperties props) {
    return new GraphApiClient(httpClient(), objectMapper, props);
  }

  /** Graph·AAD 호출용 HttpClient(WP-3441) — 연결이 맺어지지 않는 서버를 끝없이 기다리지 않게 연결 제한을 둔다. */
  static HttpClient httpClient() {
    return HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
  }

  /**
   * Graph 캘린더 읽기/쓰기 클라이언트 빈.
   *
   * <p>{@link GraphApiClient} 와 {@link ObjectMapper} 를 주입받아 /me/calendars·/calendarView 조회 및 일정
   * 생성·수정·삭제를 담당한다.
   */
  @Bean
  public GraphCalendarClient graphCalendarClient(
      GraphApiClient graphApiClient, ObjectMapper objectMapper) {
    return new GraphCalendarClient(graphApiClient, objectMapper);
  }
}
