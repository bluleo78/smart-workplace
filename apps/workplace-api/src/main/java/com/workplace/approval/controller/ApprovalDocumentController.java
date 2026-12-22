package com.workplace.approval.controller;

import com.workplace.approval.domain.ApprovalBox;
import com.workplace.approval.domain.HistoryAction;
import com.workplace.approval.dto.ActionRequest;
import com.workplace.approval.dto.ApprovalDocument;
import com.workplace.approval.dto.ApprovalDocumentPage;
import com.workplace.approval.dto.ApprovalDocumentRequest;
import com.workplace.approval.service.ApprovalActionService;
import com.workplace.approval.service.ApprovalDocumentQueryService;
import com.workplace.approval.service.ApprovalDocumentService;
import com.workplace.global.security.RequirePermission;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 결재 문서 구성원 API(WP-3190) — 임시 저장 만들기·고치기·삭제·상신, 처리(승인·동의·반대·반려·보류·회수)·재기안과 단건 조회. {@code
 * approval:use} 권한이 필요하다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/approval/documents")
@RequirePermission("approval:use")
public class ApprovalDocumentController {

  private final ApprovalDocumentService service;
  private final ApprovalActionService actionService;
  private final ApprovalDocumentQueryService queryService;

  /** 임시 저장 만들기. */
  @PostMapping
  public ResponseEntity<ApprovalDocument> create(
      Authentication auth, @RequestBody ApprovalDocumentRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.createDraft((Long) auth.getPrincipal(), req));
  }

  /** 임시 저장 고치기(기안자·DRAFT, version 필수). */
  @PutMapping("/{id}")
  public ResponseEntity<ApprovalDocument> update(
      Authentication auth, @PathVariable long id, @RequestBody ApprovalDocumentRequest req) {
    return ResponseEntity.ok(service.updateDraft((Long) auth.getPrincipal(), id, req));
  }

  /** 임시 저장 삭제(기안자·DRAFT, version 필수). */
  @DeleteMapping("/{id}")
  public ResponseEntity<Void> delete(
      Authentication auth, @PathVariable long id, @RequestParam(required = false) Integer version) {
    service.deleteDraft((Long) auth.getPrincipal(), id, version);
    return ResponseEntity.noContent().build();
  }

  /** 상신 — version 필수, 내용이 오면 먼저 고친 뒤 상신. */
  @PostMapping("/{id}/submit")
  public ResponseEntity<ApprovalDocument> submit(
      Authentication auth, @PathVariable long id, @RequestBody ApprovalDocumentRequest req) {
    return ResponseEntity.ok(service.submit((Long) auth.getPrincipal(), id, req));
  }

  /** 승인 — 차례인 결재자. */
  @PostMapping("/{id}/approve")
  public ResponseEntity<ApprovalDocument> approve(
      Authentication auth,
      @PathVariable long id,
      @RequestBody(required = false) ActionRequest req) {
    return act(auth, id, HistoryAction.APPROVE, req);
  }

  /** 동의 — 차례인 합의자. */
  @PostMapping("/{id}/agree")
  public ResponseEntity<ApprovalDocument> agree(
      Authentication auth,
      @PathVariable long id,
      @RequestBody(required = false) ActionRequest req) {
    return act(auth, id, HistoryAction.AGREE, req);
  }

  /** 반대 — 차례인 합의자, 의견 필수. */
  @PostMapping("/{id}/disagree")
  public ResponseEntity<ApprovalDocument> disagree(
      Authentication auth,
      @PathVariable long id,
      @RequestBody(required = false) ActionRequest req) {
    return act(auth, id, HistoryAction.DISAGREE, req);
  }

  /** 반려 — 차례인 결재자·합의자, 의견 필수. */
  @PostMapping("/{id}/reject")
  public ResponseEntity<ApprovalDocument> reject(
      Authentication auth,
      @PathVariable long id,
      @RequestBody(required = false) ActionRequest req) {
    return act(auth, id, HistoryAction.REJECT, req);
  }

  /** 보류 — 차례인 결재자·합의자, 의견 필수. */
  @PostMapping("/{id}/hold")
  public ResponseEntity<ApprovalDocument> hold(
      Authentication auth,
      @PathVariable long id,
      @RequestBody(required = false) ActionRequest req) {
    return act(auth, id, HistoryAction.HOLD, req);
  }

  /** 회수 — 기안자, 아직 아무도 승인·동의하지 않았을 때. */
  @PostMapping("/{id}/withdraw")
  public ResponseEntity<ApprovalDocument> withdraw(
      Authentication auth,
      @PathVariable long id,
      @RequestBody(required = false) ActionRequest req) {
    return act(auth, id, HistoryAction.WITHDRAW, req);
  }

  /** 재기안 — 반려·회수된 내 문서를 복사한 새 임시 저장(201). */
  @PostMapping("/{id}/redraft")
  public ResponseEntity<ApprovalDocument> redraft(Authentication auth, @PathVariable long id) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(actionService.redraft((Long) auth.getPrincipal(), id));
  }

  /** 처리 동작 공통 — 본문이 없으면 version 없음(400)으로 본다. */
  private ResponseEntity<ApprovalDocument> act(
      Authentication auth, long id, HistoryAction action, ActionRequest req) {
    return ResponseEntity.ok(actionService.act((Long) auth.getPrincipal(), id, action, req));
  }

  /** 목록함 — box 필수(잘못된 값은 400), page 는 0부터, size 기본 20·최대 100. */
  @GetMapping
  public ResponseEntity<ApprovalDocumentPage> list(
      Authentication auth,
      @RequestParam ApprovalBox box,
      @RequestParam(required = false) Integer page,
      @RequestParam(required = false) Integer size) {
    return ResponseEntity.ok(queryService.list((Long) auth.getPrincipal(), box, page, size));
  }

  /** 단건 상세 — 못 보는 문서는 404. */
  @GetMapping("/{id}")
  public ResponseEntity<ApprovalDocument> get(Authentication auth, @PathVariable long id) {
    return ResponseEntity.ok(service.getDetail((Long) auth.getPrincipal(), id));
  }
}
