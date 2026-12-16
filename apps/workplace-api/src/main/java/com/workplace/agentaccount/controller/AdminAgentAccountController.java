package com.workplace.agentaccount.controller;

import com.workplace.agentaccount.dto.AgentAccountOrderRequest;
import com.workplace.agentaccount.dto.AgentAccountRequest;
import com.workplace.agentaccount.dto.AgentAccountResponse;
import com.workplace.agentaccount.dto.AgentAccountUpdateRequest;
import com.workplace.agentaccount.dto.SetAgentAccountGroupRequest;
import com.workplace.agentaccount.service.AgentAccountService;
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

/**
 * AI 계정 목록 관리자 API(WP-1448) — 팀 AI 가 쓰는 키를 AI 와 떼어 등록·조회·수정·폐기한다. AI 연결 관리
 * (AdminProviderCredentialController)와 같은 권한: ADMIN + user:write, 키를 새로 넣는 쓰기는 웹 로그인 세션만. 평문 키는
 * 등록·교체 요청 본문에만 실리고 응답에는 메타만 나간다. 다른 워크스페이스의 계정은 404.
 */
@RestController
@RequestMapping("/api/v1/admin/agent-accounts")
@RequiredArgsConstructor
@RequireAdmin
public class AdminAgentAccountController {

  private final AgentAccountService service;

  /** 계정 등록(201) — 같은 키의 계정이 이미 있으면 409, 형식이 틀리면 400. */
  @PostMapping
  @RequireWebSession
  @RequirePermission("user:write")
  public ResponseEntity<AgentAccountResponse> register(
      Authentication auth, @Valid @RequestBody AgentAccountRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.register((Long) auth.getPrincipal(), req));
  }

  /** 계정 목록 — 쓰는 AI 포함, 폐기된 계정 제외. */
  @GetMapping
  @RequirePermission("user:write")
  public List<AgentAccountResponse> list() {
    return service.list();
  }

  /**
   * 표시 순서 저장 — 살아 있는 계정 전부를 새 순서대로 한 번씩 보낸다(WP-2822). 맞지 않으면 409 (AGENT_ACCOUNT_ORDER_MISMATCH).
   * 순서는 워크스페이스 전체에서 하나다. 응답은 새 순서의 목록. groupIds(WP-2905)를 함께 보내면 각 계정의 소속 그룹도 저장한다 — 길이가 다르면 400,
   * 없는 그룹이면 404, 생략하면 소속을 그대로 둔다.
   */
  @PutMapping("/order")
  @RequireWebSession
  @RequirePermission("user:write")
  public List<AgentAccountResponse> reorder(
      Authentication auth, @Valid @RequestBody AgentAccountOrderRequest req) {
    return service.reorder((Long) auth.getPrincipal(), req.accountIds(), req.groupIds());
  }

  /**
   * 계정의 소속 그룹 변경(WP-2905) — groupId 가 null 이면 「그룹 없음」. 그 그룹의 맨 끝에 놓고 정렬된 목록을 돌려준다. 없는 계정 404, 없는 그룹
   * 404. 경로 {@code /{id}/group} 은 {@code /order} 와 겹치지 않는다.
   */
  @PutMapping("/{id}/group")
  @RequireWebSession
  @RequirePermission("user:write")
  public List<AgentAccountResponse> setGroup(
      Authentication auth, @PathVariable long id, @RequestBody SetAgentAccountGroupRequest req) {
    return service.setAccountGroup((Long) auth.getPrincipal(), id, req.groupId());
  }

  /** 계정 한 건 — 없으면 404. */
  @GetMapping("/{id}")
  @RequirePermission("user:write")
  public AgentAccountResponse get(@PathVariable long id) {
    return service.get(id);
  }

  /** 라벨 변경 또는 원문 교체 — 원문을 바꾸면 이 계정을 쓰는 AI 의 Pod 가 새 키를 받는다. */
  @PatchMapping("/{id}")
  @RequireWebSession
  @RequirePermission("user:write")
  public AgentAccountResponse update(
      Authentication auth,
      @PathVariable long id,
      @Valid @RequestBody AgentAccountUpdateRequest req) {
    return service.update((Long) auth.getPrincipal(), id, req);
  }

  /**
   * 폐기(204) — 쓰는 AI 가 있으면 409. 새 자격 증명을 만들지 않아 PAT 로도 된다({@link RequireWebSession} 대상 아님, WP-1718).
   */
  @DeleteMapping("/{id}")
  @RequirePermission("user:write")
  public ResponseEntity<Void> revoke(Authentication auth, @PathVariable long id) {
    service.revoke((Long) auth.getPrincipal(), id);
    return ResponseEntity.noContent().build();
  }
}
