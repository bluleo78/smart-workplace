package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.mail.outbound.GraphCalendarClient.GraphAttendeeWrite;
import com.workplace.mail.outbound.GraphCalendarClient.GraphDateTime;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEmail;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEventCreated;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEventWrite;
import com.workplace.mail.outbound.GraphCalendarClient.GraphItemBody;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.json.JsonMapper;

/** GraphCalendarClient 쓰기 경로 단위 테스트 — GraphApiClient 를 모킹해 경로·직렬화를 검증한다. */
class GraphCalendarClientWriteTest {

  private final GraphApiClient api = mock(GraphApiClient.class);
  private final GraphCalendarClient client =
      new GraphCalendarClient(api, JsonMapper.builderWithJackson2Defaults().build());

  private GraphEventWrite timed() {
    return new GraphEventWrite(
        "회의",
        new GraphItemBody("text", "본문"),
        new GraphDateTime("2026-07-10T09:00:00", "UTC"),
        new GraphDateTime("2026-07-10T10:00:00", "UTC"),
        false,
        null,
        null,
        null);
  }

  /** WP-2928 테스트용 — {@link #timed()} 와 같고 showAs 만 지정한 쓰기 페이로드. */
  private GraphEventWrite timedShowAs(String showAs) {
    return new GraphEventWrite(
        "회의",
        new GraphItemBody("text", "본문"),
        new GraphDateTime("2026-07-10T09:00:00", "UTC"),
        new GraphDateTime("2026-07-10T10:00:00", "UTC"),
        false,
        null,
        null,
        showAs);
  }

  @Test
  void createEvent_posts_to_calendar_events_and_returns_id() {
    when(api.post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            org.mockito.ArgumentMatchers.anyString(),
            eq(GraphEventCreated.class)))
        .thenReturn(new GraphEventCreated("NEW1"));
    String id = client.createEvent("tok", "gcal", timed());
    assertThat(id).isEqualTo("NEW1");

    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api)
        .post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            json.capture(),
            eq(GraphEventCreated.class));
    // 직렬화 JSON 에 핵심 필드 포함 — dateTime/timeZone 분리·isAllDay
    assertThat(json.getValue()).contains("\"subject\":\"회의\"");
    assertThat(json.getValue()).contains("\"dateTime\":\"2026-07-10T09:00:00\"");
    assertThat(json.getValue()).contains("\"timeZone\":\"UTC\"");
    assertThat(json.getValue()).contains("\"isAllDay\":false");
  }

  /**
   * 본문/장소 없는 일정 직렬화 — body/location 이 null 이면 JSON 키 자체를 생략해야 한다. Graph 는 {@code "body": null} 을
   * 400 ErrorInvalidRequest 로 거부하므로(라이브 스모크 적발), {@code @JsonInclude(NON_NULL)} 동작을 고정한다.
   */
  @Test
  void createEvent_omits_null_body_and_location() {
    GraphEventWrite noBodyNoLocation =
        new GraphEventWrite(
            "[스모크] 시각 일정 생성",
            null, // body 없음
            new GraphDateTime("2026-06-29T01:51:00", "UTC"),
            new GraphDateTime("2026-06-29T02:51:00", "UTC"),
            false,
            null, // location 없음
            null,
            null); // attendees 없음
    when(api.post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            org.mockito.ArgumentMatchers.anyString(),
            eq(GraphEventCreated.class)))
        .thenReturn(new GraphEventCreated("NEW2"));
    client.createEvent("tok", "gcal", noBodyNoLocation);

    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api)
        .post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            json.capture(),
            eq(GraphEventCreated.class));
    // null 필드 키가 통째로 빠져야 함 — "body":null / "location":null 금지(Graph 400 유발).
    assertThat(json.getValue()).doesNotContain("\"body\"");
    assertThat(json.getValue()).doesNotContain("\"location\"");
    assertThat(json.getValue()).doesNotContain("null");
    // 존재 필드는 정상 직렬화.
    assertThat(json.getValue()).contains("\"subject\":\"[스모크] 시각 일정 생성\"");
    assertThat(json.getValue()).contains("\"isAllDay\":false");
  }

  /** WP-2928 — 생성 페이로드에 표시 형식이 showAs 키로 실린다. */
  @Test
  void createEvent_serializes_showAs() {
    when(api.post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            org.mockito.ArgumentMatchers.anyString(),
            eq(GraphEventCreated.class)))
        .thenReturn(new GraphEventCreated("NEW-SA"));
    client.createEvent("tok", "gcal", timedShowAs("free"));

    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api)
        .post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            json.capture(),
            eq(GraphEventCreated.class));
    assertThat(json.getValue()).contains("\"showAs\":\"free\"");
  }

  /** WP-2928 — 수정 PATCH 에도 showAs 가 실리고, 값이 null 이면 키 자체가 빠져 Outlook 의 현재 값을 건드리지 않는다. */
  @Test
  void updateEvent_serializes_showAs_and_omits_it_when_null() {
    client.updateEvent("tok", "EV9", timedShowAs("oof"));
    client.updateEvent("tok", "EV9", timedShowAs(null));

    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api, org.mockito.Mockito.times(2))
        .patch(eq("tok"), eq("/me/events/EV9"), json.capture());
    assertThat(json.getAllValues().get(0)).contains("\"showAs\":\"oof\"");
    assertThat(json.getAllValues().get(1)).doesNotContain("showAs");
  }

  @Test
  void updateEvent_patches_event_path() {
    client.updateEvent("tok", "EV9", timed());
    verify(api).patch(eq("tok"), eq("/me/events/EV9"), org.mockito.ArgumentMatchers.anyString());
  }

  @Test
  void deleteEvent_deletes_event_path() {
    client.deleteEvent("tok", "EV9");
    verify(api).delete("tok", "/me/events/EV9");
  }

  /** 참석자 있는 일정 생성 — attendees 배열이 JSON 에 포함돼야 한다. */
  @Test
  void createEvent_with_attendees_serializes_attendees_array() {
    GraphEventWrite withAttendees =
        new GraphEventWrite(
            "회의",
            new GraphItemBody("text", "본문"),
            new GraphDateTime("2026-07-10T09:00:00", "UTC"),
            new GraphDateTime("2026-07-10T10:00:00", "UTC"),
            false,
            null,
            java.util.List.of(
                new GraphAttendeeWrite(new GraphEmail("이연희", "yh@iacloud.kr"), "required")),
            null);
    when(api.post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            org.mockito.ArgumentMatchers.anyString(),
            eq(GraphEventCreated.class)))
        .thenReturn(new GraphEventCreated("NEW3"));
    client.createEvent("tok", "gcal", withAttendees);

    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api)
        .post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            json.capture(),
            eq(GraphEventCreated.class));
    assertThat(json.getValue()).contains("\"attendees\"");
    assertThat(json.getValue()).contains("\"address\":\"yh@iacloud.kr\"");
    assertThat(json.getValue()).contains("\"type\":\"required\"");
  }

  /** 참석자 없는 일정 생성 — attendees=null 이면 JSON 키 자체를 생략해야 한다. */
  @Test
  void createEvent_without_attendees_omits_attendees_key() {
    when(api.post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            org.mockito.ArgumentMatchers.anyString(),
            eq(GraphEventCreated.class)))
        .thenReturn(new GraphEventCreated("NEW4"));
    client.createEvent("tok", "gcal", timed());
    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api)
        .post(
            eq("tok"),
            eq("/me/calendars/gcal/events"),
            json.capture(),
            eq(GraphEventCreated.class));
    assertThat(json.getValue()).doesNotContain("\"attendees\"");
  }

  /** patchAttendees — attendees-only PATCH 본문에 attendees 만 포함·제목/시각 미포함. */
  @Test
  void patchAttendees_patches_event_with_attendees_only() {
    client.patchAttendees(
        "tok",
        "EV9",
        java.util.List.of(new GraphAttendeeWrite(new GraphEmail("A", "a@x.com"), "required")));
    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api).patch(eq("tok"), eq("/me/events/EV9"), json.capture());
    assertThat(json.getValue()).contains("\"attendees\"");
    assertThat(json.getValue()).contains("\"a@x.com\"");
    // 본문·시각 필드는 보내지 않는다(attendees-only PATCH).
    assertThat(json.getValue()).doesNotContain("\"subject\"");
    assertThat(json.getValue()).doesNotContain("\"start\"");
  }

  /** rsvpFromGraphResponse — Graph 응답 문자열 전체 상태 매핑 검증. */
  @Test
  void rsvpFromGraphResponse_maps_all_states() {
    assertThat(GraphCalendarClient.rsvpFromGraphResponse("accepted")).isEqualTo("ACCEPTED");
    assertThat(GraphCalendarClient.rsvpFromGraphResponse("organizer")).isEqualTo("ACCEPTED");
    assertThat(GraphCalendarClient.rsvpFromGraphResponse("declined")).isEqualTo("DECLINED");
    assertThat(GraphCalendarClient.rsvpFromGraphResponse("tentativelyAccepted"))
        .isEqualTo("TENTATIVE");
    assertThat(GraphCalendarClient.rsvpFromGraphResponse("none")).isEqualTo("NEEDS_ACTION");
    assertThat(GraphCalendarClient.rsvpFromGraphResponse("notResponded")).isEqualTo("NEEDS_ACTION");
    assertThat(GraphCalendarClient.rsvpFromGraphResponse(null)).isEqualTo("NEEDS_ACTION");
  }

  /** 종일 일정 직렬화 무변환 계약 — isAllDay=true 일 때 종료일(half-open end)을 minusDays 하지 않고 그대로 전송해야 한다. */
  @Test
  void createEvent_allDay_serializes_verbatim_no_date_adjustment() {
    GraphEventWrite allDay =
        new GraphEventWrite(
            "워크숍",
            new GraphItemBody("text", ""),
            new GraphDateTime("2026-07-10T00:00:00", "UTC"),
            new GraphDateTime("2026-07-11T00:00:00", "UTC"), // half-open, 그대로
            true,
            null,
            null,
            null);
    when(api.post(
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.anyString(),
            eq(GraphEventCreated.class)))
        .thenReturn(new GraphEventCreated("X1"));
    client.createEvent("tok", "gcal", allDay);
    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api)
        .post(
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            json.capture(),
            eq(GraphEventCreated.class));
    assertThat(json.getValue()).contains("\"isAllDay\":true");
    assertThat(json.getValue()).contains("\"dateTime\":\"2026-07-11T00:00:00\""); // no minusDays
  }

  /**
   * WP-716 — 범주만 바꾸는 부분 PATCH. 본문은 categories 하나뿐이고(제목·시각을 덮지 않게), 마지막 태그를 떼면 빈 배열을 그대로 보내야 Outlook
   * 에서도 범주가 모두 빠진다(키를 생략하면 아무것도 바뀌지 않는다).
   */
  @Test
  void patchCategories_sendsOnlyCategories_includingEmptyList() {
    client.patchCategories("tok", "EVT1", java.util.List.of("ops", "고객사"));
    client.patchCategories("tok", "EVT1", java.util.List.of());

    ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
    verify(api, org.mockito.Mockito.times(2))
        .patch(eq("tok"), eq("/me/events/EVT1"), json.capture());
    assertThat(json.getAllValues())
        .containsExactly("{\"categories\":[\"ops\",\"고객사\"]}", "{\"categories\":[]}");
  }

  /** WP-716 리뷰 — 범주 써 넣기 직전에 일정의 종류·시리즈 마스터 id·범주만 골라 읽는다(바뀐 것만 반영하고 써 넣을 대상을 정하려고). */
  @Test
  void getEventCategoryState_selectsTypeSeriesAndCategories() {
    var state =
        new GraphCalendarClient.GraphEventCategoryState(
            "EVT1", "occurrence", "SM-1", java.util.List.of("ops"));
    when(api.get(
            "tok",
            "/me/events/EVT1?$select=id,type,seriesMasterId,categories",
            GraphCalendarClient.GraphEventCategoryState.class))
        .thenReturn(state);

    assertThat(client.getEventCategoryState("tok", "EVT1")).isEqualTo(state);
  }
}
