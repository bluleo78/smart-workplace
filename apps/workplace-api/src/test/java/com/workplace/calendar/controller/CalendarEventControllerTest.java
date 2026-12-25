package com.workplace.calendar.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.CalendarEventResponse;
import com.workplace.calendar.dto.EditScope;
import com.workplace.calendar.service.CalendarEventService;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/** CalendarEventController 라우팅·페이로드·인증 테스트. 서비스는 Mockito. */
@SuppressWarnings("null")
class CalendarEventControllerTest extends WebMvcSliceTestBase {

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper objectMapper;

  @Autowired CalendarEventService service;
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

  private static final OffsetDateTime STARTS = OffsetDateTime.parse("2026-06-10T09:00:00Z");
  private static final OffsetDateTime ENDS = OffsetDateTime.parse("2026-06-10T10:00:00Z");

  /** 샘플 응답 — create/list 에서 재사용. */
  private CalendarEventResponse sample() {
    return new CalendarEventResponse(
        1L, "회의", null, STARTS, ENDS, false, null, null, null, null, "blue", null, null, null, null,
        STARTS, ENDS, 0, null, null, false, null, null, null, List.of(), true, null, null, "busy");
  }

  @BeforeEach
  void auth() {
    when(jwt.validateAccessToken("v")).thenReturn(true);
    when(jwt.getUserIdFromToken("v")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("calendar:read", "calendar:write"));
  }

  @Test
  void create_valid_returns201() throws Exception {
    when(service.create(eq(1L), any(), eq(true))).thenReturn(sample());

    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, STARTS, ENDS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            post("/api/v1/calendar/events")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.title").value("회의"));
  }

  /**
   * 일정 저장 요청의 tagIds(WP-801) — JSON 이 레코드 표준 생성자로 묶여 서비스에 그대로 간다(태그 없는 보조 생성자가 있어도). 보내지 않으면 null
   * 이라 태그를 건드리지 않는다(MCP·AI 호출자), 빈 목록은 빈 목록(모두 떼기)이다.
   */
  @Test
  void create_bindsTagIds_nullWhenOmitted_emptyWhenEmpty() throws Exception {
    when(service.create(eq(1L), any(), eq(true))).thenReturn(sample());
    String base =
        "\"title\":\"회의\",\"startsAt\":\"2026-06-10T09:00:00Z\",\"endsAt\":\"2026-06-10T10:00:00Z\"";

    for (String body :
        List.of(
            "{" + base + ",\"tagIds\":[3,4]}", "{" + base + "}", "{" + base + ",\"tagIds\":[]}")) {
      mockMvc
          .perform(
              post("/api/v1/calendar/events")
                  .header("Authorization", "Bearer v")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(body))
          .andExpect(status().isCreated());
    }

    ArgumentCaptor<CalendarEventRequest> captor =
        ArgumentCaptor.forClass(CalendarEventRequest.class);
    org.mockito.Mockito.verify(service, org.mockito.Mockito.times(3))
        .create(eq(1L), captor.capture(), eq(true));
    assertThat(captor.getAllValues())
        .extracting(CalendarEventRequest::tagIds)
        .containsExactly(List.of(3L, 4L), null, List.of());
  }

  /** tagIds 는 51개부터 400 — PUT /events/{id}/tags 와 같은 상한(WP-801). */
  @Test
  void update_tooManyTagIds_returns400() throws Exception {
    String ids =
        java.util.stream.IntStream.rangeClosed(1, 51)
            .mapToObj(Integer::toString)
            .collect(java.util.stream.Collectors.joining(","));
    mockMvc
        .perform(
            patch("/api/v1/calendar/events/1")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"title\":\"회의\",\"startsAt\":\"2026-06-10T09:00:00Z\",\"endsAt\":\"2026-06-10T10:00:00Z\",\"tagIds\":["
                        + ids
                        + "]}"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void create_endsBeforeStarts_returns400() throws Exception {
    // endsAt 이 startsAt 보다 앞 → @AssertTrue isValidRange 위반 → 400
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, ENDS, STARTS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            post("/api/v1/calendar/events")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
  }

  @Test
  void list_returnsEvents() throws Exception {
    when(service.list(eq(1L), any(), any())).thenReturn(List.of(sample()));

    mockMvc
        .perform(
            get("/api/v1/calendar/events")
                .header("Authorization", "Bearer v")
                .param("from", "2026-06-10T00:00:00Z")
                .param("to", "2026-06-11T00:00:00Z"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(1));
  }

  @Test
  void update_withScopeAndOccurrence_delegatesParsedParams() throws Exception {
    // scope/occurrenceDate 쿼리 파라미터가 서비스로 그대로 전달되는지 확인.
    when(service.update(eq(1L), eq(1L), any(), any(), any(), any())).thenReturn(sample());
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, STARTS, ENDS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            patch("/api/v1/calendar/events/1")
                .header("Authorization", "Bearer v")
                .param("scope", "THIS")
                .param("occurrenceDate", "2026-06-10T09:00:00Z")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isOk());

    ArgumentCaptor<EditScope> scopeCaptor = ArgumentCaptor.forClass(EditScope.class);
    ArgumentCaptor<OffsetDateTime> dateCaptor = ArgumentCaptor.forClass(OffsetDateTime.class);
    verify(service)
        .update(eq(1L), eq(1L), any(), scopeCaptor.capture(), dateCaptor.capture(), isNull());
    assertThat(scopeCaptor.getValue()).isEqualTo(EditScope.THIS);
    assertThat(dateCaptor.getValue()).isEqualTo(STARTS);
  }

  @Test
  void update_occurrenceDateWithoutSeconds_bindsToSameInstant() throws Exception {
    // 서버가 OffsetDateTime.toString() 으로 내보내는 분 단위 정시 값은 초가 생략된다
    // (예: 2026-06-10T09:00Z). 프론트가 이를 그대로 occurrenceDate 로 되돌려보낼 때
    // @DateTimeFormat(ISO.DATE_TIME) 이 초 생략 형식을 동일 instant 로 바인딩하는지 검증.
    when(service.update(eq(1L), eq(1L), any(), any(), any(), any())).thenReturn(sample());
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, STARTS, ENDS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            patch("/api/v1/calendar/events/1")
                .header("Authorization", "Bearer v")
                .param("scope", "THIS")
                .param("occurrenceDate", "2026-06-10T09:00Z")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isOk());

    ArgumentCaptor<OffsetDateTime> dateCaptor = ArgumentCaptor.forClass(OffsetDateTime.class);
    verify(service).update(eq(1L), eq(1L), any(), any(), dateCaptor.capture(), isNull());
    assertThat(dateCaptor.getValue()).isEqualTo(OffsetDateTime.parse("2026-06-10T09:00:00Z"));
  }

  @Test
  void update_expectedUpdatedAt_bindsToSameInstant() throws Exception {
    // expectedUpdatedAt 쿼리(ISO-8601, 마이크로초 포함)가 서비스에 같은 시각으로 전달된다(WP-1920).
    when(service.update(eq(1L), eq(1L), any(), any(), any(), any())).thenReturn(sample());
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, STARTS, ENDS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            patch("/api/v1/calendar/events/1")
                .header("Authorization", "Bearer v")
                .param("expectedUpdatedAt", "2026-06-10T09:00:00.123456Z")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isOk());

    ArgumentCaptor<OffsetDateTime> expected = ArgumentCaptor.forClass(OffsetDateTime.class);
    verify(service).update(eq(1L), eq(1L), any(), any(), any(), expected.capture());
    assertThat(expected.getValue()).isEqualTo(OffsetDateTime.parse("2026-06-10T09:00:00.123456Z"));
  }

  @Test
  void update_withoutScopeParam_defaultsToAll() throws Exception {
    // scope 미지정 시 ALL, occurrenceDate 미지정 시 null.
    when(service.update(eq(1L), eq(1L), any(), any(), isNull(), isNull())).thenReturn(sample());
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, STARTS, ENDS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            patch("/api/v1/calendar/events/1")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isOk());

    verify(service).update(eq(1L), eq(1L), any(), eq(EditScope.ALL), isNull(), isNull());
  }

  @Test
  void delete_withScopeAndOccurrence_delegatesParsedParams() throws Exception {
    // 삭제 엔드포인트도 scope/occurrenceDate 전달.
    mockMvc
        .perform(
            delete("/api/v1/calendar/events/1")
                .header("Authorization", "Bearer v")
                .param("scope", "THIS_AND_FOLLOWING")
                .param("occurrenceDate", "2026-06-10T09:00:00Z"))
        .andExpect(status().isNoContent());

    verify(service).delete(eq(1L), eq(1L), eq(EditScope.THIS_AND_FOLLOWING), eq(STARTS));
  }

  @Test
  void create_unauthenticated_returns401() throws Exception {
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, STARTS, ENDS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            post("/api/v1/calendar/events")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isUnauthorized());
  }

  @Test
  void create_notifyFalse_delegatesWithoutAttendeeNotification() throws Exception {
    // WP-348: 외부 MCP create_event 의 notify=false 가 쿼리로 와 서비스에 그대로 전달된다.
    when(service.create(eq(1L), any(), eq(false))).thenReturn(sample());
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", null, STARTS, ENDS, false, null, null, null, null, List.of(2L), null);

    mockMvc
        .perform(
            post("/api/v1/calendar/events")
                .header("Authorization", "Bearer v")
                .param("notify", "false")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isCreated());

    verify(service).create(eq(1L), any(), eq(false));
  }

  @Test
  void invite_withoutNotifyParam_defaultsToNotify() throws Exception {
    // 기존 호출(웹)은 notify 를 보내지 않는다 — 알림을 보내는 기존 동작이 기본이다.
    mockMvc
        .perform(
            post("/api/v1/calendar/events/1/attendees")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userIds\":[2,3]}"))
        .andExpect(status().isNoContent());

    verify(service).inviteAttendees(1L, 1L, List.of(2L, 3L), true);
  }

  @Test
  void invite_notifyFalse_delegatesWithoutNotification() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/calendar/events/1/attendees")
                .header("Authorization", "Bearer v")
                .param("notify", "false")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"userIds\":[2]}"))
        .andExpect(status().isNoContent());

    verify(service).inviteAttendees(1L, 1L, List.of(2L), false);
  }

  /**
   * WP-542: 상태 없는 RSVP({})는 DB NOT NULL 위반(409 「Data integrity violation」)까지 내려가지 않고 입력 오류 400 이어야
   * 한다. 잘못된 값도 400 이며, 안내는 한국어다.
   */
  @Test
  void rsvp_missingOrInvalidStatus_returns400() throws Exception {
    for (String body : List.of("{}", "{\"status\":\"accepted\"}")) {
      mockMvc
          .perform(
              patch("/api/v1/calendar/events/1/rsvp")
                  .header("Authorization", "Bearer v")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(body))
          .andExpect(status().isBadRequest())
          .andExpect(
              jsonPath("$.errors.status").value("참석 응답(ACCEPTED·DECLINED·TENTATIVE)을 골라 주세요"));
    }
  }

  /** WP-543: 설명은 10000자까지 — 넘으면 400(한국어 안내). 상한이 없어 2MB 설명이 저장되고 그 달 목록이 2MB 가 됐다. */
  @Test
  void create_descriptionOverLimit_returns400() throws Exception {
    CalendarEventRequest req =
        new CalendarEventRequest(
            "회의", "가".repeat(10001), STARTS, ENDS, false, null, null, null, null, null, null);

    mockMvc
        .perform(
            post("/api/v1/calendar/events")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.description").value("설명은 10000자 이하여야 합니다"));
  }

  /** 처음 본 태그(baseTagIds, WP-3527)가 서비스에 전달된다 — 보내지 않으면 null(전체 교체). */
  @Test
  void update_bindsBaseTagIds_nullWhenOmitted() throws Exception {
    when(service.update(eq(1L), eq(1L), any(), any(), any(), any())).thenReturn(sample());
    String fields =
        "\"title\":\"회의\",\"startsAt\":\"2026-06-10T09:00:00Z\",\"endsAt\":\"2026-06-10T10:00:00Z\",\"tagIds\":[2]";

    for (String body : List.of("{" + fields + ",\"baseTagIds\":[1]}", "{" + fields + "}")) {
      mockMvc
          .perform(
              patch("/api/v1/calendar/events/1")
                  .header("Authorization", "Bearer v")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(body))
          .andExpect(status().isOk());
    }

    ArgumentCaptor<CalendarEventRequest> captor =
        ArgumentCaptor.forClass(CalendarEventRequest.class);
    org.mockito.Mockito.verify(service, org.mockito.Mockito.times(2))
        .update(eq(1L), eq(1L), captor.capture(), any(), any(), any());
    assertThat(captor.getAllValues())
        .extracting(CalendarEventRequest::baseTagIds)
        .containsExactly(List.of(1L), null);
  }
}
