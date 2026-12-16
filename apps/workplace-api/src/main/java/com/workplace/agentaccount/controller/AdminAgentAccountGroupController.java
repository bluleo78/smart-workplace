package com.workplace.agentaccount.controller;

import com.workplace.agentaccount.dto.AgentAccountGroupResponse;
import com.workplace.agentaccount.dto.CreateAgentAccountGroupRequest;
import com.workplace.agentaccount.dto.RenameAgentAccountGroupRequest;
import com.workplace.agentaccount.dto.ReorderAgentAccountGroupsRequest;
import com.workplace.agentaccount.service.AgentAccountGroupService;
import com.workplace.global.security.RequireAdmin;
import com.workplace.global.security.RequirePermission;
import com.workplace.global.security.RequireWebSession;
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
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** AI 계정 그룹 관리(WP-2905) — ADMIN 이 에이전트 「계정」 목록을 묶는 그룹을 만들고·이름 바꾸고·순서를 정한다. */
@RestController
@RequestMapping("/api/v1/admin/agent-account-groups")
@RequiredArgsConstructor
@RequireAdmin
public class AdminAgentAccountGroupController {

  private final AgentAccountGroupService service;

  /** 그룹 목록(순서대로). */
  @GetMapping
  @RequirePermission("user:write")
  public ResponseEntity<List<AgentAccountGroupResponse>> list() {
    return ResponseEntity.ok(service.list());
  }

  /** 그룹 만들기 — 201. 이름이 쓰였거나 예약어면 409 AGENT_ACCOUNT_GROUP_NAME_TAKEN. */
  @PostMapping
  @RequirePermission("user:write")
  @RequireWebSession
  public ResponseEntity<AgentAccountGroupResponse> create(
      Authentication auth, @Valid @RequestBody CreateAgentAccountGroupRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.create((Long) auth.getPrincipal(), req));
  }

  /**
   * 그룹 순서 저장 — 모든 그룹 id 를 순서대로. 맞지 않으면 409 AGENT_ACCOUNT_GROUP_ORDER_MISMATCH. {@code /{id}} 보다
   * 구체적인 경로다.
   */
  @PutMapping("/order")
  @RequirePermission("user:write")
  @RequireWebSession
  public ResponseEntity<List<AgentAccountGroupResponse>> reorder(
      Authentication auth, @Valid @RequestBody ReorderAgentAccountGroupsRequest req) {
    return ResponseEntity.ok(service.reorder((Long) auth.getPrincipal(), req.groupIds()));
  }

  /** 그룹 지우기 — 204. 소속 계정은 「그룹 없음」 맨 끝으로 간다. 없으면 404. */
  @DeleteMapping("/{id}")
  @RequirePermission("user:write")
  @RequireWebSession
  public ResponseEntity<Void> delete(Authentication auth, @PathVariable Long id) {
    service.delete((Long) auth.getPrincipal(), id);
    return ResponseEntity.noContent().build();
  }

  /** 그룹 이름 바꾸기 — 없으면 404, 이름이 쓰였으면 409. */
  @PatchMapping("/{id}")
  @RequirePermission("user:write")
  @RequireWebSession
  public ResponseEntity<AgentAccountGroupResponse> rename(
      Authentication auth,
      @PathVariable Long id,
      @Valid @RequestBody RenameAgentAccountGroupRequest req) {
    return ResponseEntity.ok(service.rename((Long) auth.getPrincipal(), id, req.name()));
  }
}
