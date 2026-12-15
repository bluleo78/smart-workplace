package com.workplace.drive.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.util.Set;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/** DriveFolderController WebMvcTest — 폴더 이름 검증 400 문구가 웹 대화상자 표기와 같아야 한다(WP-2885). */
@SuppressWarnings("null")
class DriveFolderControllerTest extends WebMvcSliceTestBase {

  @Autowired private MockMvc mockMvc;

  @Autowired private DriveFolderService folderService;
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

  /** 인증 토큰 검증 — userId=1 반환. */
  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.validateAccessToken("test-token")).thenReturn(true);
    when(jwtTokenProvider.getUserIdFromToken("test-token")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of());
  }

  /** WP-2885: 공백만 넣은 이름은 서버 400 으로 거절되고, 문구는 웹 대화상자에 그대로 보이는 클라이언트 표기와 같아야 한다. */
  @Test
  void create_blankName_returns400WithClientMessage() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/drive/spaces/9/folders")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"parentId\":null,\"name\":\"  \"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("폴더 이름을 입력해 주세요."))
        .andExpect(jsonPath("$.errors.*").value(Matchers.hasSize(1)));
    verify(folderService, never()).create(anyLong(), anyLong(), any(), anyString());
  }

  /** WP-2885: 이름 변경도 공백만 넣으면 같은 표기의 400 문구로 거절한다 — 생성과 두 표기가 갈리지 않게. */
  @Test
  void rename_blankName_returns400WithClientMessage() throws Exception {
    mockMvc
        .perform(
            patch("/api/v1/drive/folders/7")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"  \"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("폴더 이름을 입력해 주세요."))
        .andExpect(jsonPath("$.errors.*").value(Matchers.hasSize(1)));
    verify(folderService, never()).rename(anyLong(), anyLong(), anyString());
  }
}
