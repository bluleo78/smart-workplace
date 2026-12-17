package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEvent;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** WP-2988: GraphCalendarClient.getEvent 단위 테스트 — 달력 경로와 "없음" 판정을 검증한다. */
class GraphCalendarClientGetEventTest {

  private final GraphApiClient api = mock(GraphApiClient.class);
  private final GraphCalendarClient client =
      new GraphCalendarClient(api, JsonMapper.builderWithJackson2Defaults().build());

  private void stubThrows(GraphHttpException e) {
    when(api.get(eq("tok"), anyString(), eq(GraphEvent.class), any(), eq(true))).thenThrow(e);
  }

  @Test
  void notFound404_returnsEmpty() {
    stubThrows(new GraphHttpException(404));
    assertThat(client.getEvent("tok", "cal", "evt")).isEmpty();
  }

  @Test
  void invalidIdMalformed400_propagates() {
    stubThrows(new GraphHttpException(400, "errorinvalididmalformed"));
    assertThatThrownBy(() -> client.getEvent("tok", "cal", "evt"))
        .isInstanceOf(GraphHttpException.class);
  }

  @Test
  void itemNotFoundCode_returnsEmpty() {
    stubThrows(new GraphHttpException(403, "ErrorItemNotFound"));
    assertThat(client.getEvent("tok", "cal", "evt")).isEmpty();
  }

  @Test
  void serverError500_propagates() {
    stubThrows(new GraphHttpException(500));
    assertThatThrownBy(() -> client.getEvent("tok", "cal", "evt"))
        .isInstanceOf(GraphHttpException.class);
  }

  private void stubCalendarOf(String calendarId) {
    when(api.get(eq("tok"), contains("/calendar?"), eq(JsonNode.class), any(), eq(true)))
        .thenReturn(
            JsonMapper.builderWithJackson2Defaults()
                .build()
                .createObjectNode()
                .put("id", calendarId));
  }

  @Test
  void ok_returnsEventFromCalendarPath() {
    GraphEvent evt = mock(GraphEvent.class);
    when(api.get(eq("tok"), anyString(), eq(GraphEvent.class), any(), eq(true))).thenReturn(evt);
    stubCalendarOf("cal");

    Optional<GraphEvent> got = client.getEvent("tok", "cal", "evt");

    assertThat(got).containsSame(evt);
    ArgumentCaptor<String> url = ArgumentCaptor.forClass(String.class);
    org.mockito.Mockito.verify(api)
        .get(eq("tok"), url.capture(), eq(GraphEvent.class), any(), eq(true));
    assertThat(url.getValue()).startsWith("/me/calendars/cal/events/evt");
  }

  @Test
  void otherCalendar_returnsEmpty() {
    GraphEvent evt = mock(GraphEvent.class);
    when(api.get(eq("tok"), anyString(), eq(GraphEvent.class), any(), eq(true))).thenReturn(evt);
    stubCalendarOf("other-cal");

    assertThat(client.getEvent("tok", "cal", "evt")).isEmpty();
  }

  @Test
  void idsWithSlashAndPlus_areEncodedInUrls() {
    GraphEvent evt = mock(GraphEvent.class);
    when(api.get(eq("tok"), anyString(), eq(GraphEvent.class), any(), eq(true))).thenReturn(evt);
    stubCalendarOf("c/a+l=");

    assertThat(client.getEvent("tok", "c/a+l=", "e/v+t=")).isPresent();

    ArgumentCaptor<String> url = ArgumentCaptor.forClass(String.class);
    org.mockito.Mockito.verify(api)
        .get(eq("tok"), url.capture(), eq(GraphEvent.class), any(), eq(true));
    assertThat(url.getValue()).startsWith("/me/calendars/c%2Fa%2Bl%3D/events/e%2Fv%2Bt%3D?");
    org.mockito.Mockito.verify(api)
        .get(
            eq("tok"),
            eq("/me/events/e%2Fv%2Bt%3D/calendar?$select=id"),
            eq(JsonNode.class),
            any(),
            eq(true));
  }

  /** WP-2990: 소속 확인 없는 단건 조회 — 첫 GET 이 일정을 주면 /calendar? 를 부르지 않고 그대로 돌려준다. */
  @Test
  void sharedCalendarEvent_skipsMembershipCheck() {
    GraphEvent evt = mock(GraphEvent.class);
    when(api.get(eq("tok"), anyString(), eq(GraphEvent.class), any(), eq(true))).thenReturn(evt);

    assertThat(client.getSharedCalendarEvent("tok", "cal", "evt")).containsSame(evt);

    org.mockito.Mockito.verify(api, org.mockito.Mockito.never())
        .get(
            any(),
            contains("/calendar?"),
            eq(JsonNode.class),
            any(),
            org.mockito.ArgumentMatchers.anyBoolean());
  }

  @Test
  void sharedCalendarEvent_notFound404_returnsEmpty() {
    stubThrows(new GraphHttpException(404));
    assertThat(client.getSharedCalendarEvent("tok", "cal", "evt")).isEmpty();
  }

  @Test
  void sharedCalendarEvent_serverError_propagates() {
    stubThrows(new GraphHttpException(500));
    assertThatThrownBy(() -> client.getSharedCalendarEvent("tok", "cal", "evt"))
        .isInstanceOf(GraphHttpException.class);
  }

  /** 첫 GET 은 일정을 찾고, 소속 확인(/calendar?)은 주어진 HTTP 상태로 실패하게 둔다. */
  private void stubFoundThenOwnerCheckFails(int status) {
    when(api.get(eq("tok"), anyString(), eq(GraphEvent.class), any(), eq(true)))
        .thenReturn(mock(GraphEvent.class));
    when(api.get(eq("tok"), contains("/calendar?"), eq(JsonNode.class), any(), eq(true)))
        .thenThrow(new GraphHttpException(status));
  }

  /**
   * 소속 확인의 404·400·403 은 "이 달력에 있다고 확인하지 못함" — 빈 값으로 옛 동작(지움)을 따른다. 지운 편지함에 남아 달력 경로로 읽히는 일정이 매번
   * 보호돼 Works 에 영영 남지 않게 한다(WP-2988 리뷰).
   */
  @ParameterizedTest
  @ValueSource(ints = {404, 400, 403})
  void ownerCheck4xx_returnsEmpty(int status) {
    stubFoundThenOwnerCheckFails(status);
    assertThat(client.getEvent("tok", "cal", "evt")).isEmpty();
  }

  /** 소속 확인의 401·429·503·408·423 은 "모름" — 예외를 그대로 던져 호출부가 그 일정을 지우지 않고 남기게 한다(WP-2988 리뷰). */
  @ParameterizedTest
  @ValueSource(ints = {401, 429, 503, 408, 423})
  void ownerCheckAuthThrottleOrServerError_propagates(int status) {
    stubFoundThenOwnerCheckFails(status);
    assertThatThrownBy(() -> client.getEvent("tok", "cal", "evt"))
        .isInstanceOf(GraphHttpException.class)
        .satisfies(e -> assertThat(((GraphHttpException) e).status()).isEqualTo(status));
  }

  /** WP-2990 리뷰 후속: /me 응답에서 mail·UPN 과 SMTP 별칭만 모으고 X500 등은 버린다. */
  @Test
  void myMailboxAddresses_collectsMailUpnAndSmtpAliases() {
    JsonNode me =
        JsonMapper.builderWithJackson2Defaults()
            .build()
            .readTree(
                "{\"mail\":\"me@corp.test\",\"userPrincipalName\":\"me@corp.onmicrosoft.test\","
                    + "\"proxyAddresses\":[\"SMTP:me@corp.test\",\"smtp:alias@corp.test\","
                    + "\"X500:/o=ExchangeLabs/cn=me\",\"smtp: \"]}");
    when(api.get(
            eq("tok"), eq("/me?$select=mail,userPrincipalName,proxyAddresses"), eq(JsonNode.class)))
        .thenReturn(me);

    assertThat(client.getMyMailboxAddresses("tok"))
        .containsExactly("me@corp.test", "me@corp.onmicrosoft.test", "alias@corp.test");
  }

  @Test
  void myMailboxAddresses_error_propagates() {
    when(api.get(eq("tok"), anyString(), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(403));
    assertThatThrownBy(() -> client.getMyMailboxAddresses("tok"))
        .isInstanceOf(GraphHttpException.class);
  }
}
