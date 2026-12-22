package com.workplace.approval.controller;

import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.ApprovalFormRequest;
import com.workplace.approval.service.ApprovalFormService;
import com.workplace.global.security.RequirePermission;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 결재 양식 관리자 API(WP-3189) — 모두 {@code approval_form:manage} 권한(시스템 ADMIN 역할)이 있어야 한다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/admin/approval-forms")
@RequirePermission("approval_form:manage")
public class ApprovalFormAdminController {

  private final ApprovalFormService service;

  /** 양식 전체(사용 안 함 포함). */
  @GetMapping
  public ResponseEntity<List<ApprovalForm>> list() {
    return ResponseEntity.ok(service.listAll());
  }

  /** 양식 단건 — 없으면 404. */
  @GetMapping("/{id}")
  public ResponseEntity<ApprovalForm> get(@PathVariable long id) {
    return ResponseEntity.ok(service.get(id));
  }

  /** 양식 만들기(201). */
  @PostMapping
  public ResponseEntity<ApprovalForm> create(
      Authentication auth, @Valid @RequestBody ApprovalFormRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.create((Long) auth.getPrincipal(), req));
  }

  /** 양식 고치기 — version 필수, 낡았으면 409. */
  @PutMapping("/{id}")
  public ResponseEntity<ApprovalForm> update(
      Authentication auth, @PathVariable long id, @Valid @RequestBody ApprovalFormRequest req) {
    return ResponseEntity.ok(service.update((Long) auth.getPrincipal(), id, req));
  }
}
