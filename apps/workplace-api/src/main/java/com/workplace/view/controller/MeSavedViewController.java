package com.workplace.view.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.view.dto.AccessibleSavedViewResponse;
import com.workplace.view.dto.PinRequest;
import com.workplace.view.dto.SaveViewRequest;
import com.workplace.view.dto.SavedViewResponse;
import com.workplace.view.service.AccessibleSavedViewService;
import com.workplace.view.service.AllIssuesSavedViewService;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 「모든 이슈」 저장된 뷰 CRUD·고정(WP-2318) — 프로젝트 경로 없이 내 이름으로. 소유·공유 검증은 서비스 레이어. */
@RestController
@RequestMapping("/api/v1/me/saved-views")
@RequiredArgsConstructor
public class MeSavedViewController {

  private final AllIssuesSavedViewService service;
  private final AccessibleSavedViewService accessibleService;

  /** 목록 — 내 뷰 + 남이 공유한 뷰 중 내가 볼 수 있는 것. 로그인만 요구. */
  @GetMapping
  public ResponseEntity<List<SavedViewResponse>> list(Authentication auth) {
    return ResponseEntity.ok(service.list((Long) auth.getPrincipal()));
  }

  /** 볼 수 있는 모든 저장 뷰(프로젝트 뷰 + 모든 이슈 뷰, WP-2319) — 홈 위젯의 뷰 선택용. 로그인만 요구. */
  @GetMapping("/accessible")
  public ResponseEntity<List<AccessibleSavedViewResponse>> accessible(Authentication auth) {
    return ResponseEntity.ok(accessibleService.list((Long) auth.getPrincipal()));
  }

  /** 생성 — 자기 뷰. */
  @PostMapping
  @RequirePermission("savedview:manage")
  public ResponseEntity<SavedViewResponse> create(
      Authentication auth, @Valid @RequestBody SaveViewRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.create((Long) auth.getPrincipal(), req));
  }

  /** 수정 — owner 본인. */
  @PatchMapping("/{id}")
  @RequirePermission("savedview:manage")
  public ResponseEntity<SavedViewResponse> update(
      Authentication auth, @PathVariable Long id, @Valid @RequestBody SaveViewRequest req) {
    return ResponseEntity.ok(service.update((Long) auth.getPrincipal(), id, req));
  }

  /** 고정/해제 — owner 본인만(프로젝트 경로의 고정과 같은 권한). */
  @PatchMapping("/{id}/pin")
  @RequirePermission("savedview:manage")
  public ResponseEntity<SavedViewResponse> pin(
      Authentication auth, @PathVariable Long id, @Valid @RequestBody PinRequest req) {
    return ResponseEntity.ok(service.pin((Long) auth.getPrincipal(), id, req.pinned()));
  }

  /** 삭제 — owner 본인 또는 SHARED 뷰의 테넌트 ADMIN. */
  @DeleteMapping("/{id}")
  @RequirePermission("savedview:manage")
  public ResponseEntity<Void> delete(Authentication auth, @PathVariable Long id) {
    service.delete((Long) auth.getPrincipal(), id);
    return ResponseEntity.noContent().build();
  }
}
