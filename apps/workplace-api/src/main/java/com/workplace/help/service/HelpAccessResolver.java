package com.workplace.help.service;

import com.workplace.global.security.PermissionChecker;
import com.workplace.permission.service.PermissionService;
import org.springframework.stereotype.Component;

/**
 * 호출자의 도움말 접근(HelpAccess)을 만든다(WP-3127). ADMIN 역할이면 권한 조회 없이 admin(), 아니면 가진 권한 코드를 담는다 — 컨트롤러가
 * 요청마다 한 번 불러 검색·절 조회에 같은 판을 쓰게 한다.
 */
@Component
public class HelpAccessResolver {

  private final PermissionChecker permissionChecker;
  private final PermissionService permissionService;

  public HelpAccessResolver(
      PermissionChecker permissionChecker, PermissionService permissionService) {
    this.permissionChecker = permissionChecker;
    this.permissionService = permissionService;
  }

  /** 호출자의 접근. ADMIN 이면 admin(), 아니면 권한 코드 집합을 가진 비관리자. */
  public HelpAccess resolve(Long callerId) {
    if (permissionChecker.userHasRole(callerId, "ADMIN")) return HelpAccess.admin();
    return new HelpAccess(false, permissionService.getUserPermissions(callerId));
  }
}
