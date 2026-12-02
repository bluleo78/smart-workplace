package com.workplace.version;

import static com.workplace.jooq.Tables.PERMISSION;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.ROLE_PERMISSION;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2264 버전 변경 권한 — 프로젝트 OWNER·ADMIN 에 더해 {@code version:manage} 를 받은 멤버도 버전을 만들고 고친다. 마일스톤·사이클·멤버
 * 관리는 여전히 OWNER 만이다. 컨트롤러의 {@code @RequirePermission} 까지 거치도록 HTTP(MockMvc)로 부른다.
 */
@Transactional
class VersionManagePermissionTest extends IntegrationTestBase {

  private static final String DENIED =
      "버전을 다룰 권한이 없습니다 — 프로젝트 소유자이거나 version:manage 권한이 있는 멤버여야 합니다";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;

  private long ownerId;
  private long memberWithVm;
  private long plainMember;
  private long outsiderWithVm;
  private long adminId;
  private String key;
  private String base;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = withMembership(TestFixtures.createHuman(dsl));
    grantCustomRole(ownerId, "project:read", "project:write", "project:manage");
    memberWithVm = withMembership(TestFixtures.createHuman(dsl));
    grantCustomRole(memberWithVm, "project:read", "version:manage");
    plainMember = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, plainMember, "USER");
    outsiderWithVm = withMembership(TestFixtures.createHuman(dsl));
    grantCustomRole(outsiderWithVm, "project:read", "version:manage");
    adminId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, adminId, "ADMIN");
    key = uniqueProjectKey("VMP");
    projectService.create(ownerId, new CreateProjectRequest(key, "버전 권한", "x"));
    projectService.addMember(ownerId, key, new AddMemberRequest(memberWithVm, "MEMBER"));
    projectService.addMember(ownerId, key, new AddMemberRequest(plainMember, "MEMBER"));
    base = "/api/v1/projects/" + key + "/versions";
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void memberWithVersionManage_canCreateUpdateReleaseUnreleaseDelete() throws Exception {
    long id =
        idOf(
            call(post(base).content("{\"name\":\"v1\"}"), memberWithVm)
                .andExpect(status().isCreated()));
    call(patch(base + "/" + id).content("{\"name\":\"v1.1\",\"archived\":true}"), memberWithVm)
        .andExpect(status().isOk());
    call(patch(base + "/" + id).content("{\"archived\":false}"), memberWithVm)
        .andExpect(status().isOk());
    call(post(base + "/" + id + "/release").content("{}"), memberWithVm).andExpect(status().isOk());
    call(post(base + "/" + id + "/unrelease"), memberWithVm).andExpect(status().isOk());
    call(patch(base + "/" + id).content("{\"archived\":true}"), memberWithVm)
        .andExpect(status().isOk());
    call(delete(base + "/" + id), memberWithVm).andExpect(status().isNoContent());
  }

  @Test
  void memberWithVersionManage_cannotManageMilestoneCycleOrMembers() throws Exception {
    call(
            post("/api/v1/projects/" + key + "/milestones")
                .content("{\"name\":\"m\",\"dueDate\":\"2026-12-01\"}"),
            memberWithVm)
        .andExpect(status().isForbidden());
    call(
            post("/api/v1/projects/" + key + "/cycles")
                .content(
                    "{\"name\":\"c\",\"startDate\":\"2026-11-02\",\"endDate\":\"2026-11-08\"}"),
            memberWithVm)
        .andExpect(status().isForbidden());
    call(
            post("/api/v1/projects/" + key + "/members")
                .content("{\"userId\":" + outsiderWithVm + ",\"role\":\"MEMBER\"}"),
            memberWithVm)
        .andExpect(status().isForbidden());
  }

  /** USER 역할(project:manage 있음)이어도 OWNER 가 아니고 version:manage 도 없으면 거절. */
  @Test
  void memberWithoutVersionManage_gets403WithMessage() throws Exception {
    call(post(base).content("{\"name\":\"x\"}"), plainMember)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message", containsString(DENIED)));
  }

  @Test
  void ownerWithProjectManage_stillManagesVersions() throws Exception {
    call(post(base).content("{\"name\":\"o\"}"), ownerId).andExpect(status().isCreated());
  }

  /** 회사 역할에 project:manage 가 없는 OWNER 는 version:manage 도 없으면 거절 — OWNER 라도 역할이 열쇠다. */
  @Test
  void ownerWithoutProjectManage_gets403() throws Exception {
    long ownerNoPm = withMembership(TestFixtures.createHuman(dsl));
    grantCustomRole(ownerNoPm, "project:read", "project:write");
    String k = uniqueProjectKey("VMN");
    projectService.create(ownerNoPm, new CreateProjectRequest(k, "관리 없음", "x"));
    call(post("/api/v1/projects/" + k + "/versions").content("{\"name\":\"n\"}"), ownerNoPm)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message", containsString(DENIED)));
  }

  /**
   * 목록 응답의 행별 viewerCanManageVersions — 단건과 같은 규칙. HTTP 목록은 개인 프로젝트 지연 생성(REQUIRES_NEW)이 테스트 트랜잭션
   * 밖이라 409 가 나므로, 같은 집계를 하는 서비스 메서드를 직접 부른다.
   */
  @Test
  void projectList_viewerCanManageVersions_perRow() {
    assertListFlag(memberWithVm, true);
    assertListFlag(plainMember, false);
  }

  private void assertListFlag(long userId, boolean expected) {
    var row =
        projectService.queryProjects(userId, 0, 100).content().stream()
            .filter(p -> key.equals(p.key()))
            .findFirst()
            .orElseThrow();
    assertEquals(expected, row.viewerCanManageVersions());
  }

  @Test
  void tenantAdmin_stillManagesVersions() throws Exception {
    call(post(base).content("{\"name\":\"a\"}"), adminId).andExpect(status().isCreated());
  }

  @Test
  void nonMemberWithVersionManage_teamProject404_openProject403() throws Exception {
    call(post(base).content("{\"name\":\"n\"}"), outsiderWithVm).andExpect(status().isNotFound());
    String openKey = uniqueProjectKey("VMO");
    projectService.create(ownerId, new CreateProjectRequest(openKey, "열린", "x", "OPEN"));
    call(
            post("/api/v1/projects/" + openKey + "/versions").content("{\"name\":\"n\"}"),
            outsiderWithVm)
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.message", containsString("프로젝트 멤버가 아닙니다")));
  }

  @Test
  void projectDetail_viewerCanManageVersions_flag() throws Exception {
    String url = "/api/v1/projects/" + key;
    call(get(url), memberWithVm).andExpect(jsonPath("$.viewerCanManageVersions").value(true));
    call(get(url), plainMember).andExpect(jsonPath("$.viewerCanManageVersions").value(false));
    call(get(url), ownerId).andExpect(jsonPath("$.viewerCanManageVersions").value(true));
    call(get(url), adminId).andExpect(jsonPath("$.viewerCanManageVersions").value(true));
  }

  /**
   * 개인 프로젝트는 버전을 쓰지 않으므로(VERSION_PERSONAL_PROJECT) 소유자가 권한을 가져도 플래그는 false — 버튼이 보였다가 400 으로 끝나지
   * 않게.
   */
  @Test
  void personalProject_viewerCanManageVersions_isFalse() throws Exception {
    var personal =
        projectService.create(ownerId, new CreateProjectRequest(null, "개인", "x", "PERSONAL"));
    assertThat(personal.viewerCanManageVersions()).isFalse();
    call(get("/api/v1/projects/" + personal.key()), ownerId)
        .andExpect(jsonPath("$.viewerCanManageVersions").value(false));
  }

  /** 주어진 권한 코드만 가진 비시스템 역할을 만들어 사용자에게 준다. */
  private void grantCustomRole(long userId, String... codes) {
    long roleId =
        dsl.insertInto(ROLE)
            .set(ROLE.NAME, "VM-" + UUID.randomUUID().toString().substring(0, 8))
            .set(ROLE.DESCRIPTION, "버전 권한 테스트 역할")
            .set(ROLE.TENANT_ID, 1L)
            .returning(ROLE.ID)
            .fetchOne()
            .getId();
    for (String code : codes) {
      Long permissionId =
          dsl.select(PERMISSION.ID)
              .from(PERMISSION)
              .where(PERMISSION.CODE.eq(code))
              .fetchOne(PERMISSION.ID);
      dsl.insertInto(ROLE_PERMISSION)
          .set(ROLE_PERMISSION.ROLE_ID, roleId)
          .set(ROLE_PERMISSION.PERMISSION_ID, permissionId)
          .set(ROLE_PERMISSION.TENANT_ID, 1L)
          .execute();
    }
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .set(USER_ROLE.TENANT_ID, 1L)
        .execute();
  }

  private long idOf(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString()).get("id").asLong();
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
