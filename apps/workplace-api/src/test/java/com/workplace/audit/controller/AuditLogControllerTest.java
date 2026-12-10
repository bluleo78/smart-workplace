package com.workplace.audit.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.workplace.audit.dto.AuditLogFilter;
import com.workplace.audit.dto.AuditLogResponse;
import com.workplace.audit.exception.AuditLogExportLimitException;
import com.workplace.audit.service.AuditLogCsv;
import com.workplace.audit.service.AuditLogExportKey;
import com.workplace.audit.service.AuditLogExportService;
import com.workplace.audit.service.AuditLogService;
import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SuppressWarnings("null")
class AuditLogControllerTest extends WebMvcSliceTestBase {

  @Autowired private MockMvc mockMvc;

  @Autowired private AuditLogService auditLogService;

  @Autowired private AuditLogExportService exportService;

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

  private void mockAuthentication(String... permissions) {
    when(jwtTokenProvider.validateAccessToken("valid-token")).thenReturn(true);
    when(jwtTokenProvider.getUserIdFromToken("valid-token")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of(permissions));
  }

  @Test
  void getAuditLogs_withPermission_returnsList() throws Exception {
    mockAuthentication("audit:read");
    AuditLogResponse log =
        new AuditLogResponse(
            1L,
            1L,
            "admin",
            "CREATE",
            "dataset",
            "5",
            "데이터셋 생성",
            LocalDateTime.of(2026, 2, 15, 10, 0, 0),
            "127.0.0.1",
            "Mozilla/5.0",
            "SUCCESS",
            null,
            null);
    PageResponse<AuditLogResponse> page = new PageResponse<>(List.of(log), 0, 20, 1, 1);
    when(auditLogService.getAuditLogs(null, null, null, null, null, null, null, 0, 20))
        .thenReturn(page);

    mockMvc
        .perform(get("/api/v1/admin/audit-logs").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content[0].username").value("admin"))
        .andExpect(jsonPath("$.content[0].actionType").value("CREATE"))
        .andExpect(jsonPath("$.content[0].resource").value("dataset"))
        .andExpect(jsonPath("$.content[0].result").value("SUCCESS"))
        .andExpect(jsonPath("$.totalElements").value(1));
  }

  @Test
  void getAuditLogs_withSearchFilter_passesParams() throws Exception {
    mockAuthentication("audit:read");
    PageResponse<AuditLogResponse> page = new PageResponse<>(List.of(), 0, 20, 0, 0);
    when(auditLogService.getAuditLogs(
            "admin", null, "CREATE", "dataset", "SUCCESS", null, null, 0, 20))
        .thenReturn(page);

    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs")
                .header("Authorization", "Bearer valid-token")
                .param("search", "admin")
                .param("actionType", "CREATE")
                .param("resource", "dataset")
                .param("result", "SUCCESS"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content").isArray())
        .andExpect(jsonPath("$.totalElements").value(0));
  }

  @Test
  void getAuditLogs_withPagination_passesPageParams() throws Exception {
    mockAuthentication("audit:read");
    PageResponse<AuditLogResponse> page = new PageResponse<>(List.of(), 2, 10, 50, 5);
    when(auditLogService.getAuditLogs(null, null, null, null, null, null, null, 2, 10))
        .thenReturn(page);

    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs")
                .header("Authorization", "Bearer valid-token")
                .param("page", "2")
                .param("size", "10"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.page").value(2))
        .andExpect(jsonPath("$.size").value(10))
        .andExpect(jsonPath("$.totalElements").value(50))
        .andExpect(jsonPath("$.totalPages").value(5));
  }

  @Test
  void getAuditLogs_withMetadata_returnsRawJson() throws Exception {
    mockAuthentication("audit:read");
    AuditLogResponse log =
        new AuditLogResponse(
            1L,
            1L,
            "admin",
            "IMPORT",
            "dataset",
            "3",
            "CSV 임포트",
            LocalDateTime.of(2026, 2, 15, 10, 0, 0),
            "127.0.0.1",
            null,
            "SUCCESS",
            null,
            "{\"rows\":100}");
    PageResponse<AuditLogResponse> page = new PageResponse<>(List.of(log), 0, 20, 1, 1);
    when(auditLogService.getAuditLogs(null, null, null, null, null, null, null, 0, 20))
        .thenReturn(page);

    mockMvc
        .perform(get("/api/v1/admin/audit-logs").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content[0].metadata.rows").value(100));
  }

  /** userId 쿼리 파라미터 (#89) — 사용자 ID로 정확 일치 필터링이 서비스에 전달되는지 검증. */
  @Test
  void getAuditLogs_withUserIdFilter_passesUserIdParam() throws Exception {
    mockAuthentication("audit:read");
    PageResponse<AuditLogResponse> page = new PageResponse<>(List.of(), 0, 20, 0, 0);
    when(auditLogService.getAuditLogs(null, 42L, null, null, null, null, null, 0, 20))
        .thenReturn(page);

    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs")
                .header("Authorization", "Bearer valid-token")
                .param("userId", "42"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.totalElements").value(0));
  }

  // WP-938: 웹은 기간을 KST 하루의 시작·끝 순간을 UTC(Z)로 바꿔 보낸다(toISOString). 저장이 UTC 벽시계(V209)이므로
  // 바인딩은 Z 를 떼고 UTC 벽시계 그대로 LocalDateTime 이 돼야 한다 — JVM 시간대로 옮기면 기간이 9시간 어긋난다.
  @Test
  void getAuditLogs_withUtcInstantRange_bindsUtcWallClock() throws Exception {
    mockAuthentication("audit:read");
    LocalDateTime from = LocalDateTime.of(2026, 10, 23, 15, 0, 0);
    LocalDateTime to = LocalDateTime.of(2026, 10, 24, 14, 59, 59, 999_000_000);
    when(auditLogService.getAuditLogs(null, null, null, null, null, from, to, 0, 20))
        .thenReturn(new PageResponse<>(List.of(), 0, 20, 0, 0));

    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs")
                .header("Authorization", "Bearer valid-token")
                // KST 2026-10-24 하루 = UTC 10-23T15:00 ~ 10-24T14:59:59.999
                .param("startDate", "2026-10-23T15:00:00.000Z")
                .param("endDate", "2026-10-24T14:59:59.999Z"))
        .andExpect(status().isOk());
    verify(auditLogService).getAuditLogs(null, null, null, null, null, from, to, 0, 20);
  }

  // WP-899: 받는 날짜 범위(1900~9999) 밖의 기간은 조회까지 가지 않고 400 + 범위 안내로 거절한다(DB 에서 원인 모를 409 가 나던 것).
  @Test
  void getAuditLogs_withUnsupportedDateRange_returnsBadRequest() throws Exception {
    mockAuthentication("audit:read");

    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs")
                .header("Authorization", "Bearer valid-token")
                .param("startDate", "1899-12-31T15:00:00Z")
                .param("endDate", "+275760-09-13T14:59:59Z"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.startDate").value("날짜는 1900-01-01 ~ 9999-12-31 사이여야 합니다"))
        .andExpect(jsonPath("$.errors.endDate").value("날짜는 1900-01-01 ~ 9999-12-31 사이여야 합니다"));
    verifyNoInteractions(auditLogService);
  }

  @Test
  void getAuditLogs_unauthenticated_returnsUnauthorized() throws Exception {
    mockMvc.perform(get("/api/v1/admin/audit-logs")).andExpect(status().isUnauthorized());
  }

  @Test
  void getAuditLogs_withoutPermission_returnsForbidden() throws Exception {
    mockAuthentication("user:read");

    mockMvc
        .perform(get("/api/v1/admin/audit-logs").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
  }

  // ---- 내보내기(WP-2656) ----

  private static AuditLogResponse sampleRow() {
    return new AuditLogResponse(
        1L,
        1L,
        "admin",
        "CREATE",
        "dataset",
        "5",
        "생성",
        LocalDateTime.of(2026, 1, 1, 15, 30, 0),
        "127.0.0.1",
        "ua",
        "SUCCESS",
        null,
        null);
  }

  @Test
  void export_returnsCsvWithUtf8Filename() throws Exception {
    mockAuthentication("audit:read");
    when(exportService.prepare(any(), any()))
        .thenReturn(
            new AuditLogExportService.Prepared(
                "감사-로그-20261210-1900.csv",
                new AuditLogFilter(null, null, null, null, null, null, null),
                new AuditLogExportKey(sampleRow().actionTime(), 1L),
                1L,
                1));

    when(exportService.readPage(any(), any()))
        .thenReturn(List.of(sampleRow()))
        .thenReturn(List.of());

    MvcResult started =
        mockMvc
            .perform(
                get("/api/v1/admin/audit-logs/export")
                    .header("Authorization", "Bearer valid-token"))
            .andReturn();
    var res =
        started.getRequest().isAsyncStarted()
            ? mockMvc.perform(asyncDispatch(started)).andReturn().getResponse()
            : started.getResponse();

    assertThat(res.getStatus()).isEqualTo(200);
    assertThat(res.getContentType()).isEqualToIgnoringCase("text/csv;charset=UTF-8");
    String disposition = res.getHeader("Content-Disposition");
    assertThat(disposition).contains("attachment").contains("filename*=UTF-8''");
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(body).startsWith("\uFEFF");
    String[] lines = body.substring(1).split("\r\n");
    assertThat(lines).hasSize(2);
    assertThat(lines[0]).isEqualTo(String.join(",", AuditLogCsv.HEADERS));
    assertThat(lines[1]).startsWith("2026-01-02 00:30:00,admin,CREATE,dataset");
  }

  // WP-2666: 0건이면 본문은 머리줄만 쓰고 DB 페이지를 읽지 않는다.
  @Test
  void export_zeroRows_headerOnly_andNeverReadsPage() throws Exception {
    mockAuthentication("audit:read");
    when(exportService.prepare(any(), any()))
        .thenReturn(
            new AuditLogExportService.Prepared(
                "a.csv",
                new AuditLogFilter(null, null, null, null, null, null, null),
                null,
                0L,
                0));

    MvcResult started =
        mockMvc
            .perform(
                get("/api/v1/admin/audit-logs/export")
                    .header("Authorization", "Bearer valid-token"))
            .andReturn();
    var res =
        started.getRequest().isAsyncStarted()
            ? mockMvc.perform(asyncDispatch(started)).andReturn().getResponse()
            : started.getResponse();

    assertThat(res.getContentAsString(StandardCharsets.UTF_8))
        .isEqualTo("\uFEFF" + String.join(",", AuditLogCsv.HEADERS) + "\r\n");
    verify(exportService, never()).readPage(any(), any());
  }

  @Test
  void export_passesFiltersToService() throws Exception {
    mockAuthentication("audit:read");
    when(exportService.prepare(any(), any()))
        .thenReturn(
            new AuditLogExportService.Prepared(
                "a.csv",
                new AuditLogFilter(null, null, null, null, null, null, null),
                null,
                0L,
                0));

    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs/export")
                .header("Authorization", "Bearer valid-token")
                .param("search", "kim")
                .param("userId", "42")
                .param("actionType", "CREATE")
                .param("resource", "dataset")
                .param("result", "SUCCESS")
                .param("startDate", "2026-10-23T15:00:00.000Z")
                .param("endDate", "2026-10-24T14:59:59.999Z"))
        .andReturn();

    verify(exportService)
        .prepare(
            argThat(
                (AuditLogFilter f) ->
                    f.equals(
                        new AuditLogFilter(
                            "kim",
                            42L,
                            "CREATE",
                            "dataset",
                            "SUCCESS",
                            LocalDateTime.of(2026, 10, 23, 15, 0, 0),
                            LocalDateTime.of(2026, 10, 24, 14, 59, 59, 999_000_000)))),
            eq(1L));
  }

  @Test
  void export_withoutPermission_returnsForbidden() throws Exception {
    mockAuthentication("user:read");
    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs/export").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
    verifyNoInteractions(exportService);
  }

  @Test
  void export_unsupportedDate_returnsBadRequest() throws Exception {
    mockAuthentication("audit:read");
    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs/export")
                .header("Authorization", "Bearer valid-token")
                .param("startDate", "1899-12-31T15:00:00Z"))
        .andExpect(status().isBadRequest());
    verifyNoInteractions(exportService);
  }

  @Test
  void export_overLimit_returns400WithMessage() throws Exception {
    mockAuthentication("audit:read");
    when(exportService.prepare(any(), any())).thenThrow(new AuditLogExportLimitException());

    mockMvc
        .perform(
            get("/api/v1/admin/audit-logs/export").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("내보낼 감사 로그가 50,000건을 넘습니다 — 기간을 좁혀 주세요"))
        .andExpect(jsonPath("$.errors.code").value("AUDIT_EXPORT_LIMIT_EXCEEDED"));
  }
}
