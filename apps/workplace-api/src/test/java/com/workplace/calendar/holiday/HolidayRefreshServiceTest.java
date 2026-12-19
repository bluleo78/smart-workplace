package com.workplace.calendar.holiday;

import static com.workplace.jooq.Tables.PUBLIC_HOLIDAY;
import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import com.workplace.support.IntegrationTestBase;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.web.client.RestClient;

/** 특일 정보 갱신 서비스 — 가짜 HTTP 서버로 연도별 교체·부분 실패·빈 응답·키 비노출을 확인한다. 끝에 2026·2027 을 기본 행으로 되돌린다. */
@ExtendWith(OutputCaptureExtension.class)
class HolidayRefreshServiceTest extends IntegrationTestBase {
  @Autowired HolidayRepository repo;
  @Autowired DSLContext dsl;

  private HttpServer server;
  private final AtomicInteger calls = new AtomicInteger();
  private final List<String> queries = new CopyOnWriteArrayList<>();

  /** 연도 -> {상태, 본문}. */
  private final java.util.Map<String, String[]> byYear =
      new java.util.concurrent.ConcurrentHashMap<>();

  private List<Holiday> default2026;
  private List<Holiday> default2027;

  @BeforeEach
  void start() throws IOException {
    default2026 = repo.findBetween(LocalDate.of(2026, 1, 1), LocalDate.of(2026, 12, 31));
    default2027 = repo.findBetween(LocalDate.of(2027, 1, 1), LocalDate.of(2027, 12, 31));
    server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.createContext(
        "/",
        ex -> {
          calls.incrementAndGet();
          String q = ex.getRequestURI().getRawQuery();
          queries.add(q);
          String year = q.replaceAll(".*solYear=(\\d+).*", "$1");
          String[] r = byYear.getOrDefault(year, new String[] {"500", "err"});
          byte[] b = r[1].getBytes(StandardCharsets.UTF_8);
          ex.getResponseHeaders().add("Content-Type", "application/json");
          ex.sendResponseHeaders(Integer.parseInt(r[0]), b.length);
          ex.getResponseBody().write(b);
          ex.close();
        });
    server.start();
  }

  @AfterEach
  void stopAndRestore() {
    server.stop(0);
    repo.replaceYear(2026, default2026, "DEFAULT");
    repo.replaceYear(2027, default2027, "DEFAULT");
  }

  private HolidayRefreshService service(String key) {
    HolidayProperties props =
        new HolidayProperties(
            key,
            "http://127.0.0.1:" + server.getAddress().getPort() + "/svc",
            Duration.ofSeconds(2),
            Duration.ofSeconds(2));
    return new HolidayRefreshService(
        new KasiHolidayClient(RestClient.create(), props), repo, props);
  }

  private static String item(int date, String name) {
    return "{\"dateKind\":\"01\",\"dateName\":\""
        + name
        + "\",\"isHoliday\":\"Y\",\"locdate\":"
        + date
        + ",\"seq\":1}";
  }

  private static String ok(String... items) {
    return "{\"response\":{\"header\":{\"resultCode\":\"00\",\"resultMsg\":\"NORMAL SERVICE.\"},"
        + "\"body\":{\"items\":{\"item\":["
        + String.join(",", items)
        + "]},\"numOfRows\":100,\"pageNo\":1,\"totalCount\":"
        + items.length
        + "}}}";
  }

  private int count(int year) {
    return dsl.fetchCount(
        PUBLIC_HOLIDAY,
        PUBLIC_HOLIDAY.HOLIDAY_DATE.between(LocalDate.of(year, 1, 1), LocalDate.of(year, 12, 31)));
  }

  @Test
  void noKey_skipsAndKeepsDefault() {
    var result = service("").refresh(2027);

    assertThat(result.skippedNoKey()).isTrue();
    assertThat(result.updated()).isEmpty();
    assertThat(calls.get()).isZero();
    LocalDate d = LocalDate.of(2027, 2, 9);
    assertThat(repo.findBetween(d, d)).hasSize(1);
  }

  @Test
  void success_replacesYear() {
    byYear.put(
        "2027",
        new String[] {
          "200",
          ok(
              item(20270209, "대체공휴일"),
              item(20270206, "설날"),
              item(20270207, "설날"),
              item(20270208, "설날"),
              item(20270303, "임시공휴일"))
        });

    var result = service("KEY").refresh(2027);

    assertThat(result.updated()).containsExactly(2027);
    assertThat(result.failed()).isEmpty();
    LocalDate d = LocalDate.of(2027, 3, 3);
    assertThat(repo.findBetween(d, d))
        .containsExactly(new Holiday(d, "임시공휴일", HolidayKind.TEMPORARY));
    assertThat(count(2027)).isEqualTo(5);
    assertThat(queries).hasSize(1);
    assertThat(queries.get(0))
        .contains("solYear=2027", "_type=json", "numOfRows=100", "serviceKey=KEY");
  }

  @Test
  void partialFailure_keepsFailedYear() {
    byYear.put("2026", new String[] {"500", "boom"});
    byYear.put("2027", new String[] {"200", ok(item(20270101, "신정"))});

    var result = service("KEY").refresh(2026, 2027);

    assertThat(result.failed()).containsExactly(2026);
    assertThat(result.updated()).containsExactly(2027);
    assertThat(count(2026)).isEqualTo(22);
    assertThat(count(2027)).isEqualTo(1);
  }

  @Test
  void emptyResult_keepsYear() {
    byYear.put(
        "2027",
        new String[] {
          "200",
          "{\"response\":{\"header\":{\"resultCode\":\"00\",\"resultMsg\":\"OK\"},"
              + "\"body\":{\"items\":\"\",\"numOfRows\":100,\"pageNo\":1,\"totalCount\":0}}}"
        });

    var result = service("KEY").refresh(2027);

    assertThat(result.updated()).isEmpty();
    assertThat(result.failed()).isEmpty();
    assertThat(count(2027)).isEqualTo(24);
  }

  @Test
  void otherYearItems_areIgnored() {
    byYear.put("2027", new String[] {"200", ok(item(20270101, "신정"), item(20280101, "신정"))});

    service("KEY").refresh(2027);

    assertThat(count(2027)).isEqualTo(1);
    assertThat(count(2028)).isZero();
  }

  @Test
  void failureLog_hasNoKey(CapturedOutput output) {
    byYear.put("2027", new String[] {"500", "boom"});

    var result = service("SECRET-KEY-123").refresh(2027);

    assertThat(result.failed()).containsExactly(2027);
    assertThat(output.getAll()).doesNotContain("SECRET-KEY-123");
    assertThat(output.getAll().split("공휴일 갱신 실패", -1)).hasSize(2);
  }
}
