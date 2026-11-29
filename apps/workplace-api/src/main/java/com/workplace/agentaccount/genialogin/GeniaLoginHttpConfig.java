package com.workplace.agentaccount.genialogin;

import com.workplace.global.outbound.OutboundJson;
import java.nio.file.Path;
import java.security.KeyStore;
import org.springframework.boot.http.client.ClientHttpRequestFactoryBuilder;
import org.springframework.boot.http.client.HttpClientSettings;
import org.springframework.boot.http.client.HttpRedirects;
import org.springframework.boot.ssl.SslBundle;
import org.springframework.boot.ssl.SslStoreBundle;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.converter.ByteArrayHttpMessageConverter;
import org.springframework.web.client.RestClient;

/**
 * Gen:iA 로그인 클라이언트 빈 구성(WP-1461). 외부 HTTPS RestClient 라 타임아웃을 설정에서 받고 리다이렉트는 따라가지 않는다(검증기·state 가 든
 * 요청이 다른 주소로 새지 않게). caCertFile 이 있으면 기본 신뢰에 사설 CA 를 더한 SSL 번들을 쓴다. RestClient 는 빈으로 노출하지 않는다.
 */
@Configuration
public class GeniaLoginHttpConfig {

  /** 요청 본문에 쓰는 바이트 변환기 — JSON 을 그대로 쓰고(Base64 직렬화 없음) 응답은 바이트로 읽지 않으므로 영향이 없다. */
  private static final ByteArrayHttpMessageConverter RAW_BODY_CONVERTER =
      new ByteArrayHttpMessageConverter();

  /**
   * Gen:iA 로그인 서버용 RestClient 빌더(WP-2174). 요청 본문은 DEBUG 로그에 그대로 찍히지 않게 byte[] 로 보낸다. 그런데 공용 JSON
   * 변환이 byte[] 를 Base64 JSON 문자열로 다시 직렬화하면 Gen:iA 서버가 400 으로 거절한다 — 그래서 바이트를 그대로 쓰는 변환기를 맨 앞에 둔다.
   * 테스트가 빈 구성과 같은 빌더로 요청 모양을 확인할 수 있게 공개해 둔다.
   */
  static RestClient.Builder clientBuilder() {
    return OutboundJson.restClientBuilder()
        .configureMessageConverters(
            converters -> converters.addCustomConverter(RAW_BODY_CONVERTER));
  }

  /** Gen:iA 로그인 서버 클라이언트. */
  @Bean
  GeniaLoginClient geniaLoginClient(
      GeniaLoginProperties props, ClientHttpRequestFactoryBuilder<?> factoryBuilder) {
    var settings =
        HttpClientSettings.defaults()
            .withConnectTimeout(props.connectTimeout())
            .withReadTimeout(props.readTimeout())
            .withRedirects(HttpRedirects.DONT_FOLLOW);
    if (props.caCertFile() != null) {
      KeyStore trust = GeniaTrustStores.withExtraCa(Path.of(props.caCertFile()));
      settings = settings.withSslBundle(SslBundle.of(SslStoreBundle.of(null, null, trust)));
    }
    RestClient client = clientBuilder().requestFactory(factoryBuilder.build(settings)).build();
    return new GeniaLoginClient(client, props.serverUrl(), props.client());
  }
}
