package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * {@link GraphCalendarClient} 단위 테스트.
 *
 * <p>순수 Mockito — IntegrationTestBase 불필요. {@code GraphApiClient} 를 모킹해 페이지네이션·필드 매핑을 검증한다.
 */
class GraphCalendarClientTest {

  /**
   * @odata.nextLink 페이지네이션 2페이지 집계 검증.
   */
  @Test
  void listCalendarView_follows_nextLink_and_aggregates() throws Exception {
    GraphApiClient api = mock(GraphApiClient.class);

    // 1페이지: nextLink 있음, 2페이지: 종료
    String page1 =
        "{\"value\":[{\"id\":\"e1\",\"subject\":\"A\"}],"
            + "\"@odata.nextLink\":\"https://graph.microsoft.com/v1.0/next\"}";
    String page2 = "{\"value\":[{\"id\":\"e2\",\"subject\":\"B\"}]}";

    // 본문을 텍스트로 받는 Prefer 헤더(WP-709)가 첫 페이지·nextLink 페이지 모두에 붙어야 한다
    when(api.get(
            eq("tok"),
            contains("/calendarView"),
            eq(GraphCalendarClient.GraphEventPage.class),
            eq(GraphCalendarClient.BODY_AS_TEXT)))
        .thenReturn(mapPage(page1));
    when(api.get(
            eq("tok"),
            eq("https://graph.microsoft.com/v1.0/next"),
            eq(GraphCalendarClient.GraphEventPage.class),
            eq(GraphCalendarClient.BODY_AS_TEXT)))
        .thenReturn(mapPage(page2));

    GraphCalendarClient client = new GraphCalendarClient(api, MAPPER);
    List<GraphCalendarClient.GraphEvent> events =
        client.listCalendarView(
            "tok",
            "cal1",
            OffsetDateTime.parse("2026-06-01T00:00:00Z"),
            OffsetDateTime.parse("2026-09-01T00:00:00Z"));

    assertThat(events).extracting(GraphCalendarClient.GraphEvent::id).containsExactly("e1", "e2");
  }

  /**
   * WP-709: calendarView 는 본문 전체(body)를 $select 하고 {@code Prefer: outlook.body-content-type="text"}
   * 로 요청하며, 응답의 body.content 를 GraphEvent.body 로 매핑한다(미리보기 255자에 갇히지 않는다).
   */
  @Test
  void listCalendarView_requests_text_body_and_maps_it() throws Exception {
    GraphApiClient api = mock(GraphApiClient.class);
    String page =
        "{\"value\":[{\"id\":\"e1\",\"subject\":\"A\",\"bodyPreview\":\"짧게\","
            + "\"body\":{\"contentType\":\"text\",\"content\":\"긴 본문\\r\\n둘째 줄\"},"
            + "\"seriesMasterId\":\"SM-1\",\"type\":\"occurrence\",\"showAs\":\"oof\"}]}";
    ArgumentCaptor<String> url = ArgumentCaptor.forClass(String.class);
    when(api.get(
            eq("tok"),
            url.capture(),
            eq(GraphCalendarClient.GraphEventPage.class),
            eq(Map.of("Prefer", "outlook.body-content-type=\"text\""))))
        .thenReturn(mapPage(page));

    List<GraphCalendarClient.GraphEvent> events =
        new GraphCalendarClient(api, MAPPER)
            .listCalendarView(
                "tok",
                "cal1",
                OffsetDateTime.parse("2026-06-01T00:00:00Z"),
                OffsetDateTime.parse("2026-09-01T00:00:00Z"));

    assertThat(url.getValue()).contains("bodyPreview,body,");
    // WP-716: 반복 회의 회차의 시리즈 마스터 id 도 받는다(태그를 시리즈에 써 넣기 위해)
    assertThat(url.getValue()).contains(",seriesMasterId");
    assertThat(events.get(0).seriesMasterId()).isEqualTo("SM-1");
    // WP-716 리뷰: 일정 종류도 받는다(써 넣은 뒤 Outlook 이 바꿔 보일 occurrence 행만 고르려고)
    assertThat(url.getValue()).contains(",type");
    assertThat(events.get(0).type()).isEqualTo("occurrence");
    // WP-2928: 표시 형식도 받는다(Outlook 에서 바꾼 바쁨·자리 비움 등을 앱에 반영하려고)
    assertThat(url.getValue()).contains(",showAs");
    assertThat(events.get(0).showAs()).isEqualTo("oof");
    assertThat(events.get(0).body().contentType()).isEqualTo("text");
    assertThat(events.get(0).body().content()).isEqualTo("긴 본문\r\n둘째 줄");
  }

  /** listCalendars 기본 매핑 검증. */
  @Test
  void listCalendars_returns_calendars() throws Exception {
    GraphApiClient api = mock(GraphApiClient.class);

    String page =
        "{\"value\":[{\"id\":\"c1\",\"name\":\"내 캘린더\",\"color\":\"auto\","
            + "\"hexColor\":\"#0078d4\",\"isDefaultCalendar\":true,"
            + "\"owner\":{\"name\":\"나\",\"address\":\"me@test.local\"}}]}";

    ArgumentCaptor<String> url = ArgumentCaptor.forClass(String.class);
    when(api.get(eq("tok"), url.capture(), eq(GraphCalendarClient.GraphCalendarPage.class)))
        .thenReturn(mapCalPage(page));

    GraphCalendarClient client = new GraphCalendarClient(api, MAPPER);
    List<GraphCalendarClient.GraphCalendar> cals = client.listCalendars("tok");

    assertThat(cals).hasSize(1);
    assertThat(cals.get(0).id()).isEqualTo("c1");
    assertThat(cals.get(0).isDefaultCalendar()).isTrue();
    // WP-716 리뷰: 달력 주인 사서함도 받는다(편집 권한으로 공유받은 동료 달력을 가리려고)
    assertThat(url.getValue()).contains(",owner");
    assertThat(cals.get(0).owner().address()).isEqualTo("me@test.local");
  }

  // ── 헬퍼 ────────────────────────────────────────────────────────────────────

  private static final ObjectMapper MAPPER = JsonMapper.builderWithJackson2Defaults().build();

  private GraphCalendarClient.GraphEventPage mapPage(String json) throws Exception {
    return MAPPER.readValue(json, GraphCalendarClient.GraphEventPage.class);
  }

  private GraphCalendarClient.GraphCalendarPage mapCalPage(String json) throws Exception {
    return MAPPER.readValue(json, GraphCalendarClient.GraphCalendarPage.class);
  }
}
