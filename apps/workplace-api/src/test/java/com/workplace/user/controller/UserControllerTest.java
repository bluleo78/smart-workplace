package com.workplace.user.controller;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.permission.service.PermissionService;
import com.workplace.role.dto.RoleNameResponse;
import com.workplace.role.dto.RoleResponse;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.dto.*;
import com.workplace.user.repository.UserRepository;
import com.workplace.user.service.UserService;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

@SuppressWarnings("null")
class UserControllerTest extends WebMvcSliceTestBase {

  @Autowired private MockMvc mockMvc;

  @Autowired private ObjectMapper objectMapper;

  @Autowired private UserService userService;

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
  void getMe_authenticated_returnsProfile() throws Exception {
    mockAuthentication();
    UserDetailResponse detail =
        new UserDetailResponse(
            1L,
            "testuser",
            "test@example.com",
            "Test User",
            true,
            LocalDateTime.now(),
            List.of(new RoleResponse(1L, "USER", "Regular user", true)),
            "HUMAN",
            false,
            true,
            null);
    when(userService.getMyProfile(1L)).thenReturn(detail);

    mockMvc
        .perform(get("/api/v1/users/me").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.username").value("testuser"))
        .andExpect(jsonPath("$.roles[0].name").value("USER"));
  }

  @Test
  void updateMe_authenticated_returnsUpdated() throws Exception {
    mockAuthentication("user:write:self");
    UpdateProfileRequest request = new UpdateProfileRequest("New Name", "new@example.com");

    mockMvc
        .perform(
            put("/api/v1/users/me")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isNoContent());

    verify(userService).updateProfile(1L, "New Name", "new@example.com");
  }

  @Test
  void changePassword_authenticated_returnsNoContent() throws Exception {
    mockAuthentication("user:write:self");
    ChangePasswordRequest request = new ChangePasswordRequest("oldpassword", "newPassword123");

    mockMvc
        .perform(
            put("/api/v1/users/me/password")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isNoContent());

    // WP-48: amr 없는 브라우저 JWT 는 비밀번호 세션(PASSWORD) details 로 전달된다.
    verify(userService)
        .changePassword(
            1L,
            "oldpassword",
            "newPassword123",
            com.workplace.global.security.AuthDetails.PASSWORD,
            null);
  }

  @Test
  void changePassword_passesSessionIdOfAccessToken() throws Exception {
    // WP-3542: 끊긴 로그인을 서비스가 가려낼 수 있게 access 토큰의 세션 id(sid)가 다섯째 인자로 넘어간다.
    mockAuthentication("user:write:self");
    UUID sessionId = UUID.randomUUID();
    when(jwtTokenProvider.getSessionIdFromToken("valid-token")).thenReturn(sessionId);
    ChangePasswordRequest request = new ChangePasswordRequest("oldpassword", "newPassword123");

    mockMvc
        .perform(
            put("/api/v1/users/me/password")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isNoContent());

    verify(userService)
        .changePassword(
            1L,
            "oldpassword",
            "newPassword123",
            com.workplace.global.security.AuthDetails.PASSWORD,
            sessionId);
  }

  @Test
  void changePassword_reissuedSession_setsNewRefreshCookie() throws Exception {
    // WP-566: 서비스가 옛 세션을 모두 폐기하고 새 refresh 토큰을 돌려주면, 바꾼 세션이 이어지도록 그 토큰을 쿠키로 싣는다.
    mockAuthentication("user:write:self");
    when(userService.changePassword(eq(1L), anyString(), anyString(), any(), any()))
        .thenReturn("reissued-refresh");
    ChangePasswordRequest request = new ChangePasswordRequest("oldpassword", "newPassword123");

    mockMvc
        .perform(
            put("/api/v1/users/me/password")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isNoContent())
        .andExpect(
            header()
                .string(
                    "Set-Cookie",
                    org.hamcrest.Matchers.allOf(
                        org.hamcrest.Matchers.containsString("refreshToken=reissued-refresh"),
                        org.hamcrest.Matchers.containsString("Path=/api/v1/auth"),
                        org.hamcrest.Matchers.containsString("HttpOnly"))));
  }

  @Test
  void getUsers_withPermission_returnsList() throws Exception {
    mockAuthentication("user:read");
    PageResponse<UserListItemResponse> page =
        new PageResponse<>(
            List.of(
                new UserListItemResponse(
                    1L,
                    "testuser",
                    "test@example.com",
                    "Test User",
                    true,
                    LocalDateTime.now(),
                    "HUMAN",
                    List.of(new RoleNameResponse(2L, "USER")))),
            0,
            20,
            1,
            1);
    when(userService.getUserList(null, 0, 20, "HUMAN", null)).thenReturn(page);

    mockMvc
        .perform(get("/api/v1/users").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content[0].username").value("testuser"))
        .andExpect(jsonPath("$.content[0].roles[0].name").value("USER"))
        .andExpect(jsonPath("$.totalElements").value(1));
  }

  @Test
  void getUsers_withRoleIdButWithoutUserRead_returnsForbidden() throws Exception {
    // WP-2633: 역할 정보는 관리자(user:read)만 본다 — 구성원 디렉터리 권한(member:read)만으로는 roles·roleId 필터를 쓸 수 없다.
    mockAuthentication("member:read");

    mockMvc
        .perform(
            get("/api/v1/users").param("roleId", "7").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
    verify(userService, org.mockito.Mockito.never())
        .getUserList(any(), anyInt(), anyInt(), any(), any());
  }

  @Test
  void getUsers_withRoleId_forwardsRoleIdToService() throws Exception {
    // WP-2633: 설정 › 구성원 목록의 역할 필터 — roleId 쿼리가 서비스 조회 조건으로 그대로 넘어간다.
    mockAuthentication("user:read");
    when(userService.getUserList(null, 0, 20, "HUMAN", 7L))
        .thenReturn(new PageResponse<>(List.of(), 0, 20, 0, 0));

    mockMvc
        .perform(
            get("/api/v1/users").param("roleId", "7").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.totalElements").value(0));
    verify(userService).getUserList(null, 0, 20, "HUMAN", 7L);
  }

  @Test
  void getUsers_withKindAll_forwardsToServiceAndIncludesAgent() throws Exception {
    // 새 메시지 받는사람 검색(#691) — kind=ALL 을 명시하면 HUMAN/AGENT 모두 포함된 결과가 그대로 응답에 실린다.
    mockAuthentication("user:read");
    PageResponse<UserListItemResponse> page =
        new PageResponse<>(
            List.of(
                new UserListItemResponse(
                    9L,
                    "myai",
                    "myai@example.com",
                    "My AI",
                    true,
                    LocalDateTime.now(),
                    "AGENT",
                    List.of())),
            0,
            20,
            1,
            1);
    when(userService.getUserList("My AI", 0, 20, "ALL", null)).thenReturn(page);

    mockMvc
        .perform(
            get("/api/v1/users")
                .param("search", "My AI")
                .param("kind", "ALL")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content[0].kind").value("AGENT"));
  }

  @Test
  void getUsers_withInvalidKind_returnsBadRequest() throws Exception {
    // kind 화이트리스트(HUMAN|AGENT|ALL) 밖의 값은 400 — 임의 문자열로 조건을 우회하지 못하게 방어.
    mockAuthentication("user:read");

    mockMvc
        .perform(
            get("/api/v1/users")
                .param("kind", "BOGUS")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void getUserById_withPermission_returnsUser() throws Exception {
    mockAuthentication("user:read");
    UserDetailResponse detail =
        new UserDetailResponse(
            2L,
            "otheruser",
            "other@example.com",
            "Other User",
            true,
            LocalDateTime.now(),
            List.of(),
            "HUMAN",
            false,
            true,
            null);
    when(userService.getUserById(2L)).thenReturn(detail);

    mockMvc
        .perform(get("/api/v1/users/2").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.username").value("otheruser"));
  }

  @Test
  void setUserRoles_withPermission_returnsNoContent() throws Exception {
    mockAuthentication("role:assign");
    SetRolesRequest request = new SetRolesRequest(List.of(1L, 2L), null);

    mockMvc
        .perform(
            put("/api/v1/users/2/roles")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isNoContent());

    verify(userService).setUserRoles(eq(2L), eq(List.of(1L, 2L)), any(), isNull());
  }

  @Test
  void setUserRoles_withEmptyRoleIds_returnsBadRequest() throws Exception {
    // 빈 roleIds 는 @NotEmpty 검증 실패 → 400 Bad Request (#150)
    mockAuthentication("role:assign");
    SetRolesRequest request = new SetRolesRequest(List.of(), null);

    mockMvc
        .perform(
            put("/api/v1/users/2/roles")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest());
  }

  @Test
  void updateProfile_nameOver50_returns400_andDoesNotCallService() throws Exception {
    // WP-569: DTO 가 100자까지 받고 DB 는 50자라 51~100자가 영어 「Data integrity violation」 409 로 새던 결함.
    mockAuthentication("user:write:self");

    mockMvc
        .perform(
            put("/api/v1/users/me")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"" + "가".repeat(51) + "\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름은 50자까지 쓸 수 있습니다"));

    org.mockito.Mockito.verifyNoInteractions(userService);
  }

  @Test
  void setUserActive_withPermission_returnsNoContent() throws Exception {
    mockAuthentication("user:write");
    SetActiveRequest request = new SetActiveRequest(false, null);

    mockMvc
        .perform(
            put("/api/v1/users/2/active")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isNoContent());

    verify(userService).setUserActive(2L, false, 1L, null);
  }

  @Test
  void setUserActive_missingActive_returns400_andDoesNotCallService() throws Exception {
    // WP-568: 빈 본문 {} 이 원시 boolean 기본값 false 로 바뀌어 「정지」가 되던 결함 — 필수값 누락은 400.
    mockAuthentication("user:write");

    mockMvc
        .perform(
            put("/api/v1/users/2/active")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.active").value("활성 여부(active)를 보내 주세요"));

    org.mockito.Mockito.verifyNoInteractions(userService);
  }

  @Test
  void getUsers_unauthenticated_returnsUnauthorized() throws Exception {
    mockMvc.perform(get("/api/v1/users")).andExpect(status().isUnauthorized());
  }
}
