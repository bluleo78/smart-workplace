package com.workplace.calendar.holiday;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 특일 정보(공공데이터포털 한국천문연구원 특일 정보 서비스) 연결 설정(workplace.holiday.kasi, WP-3032). 누락된 값은 기본값으로 보정한다.
 *
 * @param serviceKey 공공데이터포털 서비스 키. 비어 있으면 갱신을 건너뛰고 기본 표를 쓴다. 로그에 절대 남기지 않는다
 * @param baseUrl 서비스 기준 주소(끝 {@code /} 제거)
 * @param connectTimeout 연결 타임아웃
 * @param readTimeout 응답 타임아웃
 */
@ConfigurationProperties("workplace.holiday.kasi")
public record HolidayProperties(
    String serviceKey, String baseUrl, Duration connectTimeout, Duration readTimeout) {

  /** 누락된 값을 기본값으로 채우고 baseUrl 끝의 슬래시를 없앤다(경로 이어 붙일 때 이중 슬래시 방지). */
  public HolidayProperties {
    if (serviceKey == null || serviceKey.isBlank()) serviceKey = "";
    else serviceKey = serviceKey.strip();
    if (baseUrl == null || baseUrl.isBlank())
      baseUrl = "https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService";
    while (baseUrl.endsWith("/")) baseUrl = baseUrl.substring(0, baseUrl.length() - 1);
    if (connectTimeout == null) connectTimeout = Duration.ofSeconds(5);
    if (readTimeout == null) readTimeout = Duration.ofSeconds(10);
  }

  /** 로그·예외에 객체가 찍혀도 서비스 키가 새지 않게 가린다(없으면 "(없음)", 있으면 "****"). */
  @Override
  public String toString() {
    return "HolidayProperties[serviceKey="
        + (serviceKey.isEmpty() ? "(없음)" : "****")
        + ", baseUrl="
        + baseUrl
        + ", connectTimeout="
        + connectTimeout
        + ", readTimeout="
        + readTimeout
        + "]";
  }

  /** 서비스 키가 설정돼 있는지. */
  public boolean hasServiceKey() {
    return !serviceKey.isEmpty();
  }
}
