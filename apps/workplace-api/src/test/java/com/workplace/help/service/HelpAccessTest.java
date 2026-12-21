package com.workplace.help.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** HelpAccess(WP-3127) — ADMIN 이거나 장 routes 중 하나를 권한으로 열 수 있을 때만 관리자 장이 보이는지 확인한다. */
class HelpAccessTest {

  private static HelpAccess with(String... perms) {
    return new HelpAccess(false, Set.of(perms));
  }

  @Test
  void adminAlwaysSees() {
    assertThat(HelpAccess.admin().canSeeAdminChapter(List.of())).isTrue();
    assertThat(HelpAccess.admin().canSeeAdminChapter(null)).isTrue();
  }

  @Test
  void memberWithoutPermissionsDoesNot() {
    assertThat(HelpAccess.member().canSeeAdminChapter(List.of("/settings/users"))).isFalse();
  }

  @Test
  void userReadOpensUsersRoutes() {
    assertThat(with("user:read").canSeeAdminChapter(List.of("/settings/users"))).isTrue();
    assertThat(with("user:read").canSeeAdminChapter(List.of("/settings/users/:id"))).isTrue();
  }

  @Test
  void trailingSlashRouteStillMatchesScreen() {
    assertThat(AdminHelpScreens.screenOf("/settings/users/")).isPresent();
    assertThat(AdminHelpScreens.screenOf("/settings/users2/")).isEmpty();
    assertThat(with("user:read").canSeeAdminChapter(List.of("/settings/users/"))).isTrue();
  }

  @Test
  void roleReadOpensRoles() {
    assertThat(with("role:read").canSeeAdminChapter(List.of("/settings/roles"))).isTrue();
  }

  @Test
  void unrelatedPermissionDoesNot() {
    assertThat(with("holiday:manage").canSeeAdminChapter(List.of("/settings/holidays"))).isFalse();
  }

  @Test
  void prefixBoundaryIsRespected() {
    assertThat(with("user:read").canSeeAdminChapter(List.of("/settings/users2"))).isFalse();
  }

  @Test
  void otherPermissionDoesNotOpenUsersRoute() {
    assertThat(with("sso:manage").canSeeAdminChapter(List.of("/settings/users"))).isFalse();
  }

  @Test
  void emptyOrNullRoutesHideFromNonAdmin() {
    assertThat(with("user:read").canSeeAdminChapter(List.of())).isFalse();
  }

  @Test
  void anyRouteMatchingIsEnough() {
    assertThat(
            with("audit:read")
                .canSeeAdminChapter(List.of("/settings/holidays", "/settings/audit-logs")))
        .isTrue();
  }
}
