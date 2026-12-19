package com.workplace.calendar.outbound;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import com.workplace.calendar.config.HolidayProperties;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestClient;

/** KasiHolidayClient 의 서비스 키 인코딩 분기 — 가짜 서버가 받은 raw query 로 확인한다. */
class KasiHolidayClientTest {

  /** 키로 한 번 호출하고 서버가 받은 raw query 를 돌려준다. */
  private String rawQueryFor(String key) throws Exception {
    AtomicReference<String> seen = new AtomicReference<>();
    HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext(
        "/",
        ex -> {
          seen.set(ex.getRequestURI().getRawQuery());
          byte[] b = "{}".getBytes(StandardCharsets.UTF_8);
          ex.sendResponseHeaders(200, b.length);
          ex.getResponseBody().write(b);
          ex.close();
        });
    server.start();
    try {
      HolidayProperties props =
          new HolidayProperties(
              key,
              "http://127.0.0.1:" + server.getAddress().getPort() + "/svc",
              Duration.ofSeconds(2),
              Duration.ofSeconds(2));
      new KasiHolidayClient(RestClient.create(), props).fetchYear(2027);
    } finally {
      server.stop(0);
    }
    return seen.get();
  }

  @Test
  void alreadyEncodedKey_passesThrough() throws Exception {
    assertThat(rawQueryFor("ab%2Bcd")).contains("serviceKey=ab%2Bcd&");
  }

  @Test
  void decodedKey_isEncoded() throws Exception {
    assertThat(rawQueryFor("a+b/c=")).contains("serviceKey=a%2Bb%2Fc%3D&");
  }
}
