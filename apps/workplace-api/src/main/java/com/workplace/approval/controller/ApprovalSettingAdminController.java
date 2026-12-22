package com.workplace.approval.controller;

import com.workplace.approval.dto.ApprovalSetting;
import com.workplace.approval.dto.ApprovalSettingRequest;
import com.workplace.approval.service.ApprovalSettingService;
import com.workplace.global.security.RequirePermission;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 결재 회사 설정 관리자 API(WP-3190) — 문서 번호 접두. {@code approval_form:manage} 권한이 있어야 한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/admin/approval-settings")
@RequirePermission("approval_form:manage")
public class ApprovalSettingAdminController {

  private final ApprovalSettingService service;

  /** 지금 설정 — 정한 접두와 실제로 쓰이는 접두. */
  @GetMapping
  public ResponseEntity<ApprovalSetting> get() {
    return ResponseEntity.ok(service.get());
  }

  /** 접두 바꾸기 — 빈 값·null 이면 기본 접두로 되돌린다. 모양이 틀리면 400. */
  @PutMapping
  public ResponseEntity<ApprovalSetting> update(
      Authentication auth, @RequestBody ApprovalSettingRequest req) {
    return ResponseEntity.ok(service.update((Long) auth.getPrincipal(), req));
  }
}
