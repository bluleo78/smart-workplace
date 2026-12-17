package com.workplace.mail.controller;

import com.workplace.mail.dto.MailTodoAcceptRequest;
import com.workplace.mail.dto.MailTodoAccepted;
import com.workplace.mail.dto.MailTodoConfirmDoneResponse;
import com.workplace.mail.dto.MailTodoListResponse;
import com.workplace.mail.dto.MailTodoReopenResponse;
import com.workplace.mail.service.MailTodoService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * 메일 할 일 제안 REST(WP-2391) — 받은 메일에서 뽑은 제안의 목록·이슈로 담기·「할 일 아님」. @AuthenticationPrincipal callerId 본인
 * 제안만 다룬다(남의 것은 404). 다른 메일 컨트롤러처럼 별도 권한 어노테이션은 없다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/mail/todo-suggestions")
public class MailTodoController {

  private final MailTodoService service;

  /** 내 제안 목록 — status 기본 SUGGESTED, 네 값(DONE=자동 완료)이 아니면 400. */
  @GetMapping
  public MailTodoListResponse list(
      @AuthenticationPrincipal Long callerId,
      @RequestParam(defaultValue = "SUGGESTED") String status) {
    return service.list(callerId, status);
  }

  /** 제안을 이슈로 담는다 — 만든 이슈 키를 돌려준다. */
  @PostMapping("/{id}/accept")
  public MailTodoAccepted accept(
      @AuthenticationPrincipal Long callerId,
      @PathVariable long id,
      @RequestBody @Valid MailTodoAcceptRequest req) {
    return service.accept(callerId, id, req);
  }

  /** 답장으로 자동 완료된 이슈를 되돌린다(WP-2394) — 이슈를 다시 열고 담은 목록으로 돌려보낸다. */
  @PostMapping("/{id}/undo-complete")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void undoComplete(@AuthenticationPrincipal Long callerId, @PathVariable long id) {
    service.undoComplete(callerId, id);
  }

  /** 「완료된 듯」 확정(WP-2395) — 이슈가 열려 있으면 닫고 표시를 지운다. 200 {closed}: 이번에 닫았는지. */
  @PostMapping("/{id}/confirm-done")
  public MailTodoConfirmDoneResponse confirmDone(
      @AuthenticationPrincipal Long callerId, @PathVariable long id) {
    return new MailTodoConfirmDoneResponse(service.confirmDone(callerId, id));
  }

  /** 「아직 남음」(WP-2395) — 「완료된 듯」 표시만 지우고 이슈는 그대로 둔다. */
  @PostMapping("/{id}/keep-open")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void keepOpen(@AuthenticationPrincipal Long callerId, @PathVariable long id) {
    service.keepOpen(callerId, id);
  }

  /** 「할 일 아님」 처리. */
  @PostMapping("/{id}/dismiss")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void dismiss(@AuthenticationPrincipal Long callerId, @PathVariable long id) {
    service.dismiss(callerId, id);
  }

  /** 「이미 완료」(WP-2973) — 이슈 없이 끝낸 일로 기록한다. 대기 중(SUGGESTED)이 아니면 409. */
  @PostMapping("/{id}/complete")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void complete(@AuthenticationPrincipal Long callerId, @PathVariable long id) {
    service.complete(callerId, id);
  }

  /** 직접 완료 되돌리기(WP-2973) — 200 {status}: 이슈 없으면 SUGGESTED, 있으면 ACCEPTED. 완료(COMPLETED)가 아니면 409. */
  @PostMapping("/{id}/reopen")
  public MailTodoReopenResponse reopen(
      @AuthenticationPrincipal Long callerId, @PathVariable long id) {
    return service.reopen(callerId, id);
  }
}
