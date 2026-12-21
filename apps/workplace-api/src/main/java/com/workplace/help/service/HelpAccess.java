package com.workplace.help.service;

import java.util.List;
import java.util.Set;

/**
 * 도움말 호출자 접근 — ADMIN 여부와 가진 권한 코드(WP-3127). 지금까지의 {@code boolean admin} 자리를 대신해, 권한만으로 관리 화면을 여는
 * 구성원도 그 화면을 다루는 관리자 장을 보게 한다(웹 helpNav 판정과 같은 규칙).
 *
 * @param adminRole ADMIN 역할인가(정적 팩터리 admin() 과 이름이 겹치지 않게 adminRole)
 * @param permissions 호출자가 가진 권한 코드
 */
public record HelpAccess(boolean adminRole, Set<String> permissions) {

  public HelpAccess {
    permissions = Set.copyOf(permissions);
  }

  /** 권한 없는 일반 구성원. */
  public static HelpAccess member() {
    return new HelpAccess(false, Set.of());
  }

  /** ADMIN — 관리자 장을 모두 본다. */
  public static HelpAccess admin() {
    return new HelpAccess(true, Set.of());
  }

  /**
   * 관리자 전용 장을 볼 수 있는가 — ADMIN 이면 항상, 아니면 장의 routes 중 하나가 권한으로 열리는 관리 화면(AdminHelpScreens)이고 호출자가 그
   * 권한을 가졌을 때. routes 가 없으면 ADMIN 외에는 못 본다.
   */
  public boolean canSeeAdminChapter(List<String> routes) {
    if (adminRole) return true;
    return routes.stream()
        .flatMap(r -> AdminHelpScreens.screenOf(r).stream())
        .anyMatch(s -> permissions.contains(s.permission()));
  }
}
