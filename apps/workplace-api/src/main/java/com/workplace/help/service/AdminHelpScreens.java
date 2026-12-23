package com.workplace.help.service;

import java.util.List;
import java.util.Optional;

/**
 * 「권한으로 열리는 관리 화면」 표 — 경로 접두 → 그 화면을 여는 권한 코드(WP-3127).
 *
 * <p>웹 {@code apps/workplace-web/src/lib/adminAccess.ts} 의 ADMIN_SCREENS 중 opened:true 이고 ADMIN 전용이
 * 아닌 항목만 옮긴 것이다. 웹 PR #3165(WP-3109) 머지 후의 lib/adminAccess.ts ADMIN_SCREENS 의 opened:true 항목과 같다 —
 * #3165 보다 먼저 머지하면 그 사이에는 서버가 웹보다 넓게 보인다(매뉴얼 글뿐, 해 없음). 휴무일·에이전트·AI 현황·AI 정책 화면은 권한으로 열리지 않으므로 넣지
 * 않는다. 웹 표를 바꾸면 이 표도 같이 고쳐야 한다(웹 쪽 주석도 이 파일을 가리킨다).
 */
public final class AdminHelpScreens {

  /** 화면 하나 — 접두 경로와 그 화면을 여는 권한. */
  public record Screen(String prefix, String permission) {}

  /** 웹 ADMIN_SCREENS 와 같은 순서·값. */
  static final List<Screen> SCREENS =
      List.of(
          new Screen("/settings/users", "user:read"),
          new Screen("/settings/roles", "role:read"),
          new Screen("/settings/sso", "sso:manage"),
          new Screen("/settings/audit-logs", "audit:read"),
          new Screen("/settings/help-metrics", "audit:read"),
          new Screen("/settings/apps/work", "issue_relation_type:manage"),
          new Screen("/settings/apps/wiki", "wiki_share:manage"));

  private AdminHelpScreens() {}

  /**
   * 라우트가 속한 화면. 접두 경계로 맞춘다 — {@code /settings/users} 와 {@code /settings/users/:id} 는 맞고 {@code
   * /settings/users2} 는 아니다. {@code :id} 같은 자리표시는 접두 뒤의 경로로 취급되어 맞는다.
   */
  public static Optional<Screen> screenOf(String route) {
    if (route == null) return Optional.empty();
    // 웹 trimTrailingSlash 처럼 경로 끝 슬래시를 뗀다(루트 "/" 는 그대로)
    String r =
        route.length() > 1 && route.endsWith("/") ? route.substring(0, route.length() - 1) : route;
    return SCREENS.stream()
        .filter(s -> r.equals(s.prefix()) || r.startsWith(s.prefix() + "/"))
        .findFirst();
  }
}
