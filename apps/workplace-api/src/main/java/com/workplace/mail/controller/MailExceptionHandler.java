package com.workplace.mail.controller;

import com.workplace.global.dto.ErrorResponse;
import com.workplace.mail.dto.ConnectionTestResult;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.exception.MailAiUnavailableException;
import com.workplace.mail.exception.MailAlreadySendingException;
import com.workplace.mail.exception.MailConnectionException;
import com.workplace.mail.exception.MailCredentialUnreadableException;
import com.workplace.mail.exception.MailDraftConflictException;
import com.workplace.mail.exception.MailDraftNotFoundException;
import com.workplace.mail.exception.MailDraftSendingException;
import com.workplace.mail.exception.MailInviteNotRespondableException;
import com.workplace.mail.exception.MailSignatureImageNotFoundException;
import com.workplace.mail.exception.MailTodoAlreadyDecidedException;
import com.workplace.mail.exception.MailTodoConfirmNotAllowedException;
import com.workplace.mail.exception.MailTodoNotFoundException;
import com.workplace.mail.exception.MailTodoUndoNotAllowedException;
import com.workplace.mail.exception.MailTrashException;
import com.workplace.mail.exception.MailValidationException;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.Map;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * 메일 도메인 전용 예외 매핑. 연결 테스트 실패는 어느 프로토콜이 왜 실패했는지 클라이언트가 알아야 하므로 400 + ConnectionTestResult 바디로
 * 응답한다(의도된 특수 형태). MailValidationException 은 입력 검증 실패로 400 + 표준 ErrorResponse 바디(message 포함)로 명시
 * 처리한다 — 프론트가 message 로 토스트를 띄우므로 GlobalExceptionHandler 와 동일한 형태를 유지한다. 나머지 예외는 각 예외
 * 클래스의 @ResponseStatus 로 처리. GlobalExceptionHandler 보다 먼저 처리되도록 HIGHEST_PRECEDENCE 를 부여한다. 적용 범위는
 * 메일과, 같은 M365 자격증명 오류 형태를 써야 하는 드라이브 M365 탐색(WP-2991, com.workplace.drive.m365)이다.
 */
@Slf4j
@Order(Ordered.HIGHEST_PRECEDENCE)
@RestControllerAdvice(basePackages = {"com.workplace.mail", "com.workplace.drive.m365"})
public class MailExceptionHandler {

  @ExceptionHandler(MailConnectionException.class)
  public ResponseEntity<ConnectionTestResult> handleConnection(MailConnectionException e) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(e.result());
  }

  /** 발송/계정 등록 입력 검증 실패 → 400 + 표준 ErrorResponse(message 포함). */
  @ExceptionHandler(MailValidationException.class)
  public ResponseEntity<ErrorResponse> handleValidation(
      MailValidationException e, HttpServletRequest request) {
    return error(HttpStatus.BAD_REQUEST, e.getMessage(), null, request);
  }

  /**
   * AI 비서 서비스 미설정·일시 불가 → 503 + ErrorResponse(message 포함). 영구
   * 사유(AI_DISABLED·ASSISTANT_NOT_CONFIGURED)면 {@code errors.code} 를 싣고, 일시 불가(ai-agent 재기동 등)는
   * errors 가 null 이다.
   */
  @ExceptionHandler(MailAiUnavailableException.class)
  public ResponseEntity<ErrorResponse> handleAiUnavailable(
      MailAiUnavailableException e, HttpServletRequest request) {
    return error(
        HttpStatus.SERVICE_UNAVAILABLE,
        e.getMessage(),
        e.code() == null ? null : Map.of("code", e.code()),
        request);
  }

  /** AI 비서 호출 실패(IO/4xx/5xx) → 502 + ErrorResponse(message 포함). */
  @ExceptionHandler(MailAiException.class)
  public ResponseEntity<ErrorResponse> handleAi(MailAiException e, HttpServletRequest request) {
    return error(HttpStatus.BAD_GATEWAY, e.getMessage(), null, request);
  }

  /**
   * 없거나 남의 임시저장(WP-577) → 404 + errors.code=DRAFT_NOT_FOUND — 웹이 계정 404 같은 다른 404 와 가려 「다른 곳에서 보냈거나
   * 버린 메일」로 다룬다.
   */
  @ExceptionHandler(MailDraftNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleDraftNotFound(
      MailDraftNotFoundException e, HttpServletRequest request) {
    return error(
        HttpStatus.NOT_FOUND,
        e.getMessage(),
        Map.of("code", MailDraftNotFoundException.CODE),
        request);
  }

  /** 임시저장 버전 충돌(WP-577) → 409 + errors.code=DRAFT_CONFLICT — 웹이 코드로 가려 최신본을 다시 불러온다. */
  @ExceptionHandler(MailDraftConflictException.class)
  public ResponseEntity<ErrorResponse> handleDraftConflict(
      MailDraftConflictException e, HttpServletRequest request) {
    return error(
        HttpStatus.CONFLICT,
        e.getMessage(),
        Map.of("code", MailDraftConflictException.CODE),
        request);
  }

  /** 보내는 중(대기·발송 중)인 임시보관 수정·삭제(WP-1786) → 409 + errors.code=DRAFT_SENDING. */
  @ExceptionHandler(MailDraftSendingException.class)
  public ResponseEntity<ErrorResponse> handleDraftSending(
      MailDraftSendingException e, HttpServletRequest request) {
    return error(
        HttpStatus.CONFLICT,
        e.getMessage(),
        Map.of("code", MailDraftSendingException.CODE),
        request);
  }

  /** 늦은 되돌리기(WP-1786) → 409 + errors.code=ALREADY_SENDING. */
  @ExceptionHandler(MailAlreadySendingException.class)
  public ResponseEntity<ErrorResponse> handleAlreadySending(
      MailAlreadySendingException e, HttpServletRequest request) {
    return error(
        HttpStatus.CONFLICT,
        e.getMessage(),
        Map.of("code", MailAlreadySendingException.CODE),
        request);
  }

  /** 응답할 수 없는 일정 초대(WP-986) → 409 + errors.code=INVITE_NOT_RESPONDABLE. */
  @ExceptionHandler(MailInviteNotRespondableException.class)
  public ResponseEntity<ErrorResponse> handleInviteNotRespondable(
      MailInviteNotRespondableException e, HttpServletRequest request) {
    return error(
        HttpStatus.CONFLICT,
        e.getMessage(),
        Map.of("code", MailInviteNotRespondableException.CODE),
        request);
  }

  /** 없거나 남의 서명 이미지(WP-1517) → 404 + errors.code=SIGNATURE_IMAGE_NOT_FOUND. */
  @ExceptionHandler(MailSignatureImageNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleSignatureImageNotFound(
      MailSignatureImageNotFoundException e, HttpServletRequest request) {
    return error(
        HttpStatus.NOT_FOUND,
        e.getMessage(),
        Map.of("code", MailSignatureImageNotFoundException.CODE),
        request);
  }

  /** 없거나 남의 메일 할 일 제안(WP-2391) → 404 + errors.code=TODO_NOT_FOUND. */
  @ExceptionHandler(MailTodoNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleTodoNotFound(
      MailTodoNotFoundException e, HttpServletRequest request) {
    return error(
        HttpStatus.NOT_FOUND,
        e.getMessage(),
        Map.of("code", MailTodoNotFoundException.CODE),
        request);
  }

  /** 이미 담았거나 버린 제안(WP-2391) → 409 + errors.code=TODO_ALREADY_DECIDED. */
  @ExceptionHandler(MailTodoAlreadyDecidedException.class)
  public ResponseEntity<ErrorResponse> handleTodoAlreadyDecided(
      MailTodoAlreadyDecidedException e, HttpServletRequest request) {
    return error(
        HttpStatus.CONFLICT,
        e.getMessage(),
        Map.of("code", MailTodoAlreadyDecidedException.CODE),
        request);
  }

  /** 자동 완료를 되돌릴 수 없음(WP-2394) → 409 + errors.code=TODO_UNDO_NOT_ALLOWED. */
  @ExceptionHandler(MailTodoUndoNotAllowedException.class)
  public ResponseEntity<ErrorResponse> handleTodoUndoNotAllowed(
      MailTodoUndoNotAllowedException e, HttpServletRequest request) {
    return error(
        HttpStatus.CONFLICT,
        e.getMessage(),
        Map.of("code", MailTodoUndoNotAllowedException.CODE),
        request);
  }

  /**
   * 「완료된 듯」 확정(WP-2395)·「완료로 담기」(WP-2973)에서 이슈를 닫지 못함 → 409 + errors.code=TODO_CONFIRM_NOT_ALLOWED.
   */
  @ExceptionHandler(MailTodoConfirmNotAllowedException.class)
  public ResponseEntity<ErrorResponse> handleTodoConfirmNotAllowed(
      MailTodoConfirmNotAllowedException e, HttpServletRequest request) {
    return error(
        HttpStatus.CONFLICT,
        e.getMessage(),
        Map.of("code", MailTodoConfirmNotAllowedException.CODE),
        request);
  }

  /**
   * 휴지통 완전히 삭제·비우기 실패(WP-1682) → 코드별 상태(400·404·502·503) + errors.code — 웹이 코드로 가려 「지원하지 않음」이면 메일함
   * 목록을 다시 받는 등 다르게 다룬다.
   */
  @ExceptionHandler(MailTrashException.class)
  public ResponseEntity<ErrorResponse> handleTrash(
      MailTrashException e, HttpServletRequest request) {
    return error(e.status(), e.getMessage(), Map.of("code", e.code()), request);
  }

  /**
   * 저장된 계정 자격증명을 복호화하지 못함(WP-2578) → 502 + errors.code=MAIL_CREDENTIAL_UNREADABLE. 기존 502 상태·문구는
   * 그대로 두고, 웹이 코드로 가려 「계정을 다시 연결」 안내를 보이게 한다. MailSyncException 의 @ResponseStatus 보다 먼저 처리된다.
   */
  @ExceptionHandler(MailCredentialUnreadableException.class)
  public ResponseEntity<ErrorResponse> handleCredentialUnreadable(
      MailCredentialUnreadableException e, HttpServletRequest request) {
    // 공용 처리기가 5xx 를 warn 으로 남기던 것을 잇는다 — 키 교체·손상처럼 운영자가 알아야 할 실패라서. 원인(키 불일치·암호문 손상·
    // 토큰 없음)은 클래스 이름만 남긴다(WP-2578 리뷰 후속) — 원인 메시지(예: Base64 오류)에 저장값 일부가 섞일 수 있고, 요청마다
    // 스택을 남기면 로그가 넘친다. 서비스 쪽 로그도 같은 까닭으로 클래스 이름만 남긴다.
    Throwable cause = e.getCause();
    log.warn(
        "메일 자격증명 복호화 실패(502): {} 원인={}",
        request.getRequestURI(),
        cause == null ? "-" : cause.getClass().getName());
    return error(
        HttpStatus.BAD_GATEWAY,
        e.getMessage(),
        Map.of("code", MailCredentialUnreadableException.CODE),
        request);
  }

  /** 표준 ErrorResponse 응답. */
  private static ResponseEntity<ErrorResponse> error(
      HttpStatus status, String message, Map<String, String> errors, HttpServletRequest request) {
    ErrorResponse body =
        new ErrorResponse(
            status.value(),
            status.getReasonPhrase(),
            message,
            errors,
            Instant.now().toString(),
            request.getRequestURI());
    return ResponseEntity.status(status).body(body);
  }
}
