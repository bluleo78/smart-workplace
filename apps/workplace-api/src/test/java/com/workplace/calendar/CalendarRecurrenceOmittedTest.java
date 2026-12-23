package com.workplace.calendar;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EVENT_REMINDER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.action.ConfirmActionDispatcher;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * WP-3351: 일정 수정에서 recurrenceRule 키를 빼고 보내면 기존 반복을 이어 쓰고, null(또는 빈 문자열)로 보내면 반복을 끈다. 키의 유무가 요점이라
 * 요청 본문은 DTO 직렬화가 아니라 JSON 문자열로 쓴다.
 */
@Transactional
class CalendarRecurrenceOmittedTest extends IntegrationTestBase {

  private static final JsonMapper JSON = JsonMapper.builderWithJackson2Defaults().build();

  /** 요청 본문에 그대로 붙이는 반복 끄기 조각. */
  private static final String RULE_NULL = ",\"recurrenceRule\":null";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ConfirmActionDispatcher dispatcher;

  long me;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    me = TestFixtures.createHuman(dsl);
    // 확인 카드 실행기는 역할 권한(calendar:write)을 보므로 USER 역할과 활성 멤버십을 준다.
    TestFixtures.grantRole(dsl, me, "USER");
    TestFixtures.activeMemberOfCurrentTenant(dsl, me);
  }

  private RequestPostProcessor asMe() {
    RequestPostProcessor auth =
        authentication(
            new UsernamePasswordAuthenticationToken(
                me,
                "n/a",
                List.of(
                    new SimpleGrantedAuthority("calendar:read"),
                    new SimpleGrantedAuthority("calendar:write"))));
    return req -> {
      TenantContext.set(1L);
      return auth.postProcessRequest(req);
    };
  }

  /** 1시간짜리 일정 본문. extra 는 뒤에 붙일 JSON 조각(규칙 등) — 빈 문자열이면 규칙 키가 아예 없다. */
  private static String body(String title, String startsAt, String extra) {
    return "{\"title\":\""
        + title
        + "\",\"startsAt\":\""
        + startsAt
        + "\",\"endsAt\":\""
        + OffsetDateTime.parse(startsAt).plusHours(1)
        + "\""
        + extra
        + "}";
  }

  private static String rule(String rrule) {
    return ",\"recurrenceRule\":\"" + rrule + "\"";
  }

  private long create(String startsAt, String extra) throws Exception {
    var res =
        mvc.perform(
                post("/api/v1/calendar/events")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body("옛 제목", startsAt, extra))
                    .with(asMe()))
            .andReturn()
            .getResponse();
    assertThat(res.getStatus()).isEqualTo(201);
    return JSON.readTree(res.getContentAsString()).path("id").asLong();
  }

  /** PATCH 를 보내고 HTTP 상태를 돌려준다. */
  private int update(long id, String body, String scope, String occurrence) throws Exception {
    MockHttpServletRequestBuilder b =
        patch("/api/v1/calendar/events/" + id)
            .contentType(MediaType.APPLICATION_JSON)
            .content(body)
            .param("scope", scope);
    if (occurrence != null) b = b.param("occurrenceDate", occurrence);
    return mvc.perform(b.with(asMe())).andReturn().getResponse().getStatus();
  }

  /** 테스트 구간의 회차를 시작 순으로 "시작(UTC) 제목" 문자열로 돌려준다. */
  private List<String> occurrences() throws Exception {
    List<String> result = new ArrayList<>();
    for (JsonNode e : listEvents()) {
      result.add(
          OffsetDateTime.parse(e.path("startsAt").asText()).toInstant()
              + " "
              + e.path("title").asText());
    }
    return result.stream().sorted().toList();
  }

  private JsonNode listEvents() throws Exception {
    return JSON.readTree(
        mvc.perform(
                get("/api/v1/calendar/events")
                    .param("from", "2027-09-01T00:00:00Z")
                    .param("to", "2027-11-30T00:00:00Z")
                    .with(asMe()))
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  private String storedRule(long id) {
    return dsl.select(CALENDAR_EVENT.RECURRENCE_RULE)
        .from(CALENDAR_EVENT)
        .where(CALENDAR_EVENT.ID.eq(id))
        .fetchOne(CALENDAR_EVENT.RECURRENCE_RULE);
  }

  /** 9/6 09:00(+09:00)부터 매일 5회. */
  private long daily() throws Exception {
    return create("2027-09-06T09:00:00+09:00", rule("FREQ=DAILY;COUNT=5"));
  }

  /** 10/4 09:00(+09:00)부터 매주 4회. */
  private long weekly() throws Exception {
    return create("2027-10-04T09:00:00+09:00", rule("FREQ=WEEKLY;COUNT=4"));
  }

  @Test
  void following_without_rule_keeps_remaining_occurrences() throws Exception {
    long id = daily();

    assertThat(
            update(
                id,
                body("새 제목", "2027-09-08T14:00:00+09:00", ""),
                "THIS_AND_FOLLOWING",
                "2027-09-08T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-09-06T00:00:00Z 옛 제목",
            "2027-09-07T00:00:00Z 옛 제목",
            "2027-09-08T05:00:00Z 새 제목",
            "2027-09-09T05:00:00Z 새 제목",
            "2027-09-10T05:00:00Z 새 제목");
    assertThat(
            dsl.select(CALENDAR_EVENT.RECURRENCE_RULE)
                .from(CALENDAR_EVENT)
                .where(CALENDAR_EVENT.TITLE.eq("새 제목"))
                .fetchOne(CALENDAR_EVENT.RECURRENCE_RULE))
        .contains("COUNT=3");
  }

  @Test
  void all_without_rule_keeps_series() throws Exception {
    long id = weekly();

    assertThat(
            update(
                id, body("새 제목", "2027-10-11T10:00:00+09:00", ""), "ALL", "2027-10-11T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-10-04T01:00:00Z 새 제목",
            "2027-10-11T01:00:00Z 새 제목",
            "2027-10-18T01:00:00Z 새 제목",
            "2027-10-25T01:00:00Z 새 제목");
  }

  @Test
  void all_without_rule_and_occurrence_date_keeps_rule() throws Exception {
    long id = weekly();

    assertThat(update(id, body("새 제목", "2027-10-04T09:00:00+09:00", ""), "ALL", null))
        .isEqualTo(200);

    assertThat(storedRule(id)).isEqualTo("FREQ=WEEKLY;COUNT=4");
    assertThat(occurrences()).hasSize(4).allMatch(o -> o.endsWith("새 제목"));
  }

  /**
   * 「전체」 수정에서 규칙과 occurrenceDate 를 함께 빼고 시작을 바꾸면 얼마나 옮기는지 알 수 없다 — 이어받은 UNTIL·요일을 그대로 저장하면 마지막 회차가
   * 빠지거나 옮긴 날에 일정이 없으므로, 쓰기 전에 400 으로 알리고 시리즈는 그대로 둔다.
   */
  @ParameterizedTest
  @CsvSource({
    "2027-09-06T09:00:00+09:00, FREQ=DAILY;UNTIL=20270910T000000Z, 2027-09-06T14:00:00+09:00",
    "2027-10-04T09:00:00+09:00, FREQ=WEEKLY;BYDAY=MO;COUNT=4, 2027-10-05T09:00:00+09:00"
  })
  void all_move_without_rule_and_occurrence_date_is_400(
      String start, String rrule, String movedStart) throws Exception {
    long id = create(start, rule(rrule));
    List<String> before = occurrences();

    assertThat(update(id, body("새 제목", movedStart, ""), "ALL", null)).isEqualTo(400);

    assertThat(storedRule(id)).isEqualTo(rrule);
    assertThat(occurrences()).isEqualTo(before);
  }

  /** 같은 이동도 occurrenceDate 를 주면 UNTIL 까지 함께 옮겨 마지막 회차가 남는다. */
  @Test
  void all_move_without_rule_moves_until() throws Exception {
    long id = create("2027-09-06T09:00:00+09:00", rule("FREQ=DAILY;UNTIL=20270908T000000Z"));

    assertThat(
            update(
                id, body("새 제목", "2027-09-06T14:00:00+09:00", ""), "ALL", "2027-09-06T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-09-06T05:00:00Z 새 제목", "2027-09-07T05:00:00Z 새 제목", "2027-09-08T05:00:00Z 새 제목");
  }

  /** 요일과 시각을 함께 옮겨도(월 09:00 → 화 14:00) 이어받은 요일이 한국 날짜 차이만큼 따라간다. */
  @ParameterizedTest
  @ValueSource(strings = {"ALL", "THIS_AND_FOLLOWING"})
  void move_without_rule_shifts_weekday_and_time_together(String scope) throws Exception {
    long id = create("2027-10-04T09:00:00+09:00", rule("FREQ=WEEKLY;BYDAY=MO;COUNT=3"));

    assertThat(
            update(
                id, body("새 제목", "2027-10-05T14:00:00+09:00", ""), scope, "2027-10-04T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-10-05T05:00:00Z 새 제목", "2027-10-12T05:00:00Z 새 제목", "2027-10-19T05:00:00Z 새 제목");
  }

  @Test
  void explicit_null_ends_recurrence_all() throws Exception {
    long id = weekly();

    assertThat(
            update(
                id,
                body("새 제목", "2027-10-11T10:00:00+09:00", RULE_NULL),
                "ALL",
                "2027-10-11T00:00:00Z"))
        .isEqualTo(200);

    assertThat(storedRule(id)).isNull();
    assertThat(occurrences()).containsExactly("2027-10-11T01:00:00Z 새 제목");
  }

  @Test
  void empty_string_ends_recurrence_all() throws Exception {
    long id = weekly();

    assertThat(update(id, body("새 제목", "2027-10-04T09:00:00+09:00", rule("")), "ALL", null))
        .isEqualTo(200);

    assertThat(storedRule(id)).isNull();
    assertThat(occurrences()).containsExactly("2027-10-04T00:00:00Z 새 제목");
  }

  @Test
  void explicit_null_ends_recurrence_following() throws Exception {
    long id = daily();

    assertThat(
            update(
                id,
                body("새 제목", "2027-09-08T14:00:00+09:00", RULE_NULL),
                "THIS_AND_FOLLOWING",
                "2027-09-08T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-09-06T00:00:00Z 옛 제목", "2027-09-07T00:00:00Z 옛 제목", "2027-09-08T05:00:00Z 새 제목");
  }

  @Test
  void this_without_rule_changes_only_that_occurrence() throws Exception {
    long id = daily();

    assertThat(
            update(
                id, body("새 제목", "2027-09-08T09:00:00+09:00", ""), "THIS", "2027-09-08T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-09-06T00:00:00Z 옛 제목",
            "2027-09-07T00:00:00Z 옛 제목",
            "2027-09-08T00:00:00Z 새 제목",
            "2027-09-09T00:00:00Z 옛 제목",
            "2027-09-10T00:00:00Z 옛 제목");
  }

  @Test
  void all_move_from_cancelled_occurrence_without_rule_is_400() throws Exception {
    long id = weekly();
    mvc.perform(
        delete("/api/v1/calendar/events/" + id)
            .param("scope", "THIS")
            .param("occurrenceDate", "2027-10-11T00:00:00Z")
            .with(asMe()));
    List<String> before = occurrences();
    assertThat(before).hasSize(3);

    assertThat(
            update(
                id, body("새 제목", "2027-10-11T10:00:00+09:00", ""), "ALL", "2027-10-11T00:00:00Z"))
        .isEqualTo(400);

    assertThat(occurrences()).isEqualTo(before);
  }

  /** 이어받은 UNTIL 도 옮긴 만큼 밀린다 — 그대로 두면 늦춘 시각이 UNTIL 을 넘는 마지막 회차가 말없이 사라진다. */
  @Test
  void following_without_rule_moves_until_and_keeps_last_occurrence() throws Exception {
    long id = create("2027-09-06T09:00:00+09:00", rule("FREQ=DAILY;UNTIL=20270910T000000Z"));

    assertThat(
            update(
                id,
                body("새 제목", "2027-09-08T14:00:00+09:00", ""),
                "THIS_AND_FOLLOWING",
                "2027-09-08T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-09-06T00:00:00Z 옛 제목",
            "2027-09-07T00:00:00Z 옛 제목",
            "2027-09-08T05:00:00Z 새 제목",
            "2027-09-09T05:00:00Z 새 제목",
            "2027-09-10T05:00:00Z 새 제목");
  }

  /** 월요일로 박힌 규칙을 화요일로 옮기면 이어받은 요일도 화요일이 된다 — 그대로 두면 옮긴 날에 일정이 없다. */
  @Test
  void following_without_rule_moves_weekday_of_inherited_rule() throws Exception {
    long id = create("2027-10-04T09:00:00+09:00", rule("FREQ=WEEKLY;BYDAY=MO;COUNT=4"));

    assertThat(
            update(
                id,
                body("새 제목", "2027-10-12T09:00:00+09:00", ""),
                "THIS_AND_FOLLOWING",
                "2027-10-11T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly(
            "2027-10-04T00:00:00Z 옛 제목",
            "2027-10-12T00:00:00Z 새 제목",
            "2027-10-19T00:00:00Z 새 제목",
            "2027-10-26T00:00:00Z 새 제목");
  }

  /** 「이후 모든 일정」의 이동 판정은 옮기는 회차만 본다 — 앞 회차(2월에는 30일이 없다)나 남은 횟수 밖의 달 때문에 막지 않는다. */
  @Test
  void following_without_rule_ignores_months_outside_moved_occurrences() throws Exception {
    long id = create("2027-01-28T09:00:00+09:00", rule("FREQ=MONTHLY;COUNT=10"));

    assertThat(
            update(
                id,
                body("새 제목", "2027-09-30T09:00:00+09:00", ""),
                "THIS_AND_FOLLOWING",
                "2027-09-28T00:00:00Z"))
        .isEqualTo(200);

    assertThat(occurrences())
        .containsExactly("2027-09-30T00:00:00Z 새 제목", "2027-10-30T00:00:00Z 새 제목");
  }

  /** 이동량을 따라갈 수 없는 규칙(매월 첫 월요일)은 쓰기 전에 400 — 회차는 그대로다. */
  @Test
  void following_without_rule_unshiftable_is_400_and_keeps_series() throws Exception {
    long id = create("2027-09-06T09:00:00+09:00", rule("FREQ=MONTHLY;BYDAY=1MO;COUNT=3"));
    List<String> before = occurrences();
    assertThat(before).hasSize(3);

    assertThat(
            update(
                id,
                body("새 제목", "2027-10-05T09:00:00+09:00", ""),
                "THIS_AND_FOLLOWING",
                "2027-10-04T00:00:00Z"))
        .isEqualTo(400);

    assertThat(occurrences()).isEqualTo(before);
  }

  @Test
  void create_with_null_rule_is_single() throws Exception {
    long id = create("2027-09-06T09:00:00+09:00", RULE_NULL);

    assertThat(storedRule(id)).isNull();
    JsonNode list = listEvents();
    assertThat(list).hasSize(1);
    assertThat(list.get(0).path("recurrenceRule").isNull()).isTrue();
  }

  @Test
  void single_event_patch_with_null_rule_keeps_fired_reminder() throws Exception {
    String start = "2027-09-06T09:00:00+09:00";
    long id = create(start, ",\"reminderMinutes\":10");
    // 이미 울린 상태를 만든다 — 시각이 안 바뀐 수정이 다시 무장하면 안 된다.
    assertThat(
            dsl.update(EVENT_REMINDER)
                .setNull(EVENT_REMINDER.NEXT_FIRE_AT)
                .where(EVENT_REMINDER.EVENT_ID.eq(id))
                .execute())
        .isEqualTo(1);

    for (String extra : List.of(RULE_NULL, "")) {
      assertThat(update(id, body("새 제목", start, ",\"reminderMinutes\":10" + extra), "ALL", null))
          .isEqualTo(200);

      assertThat(storedRule(id)).isNull();
      assertThat(
              dsl.select(EVENT_REMINDER.NEXT_FIRE_AT)
                  .from(EVENT_REMINDER)
                  .where(EVENT_REMINDER.EVENT_ID.eq(id))
                  .fetchOne(EVENT_REMINDER.NEXT_FIRE_AT))
          .isNull();
    }
  }

  /** 확인 카드(calendar.update_event) params — 규칙 키는 없다. */
  private ObjectNode cardParams(long id) {
    ObjectNode params = JSON.createObjectNode();
    params.put("id", id);
    params.put("title", "새 제목");
    params.put("startsAt", "2027-10-04T09:00:00+09:00");
    params.put("endsAt", "2027-10-04T10:00:00+09:00");
    return params;
  }

  @Test
  void confirm_card_update_without_rule_keeps_series() throws Exception {
    long id = weekly();

    dispatcher.confirm(me, "calendar.update_event", cardParams(id));

    assertThat(storedRule(id)).isEqualTo("FREQ=WEEKLY;COUNT=4");
    assertThat(occurrences()).hasSize(4).allMatch(o -> o.endsWith("새 제목"));
  }

  @Test
  void confirm_card_update_with_null_rule_ends_recurrence() throws Exception {
    long id = weekly();

    dispatcher.confirm(me, "calendar.update_event", cardParams(id).putNull("recurrenceRule"));

    assertThat(storedRule(id)).isNull();
    assertThat(occurrences()).containsExactly("2027-10-04T00:00:00Z 새 제목");
  }
}
