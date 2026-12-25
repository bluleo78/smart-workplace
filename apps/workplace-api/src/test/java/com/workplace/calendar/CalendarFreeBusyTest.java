package com.workplace.calendar;

import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.EditScope;
import com.workplace.calendar.service.CalendarEventService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.LongStream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-3170: 참석자 바쁨 조회(GET /api/v1/calendar/free-busy) — 대상 사용자 B 의 일정이 구간·kind 로만 나오는지, 제외
 * 규칙(거절·free·끊긴 계정·excludeEventId)·다른 테넌트/없는 사용자 생략·입력 검증(400)을 HTTP 수준에서 확인한다.
 */
@Transactional
class CalendarFreeBusyTest extends IntegrationTestBase {

  private static final JsonMapper JSON = JsonMapper.builderWithJackson2Defaults().build();
  private static final OffsetDateTime DAY = OffsetDateTime.parse("2026-12-22T00:00:00Z");
  private static final OffsetDateTime NEXT_DAY = DAY.plusDays(1);

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired CalendarEventService service;

  long me;
  long b;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    me = withMembership(TestFixtures.createHuman(dsl));
    b = withMembership(TestFixtures.createHuman(dsl));
  }

  /** calendar:read 권한을 가진 호출자 요청(요청마다 테넌트를 되돌려 놓는다). */
  private RequestPostProcessor asMe() {
    RequestPostProcessor auth =
        authentication(
            new UsernamePasswordAuthenticationToken(
                me, "n/a", List.of(new SimpleGrantedAuthority("calendar:read"))));
    return req -> {
      TenantContext.set(1L);
      return auth.postProcessRequest(req);
    };
  }

  /** 12/22 의 [startHour, endHour) UTC 일정을 owner 소유로 만든다. */
  private long event(long owner, int startHour, int endHour, String showAs, List<Long> attendees) {
    return eventFull(
        owner,
        "회의",
        null,
        DAY.plusHours(startHour),
        DAY.plusHours(endHour),
        null,
        showAs,
        attendees);
  }

  private long eventFull(
      long owner,
      String title,
      String location,
      OffsetDateTime s,
      OffsetDateTime e,
      String rrule,
      String showAs,
      List<Long> attendees) {
    return service
        .create(
            owner,
            new CalendarEventRequest(
                title, null, s, e, false, location, null, null, rrule, attendees, null, null,
                showAs, null))
        .id();
  }

  private String url(String userIds, OffsetDateTime from, OffsetDateTime to, Long exclude) {
    return "/api/v1/calendar/free-busy?userIds="
        + userIds
        + "&from="
        + from
        + "&to="
        + to
        + (exclude == null ? "" : "&excludeEventId=" + exclude);
  }

  private String body(String userIds, OffsetDateTime from, OffsetDateTime to, Long exclude)
      throws Exception {
    return mvc.perform(get(url(userIds, from, to, exclude)).with(asMe()))
        .andExpect(status().isOk())
        .andReturn()
        .getResponse()
        .getContentAsString();
  }

  /** B 의 바쁜 구간 배열 — users 에 B 가 없으면 null. */
  private JsonNode busyOf(String json, long userId) throws Exception {
    for (JsonNode u : JSON.readTree(json).get("users")) {
      if (u.get("userId").asLong() == userId) {
        return u.get("busy");
      }
    }
    return null;
  }

  private JsonNode busyOfB() throws Exception {
    return busyOf(body("" + b, DAY, NEXT_DAY, null), b);
  }

  @Test
  void declinedEventExcluded() throws Exception {
    long id = event(me, 10, 11, "busy", List.of(b));
    service.respondRsvp(b, id, "DECLINED");
    assertThat(busyOfB()).isEmpty();
  }

  @Test
  void attendeeAcceptedEventIsBusy() throws Exception {
    long id = event(me, 10, 11, "busy", List.of(b));
    service.respondRsvp(b, id, "ACCEPTED");
    JsonNode busy = busyOfB();
    assertThat(busy).hasSize(1);
    assertThat(busy.get(0).get("kind").asString()).isEqualTo("BUSY");
  }

  /** 참석자가 「미정」으로 답한 일정은 주최자의 표시 형식이 바쁨이어도 그 참석자에게는 미정이다. */
  @Test
  void attendeeTentativeRsvpDowngradesBusyToTentative() throws Exception {
    long id = event(me, 10, 11, "busy", List.of(b));
    service.respondRsvp(b, id, "TENTATIVE");
    JsonNode busy = busyOfB();
    assertThat(busy).hasSize(1);
    assertThat(busy.get(0).get("kind").asString()).isEqualTo("TENTATIVE");
  }

  @Test
  void freeAndWorkingElsewhereExcluded() throws Exception {
    event(b, 10, 11, "free", List.of());
    event(b, 12, 13, "workingElsewhere", List.of());
    assertThat(busyOfB()).isEmpty();
  }

  @Test
  void tentativeIsTentative() throws Exception {
    event(b, 10, 11, "tentative", List.of());
    JsonNode busy = busyOfB();
    assertThat(busy).hasSize(1);
    assertThat(busy.get(0).get("kind").asString()).isEqualTo("TENTATIVE");
  }

  @Test
  void oofAndNullAreBusy() throws Exception {
    event(b, 10, 11, "oof", List.of());
    event(b, 13, 14, null, List.of());
    JsonNode busy = busyOfB();
    assertThat(busy).hasSize(2);
    assertThat(busy.get(0).get("kind").asString()).isEqualTo("BUSY");
    assertThat(busy.get(1).get("kind").asString()).isEqualTo("BUSY");
  }

  @Test
  void otherTenantUserDropped() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    long outsider = TestFixtures.createHuman(dsl);
    TestFixtures.addMember(dsl, outsider, tenant2);
    String json = body(b + "," + outsider, DAY, NEXT_DAY, null);
    assertThat(busyOf(json, b)).isNotNull();
    assertThat(busyOf(json, outsider)).isNull();
  }

  @Test
  void unknownUserDropped() throws Exception {
    String json = body(b + ",999999999", DAY, NEXT_DAY, null);
    assertThat(JSON.readTree(json).get("users")).hasSize(1);
    assertThat(busyOf(json, b)).isNotNull();
  }

  @Test
  void responseHasNoTitleLocationOrEventId() throws Exception {
    eventFull(
        b, "비밀회의-XYZ", "회의실-QQ", DAY.plusHours(10), DAY.plusHours(11), null, "busy", List.of());
    String json = body("" + b, DAY, NEXT_DAY, null);
    assertThat(json).doesNotContain("비밀회의-XYZ").doesNotContain("회의실-QQ").doesNotContain("\"id\"");
    assertThat(busyOf(json, b)).hasSize(1);
  }

  @Test
  void disabledMailAccountEventsExcluded() throws Exception {
    long acc =
        dsl.insertInto(EMAIL_ACCOUNT)
            .set(EMAIL_ACCOUNT.USER_ID, b)
            .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, "fb-" + System.nanoTime() + "@example.com")
            .set(EMAIL_ACCOUNT.DISPLAY_NAME, "acc")
            .set(EMAIL_ACCOUNT.PROVIDER, "M365_GRAPH")
            .set(EMAIL_ACCOUNT.DISABLED_AT, OffsetDateTime.now())
            .returning(EMAIL_ACCOUNT.ID)
            .fetchOne()
            .getId();
    long cal =
        dsl.insertInto(CALENDAR)
            .set(CALENDAR.OWNER_ID, b)
            .set(CALENDAR.NAME, "cal")
            .set(CALENDAR.COLOR, "#3b82f6")
            .set(CALENDAR.IS_DEFAULT, false)
            .set(CALENDAR.POSITION, 0)
            .set(CALENDAR.EXTERNAL_ACCOUNT_ID, acc)
            .set(CALENDAR.EXTERNAL_ID, "ext-disabled")
            .returning(CALENDAR.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(CALENDAR_EVENT)
        .set(CALENDAR_EVENT.OWNER_ID, b)
        .set(CALENDAR_EVENT.CALENDAR_ID, cal)
        .set(CALENDAR_EVENT.TITLE, "evt")
        .set(CALENDAR_EVENT.STARTS_AT, DAY.plusHours(10))
        .set(CALENDAR_EVENT.ENDS_AT, DAY.plusHours(11))
        .set(CALENDAR_EVENT.ALL_DAY, false)
        .execute();
    assertThat(busyOfB()).isEmpty();
  }

  @Test
  void excludeEventIdRemovesEvent() throws Exception {
    event(b, 10, 11, "busy", List.of());
    // 호출자(me)가 참석자라 접근할 수 있는 일정만 제외가 먹는다.
    long drop = event(b, 14, 15, "busy", List.of(me));
    JsonNode busy = busyOf(body("" + b, DAY, NEXT_DAY, drop), b);
    assertThat(busy).hasSize(1);
    assertThat(busy.get(0).get("start").asString()).startsWith("2026-12-22T10:00");
  }

  @Test
  void excludeEventIdOfInaccessibleEventIsIgnored() throws Exception {
    // me 는 b 의 일정에 주인도 참석자도 아니다 — 그 id 를 줘도 일정은 그대로 바쁨으로 나온다(존재 떠보기 방지).
    long secret = event(b, 14, 15, "busy", List.of());
    JsonNode busy = busyOf(body("" + b, DAY, NEXT_DAY, secret), b);
    assertThat(busy).hasSize(1);
  }

  @Test
  void excludeMasterIdAlsoRemovesMovedOverrideOccurrence() throws Exception {
    // 12/01 10시 매주 반복 — 12/08 회차만 14시로 옮긴(override) 뒤 마스터 id 를 제외하면 펼친 회차·고친 회차 모두 빠진다.
    OffsetDateTime start = OffsetDateTime.parse("2026-12-01T10:00:00Z");
    long master =
        eventFull(b, "주간", null, start, start.plusHours(1), "FREQ=WEEKLY", "busy", List.of(me));
    OffsetDateTime occ = start.plusWeeks(1);
    OffsetDateTime moved = occ.plusHours(4);
    service.update(
        b,
        master,
        new CalendarEventRequest(
            "주간",
            null,
            moved,
            moved.plusHours(1),
            false,
            null,
            null,
            null,
            "FREQ=WEEKLY",
            null,
            null),
        EditScope.THIS,
        occ);
    OffsetDateTime from = OffsetDateTime.parse("2026-12-08T00:00:00Z");
    // 제외 없이는 옮겨진 회차(14시)가 바쁨이다.
    assertThat(busyOf(body("" + b, from, from.plusDays(1), null), b)).hasSize(1);
    assertThat(busyOf(body("" + b, from, from.plusDays(1), master), b)).isEmpty();
  }

  @Test
  void recurringOccurrenceIsBusy() throws Exception {
    // 12/01(화) 10시 시작 매주 반복 — 12/08 하루 구간에서 그 회차가 바쁨이어야 한다.
    OffsetDateTime start = OffsetDateTime.parse("2026-12-01T10:00:00Z");
    eventFull(b, "주간", null, start, start.plusHours(1), "FREQ=WEEKLY", "busy", List.of());
    OffsetDateTime from = OffsetDateTime.parse("2026-12-08T00:00:00Z");
    JsonNode busy = busyOf(body("" + b, from, from.plusDays(1), null), b);
    assertThat(busy).hasSize(1);
    assertThat(busy.get(0).get("start").asString()).startsWith("2026-12-08T10:00");
  }

  @Test
  void duplicateUserIdsAppearOnce() throws Exception {
    String json = body(b + "," + b, DAY, NEXT_DAY, null);
    assertThat(JSON.readTree(json).get("users")).hasSize(1);
  }

  @Test
  void rejects31DaysPlus() throws Exception {
    mvc.perform(get(url("" + b, DAY, DAY.plusDays(32), null)).with(asMe()))
        .andExpect(status().isBadRequest());
  }

  @Test
  void rejectsMoreThan30Users() throws Exception {
    String ids =
        LongStream.rangeClosed(1, 31).mapToObj(String::valueOf).collect(Collectors.joining(","));
    mvc.perform(get(url(ids, DAY, NEXT_DAY, null)).with(asMe())).andExpect(status().isBadRequest());
  }

  @Test
  void rejectsEmptyUserIds() throws Exception {
    mvc.perform(get(url("", DAY, NEXT_DAY, null)).with(asMe())).andExpect(status().isBadRequest());
  }

  @Test
  void rejectsFromNotBeforeTo() throws Exception {
    mvc.perform(get(url("" + b, DAY, DAY, null)).with(asMe())).andExpect(status().isBadRequest());
  }
}
