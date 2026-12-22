package com.workplace.approval.controller;

import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.DefaultLineSuggestion;
import com.workplace.approval.service.ApprovalDefaultLineService;
import com.workplace.approval.service.ApprovalFormService;
import com.workplace.global.security.RequirePermission;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 결재 양식 구성원 API(WP-3189) — 기안할 때 고를 사용 중인 양식만 읽는다. {@code approval:use} 권한이 필요하다. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/approval/forms")
@RequirePermission("approval:use")
public class ApprovalFormController {

  private final ApprovalFormService service;
  private final ApprovalDefaultLineService defaultLineService;

  /** 사용 중인 양식 목록. */
  @GetMapping
  public ResponseEntity<List<ApprovalForm>> list() {
    return ResponseEntity.ok(service.listEnabled());
  }

  /** 사용 중인 양식 단건 — 없거나 사용 안 함이면 404. */
  @GetMapping("/{id}")
  public ResponseEntity<ApprovalForm> get(@PathVariable long id) {
    return ResponseEntity.ok(service.getEnabled(id));
  }

  /** 이 양식으로 기안할 때의 기본 결재선(WP-3191) — deptId 는 기안 부서(안 주면 첫 소속). */
  @GetMapping("/{id}/default-line")
  public ResponseEntity<DefaultLineSuggestion> defaultLine(
      Authentication auth, @PathVariable long id, @RequestParam(required = false) Long deptId) {
    return ResponseEntity.ok(defaultLineService.suggest((Long) auth.getPrincipal(), id, deptId));
  }
}
