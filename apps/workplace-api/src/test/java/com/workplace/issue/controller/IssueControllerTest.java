package com.workplace.issue.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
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
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueAiContext;
import com.workplace.issue.dto.IssueDetailResponse;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueSearchResponse;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.exception.IssueAiDisabledException;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.outbound.IssueAiSummaryService;
import com.workplace.issue.service.IssueAiClassifyService;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.issue.service.IssueService;
import com.workplace.permission.service.PermissionService;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/** IssueController @WebMvcTest. JWT/Permission/Service 모두 mock. */
@SuppressWarnings("null")
class IssueControllerTest extends WebMvcSliceTestBase {

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;

  @Autowired private IssueService issueService;
  @Autowired private IssueSearchService issueSearchService;
  @Autowired private IssueAiClassifyService issueAiClassifyService;
  @Autowired private IssueAiSummaryService aiSummaryService;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;
  @Autowired private PermissionService permissionService;

  /** WP-420: JWT tenant 경로가 기존 getUserPermissions 스텁을 따르게 한다(PermissionMocks 참고). */
  @BeforeEach
  void mirrorActiveMemberPermissions() {
    PermissionMocks.mirrorActiveMember(permissionService);
  }

  @Autowired private MembershipRepository membershipRepository;

  @Autowired private AgentApiKeyRepository agentApiKeyRepository;
  @Autowired private UserApiTokenRepository userApiTokenRepository;

  @Autowired private UserRepository userRepository;

  /** valid-token 인증 + 주어진 권한 부여. */
  private void mockAuthentication(String... permissions) {
    when(jwtTokenProvider.validateAccessToken("valid-token")).thenReturn(true);
    when(jwtTokenProvider.getUserIdFromToken("valid-token")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of(permissions));
  }

  private IssueResponse sampleIssue() {
    return new IssueResponse(
        100L,
        "WP",
        1,
        "title",
        "TODO",
        null,
        null,
        null,
        "MID",
        null,
        null,
        null,
        null,
        1L,
        Instant.now(),
        Instant.now(),
        null,
        List.of(),
        0,
        null,
        List.of(),
        null,
        0,
        0,
        List.of(),
        List.of(),
        false,
        List.of(),
        1,
        List.of(),
        null,
        null,
        null,
        null,
        null,
        List.of());
  }

  private IssueDetailResponse sampleDetail() {
    return new IssueDetailResponse(
        sampleIssue(),
        "body",
        List.of(),
        List.of(),
        List.of(),
        null,
        true,
        true,
        true,
        true,
        null,
        false,
        List.of(),
        List.of(),
        null,
        null);
  }

  @Test
  void list_happyPath_returnsSearchResponse() throws Exception {
    // Phase 2: list 엔드포인트는 IssueSearchService 를 통한 cursor 페이징 응답을 반환.
    mockAuthentication("project:read");
    IssueSearchResponse resp = new IssueSearchResponse(List.of(sampleIssue()), null, false);
    when(issueSearchService.search(eq(1L), eq("WP"), any())).thenReturn(resp);

    mockMvc
        .perform(get("/api/v1/projects/WP/issues").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[0].title").value("title"))
        .andExpect(jsonPath("$.hasMore").value(false));
  }

  @Test
  void create_happyPath_returnsIssue() throws Exception {
    mockAuthentication("issue:write");
    when(issueService.create(eq(1L), eq("WP"), any())).thenReturn(sampleIssue());

    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateIssueRequest(
                            "title", "body", "MID", null, null, null, null, null))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.title").value("title"));
  }

  /**
   * WP-356 — 레코드에 호환 생성자가 생겨도 JSON 은 정식(canonical) 생성자로 묶여 labelIds·milestoneId·cycleIds 가 서비스까지
   * 전달된다.
   */
  @Test
  void create_bindsLabelsMilestoneAndCycles() throws Exception {
    mockAuthentication("issue:write");
    when(issueService.create(eq(1L), eq("WP"), any())).thenReturn(sampleIssue());

    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"title\":\"t\",\"labelIds\":[3,4],\"milestoneId\":7,\"cycleIds\":[9]}"))
        .andExpect(status().isOk());

    var captor = org.mockito.ArgumentCaptor.forClass(CreateIssueRequest.class);
    org.mockito.Mockito.verify(issueService).create(eq(1L), eq("WP"), captor.capture());
    org.assertj.core.api.Assertions.assertThat(captor.getValue().labelIds())
        .containsExactly(3L, 4L);
    org.assertj.core.api.Assertions.assertThat(captor.getValue().milestoneId()).isEqualTo(7L);
    org.assertj.core.api.Assertions.assertThat(captor.getValue().cycleIds()).containsExactly(9L);
  }

  @Test
  void create_titleBlank_returns400() throws Exception {
    mockAuthentication("issue:write");

    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateIssueRequest("", "body", null, null, null, null, null, null))))
        .andExpect(status().isBadRequest());
  }

  /**
   * WP-885: 이슈 본문은 5만자까지 — Jira 이전 본문(최대 2.5만자)이 들어가야 한다. 생성·수정 모두 5만자는 통과, 5만 1자는 400 이고 서비스까지 가지
   * 않는다.
   */
  @Test
  void create_and_patch_bodyUpTo50000Chars_accepted_over_rejected() throws Exception {
    mockAuthentication("issue:write");
    when(issueService.create(eq(1L), eq("WP"), any())).thenReturn(sampleIssue());
    when(issueService.update(eq(1L), eq("WP"), eq(1), any())).thenReturn(sampleDetail());
    String max = "가".repeat(50_000);
    String over = "가".repeat(50_001);

    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateIssueRequest("title", max, null, null, null, null, null, null))))
        .andExpect(status().isOk());
    mockMvc
        .perform(
            patch("/api/v1/projects/WP/issues/1")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(java.util.Map.of("body", max))))
        .andExpect(status().isOk());
    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreateIssueRequest("title", over, null, null, null, null, null, null))))
        .andExpect(status().isBadRequest());
    mockMvc
        .perform(
            patch("/api/v1/projects/WP/issues/1")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(java.util.Map.of("body", over))))
        .andExpect(status().isBadRequest());
  }

  /** WP-2098 — 하위 태스크가 달린 이슈를 에픽으로 바꾸는데 변환 유형이 없으면 400 + code·issueKeys 를 싣는다. */
  @Test
  void updateType_subtask_conversion_required_returns_code_and_keys() throws Exception {
    mockAuthentication("issue:write");
    when(issueService.setType(anyLong(), eq("WP"), eq(1), eq(9L), any(), any(), eq(false), any()))
        .thenThrow(
            new com.workplace.issue.exception.SubtaskConversionRequiredException(
                List.of("WP-3", "WP-4", "WP-5")));

    mockMvc
        .perform(
            patch("/api/v1/projects/WP/issues/1/type")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(java.util.Map.of("typeId", 9))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("SUBTASK_CONVERT_REQUIRED"))
        .andExpect(jsonPath("$.errors.issueKeys").value("WP-3,WP-4,WP-5"));
  }

  /**
   * 5단계(WP-886) 밖의 우선순위(FOO·URGENT·소문자)는 생성·수정 모두 서비스에 닿기 전에 400 이다. 새 두 단계가 DB 까지 통과하는지는
   * IssuePriorityFiveLevelsTest(실 DB)가 지킨다.
   */
  @Test
  void create_and_patch_invalidPriority_returns400() throws Exception {
    mockAuthentication("issue:write");

    for (String priority : List.of("FOO", "URGENT", "highest")) {
      mockMvc
          .perform(
              post("/api/v1/projects/WP/issues")
                  .header("Authorization", "Bearer valid-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(
                      objectMapper.writeValueAsString(
                          new CreateIssueRequest(
                              "title", "body", priority, null, null, null, null, null))))
          .andExpect(status().isBadRequest());
      mockMvc
          .perform(
              patch("/api/v1/projects/WP/issues/1")
                  .header("Authorization", "Bearer valid-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(java.util.Map.of("priority", priority))))
          .andExpect(status().isBadRequest());
    }
  }

  @Test
  void get_happyPath_returnsDetail() throws Exception {
    mockAuthentication("project:read");
    when(issueService.get(1L, "WP", 1)).thenReturn(sampleDetail());

    mockMvc
        .perform(get("/api/v1/projects/WP/issues/1").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.summary.title").value("title"));
  }

  @Test
  void patch_statusChange_returnsUpdated() throws Exception {
    mockAuthentication("issue:write");
    when(issueService.update(eq(1L), eq("WP"), eq(1), any())).thenReturn(sampleDetail());

    mockMvc
        .perform(
            patch("/api/v1/projects/WP/issues/1")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"IN_PROGRESS\"}"))
        .andExpect(status().isOk());
  }

  /**
   * WP-725: 날짜는 1900-01-01 ~ 9999-12-31 만 받는다 — 10000년 이후는 저장돼 이슈 상세가 열리지 않았고, 음수 연도는 다른 날짜로 바뀌어
   * 저장됐다. JSON 날짜 해석 단계에서 한국어 400 으로 거절해 서비스까지 가지 않는다.
   */
  @Test
  void patch_dateOutsideSupportedRange_returns400() throws Exception {
    mockAuthentication("issue:write");
    for (String body :
        new String[] {
          "{\"dueDate\":\"+10000-01-01\"}",
          "{\"startDate\":\"-0001-01-01\"}",
          "{\"dueDate\":\"+999999999-12-31\"}"
        }) {
      mockMvc
          .perform(
              patch("/api/v1/projects/WP/issues/1")
                  .header("Authorization", "Bearer valid-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(body))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.message").value("날짜는 1900-01-01 ~ 9999-12-31 사이여야 합니다"));
    }
    verify(issueService, org.mockito.Mockito.never())
        .update(any(), any(), any(Integer.class), any());
  }

  /** #611 옛 version 으로 수정하면 409 + 충돌 안내 문구. */
  @Test
  void patch_staleVersion_returns409() throws Exception {
    mockAuthentication("issue:write");
    when(issueService.update(eq(1L), eq("WP"), eq(1), any()))
        .thenThrow(new com.workplace.issue.exception.IssueConflictException("WP-1"));

    mockMvc
        .perform(
            patch("/api/v1/projects/WP/issues/1")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"title\":\"x\",\"version\":1}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("먼저")));
  }

  /** #611 응답 요약에 version 이 실린다 — 클라이언트가 다음 저장에 그대로 보낸다. */
  @Test
  void patch_responseExposesVersion() throws Exception {
    mockAuthentication("issue:write");
    when(issueService.update(eq(1L), eq("WP"), eq(1), any())).thenReturn(sampleDetail());

    mockMvc
        .perform(
            patch("/api/v1/projects/WP/issues/1")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"title\":\"x\"}"))
        .andExpect(jsonPath("$.summary.version").value(1));
  }

  @Test
  void patch_invalidStatus_returns400() throws Exception {
    mockAuthentication("issue:write");

    mockMvc
        .perform(
            patch("/api/v1/projects/WP/issues/1")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdateIssueRequest(
                            null, null, "UNKNOWN", null, null, null, null, false, null, false, null,
                            null, null))))
        .andExpect(status().isBadRequest());
  }

  @Test
  void delete_happyPath_returns204() throws Exception {
    mockAuthentication("issue:write");

    mockMvc
        .perform(
            delete("/api/v1/projects/WP/issues/1").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNoContent());

    verify(issueService).softDelete(1L, "WP", 1);
  }

  @Test
  void delete_byNonReporterNonOwner_returns403() throws Exception {
    // reporter/OWNER 가 아닌 사용자가 이슈 삭제 시도 시 403 — 권한 가드 검증
    mockAuthentication("issue:write");
    doThrow(new ProjectAccessDeniedException("이슈는 작성자나 프로젝트 소유자만 삭제할 수 있습니다"))
        .when(issueService)
        .softDelete(eq(1L), eq("WP"), eq(1));

    mockMvc
        .perform(
            delete("/api/v1/projects/WP/issues/1").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
  }

  @Test
  void nonMember_returns403() throws Exception {
    mockAuthentication("project:read");
    when(issueService.get(1L, "WP", 1)).thenThrow(new ProjectAccessDeniedException("멤버 아님"));

    mockMvc
        .perform(get("/api/v1/projects/WP/issues/1").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
  }

  @Test
  void notFound_returns404() throws Exception {
    mockAuthentication("project:read");
    when(issueService.get(1L, "WP", 99)).thenThrow(new IssueNotFoundException("WP", 99));

    mockMvc
        .perform(get("/api/v1/projects/WP/issues/99").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound());
  }

  @Test
  void generateAiSummary_happyPath_returnsAiContext() throws Exception {
    // AI 요약 생성 엔드포인트 — service 스텁이 aiContext 를 반환할 때 200 + aiContext 필드 검증.
    mockAuthentication("project:read");
    when(issueService.resolveAccessibleIssueId(1L, "WP", 1)).thenReturn(100L);
    IssueAiContext aiCtx = new IssueAiContext("요약 내용", "다음 행동", Instant.now(), List.of());
    IssueDetailResponse detail =
        new IssueDetailResponse(
            sampleIssue(),
            "body",
            List.of(),
            List.of(),
            List.of(),
            aiCtx,
            true,
            true,
            true,
            true,
            null,
            false,
            List.of(),
            List.of(),
            null,
            null);
    when(issueService.get(1L, "WP", 1)).thenReturn(detail);

    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues/1/ai-summary")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.summary").value("요약 내용"))
        .andExpect(jsonPath("$.nextAction").value("다음 행동"));
  }

  /** AI 연동이 꺼져 있으면(WP-1640) 409 + errors.code=AI_DISABLED + 서버 문구 — 처리기에 등록돼 500 이 되지 않는다. */
  @Test
  void generateAiSummary_aiDisabled_returns409WithCode() throws Exception {
    mockAuthentication("project:read");
    when(issueService.resolveAccessibleIssueId(1L, "WP", 1)).thenReturn(100L);
    doThrow(new IssueAiDisabledException("AI 연동이 꺼져 있어 요약을 만들 수 없습니다."))
        .when(aiSummaryService)
        .generateOnDemand(100L);

    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues/1/ai-summary")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AI_DISABLED"))
        .andExpect(jsonPath("$.message").value("AI 연동이 꺼져 있어 요약을 만들 수 없습니다."));
  }

  @Test
  void generateAiSummary_nonMember_returns403() throws Exception {
    // 멤버 아닌 사용자 → 403 거부 검증.
    mockAuthentication("project:read");
    when(issueService.resolveAccessibleIssueId(1L, "WP", 1))
        .thenThrow(new com.workplace.project.exception.ProjectAccessDeniedException("멤버 아님"));

    mockMvc
        .perform(
            post("/api/v1/projects/WP/issues/1/ai-summary")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
  }

  /** 이슈 생성의 labelIds·cycleIds null 원소는 400(WP-743 — 500 이 났다). */
  @Test
  void create_목록에_null_원소가_있으면_400() throws Exception {
    mockAuthentication("issue:write");
    for (String field : List.of("labelIds", "cycleIds")) {
      mockMvc
          .perform(
              post("/api/v1/projects/WP/issues")
                  .header("Authorization", "Bearer valid-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content("{\"title\":\"n\",\"typeId\":1,\"" + field + "\":[null]}"))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors['" + field + "[0]']").value("값이 필요합니다"));
    }
    verify(issueService, never()).create(anyLong(), any(), any());
  }
}
