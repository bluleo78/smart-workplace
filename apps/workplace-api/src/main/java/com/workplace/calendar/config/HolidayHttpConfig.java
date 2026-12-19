package com.workplace.calendar.config;

import com.workplace.calendar.outbound.KasiHolidayClient;
import com.workplace.global.outbound.OutboundJson;
import org.springframework.boot.http.client.ClientHttpRequestFactoryBuilder;
import org.springframework.boot.http.client.HttpClientSettings;
import org.springframework.boot.http.client.HttpRedirects;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.client.RestClient;

/** 특일 정보 클라이언트 빈 구성(WP-3032). 타임아웃을 설정에서 받고 리다이렉트는 따라가지 않는다(서비스 키가 든 요청이 다른 주소로 새지 않게). */
@Configuration
public class HolidayHttpConfig {

  /** 특일 정보 서비스 클라이언트. */
  @Bean
  KasiHolidayClient kasiHolidayClient(
      HolidayProperties props, ClientHttpRequestFactoryBuilder<?> factoryBuilder) {
    var settings =
        HttpClientSettings.defaults()
            .withConnectTimeout(props.connectTimeout())
            .withReadTimeout(props.readTimeout())
            .withRedirects(HttpRedirects.DONT_FOLLOW);
    RestClient client =
        OutboundJson.restClientBuilder().requestFactory(factoryBuilder.build(settings)).build();
    return new KasiHolidayClient(client, props);
  }
}
