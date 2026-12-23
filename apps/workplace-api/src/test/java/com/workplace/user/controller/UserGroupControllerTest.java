package com.workplace.user.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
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
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.dto.UserGroupDetail;
import com.workplace.user.dto.UserGroupTreeResponse;
import com.workplace.user.exception.UserGroupSubtreeChangedException;
import com.workplace.user.repository.UserRepository;
import com.workplace.user.service.UserGroupService;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/** 사용자 그룹 컨트롤러 슬라이스 테스트 — 라우팅·권한 게이팅·검증. */
@SuppressWarnings("null")
class UserGroupControllerTest extends WebMvcSliceTestBase {
  @Autowired MockMvc mockMvc;
  @Autowired UserGroupService service;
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

  @BeforeEach
  void auth() {
    when(jwt.validateAccessToken("v")).thenReturn(true);
    when(jwt.getUserIdFromToken("v")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("contact:read"));
  }

  @Test
  void tree_withReadPermission_returns200() throws Exception {
    when(service.getTree(1L)).thenReturn(new UserGroupTreeResponse(List.of(), List.of()));
    mockMvc
        .perform(get("/api/v1/user-groups").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.shared").isArray());
  }

  @Test
  void tree_withoutReadPermission_returns403() throws Exception {
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of()); // contact:read 없음
    mockMvc
        .perform(get("/api/v1/user-groups").header("Authorization", "Bearer v"))
        .andExpect(status().isForbidden());
  }

  @Test
  void createPersonal_returns201() throws Exception {
    when(service.create(eq(1L), any()))
        .thenReturn(new UserGroupDetail(5L, null, "내 그룹", null, 1L, "PERSONAL", 0, List.of()));
    String body = "{\"name\":\"내 그룹\",\"visibility\":\"PERSONAL\"}";
    mockMvc
        .perform(
            post("/api/v1/user-groups")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value("내 그룹"));
  }

  @Test
  void create_missingName_returns400() throws Exception {
    String body = "{\"visibility\":\"PERSONAL\"}"; // name 누락(@NotBlank)
    mockMvc
        .perform(
            post("/api/v1/user-groups")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void addMember_missingTargetType_returns400() throws Exception {
    String body = "{\"targetId\":3}"; // targetType 누락(@NotNull)
    mockMvc
        .perform(
            post("/api/v1/user-groups/5/members")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void detail_returns200() throws Exception {
    when(service.getDetail(1L, 5L))
        .thenReturn(new UserGroupDetail(5L, null, "팀", null, null, "SHARED", 0, List.of()));
    mockMvc
        .perform(get("/api/v1/user-groups/5").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value("팀"));
  }

  @Test
  void update_returns200() throws Exception {
    when(service.update(eq(1L), eq(5L), any()))
        .thenReturn(new UserGroupDetail(5L, null, "수정됨", null, 1L, "PERSONAL", 0, List.of()));
    mockMvc
        .perform(
            patch("/api/v1/user-groups/5")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"수정됨\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.name").value("수정됨"));
  }

  @Test
  void update_blankName_returns400() throws Exception {
    // #839 부분 수정: name 생략은 유지지만, 공백 문자열로 보내면 비울 수 없는 이름이라 400 이다.
    mockMvc
        .perform(
            patch("/api/v1/user-groups/5")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"   \"}"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void delete_returns204() throws Exception {
    mockMvc
        .perform(delete("/api/v1/user-groups/5").header("Authorization", "Bearer v"))
        .andExpect(status().isNoContent());
    verify(service).delete(1L, 5L, null);
  }

  /** 아는 하위 id 는 쉼표로 이어 받고, 빈 값은 「아는 하위 없음」(빈 목록)이다(WP-3360). */
  @Test
  void delete_passesKnownSubgroupIds() throws Exception {
    mockMvc
        .perform(
            delete("/api/v1/user-groups/5?knownSubgroupIds=11,13")
                .header("Authorization", "Bearer v"))
        .andExpect(status().isNoContent());
    verify(service).delete(1L, 5L, List.of(11L, 13L));

    mockMvc
        .perform(
            delete("/api/v1/user-groups/6?knownSubgroupIds=").header("Authorization", "Bearer v"))
        .andExpect(status().isNoContent());
    verify(service).delete(1L, 6L, List.of());

    // 쉼표 사이가 비면 null 원소로 넘어가 서비스가 400 으로 거절한다 — 조용히 버리지 않는다.
    mockMvc.perform(
        delete("/api/v1/user-groups/7?knownSubgroupIds=1,,2").header("Authorization", "Bearer v"));
    verify(service).delete(1L, 7L, Arrays.asList(1L, null, 2L));
  }

  @Test
  void delete_unknownSubgroups_returns409WithCodeAndNames() throws Exception {
    doThrow(new UserGroupSubtreeChangedException(List.of("데이터팀"), true))
        .when(service)
        .delete(1L, 5L, List.of());

    mockMvc
        .perform(
            delete("/api/v1/user-groups/5?knownSubgroupIds=").header("Authorization", "Bearer v"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("USER_GROUP_SUBTREE_CHANGED"))
        .andExpect(jsonPath("$.message").value("그사이 하위 그룹이 추가되어 삭제하지 않았습니다: 데이터팀"));
  }

  @Test
  void delete_nonNumericKnownSubgroupIds_returns400() throws Exception {
    mockMvc
        .perform(
            delete("/api/v1/user-groups/5?knownSubgroupIds=abc")
                .header("Authorization", "Bearer v"))
        .andExpect(status().isBadRequest());
    verifyNoInteractions(service);
  }
}
