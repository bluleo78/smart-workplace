package com.workplace.devlink.controller;

import com.workplace.devlink.dto.IssueDevelopmentResponse;
import com.workplace.devlink.service.DevLinkQueryService;
import com.workplace.global.security.RequirePermission;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 이슈 개발 정보(WP-2340) — 이슈에 연결된 GitLab 브랜치·커밋·MR. 이슈 접근 확인과 조립은 서비스가 맡고, 컨트롤러는 서비스만 부른다. */
@RestController
@RequestMapping("/api/v1/projects/{key}/issues/{number}/development")
@RequiredArgsConstructor
public class IssueDevelopmentController {

  private final DevLinkQueryService queryService;

  /** 개발 정보 — 접근할 수 없는 프로젝트·이슈는 기존 이슈 API 와 같은 404. */
  @GetMapping
  @RequirePermission("project:read")
  public ResponseEntity<IssueDevelopmentResponse> get(
      Authentication auth, @PathVariable String key, @PathVariable int number) {
    return ResponseEntity.ok(queryService.get((Long) auth.getPrincipal(), key, number));
  }
}
