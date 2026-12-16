package com.workplace.calendar;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-2928: 일정 「표시 형식」 showAs 를 로컬 일정 REST 로 확인한다 — 생성·수정 왕복, 값을 안 보내면 유지, 잘못된 값 400, 반복 일정의
 * 범위(THIS·FOLLOWING)별 상속·변경, 열이 NULL 인 옛 행은 busy 로 읽는 것.
 */
@Transactional
class CalendarEventShowAsTest extends IntegrationTestBase {

  private static final JsonMapper JSON = JsonMapper.builderWithJackson2Defaults().build();

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;

  long me;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    me = TestFixtures.createHuman(dsl);
  }

  /** 일정 읽기·쓰기 권한을 가진 사람 요청으로 꾸민다(요청마다 테넌트를 되돌려 놓는다). */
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

  /** 요청 본문 — showAs 가 null 이면 필드를 생략한다. 11/20 01:00Z 시작 1시간. */
  private static String body(String title, String rrule, String showAs) {
    return bodyAt("2026-11-20", title, rrule, showAs);
  }

  /** 지정 일자(UTC) 01:00Z 시작 1시간 요청 본문 — 「이 일정만」은 요청의 시작 시각이 그 회차의 새 시각이 된다. */
  private static String bodyAt(String day, String title, String rrule, String showAs) {
    String rule = rrule == null ? "" : ",\"recurrenceRule\":\"" + rrule + "\"";
    String show = showAs == null ? "" : ",\"showAs\":\"" + showAs + "\"";
    return "{\"title\":\""
        + title
        + "\",\"startsAt\":\""
        + day
        + "T01:00:00Z\",\"endsAt\":\""
        + day
        + "T02:00:00Z\""
        + rule
        + show
        + "}";
  }

  private JsonNode create(String title, String rrule, String showAs) throws Exception {
    return JSON.readTree(
        mvc.perform(
                post("/api/v1/calendar/events")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body(title, rrule, showAs))
                    .with(asMe()))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  private JsonNode getEvent(long id) throws Exception {
    return JSON.readTree(
        mvc.perform(get("/api/v1/calendar/events/" + id).with(asMe()))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  private void patchEvent(long id, String body, String scope, String occurrence) throws Exception {
    var b =
        patch("/api/v1/calendar/events/" + id)
            .contentType(MediaType.APPLICATION_JSON)
            .content(body);
    if (scope != null) b = b.param("scope", scope);
    if (occurrence != null) b = b.param("occurrenceDate", occurrence);
    mvc.perform(b.with(asMe())).andExpect(status().isOk());
  }

  /** 테스트 구간(11/19~11/25)의 목록을 시작 시각(UTC 일자, 예 2026-11-21) → showAs 로 돌려준다. */
  private Map<String, String> showAsByDay() throws Exception {
    JsonNode list =
        JSON.readTree(
            mvc.perform(
                    get("/api/v1/calendar/events")
                        .param("from", "2026-11-19T00:00:00Z")
                        .param("to", "2026-11-25T00:00:00Z")
                        .with(asMe()))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());
    Map<String, String> byDay = new LinkedHashMap<>();
    for (JsonNode e : list) {
      String day =
          OffsetDateTime.parse(e.path("startsAt").asText()).toInstant().toString().substring(0, 10);
      byDay.put(day, e.path("showAs").asText());
    }
    return byDay;
  }

  @Test
  void create_withTentative_roundTrips() throws Exception {
    JsonNode created = create("회의", null, "tentative");
    assertThat(created.path("showAs").asText()).isEqualTo("tentative");
    assertThat(getEvent(created.path("id").asLong()).path("showAs").asText())
        .isEqualTo("tentative");
  }

  @Test
  void create_withoutShowAs_isBusy() throws Exception {
    JsonNode created = create("회의", null, null);
    assertThat(created.path("showAs").asText()).isEqualTo("busy");
  }

  @Test
  void update_withoutShowAs_keepsExisting() throws Exception {
    long id = create("회의", null, "tentative").path("id").asLong();
    patchEvent(id, body("제목만 수정", null, null), null, null);
    JsonNode after = getEvent(id);
    assertThat(after.path("title").asText()).isEqualTo("제목만 수정");
    assertThat(after.path("showAs").asText()).isEqualTo("tentative");
  }

  @Test
  void update_changesShowAs() throws Exception {
    long id = create("회의", null, "tentative").path("id").asLong();
    patchEvent(id, body("회의", null, "oof"), null, null);
    assertThat(getEvent(id).path("showAs").asText()).isEqualTo("oof");
  }

  @Test
  void create_invalidShowAs_400() throws Exception {
    mvc.perform(
            post("/api/v1/calendar/events")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body("회의", null, "away"))
                .with(asMe()))
        .andExpect(status().isBadRequest());
  }

  @Test
  void recurring_thisScope_titleOnly_inheritsMasterShowAs() throws Exception {
    long masterId = create("매일", "FREQ=DAILY;COUNT=4", "tentative").path("id").asLong();
    patchEvent(masterId, bodyAt("2026-11-21", "둘째만", null, null), "THIS", "2026-11-21T01:00:00Z");
    Map<String, String> byDay = showAsByDay();
    assertThat(byDay.get("2026-11-21")).isEqualTo("tentative");
    assertThat(byDay.get("2026-11-20")).isEqualTo("tentative");
  }

  @Test
  void recurring_thisScope_changeShowAs_onlyThatOccurrence() throws Exception {
    long masterId = create("매일", "FREQ=DAILY;COUNT=4", "tentative").path("id").asLong();
    patchEvent(masterId, bodyAt("2026-11-21", "매일", null, "free"), "THIS", "2026-11-21T01:00:00Z");
    Map<String, String> byDay = showAsByDay();
    assertThat(byDay.get("2026-11-21")).isEqualTo("free");
    assertThat(byDay.get("2026-11-20")).isEqualTo("tentative");
    assertThat(byDay.get("2026-11-22")).isEqualTo("tentative");
    assertThat(byDay.get("2026-11-23")).isEqualTo("tentative");
  }

  @Test
  void recurring_followingScope_changeShowAs() throws Exception {
    long masterId = create("매일", "FREQ=DAILY;COUNT=4", "tentative").path("id").asLong();
    // 새 시리즈는 요청의 시작 시각을 따른다 — 셋째 회차 시작(11/22 01:00Z)으로 보낸다.
    String following =
        "{\"title\":\"매일\",\"startsAt\":\"2026-11-22T01:00:00Z\","
            + "\"endsAt\":\"2026-11-22T02:00:00Z\",\"recurrenceRule\":\"FREQ=DAILY;COUNT=4\","
            + "\"showAs\":\"oof\"}";
    patchEvent(masterId, following, "THIS_AND_FOLLOWING", "2026-11-22T01:00:00Z");
    Map<String, String> byDay = showAsByDay();
    assertThat(byDay.get("2026-11-20")).isEqualTo("tentative");
    assertThat(byDay.get("2026-11-21")).isEqualTo("tentative");
    assertThat(byDay.get("2026-11-22")).isEqualTo("oof");
    assertThat(byDay.get("2026-11-23")).isEqualTo("oof");
  }

  @Test
  void recurring_followingScope_titleOnly_keepsMasterShowAs() throws Exception {
    long masterId = create("매일", "FREQ=DAILY;COUNT=4", "tentative").path("id").asLong();
    String following =
        "{\"title\":\"이름만\",\"startsAt\":\"2026-11-22T01:00:00Z\","
            + "\"endsAt\":\"2026-11-22T02:00:00Z\",\"recurrenceRule\":\"FREQ=DAILY;COUNT=4\"}";
    patchEvent(masterId, following, "THIS_AND_FOLLOWING", "2026-11-22T01:00:00Z");
    Map<String, String> byDay = showAsByDay();
    assertThat(byDay.get("2026-11-22")).isEqualTo("tentative");
    assertThat(byDay.get("2026-11-23")).isEqualTo("tentative");
  }

  @Test
  void legacyNullRow_readsBusy() throws Exception {
    long id = create("회의", null, "tentative").path("id").asLong();
    dsl.update(CALENDAR_EVENT)
        .setNull(CALENDAR_EVENT.SHOW_AS)
        .where(CALENDAR_EVENT.ID.eq(id))
        .execute();
    assertThat(getEvent(id).path("showAs").asText()).isEqualTo("busy");
  }
}
