package com.workplace.user;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.tenant.TenantContext;
import com.workplace.role.service.RoleService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import com.workplace.user.exception.MemberConflictException;
import com.workplace.user.exception.UserNotFoundException;
import com.workplace.user.repository.UserRepository;
import com.workplace.user.service.UserService;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2919 — 구성원 역할·활성 저장이 화면이 본 값(expectedRoleIds · expectedActive)과 서버의 지금 값이 다르면 409
 * MEMBER_CONFLICT 로 막혀, 다른 관리자가 먼저 바꾼 변경을 조용히 덮어쓰지 않는지 확인한다. 롤백 격리 클래스 — 서비스 호출은 같은 테스트 트랜잭션에 참여한다.
 */
@Transactional
class MemberConflictTest extends IntegrationTestBase {

  private static final long TENANT_ID = 1L;

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired UserService userService;
  @Autowired RoleService roleService;
  @Autowired UserRepository userRepository;

  private long admin;
  private long target;
  private Long userRole;
  private Long adminRole;

  @BeforeEach
  void seed() {
    TenantContext.set(TENANT_ID);
    userRole = roleId("USER");
    adminRole = roleId("ADMIN");
    admin = member();
    grant(admin, adminRole);
    target = member();
    grant(target, userRole);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void setRoles_expectedDiffers_throws409AndKeepsCurrent() {
    // 다른 관리자가 먼저 대상을 ADMIN 으로 바꿨다 — 화면은 아직 [USER] 로 알고 있다.
    userService.setUserRoles(target, List.of(adminRole), admin);

    assertThatThrownBy(
            () -> userService.setUserRoles(target, List.of(userRole), admin, List.of(userRole)))
        .isInstanceOf(MemberConflictException.class)
        .hasMessage("다른 관리자가 먼저 이 구성원의 역할을 바꿨습니다. 최신 상태를 확인한 뒤 다시 저장해 주세요.")
        .satisfies(
            e ->
                assertThat(((MemberConflictException) e).errors())
                    .containsEntry("code", MemberConflictException.CODE));
    assertThat(rolesOf(target)).containsExactly(adminRole);
  }

  @Test
  void setRoles_expectedMatchesIgnoringOrder_saves() {
    Long x = roleService.createRole("X-2919", null, admin).id();
    userService.setUserRoles(target, List.of(userRole, x), admin);

    userService.setUserRoles(target, List.of(adminRole), admin, List.of(x, userRole));

    assertThat(rolesOf(target)).containsExactly(adminRole);
  }

  @Test
  void setRoles_currentAlreadyRequested_succeedsWithoutConflict() {
    // 다른 관리자가 먼저 ADMIN 으로 바꿨고, 화면은 [USER] 로 본 채 같은 [ADMIN] 을 요청했다 — 이미 원하는 역할이라 성공.
    userService.setUserRoles(target, List.of(adminRole), admin);

    userService.setUserRoles(target, List.of(adminRole), admin, List.of(userRole));

    assertThat(rolesOf(target)).containsExactly(adminRole);
  }

  @Test
  void setRoles_noExpected_savesAsBefore() {
    userService.setUserRoles(target, List.of(adminRole), admin, null);

    assertThat(rolesOf(target)).containsExactly(adminRole);
  }

  @Test
  void setRoles_unknownUser_with_expected_is404() {
    assertThatThrownBy(
            () ->
                userService.setUserRoles(999_999_999L, List.of(userRole), admin, List.of(userRole)))
        .isInstanceOf(UserNotFoundException.class);
  }

  @Test
  void setActive_expectedDiffersAndNotAlreadyRequested_throws409() {
    // 대상은 ACTIVE 인데 요청은 본 값(false)과도, 요청 값(false)과도 지금 값이 다르다 — 충돌이다.
    assertThatThrownBy(() -> userService.setUserActive(target, false, admin, false))
        .isInstanceOf(MemberConflictException.class)
        .hasMessage("다른 관리자가 먼저 이 구성원의 활성 상태를 바꿨습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.");
    assertThat(statusOf(target)).isEqualTo("ACTIVE");
  }

  @Test
  void setActive_alreadyAtRequestedValue_succeedsWithoutConflict() {
    // 다른 관리자가 먼저 정지했고, 낡은 화면(활성으로 봄)도 정지를 요청했다 — 이미 원하는 값이라 덮어쓸 것이 없어 성공.
    userService.setUserActive(target, false, admin, true);

    userService.setUserActive(target, false, admin, true);

    assertThat(statusOf(target)).isEqualTo("SUSPENDED");
  }

  @Test
  void setActive_expectedMatches_saves() {
    userService.setUserActive(target, false, admin, true);

    assertThat(statusOf(target)).isEqualTo("SUSPENDED");
  }

  @Test
  void setActive_accountOffMembershipActive_expectedFalse_noConflict() {
    // 계정(user.is_active)은 꺼졌지만 멤버십은 ACTIVE — 화면 isActive 는 false 이므로
    // expectedActive=false 는 충돌(409)이 아니다. 다만 WP-2921 부터 계정 자체가 꺼진 구성원은 멤버십만 켜도
    // 바뀌는 것이 없어 켜기를 거절한다 — 충돌 검사를 지나 그 거절(IllegalStateException)에 닿는지로
    // 「충돌 아님」을 확인한다.
    userRepository.setActive(target, false);

    assertThatThrownBy(() -> userService.setUserActive(target, true, admin, false))
        .isInstanceOf(IllegalStateException.class)
        .isNotInstanceOf(MemberConflictException.class)
        .hasMessage("계정 자체가 비활성이라 워크스페이스 활성 상태를 켜 수 없습니다");
    assertThat(statusOf(target)).isEqualTo("ACTIVE");
  }

  @Test
  void setActive_unknownUser_with_expected_is404() {
    // 404 가 409 보다 먼저 — 없는 사용자는 expectedActive 가 있어도 UserNotFoundException.
    assertThatThrownBy(() -> userService.setUserActive(999_999_999L, true, admin, true))
        .isInstanceOf(UserNotFoundException.class);
  }

  @Test
  void setRoles_staleScreen_conflictBeatsGuard() {
    // 순서: 관리자 권한 없는 호출자가 [USER] 로 보는 사이 다른 관리자가 대상에게 ADMIN 을 줬다. 기대값 비교가 권한 가드보다
    // 먼저라, 「ADMIN 제거」 권한 오류가 아니라 409 로 다시 읽게 한다.
    long manager = member();
    grant(manager, userRole);
    userService.setUserRoles(target, List.of(adminRole), admin);

    assertThatThrownBy(
            () -> userService.setUserRoles(target, List.of(userRole), manager, List.of(userRole)))
        .isInstanceOf(MemberConflictException.class);
    assertThat(rolesOf(target)).containsExactly(adminRole);
  }

  @Test
  void setActive_staleScreen_conflictBeatsGuard() {
    // 순서: 관리자 권한 없는 호출자 기준으로 대상이 관리자가 되어 위임 상한에 걸리는 상황 — 기대값이 어긋나면 그 판정보다 409 가 먼저다.
    long manager = member();
    grant(manager, userRole);
    grant(target, adminRole);

    assertThatThrownBy(() -> userService.setUserActive(target, false, manager, false))
        .isInstanceOf(MemberConflictException.class);
    assertThat(statusOf(target)).isEqualTo("ACTIVE");
  }

  @Test
  void controller_roles_expectedDiffers_returns409WithCode() throws Exception {
    userService.setUserRoles(target, List.of(adminRole), admin);
    TenantContext.set(TENANT_ID);

    mvc.perform(
            put("/api/v1/users/" + target + "/roles")
                .with(
                    authentication(
                        WebSessionAuth.of(
                            admin, List.of(new SimpleGrantedAuthority("role:assign")))))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"roleIds\":[" + userRole + "],\"expectedRoleIds\":[" + userRole + "]}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("MEMBER_CONFLICT"));
    assertThat(rolesOf(target)).containsExactly(adminRole);
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.addMember(dsl, id, TENANT_ID);
    return id;
  }

  private void grant(long userId, Long roleId) {
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  private Long roleId(String name) {
    return dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(name)).fetchOne(ROLE.ID);
  }

  private List<Long> rolesOf(long userId) {
    return dsl.select(USER_ROLE.ROLE_ID)
        .from(USER_ROLE)
        .where(USER_ROLE.USER_ID.eq(userId))
        .orderBy(USER_ROLE.ROLE_ID)
        .fetch(USER_ROLE.ROLE_ID);
  }

  private String statusOf(long userId) {
    return dsl.select(MEMBERSHIP.STATUS)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.USER_ID.eq(userId).and(MEMBERSHIP.TENANT_ID.eq(TENANT_ID)))
        .fetchOne(MEMBERSHIP.STATUS);
  }
}
