package com.workplace.calendar.outbound;

import com.workplace.calendar.config.HolidayProperties;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import lombok.RequiredArgsConstructor;
import org.springframework.web.client.RestClient;

/**
 * 특일 정보 서비스(getRestDeInfo) 호출 클라이언트. 해당 연도의 공휴일 응답 본문(JSON 문자열)만 돌려주고 해석은 {@link KasiHolidayParser}
 * 가 맡는다. 실패는 RestClient 예외로 그대로 던진다 — 호출자가 로그에 예외 메시지·URL 을 쓰지 않아야 한다(서비스 키가 들어 있다).
 */
@RequiredArgsConstructor
public class KasiHolidayClient {
  private final RestClient client;
  private final HolidayProperties props;

  /** 그 해의 특일(공휴일) 응답 본문을 가져온다. */
  public String fetchYear(int year) {
    URI uri =
        URI.create(
            props.baseUrl()
                + "/getRestDeInfo?serviceKey="
                + keyParam()
                + "&solYear="
                + year
                + "&numOfRows=100&_type=json");
    // URI 객체로 넘겨 RestClient 가 다시 인코딩하지 않게 한다(이중 인코딩 방지).
    return client.get().uri(uri).retrieve().body(String.class);
  }

  /**
   * 서비스 키를 쿼리 값으로 만든다. 공공데이터포털 「Encoding 키」는 이미 퍼센트 인코딩돼 있으니(% 포함) 그대로 쓰고, 「Decoding 키」(원문)는 인코딩한다.
   */
  private String keyParam() {
    String key = props.serviceKey();
    return key.contains("%") ? key : URLEncoder.encode(key, StandardCharsets.UTF_8);
  }
}
