package com.workplace.issue.controller;

import com.workplace.global.dto.UserSummary;
import com.workplace.global.security.RequirePermission;
import com.workplace.issue.service.IssueAssigneeService;
import com.workplace.issue.workflow.service.WorkflowAssignStartService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 이슈 담당자 변경 — PUT(집합 교체)과 PATCH(증분 추가·삭제, WP-2642). */
@RestController
@RequestMapping("/api/v1/projects/{key}/issues/{number}/assignees")
@RequiredArgsConstructor
public class IssueAssigneeController {

  private final IssueAssigneeService service;
  private final WorkflowAssignStartService assignStartService;

  /**
   * 담당자 집합 교체 요청 본문.
   *
   * @param startWorkflowId 있으면 교체 직후 같은 트랜잭션에서 이 정의를 시작한다(「지정하고 바로 시작」, WP-1986). 시작이 실패하면 교체도 되돌린다
   */
  public record ReplaceAssigneesRequest(@NotNull List<Long> userIds, Long startWorkflowId) {}

  /** 담당자 증분 변경 요청 본문(WP-2642) — add·remove 는 바꾼 것만, 서버가 지금 담당 기준으로 반영한다. */
  public record PatchAssigneesRequest(List<@NotNull Long> add, List<@NotNull Long> remove) {}

  /** 담당자 집합을 통째로 교체하고 갱신 후의 담당자 요약 리스트를 반환한다. startWorkflowId 가 있으면 이어서 그 정의를 시작한다. */
  @PutMapping
  @RequirePermission("issue:write")
  public ResponseEntity<List<UserSummary>> replace(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody ReplaceAssigneesRequest req) {
    Long callerId = (Long) auth.getPrincipal();
    if (req.startWorkflowId() != null) {
      return ResponseEntity.ok(
          assignStartService.replaceAndStart(
              callerId, key, number, req.userIds(), req.startWorkflowId()));
    }
    return ResponseEntity.ok(service.replace(callerId, key, number, req.userIds()));
  }

  /** 담당자 증분 변경 — 그사이 다른 세션이 넣은 담당을 지우지 않고 add/remove 한 것만 반영하며, 갱신 뒤 담당자 요약 리스트를 돌려준다. */
  @PatchMapping
  @RequirePermission("issue:write")
  public ResponseEntity<List<UserSummary>> patch(
      Authentication auth,
      @PathVariable String key,
      @PathVariable int number,
      @Valid @RequestBody PatchAssigneesRequest req) {
    return ResponseEntity.ok(
        service.patch((Long) auth.getPrincipal(), key, number, req.add(), req.remove()));
  }
}
