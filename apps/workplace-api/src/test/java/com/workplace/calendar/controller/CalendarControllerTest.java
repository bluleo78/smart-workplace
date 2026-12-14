package com.workplace.calendar.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.calendar.dto.CalendarRequest;
import com.workplace.calendar.dto.CalendarResponse;
import com.workplace.calendar.exception.DefaultCalendarDeletionException;
import com.workplace.calendar.service.CalendarService;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/** CalendarController 라우팅·인증 테스트. 서비스는 Mockito. */
@SuppressWarnings("null")
class CalendarControllerTest extends WebMvcSliceTestBase {

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper objectMapper;

  @Autowired CalendarService service;
  @Autowired SseRegistry registry;
  @Autowired JwtTokenProvider jwt;
  @Autowired JwtProperties jwtProps;
  @Autowired PermissionService permissionService;

  /** WP-420: JWT tenant 경로가 기존 getUserPermissions 스텁을 따르게 한다(PermissionMocks 참고). */
  @BeforeEach
  void mirrorActiveMemberPermissions() {
    PermissionMocks.mirrorActiveMember(permissionService);
  }

  @Autowired MembershipRepository membershipRepository;
  @Autowired AgentApiKeyRepository agentApiKeyRepository;
  @Autowired UserApiTokenRepository userApiTokenRepository;
  @Autowired UserRepository userRepository;

  private CalendarResponse sample() {
    return new CalendarResponse(1L, "기본", "blue", true, 0, false, null, null, true);
  }

  @BeforeEach
  void auth() {
    when(jwt.validateAccessToken("v")).thenReturn(true);
    when(jwt.getUserIdFromToken("v")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("calendar:read", "calendar:write"));
  }

  @Test
  void list_returns200_with_default_calendar() throws Exception {
    when(service.list(1L)).thenReturn(List.of(sample()));

    mockMvc
        .perform(get("/api/v1/calendars").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].isDefault").value(true))
        .andExpect(jsonPath("$[0].color").value("blue"));
  }

  @Test
  void create_valid_returns201() throws Exception {
    when(service.create(eq(1L), any()))
        .thenReturn(new CalendarResponse(2L, "업무", "red", false, 1, false, null, null, true));

    CalendarRequest req = new CalendarRequest("업무", "red", null);

    mockMvc
        .perform(
            post("/api/v1/calendars")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value("업무"))
        .andExpect(jsonPath("$.color").value("red"));
  }

  /** position 10001 은 계약 상한(10000)을 넘으므로 400 — 검증이 컨트롤러 앞에서 걸러 서비스가 불리지 않는다(WP-2830). */
  @Test
  void post_position_over_contract_max_returns400() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/calendars")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"초과\",\"color\":\"blue\",\"position\":10001}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.position").value("캘린더 순서는 0~10000 이어야 합니다"));
    // callerId 는 primitive long 이라 any() 대신 anyLong() — any() 의 null 언박싱이 NPE 가 된다.
    verify(service, never()).create(anyLong(), any());
  }

  /** position 10000 은 계약 상한 안이므로 201 — 상한 값 자체는 계속 쓸 수 있다(WP-2830). */
  @Test
  void post_position_at_contract_max_returns201() throws Exception {
    when(service.create(eq(1L), any()))
        .thenReturn(
            new CalendarResponse(2L, "최대순서", "blue", false, 10000, false, null, null, true));

    mockMvc
        .perform(
            post("/api/v1/calendars")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"최대순서\",\"color\":\"blue\",\"position\":10000}"))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.position").value(10000));
    verify(service).create(eq(1L), any());
  }

  @Test
  void delete_default_returns400() throws Exception {
    doThrow(new DefaultCalendarDeletionException()).when(service).delete(1L, 1L);

    mockMvc
        .perform(delete("/api/v1/calendars/1").header("Authorization", "Bearer v"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void list_unauthenticated_returns401() throws Exception {
    mockMvc.perform(get("/api/v1/calendars")).andExpect(status().isUnauthorized());
  }
}
