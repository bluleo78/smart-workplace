package com.workplace.calendar.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.calendar.service.HolidayService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

/**
 * 공휴일 조회 API(GET /api/v1/calendar/holidays)와 HolidayService.isHoliday 통합 테스트. 시드(2026~2027 기본 표)를
 * 읽기만 한다.
 */
class HolidayApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired HolidayService service;

  /** calendar:read 권한을 가진 사람 요청으로 꾸민다. */
  private RequestPostProcessor reader() {
    RequestPostProcessor auth =
        authentication(
            new UsernamePasswordAuthenticationToken(
                1L, "n/a", List.of(new SimpleGrantedAuthority("calendar:read"))));
    return req -> {
      TenantContext.set(1L);
      return auth.postProcessRequest(req);
    };
  }

  private ResultActions call(String from, String to) throws Exception {
    return mvc.perform(
        get("/api/v1/calendar/holidays").param("from", from).param("to", to).with(reader()));
  }

  @Test
  void list_decemberToJanuary() throws Exception {
    call("2026-12-01", "2027-01-31")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(2))
        .andExpect(jsonPath("$[0].date").value("2026-12-25"))
        .andExpect(jsonPath("$[0].name").value("성탄절"))
        .andExpect(jsonPath("$[0].kind").value("PUBLIC"))
        .andExpect(jsonPath("$[1].date").value("2027-01-01"))
        .andExpect(jsonPath("$[1].name").value("신정"))
        .andExpect(jsonPath("$[1].kind").value("PUBLIC"));
  }

  @Test
  void list_substitute() throws Exception {
    call("2027-02-09", "2027-02-09")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(1))
        .andExpect(jsonPath("$[0].name").value("대체공휴일(설날)"))
        .andExpect(jsonPath("$[0].kind").value("SUBSTITUTE"));
  }

  @Test
  void list_fromAfterTo_400() throws Exception {
    call("2026-12-02", "2026-12-01").andExpect(status().isBadRequest());
  }

  @Test
  void list_rangeOver366_400() throws Exception {
    call("2026-01-01", "2027-01-03").andExpect(status().isBadRequest());
  }

  @Test
  void list_exactly366_ok() throws Exception {
    call("2026-01-01", "2027-01-02").andExpect(status().isOk());
  }

  @Test
  void list_missingParam_400() throws Exception {
    mvc.perform(get("/api/v1/calendar/holidays").param("from", "2026-12-01").with(reader()))
        .andExpect(status().isBadRequest());
  }

  @Test
  void list_badDate_400() throws Exception {
    call("2026-13-01", "2026-12-31").andExpect(status().isBadRequest());
  }

  @Test
  void list_requiresAuth() throws Exception {
    mvc.perform(
            get("/api/v1/calendar/holidays").param("from", "2026-12-01").param("to", "2026-12-31"))
        .andExpect(status().isUnauthorized());
  }

  @Test
  void isHoliday_christmas_true() {
    assertThat(service.isHoliday(LocalDate.of(2026, 12, 25))).isTrue();
  }

  @Test
  void isHoliday_saturdayNotHoliday_false() {
    assertThat(service.isHoliday(LocalDate.of(2026, 12, 26))).isFalse();
  }

  @Test
  void isHoliday_sundayNotHoliday_false() {
    assertThat(service.isHoliday(LocalDate.of(2026, 12, 27))).isFalse();
  }
}
