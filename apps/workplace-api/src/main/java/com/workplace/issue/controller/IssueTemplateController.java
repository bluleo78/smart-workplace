package com.workplace.issue.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.issue.dto.IssueTemplateResponse;
import com.workplace.issue.dto.ReorderIssueTemplatesRequest;
import com.workplace.issue.dto.SaveIssueTemplateRequest;
import com.workplace.issue.service.IssueTemplateService;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 프로젝트 이슈 템플릿(WP-2310) REST API. 조회는 구성원(project:read), 추가·고치기·삭제는 구성원 쓰기 권한(project:write)이고 서비스가
 * OWNER·만든 사람 구간을 가른다(WP-2355), 순서 저장은 OWNER(project:manage).
 */
@RestController
@RequestMapping("/api/v1/projects/{key}/issue-templates")
@RequiredArgsConstructor
public class IssueTemplateController {

  private final IssueTemplateService service;

  /** 템플릿 목록 — typeId 를 주면 그 유형만. */
  @GetMapping
  @RequirePermission("project:read")
  public ResponseEntity<List<IssueTemplateResponse>> list(
      Authentication auth, @PathVariable String key, @RequestParam(required = false) Long typeId) {
    return ResponseEntity.ok(service.list((Long) auth.getPrincipal(), key, typeId));
  }

  /** 템플릿 추가. */
  @PostMapping
  @RequirePermission("project:write")
  public ResponseEntity<IssueTemplateResponse> create(
      Authentication auth,
      @PathVariable String key,
      @Valid @RequestBody SaveIssueTemplateRequest req) {
    return ResponseEntity.ok(service.create((Long) auth.getPrincipal(), key, req));
  }

  /** 템플릿 고치기. */
  @PatchMapping("/{id}")
  @RequirePermission("project:write")
  public ResponseEntity<IssueTemplateResponse> update(
      Authentication auth,
      @PathVariable String key,
      @PathVariable Long id,
      @Valid @RequestBody SaveIssueTemplateRequest req) {
    return ResponseEntity.ok(service.update((Long) auth.getPrincipal(), key, id, req));
  }

  /** 템플릿 삭제. */
  @DeleteMapping("/{id}")
  @RequirePermission("project:write")
  public ResponseEntity<Void> delete(
      Authentication auth, @PathVariable String key, @PathVariable Long id) {
    service.delete((Long) auth.getPrincipal(), key, id);
    return ResponseEntity.noContent().build();
  }

  /** 한 유형 안의 순서 저장. */
  @PutMapping("/order")
  @RequirePermission("project:manage")
  public ResponseEntity<List<IssueTemplateResponse>> reorder(
      Authentication auth,
      @PathVariable String key,
      @Valid @RequestBody ReorderIssueTemplatesRequest req) {
    return ResponseEntity.ok(service.reorder((Long) auth.getPrincipal(), key, req));
  }
}
