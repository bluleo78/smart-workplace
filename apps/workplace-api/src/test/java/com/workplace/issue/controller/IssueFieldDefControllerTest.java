package com.workplace.issue.controller;

import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.IssueFieldDefResponse;
import com.workplace.issue.exception.FieldDefConflictException;
import com.workplace.issue.service.IssueFieldDefService;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/**
 * IssueFieldDefController @WebMvcTest — 낡은 version 409 응답과 version 필드 노출 (WP-2645). Service 는 mock.
 */
@SuppressWarnings("null")
class IssueFieldDefControllerTest extends WebMvcSliceTestBase {

  @Autowired private MockMvc mockMvc;

  @Autowired private IssueFieldDefService service;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private PermissionService permissionService;

  @BeforeEach
  void auth() {
    PermissionMocks.mirrorActiveMember(permissionService);
    when(jwtTokenProvider.validateAccessToken("valid-token")).thenReturn(true);
    when(jwtTokenProvider.getUserIdFromToken("valid-token")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L))
        .thenReturn(Set.of("project:read", "project:manage"));
  }

  /** 낡은 version 으로 PATCH → 409 와 errors.code. 본문의 version 이 요청 객체에 담겨 서비스로 가는지도 함께 본다. */
  @Test
  void patch_낡은_version_이면_409_와_사유_코드() throws Exception {
    when(service.update(
            anyLong(), eq("WP"), eq(5L), argThat(r -> Integer.valueOf(1).equals(r.version()))))
        .thenThrow(new FieldDefConflictException());

    mockMvc
        .perform(
            patch("/api/v1/projects/WP/fields/5")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"a\",\"type\":\"TEXT\",\"version\":1}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("FIELD_DEF_VERSION_CONFLICT"));
  }

  /** GET 응답에 version 필드가 실린다. */
  @Test
  void get_응답에_version_이_있다() throws Exception {
    when(service.list(anyLong(), eq("WP")))
        .thenReturn(
            List.of(new IssueFieldDefResponse(5L, 1L, "a", "TEXT", null, 0, 3, null, null)));

    mockMvc
        .perform(get("/api/v1/projects/WP/fields").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].version").value(3));
  }
}
