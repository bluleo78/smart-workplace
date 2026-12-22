package com.workplace.auth.controller;

import com.workplace.auth.dto.UpdateWorkspaceAiSettingsRequest;
import com.workplace.auth.dto.WorkspaceAiSettingsResponse;
import com.workplace.auth.service.WorkspaceAiSettingService;
import com.workplace.global.security.RequireAdmin;
import com.workplace.global.security.RequirePermission;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 워크스페이스 AI 설정 admin(WP-3175) — AI 비서 웹 검색 허용. 공용 비서 admin 과 같은 권한(user:write + ADMIN). */
@RestController
@RequestMapping("/api/v1/admin/workspace-ai-settings")
@RequiredArgsConstructor
@RequirePermission("user:write")
@RequireAdmin
public class WorkspaceAiSettingController {

  private final WorkspaceAiSettingService service;

  /** 현재 설정(행이 없으면 허용). */
  @GetMapping
  public WorkspaceAiSettingsResponse get() {
    return service.get();
  }

  /** 저장 후 현재 값을 돌려준다. */
  @PutMapping
  public WorkspaceAiSettingsResponse update(
      Authentication auth, @Valid @RequestBody UpdateWorkspaceAiSettingsRequest req) {
    return service.update((Long) auth.getPrincipal(), req.webSearchAllowed());
  }
}
