package com.workplace.user.controller;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.PERMISSION;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.service.AuthService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.role.service.RoleService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.user.dto.CreateMemberRequest;
import java.util.List;
import java.util.UUID;
import org.hamcrest.Matchers;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 테넌트 ADMIN 의 구성원(계정) 생성 통합 테스트(고객 콘솔 셀프서비스).
 *
 * <p>⭐ 실제 JWT 토큰 경로를 쓴다(post-processor 아님). createMember 가 TenantContext.get() 에 의존하므로, 필터가 토큰의
 * tenant 클레임으로 TenantContext+GUC 를 주입해야 한다. 권한도 DB(user_role+role_permission)에서 실제 조회되므로 ADMIN 역할을
 * 시드한다(ADMIN=전체 권한, V2 시드).
 */
@Transactional
class MemberCreateControllerTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper objectMapper;
  @Autowired AuthService authService;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired RoleService roleService;

  private static final Long TENANT_ID = 1L; // application-test.yml 의 기본 테넌트

  /** HUMAN 사용자 + 지정 역할(role_name) 시드 → userId. user_role 은 ambient GUC(=1)로 tenant 1 에 귀속. */
  private Long seedUserWithRole(String prefix, String roleName) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix + "@example.com") // WP-181: 사람 구성원 아이디=이메일
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(roleName)).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    // WP-420: tenant 1 토큰은 ACTIVE 멤버십이 있어야 인증된다 — 실제 구성원처럼 멤버십을 준다.
    return withMembership(id);
  }

  /** WP-181: 사람 구성원 아이디는 이메일이어야 하므로 테스트별 고유 이메일 아이디를 만든다. */
  private static String uniqueUsername(String prefix) {
    return prefix + "-" + UUID.randomUUID().toString().substring(0, 8) + "@acme.com";
  }

  /** tenant 1 스코프 액세스 토큰(필터가 TenantContext(1)+권한 주입). */
  private String tokenFor(Long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "tester", TENANT_ID);
  }

  @Test
  void createMember_asAdmin_createsAccountMembershipRole_andCanLogin() throws Exception {
    String adminAuth = tokenFor(seedUserWithRole("admin", "ADMIN"));
    String username = uniqueUsername("jane");
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, "jane@acme.com", "김제인", "Password123", "USER"));

    // when: 구성원 생성 → 201
    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", adminAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.username").value(username))
        .andExpect(jsonPath("$.email").value("jane@acme.com"))
        .andExpect(jsonPath("$.role").value("USER"))
        .andExpect(jsonPath("$.status").value("ACTIVE"));

    // then: 계정/멤버십/RBAC 역할이 단일 트랜잭션으로 생성됨
    Long newId = dsl.select(USER.ID).from(USER).where(USER.USERNAME.eq(username)).fetchOne(USER.ID);
    assertThat(newId).isNotNull();
    int memberships =
        dsl.fetchCount(
            dsl.selectFrom(MEMBERSHIP)
                .where(MEMBERSHIP.USER_ID.eq(newId))
                .and(MEMBERSHIP.TENANT_ID.eq(TENANT_ID)));
    assertThat(memberships).isEqualTo(1);
    Long assignedRole =
        dsl.select(USER_ROLE.ROLE_ID)
            .from(USER_ROLE)
            .where(USER_ROLE.USER_ID.eq(newId))
            .fetchOne(USER_ROLE.ROLE_ID);
    Long userRoleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    assertThat(assignedRole).isEqualTo(userRoleId);

    // then(end-to-end): 생성 계정으로 로그인 성공(아이디=username, 비번 일치)
    var login = authService.login(new LoginRequest(username, "Password123"));
    assertThat(login).isNotNull();
  }

  @Test
  void createMember_withoutEmail_succeeds() throws Exception {
    String adminAuth = tokenFor(seedUserWithRole("admin", "ADMIN"));
    String username = uniqueUsername("noemail");
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, null, "이름만", "Password123", "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", adminAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isCreated())
        // Jackson 기본 inclusion=ALWAYS → email 은 키가 있고 값이 null 로 직렬화된다(키 부재 아님).
        .andExpect(jsonPath("$.email").value(Matchers.nullValue()));
  }

  @Test
  void createMember_asAdminRole_assignsAdminRbacRole() throws Exception {
    String adminAuth = tokenFor(seedUserWithRole("admin", "ADMIN"));
    String username = uniqueUsername("boss");
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, null, "관리자", "Password123", "ADMIN"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", adminAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.role").value("ADMIN"));

    Long newId = dsl.select(USER.ID).from(USER).where(USER.USERNAME.eq(username)).fetchOne(USER.ID);
    Long assignedRole =
        dsl.select(USER_ROLE.ROLE_ID)
            .from(USER_ROLE)
            .where(USER_ROLE.USER_ID.eq(newId))
            .fetchOne(USER_ROLE.ROLE_ID);
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);
    assertThat(assignedRole).isEqualTo(adminRoleId);
  }

  @Test
  void createMember_duplicateUsername_returns409() throws Exception {
    Long admin = seedUserWithRole("admin", "ADMIN");
    String dupUsername =
        dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(admin)).fetchOne(USER.USERNAME);
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(dupUsername, null, "중복", "Password123", "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", tokenFor(admin))
                .contentType("application/json")
                .content(json))
        .andExpect(status().isConflict());
  }

  @Test
  void createMember_usernameTooLong_returns400() throws Exception {
    String adminAuth = tokenFor(seedUserWithRole("admin", "ADMIN"));
    String tooLong = "a".repeat(51);
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(tooLong, null, "긴아이디", "Password123", "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", adminAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isBadRequest());
  }

  @Test
  void createMember_duplicateEmail_returns409() throws Exception {
    // 시드 사용자의 이메일을 그대로 재사용 → EmailAlreadyExistsException→409 매핑 검증.
    Long admin = seedUserWithRole("admin", "ADMIN");
    String dupEmail =
        dsl.select(USER.EMAIL).from(USER).where(USER.ID.eq(admin)).fetchOne(USER.EMAIL);
    String username = uniqueUsername("dupmail");
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, dupEmail, "이메일중복", "Password123", "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", tokenFor(admin))
                .contentType("application/json")
                .content(json))
        .andExpect(status().isConflict());
  }

  @Test
  void createMember_nameTooLong_returns400() throws Exception {
    String adminAuth = tokenFor(seedUserWithRole("admin", "ADMIN"));
    String username = uniqueUsername("longname");
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, null, "가".repeat(51), "Password123", "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", adminAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isBadRequest());
  }

  @Test
  void createMember_withoutPermission_returns403() throws Exception {
    // USER 역할만 — user:write/role:assign 없음 → 인터셉터가 차단.
    String weakAuth = tokenFor(seedUserWithRole("normal", "USER"));
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(uniqueUsername("x"), null, "거부", "Password123", "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", weakAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isForbidden());
  }

  /**
   * WP-2819: user:write + role:assign 두 권한만 가진 비ADMIN 이 role=ADMIN 으로 구성원을 만들면 403 이고 계정이 만들어지지 않는다
   * (PUT /users/{id}/roles 의 WP-599 가드와 같은 기준). 서비스가 던진 AccessDeniedException 이 HTTP 403 으로 매핑되는지도
   * 함께 본다.
   */
  @Test
  void createMember_nonAdminWithWriteAndAssign_adminRole_returns403_andCreatesNothing()
      throws Exception {
    Long adminId = seedUserWithRole("admin", "ADMIN");
    Long managerRole = roleService.createRole("WP2819_MANAGER", null, adminId).id();
    List<Long> permissionIds =
        dsl.select(PERMISSION.ID)
            .from(PERMISSION)
            .where(PERMISSION.CODE.in("user:write", "role:assign"))
            .fetch(PERMISSION.ID);
    roleService.setRolePermissions(managerRole, permissionIds, adminId);
    Long managerId = seedUserWithRole("manager", "USER");
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, managerId)
        .set(USER_ROLE.ROLE_ID, managerRole)
        .execute();
    String username = uniqueUsername("escalate");
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, null, "상승", "Password123", "ADMIN"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", tokenFor(managerId))
                .contentType("application/json")
                .content(json))
        .andExpect(status().isForbidden());
    assertThat(dsl.fetchCount(USER, USER.USERNAME.eq(username))).isZero();
  }

  /** WP-181: 비밀번호 구성원도 아이디가 이메일이 아니면(예: max.lee) 400 이고 계정이 만들어지지 않는다. */
  @Test
  void createMember_withPassword_nonEmailUsername_returns400() throws Exception {
    String adminAuth = tokenFor(seedUserWithRole("admin", "ADMIN"));
    String username = "max.lee-" + UUID.randomUUID().toString().substring(0, 8);
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, "max.lee@acme.com", "맥스", "Password123", "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", adminAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.username").value("아이디는 이메일 형식이어야 합니다"));
    assertThat(dsl.fetchCount(USER, USER.USERNAME.eq(username))).isZero();
  }

  /**
   * WP-497: 128자 이하라 DTO 검증은 통과해도 bcrypt 한도(72바이트)를 넘는 비밀번호는 bcrypt 영어 원문이 아니라 한국어 안내로 400 이어야 한다.
   * 한글 25자(75바이트)도 같은 경우다.
   */
  @Test
  void createMember_passwordOver72Bytes_returns400InKorean() throws Exception {
    String adminAuth = tokenFor(seedUserWithRole("admin", "ADMIN"));
    String username = uniqueUsername("pw72");
    String json =
        objectMapper.writeValueAsString(
            new CreateMemberRequest(username, null, "긴비번", "Aa1" + "가".repeat(25), "USER"));

    mvc.perform(
            post("/api/v1/users")
                .header("Authorization", adminAuth)
                .contentType("application/json")
                .content(json))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(Matchers.containsString("72바이트")));
    assertThat(dsl.fetchCount(USER, USER.USERNAME.eq(username))).isZero();
  }
}
