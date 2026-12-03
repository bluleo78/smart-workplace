package com.workplace.issue.controller;

import com.workplace.global.security.RequirePermission;
import com.workplace.issue.dto.CreateIssueWorklogRequest;
import com.workplace.issue.dto.IssueWorklogResponse;
import com.workplace.issue.dto.UpdateIssueWorklogRequest;
import com.workplace.issue.service.IssueWorklogService;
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

/**
 * 이슈 작업 기록(WP-2306) 보기·남기기·고치기·지우기. 권한(남기기 = 구성원, 고치기 = 남긴 사람, 지우기 = 남긴 사람·프로젝트 관리자)과 남은 시간 갱신은
 * 서비스가 본다.
 */
@RestController
@RequestMapping("/api/v1/projects/{key}/issues/{number}/worklogs")
@RequiredArgsConstructor
public class IssueWorklogController {

  private final IssueWorklogService worklogService;

  /** 기록 전부 — 최신(일한 날 내림차순, 같은 날이면 나중 것) 먼저. */
  @GetMapping
  @RequirePermission("project:read")
  public ResponseEntity<List<IssueWorklogResponse>> list(
      Authentication auth, @PathVariable String key, @PathVariable int number) {
    return ResponseEntity.ok(worklogService.list((Long) auth.getPrincipal(), key, number));
  }

  /** 기록 남기기 — 201 과 남긴 기록. */
  @PostMapping
  @RequirePermission("issue:write")
  public ResponseEntity<IssueWorklogResponse> add(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody CreateIssueWorklogRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(worklogService.add((Long) auth.getPrincipal(), key, number, req));
  }

  /** 기록 고치기(남긴 사람만) — 고친 기록. */
  @PatchMapping("/{worklogId}")
  @RequirePermission("issue:write")
  public ResponseEntity<IssueWorklogResponse> update(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @PathVariable long worklogId,
      @Valid @RequestBody UpdateIssueWorklogRequest req) {
    return ResponseEntity.ok(
        worklogService.update((Long) auth.getPrincipal(), key, number, worklogId, req));
  }

  /** 기록 지우기(남긴 사람·프로젝트 관리자) — 204. */
  @DeleteMapping("/{worklogId}")
  @RequirePermission("issue:write")
  public ResponseEntity<Void> delete(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @PathVariable long worklogId) {
    worklogService.delete((Long) auth.getPrincipal(), key, number, worklogId);
    return ResponseEntity.noContent().build();
  }
}
