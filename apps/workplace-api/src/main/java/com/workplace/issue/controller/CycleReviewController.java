package com.workplace.issue.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.issue.dto.CycleReviewResponse;
import com.workplace.issue.service.CycleReviewService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 사이클 결과(완료·이월·남은) 조회(WP-2503) — 프로젝트를 읽을 수 있으면 조회 가능. */
@RestController
@RequestMapping("/api/v1/projects/{key}/cycles/{cycleId}/review")
@RequiredArgsConstructor
public class CycleReviewController {

  private final CycleReviewService cycleReviewService;

  /** 한 사이클을 완료·남은(이월)으로 가른 결과. 사이클이 그 프로젝트 것이 아니면 404. */
  @GetMapping
  @RequirePermission("project:read")
  public ResponseEntity<CycleReviewResponse> review(
      Authentication auth, @PathVariable String key, @PathVariable Long cycleId) {
    return ResponseEntity.ok(cycleReviewService.review((Long) auth.getPrincipal(), key, cycleId));
  }
}
