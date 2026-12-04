package com.workplace.devlink.controller;

import com.workplace.devlink.dto.DevSyncSettingsResponse;
import com.workplace.devlink.dto.UpdateDevSyncSettingsRequest;
import com.workplace.devlink.service.DevLinkSettingsService;
import com.workplace.global.security.RequirePermission;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 프로젝트 개발 연동 설정(WP-2343) — 이슈 자동 연결·상태 자동 변경 설정과 조회 상태. 접근 확인은 서비스가 맡는다. */
@RestController
@RequestMapping("/api/v1/projects/{key}/dev-sync")
@RequiredArgsConstructor
public class ProjectDevSyncController {

  private final DevLinkSettingsService settingsService;

  /** 설정과 조회 상태 — 프로젝트 구성원. */
  @GetMapping
  @RequirePermission("project:read")
  public ResponseEntity<DevSyncSettingsResponse> get(
      Authentication auth, @PathVariable String key) {
    return ResponseEntity.ok(settingsService.get((Long) auth.getPrincipal(), key));
  }

  /** 설정 변경 — 프로젝트 소유자·관리자(저장소 주소 변경과 같은 가드). 본문이 비어 있어도 현재 값을 돌려준다. */
  @PatchMapping
  @RequirePermission("project:write")
  public ResponseEntity<DevSyncSettingsResponse> update(
      Authentication auth,
      @PathVariable String key,
      @RequestBody UpdateDevSyncSettingsRequest req) {
    return ResponseEntity.ok(settingsService.update((Long) auth.getPrincipal(), key, req));
  }
}
