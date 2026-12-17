package com.workplace.calendar;

import static com.workplace.calendar.service.RecurrenceExpander.NO_OCCURRENCE_MESSAGE;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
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
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-2960: 반복 규칙 0건 거절·앞뒤 공백 정리.
 *
 * <p>회차가 한 건도 나오지 않는 규칙(예: 2월 30일)은 일정 생성·수정 시 한국어 400 으로 거절하고, 요청에 들어온 RRULE 앞뒤 공백은 저장 전에 정리한다 —
 * 공백이 붙은 정상 규칙도 201 로 받되 저장값에는 공백이 남지 않는다.
 */
@Transactional
class CalendarRecurrenceNoOccurrenceTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;

  long me;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    me = TestFixtures.createHuman(dsl);
  }

  /** 일정 읽기·쓰기 권한을 가진 사람 요청으로 꾸민다(요청마다 테넌트를 되돌려 놓는다). */
  private RequestPostProcessor as(long uid) {
    RequestPostProcessor auth =
        authentication(
            new UsernamePasswordAuthenticationToken(
                uid,
                "n/a",
                List.of(
                    new SimpleGrantedAuthority("calendar:read"),
                    new SimpleGrantedAuthority("calendar:write"))));
    return req -> {
      TenantContext.set(1L);
      return auth.postProcessRequest(req);
    };
  }

  /** 주어진 반복 규칙을 단 일정 본문(2026-11-20 10~11시 KST). */
  private static String body(String rrule) {
    return "{\"title\":\"회의\",\"startsAt\":\"2026-11-20T01:00:00Z\","
        + "\"endsAt\":\"2026-11-20T02:00:00Z\",\"recurrenceRule\":\""
        + rrule
        + "\"}";
  }

  /** 주어진 반복 규칙으로 일정을 만들고(201 확인) 응답 본문에서 그 id 읽어 온다 — 생성 후 id 가 필요한 테스트가 쓴다(WP-2960). */
  private long create(String rrule) throws Exception {
    String created =
        mvc.perform(
                post("/api/v1/calendar/events")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body(rrule))
                    .with(as(me)))
            .andExpect(status().isCreated())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return JsonMapper.builderWithJackson2Defaults().build().readTree(created).path("id").asLong();
  }

  /** 앞뒤 공백이 붙은 정상 규칙도 201 로 받되 저장값에는 공백이 남지 않는다(WP-2960). */
  @Test
  void create_trimmedRule_201_and_storedWithoutSpaces() throws Exception {
    long id = create("  FREQ=DAILY;COUNT=3  ");

    String stored =
        dsl.select(CALENDAR_EVENT.RECURRENCE_RULE)
            .from(CALENDAR_EVENT)
            .where(CALENDAR_EVENT.ID.eq(id))
            .fetchOne(CALENDAR_EVENT.RECURRENCE_RULE);
    assertThat(stored).isEqualTo("FREQ=DAILY;COUNT=3");
  }

  /** 회차가 하나도 없는 규칙으로 생성하면 201 대신 400 + 한국어 사유(WP-2960). */
  @Test
  void create_zeroOccurrenceRule_400() throws Exception {
    mvc.perform(
            post("/api/v1/calendar/events")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30"))
                .with(as(me)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(NO_OCCURRENCE_MESSAGE));
  }

  /** 정상 반복 일정을 만든 뒤 시리즈 전체(scope=ALL) 수정으로 0건 규칙을 넣으면 400(WP-2960). */
  @Test
  void updateAll_zeroOccurrenceRule_400() throws Exception {
    long id = create("FREQ=DAILY;COUNT=5");

    mvc.perform(
            patch("/api/v1/calendar/events/" + id)
                .param("scope", "ALL")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30"))
                .with(as(me)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(NO_OCCURRENCE_MESSAGE));
  }

  /** 윤년 2월 29일 규칙은 그대로 201 — 0건 판정이 드문 규칙을 거르지 않는다(WP-2960). */
  @Test
  void create_leapDayRule_201() throws Exception {
    mvc.perform(
            post("/api/v1/calendar/events")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29"))
                .with(as(me)))
        .andExpect(status().isCreated());
  }
}
