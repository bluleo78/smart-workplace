package com.workplace.project;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.matchesPattern;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.exception.ProjectCopySourceException;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * POST /api/v1/projects 의 원본 프로젝트(sourceKey)·가져올 설정(copyItems) 요청 검증과 원본 권한 통합 테스트(WP-2975).
 *
 * <p>무엇을·왜: HTTP 경계만 다룬다 — 요청 필드의 짝 검증(400·모르는 항목의 한국어 400), 원본 확인(없음 404·팀/공개 비멤버와 개인 원본 403, 오류 칸
 * {@code errors.sourceKey}), 실패 시 프로젝트가 만들어지지 않음, 회사 관리자·원본 멤버의 허용, 원본 없는 생성의 기존 동작 유지를 실제 서비스·예외
 * 처리기까지 통과시켜 고정한다. 설정 8가지의 복사 결과는 {@code ProjectSettingsCopyTest} 가 본다.
 */
@Transactional
class ProjectCreateCopySourceHttpTest extends IntegrationTestBase {

  @Autowired MockMvc mockMvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;

  private long callerId;
  private String token;
  private String newKey;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    callerId = newUser(false);
    token = jwtTokenProvider.generateAccessToken(callerId, "user-" + callerId);
    newKey = uniqueProjectKey("IO");
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  /** 프로젝트 생성 게이트(project:write)를 지나는 사용자를 만든다. admin 이면 ADMIN 역할도 준다. */
  private long newUser(boolean admin) {
    long userId = TestFixtures.createHuman(dsl);
    Long userRoleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, userRoleId)
        .execute();
    TestFixtures.activeMemberOfCurrentTenant(dsl, userId);
    if (admin) {
      TestFixtures.grantRole(dsl, userId, "ADMIN");
    }
    return userId;
  }

  private String tokenOf(long userId) {
    return jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }

  private ResultActions postProject(String json) throws Exception {
    return postProject(token, json);
  }

  private ResultActions postProject(String bearer, String json) throws Exception {
    return mockMvc.perform(
        post("/api/v1/projects")
            .header("Authorization", "Bearer " + bearer)
            .contentType(MediaType.APPLICATION_JSON)
            .content(json));
  }

  /** 다른 사람이 만든 공유 프로젝트(type: TEAM·OPEN)를 원본으로 만든다 — 호출자는 멤버가 아니다. */
  private String foreignSource(String type) {
    long other = newUser(false);
    String key = uniqueProjectKey("SR");
    projectService.create(other, new CreateProjectRequest(key, "원본", null, type));
    return key;
  }

  private boolean exists(String key) {
    return dsl.fetchExists(PROJECT, PROJECT.KEY.eq(key));
  }

  private String body(String sourceKey, String copyItemsJson, String type) {
    StringBuilder sb = new StringBuilder("{\"key\":\"" + newKey + "\",\"name\":\"x\"");
    if (type != null) {
      sb.append(",\"type\":\"").append(type).append("\"");
    }
    if (sourceKey != null) {
      sb.append(",\"sourceKey\":\"").append(sourceKey).append("\"");
    }
    if (copyItemsJson != null) {
      sb.append(",\"copyItems\":").append(copyItemsJson);
    }
    return sb.append("}").toString();
  }

  @Test
  @DisplayName("copyItems 만 있고 sourceKey 가 없으면 400")
  void copyItems_without_sourceKey_is_400() throws Exception {
    postProject(body(null, "[\"LABELS\"]", "TEAM"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("가져올 원본 프로젝트를 고르세요"));
    assertThat(exists(newKey)).isFalse();
  }

  @Test
  @DisplayName("sourceKey 가 있는데 copyItems 가 빈 배열이면 400")
  void empty_copyItems_is_400() throws Exception {
    String source = foreignSource("OPEN");
    postProject(body(source, "[]", "TEAM"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("가져올 설정을 하나 이상 고르세요"));
    assertThat(exists(newKey)).isFalse();
  }

  @Test
  @DisplayName("개인 프로젝트에 sourceKey 를 주면 400")
  void personal_type_with_sourceKey_is_400() throws Exception {
    String source = foreignSource("OPEN");
    postProject(body(source, "[\"LABELS\"]", "PERSONAL"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("개인 프로젝트는 설정을 가져올 수 없습니다"));
  }

  @Test
  @DisplayName("없는 원본은 404 + errors.sourceKey, 프로젝트는 만들어지지 않는다")
  void missing_source_is_404_with_field_error() throws Exception {
    postProject(body("NOSUCH", "[\"LABELS\"]", "TEAM"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.sourceKey").value(ProjectCopySourceException.MESSAGE));
    assertThat(exists(newKey)).isFalse();
  }

  @Test
  @DisplayName("TEAM 원본의 비멤버는 403 + errors.sourceKey, 프로젝트는 만들어지지 않는다")
  void team_source_non_member_is_403() throws Exception {
    String source = foreignSource("TEAM");
    postProject(body(source, "[\"LABELS\"]", "TEAM"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.sourceKey").value(ProjectCopySourceException.MESSAGE));
    assertThat(exists(newKey)).isFalse();
  }

  @Test
  @DisplayName("OPEN 원본이라도 비멤버는 403")
  void open_source_non_member_is_403() throws Exception {
    String source = foreignSource("OPEN");
    postProject(body(source, "[\"LABELS\"]", "TEAM"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.sourceKey").value(ProjectCopySourceException.MESSAGE));
    assertThat(exists(newKey)).isFalse();
  }

  @Test
  @DisplayName("다른 사람의 개인 프로젝트를 원본으로 하면 403")
  void personal_source_is_403() throws Exception {
    long other = newUser(false);
    String personalKey = uniqueProjectKey("PS");
    projectService.create(other, new CreateProjectRequest(personalKey, "개인", null, "PERSONAL"));
    String realKey =
        dsl.select(PROJECT.KEY)
            .from(PROJECT)
            .where(PROJECT.TYPE.eq("PERSONAL").and(PROJECT.OWNER_ID.eq(other)))
            .limit(1)
            .fetchOne(PROJECT.KEY);
    postProject(body(realKey, "[\"LABELS\"]", "TEAM"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.sourceKey").value(ProjectCopySourceException.MESSAGE));
    assertThat(exists(newKey)).isFalse();
  }

  @Test
  @DisplayName("ADMIN 은 멤버가 아니어도 TEAM 원본을 쓸 수 있다")
  void admin_non_member_can_use_team_source() throws Exception {
    String source = foreignSource("TEAM");
    long admin = newUser(true);
    postProject(tokenOf(admin), body(source, "[\"LABELS\"]", "TEAM"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.key").value(newKey));
    assertThat(exists(newKey)).isTrue();
  }

  @Test
  @DisplayName("원본의 멤버는 TEAM 원본을 쓸 수 있다")
  void member_can_use_team_source() throws Exception {
    long other = newUser(false);
    String source = uniqueProjectKey("SM");
    projectService.create(other, new CreateProjectRequest(source, "원본", null, "TEAM"));
    postProject(tokenOf(other), body(source, null, "TEAM")).andExpect(status().isOk());
    assertThat(exists(newKey)).isTrue();
  }

  @Test
  @DisplayName("알 수 없는 copyItems 값은 한국어 400")
  void unknown_copy_item_is_korean_400() throws Exception {
    String source = foreignSource("OPEN");
    postProject(body(source, "[\"NOPE\"]", "TEAM"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(matchesPattern(".*[가-힣].*")));
  }

  @Test
  @DisplayName("sourceKey 없이 만들면 지금처럼 기본 상태 4개로 200")
  void no_source_creates_as_before() throws Exception {
    postProject(body(null, null, "TEAM"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.key").value(newKey));
    Long id =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(newKey)).fetchOne(PROJECT.ID);
    assertThat(dsl.fetchCount(PROJECT_STATUS, PROJECT_STATUS.PROJECT_ID.eq(id))).isEqualTo(4);
  }
}
