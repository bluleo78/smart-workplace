package com.workplace.global.exception;

import com.workplace.audit.exception.AuditLogExportAbortedException;
import com.workplace.auth.exception.AccountLockedException;
import com.workplace.auth.exception.EmailAlreadyExistsException;
import com.workplace.auth.exception.InvalidCredentialsException;
import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.exception.TenantAccessDeniedException;
import com.workplace.auth.exception.UsernameAlreadyExistsException;
import com.workplace.chat.exception.ChatAttachmentNotFoundException;
import com.workplace.chat.exception.ChatMessageAuthorMismatchException;
import com.workplace.chat.exception.ChatMessageNotFoundException;
import com.workplace.chat.exception.ChatThreadIssueDeletedException;
import com.workplace.chat.exception.ChatThreadNotMemberException;
import com.workplace.chat.exception.EmptyChatMessageException;
import com.workplace.chat.exception.InvalidChatAttachmentException;
import com.workplace.cycle.exception.CompletedCycleNotAssignableException;
import com.workplace.cycle.exception.CycleNameDuplicatedException;
import com.workplace.cycle.exception.CycleNotFoundException;
import com.workplace.cycle.exception.InvalidCycleDateRangeException;
import com.workplace.cycle.exception.InvalidCycleForProjectException;
import com.workplace.cycle.exception.InvalidCycleStatusException;
import com.workplace.drive.m365.exception.SharePointContentAbortedException;
import com.workplace.file.exception.FileBlobMissingException;
import com.workplace.file.exception.FileNotFoundException;
import com.workplace.file.exception.FileSizeLimitExceededException;
import com.workplace.file.exception.StagedFileUnusableException;
import com.workplace.file.exception.UnsupportedUploadFileTypeException;
import com.workplace.fileai.exception.AttachmentViewException;
import com.workplace.fileai.exception.InvalidTextRangeException;
import com.workplace.global.dto.ErrorResponse;
import com.workplace.home.exception.AiMemoryException;
import com.workplace.home.exception.HomeChatConcurrencyLimitException;
import com.workplace.home.exception.HomeChatSessionBusyException;
import com.workplace.home.exception.HomeChatUnavailableException;
import com.workplace.home.outbound.AiAgentComposeException;
import com.workplace.issue.exception.AttachmentLimitExceededException;
import com.workplace.issue.exception.AttachmentNotFoundException;
import com.workplace.issue.exception.AttachmentTooLargeException;
import com.workplace.issue.exception.EpicHasIncompleteChildrenException;
import com.workplace.issue.exception.InvalidAssigneeForProjectException;
import com.workplace.issue.exception.InvalidCursorException;
import com.workplace.issue.exception.InvalidIssueOperationException;
import com.workplace.issue.exception.InvalidStatusForProjectException;
import com.workplace.issue.exception.InvalidTypeForProjectException;
import com.workplace.issue.exception.InvalidTypeIconException;
import com.workplace.issue.exception.IssueCommentNotFoundException;
import com.workplace.issue.exception.IssueNotFoundException;
import com.workplace.issue.exception.RequestedStatusNotFoundException;
import com.workplace.issue.exception.StatusDeletedException;
import com.workplace.issue.exception.StatusLastInCategoryException;
import com.workplace.issue.exception.StatusLimitExceededException;
import com.workplace.issue.exception.StatusMoveTargetRequiredException;
import com.workplace.issue.exception.StatusNameDuplicatedException;
import com.workplace.issue.exception.StatusNotFoundException;
import com.workplace.issue.exception.SubtaskParentCannotBeEpicException;
import com.workplace.issue.exception.SystemTypeImmutableException;
import com.workplace.issue.exception.TypeInUseException;
import com.workplace.issue.exception.TypeNameDuplicatedException;
import com.workplace.issue.exception.TypeNotFoundException;
import com.workplace.jooq.Keys;
import com.workplace.label.exception.InvalidColorTokenException;
import com.workplace.label.exception.InvalidLabelForProjectException;
import com.workplace.label.exception.LabelNameDuplicatedException;
import com.workplace.label.exception.LabelNotFoundException;
import com.workplace.messaging.exception.AgentCannotOwnChannelException;
import com.workplace.messaging.exception.ChannelArchivedException;
import com.workplace.messaging.exception.ChannelForbiddenException;
import com.workplace.messaging.exception.ChannelNotFoundException;
import com.workplace.messaging.exception.ChannelNotMemberException;
import com.workplace.messaging.exception.EmptyMessageException;
import com.workplace.messaging.exception.InvalidDmRequestException;
import com.workplace.messaging.exception.InvalidKeepFileIdsException;
import com.workplace.messaging.exception.InvalidMessageAttachmentException;
import com.workplace.messaging.exception.InvalidThreadParentException;
import com.workplace.messaging.exception.MessageAttachmentLimitExceededException;
import com.workplace.messaging.exception.MessageAttachmentNotFoundException;
import com.workplace.messaging.exception.MessageAttachmentTooLargeException;
import com.workplace.messaging.exception.MessageAuthorMismatchException;
import com.workplace.messaging.exception.MessageNotFoundException;
import com.workplace.messaging.exception.OwnershipTransferRequiredException;
import com.workplace.milestone.exception.MilestoneNameDuplicatedException;
import com.workplace.milestone.exception.MilestoneNotFoundException;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectConflictException;
import com.workplace.project.exception.ProjectCopySourceException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.role.exception.RoleAssignedException;
import com.workplace.role.exception.RoleNotFoundException;
import com.workplace.role.exception.SystemRoleModificationException;
import com.workplace.user.exception.AgentRuntimeConflictException;
import com.workplace.user.exception.UserDeactivatedException;
import com.workplace.user.exception.UserNotFoundException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolationException;
import java.math.BigInteger;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZonedDateTime;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.apache.tomcat.util.http.InvalidParameterException;
import org.postgresql.util.PSQLException;
import org.springframework.core.MethodParameter;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.core.convert.TypeDescriptor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.InvalidMediaTypeException;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.util.ClassUtils;
import org.springframework.util.StringUtils;
import org.springframework.validation.BindingResult;
import org.springframework.validation.FieldError;
import org.springframework.web.HttpMediaTypeNotAcceptableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingPathVariableException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

@RestControllerAdvice
@Slf4j
public class GlobalExceptionHandler {

  private ErrorResponse buildError(
      HttpStatus status, String message, Map<String, String> errors, HttpServletRequest request) {
    return new ErrorResponse(
        status.value(),
        status.getReasonPhrase(),
        message,
        errors,
        Instant.now().toString(),
        request.getRequestURI());
  }

  @ExceptionHandler(MethodArgumentNotValidException.class)
  public ResponseEntity<ErrorResponse> handleValidationExceptions(
      MethodArgumentNotValidException ex, HttpServletRequest request) {
    Map<String, String> fieldErrors = new HashMap<>();
    BindingResult result = ex.getBindingResult();
    result
        .getFieldErrors()
        .forEach(error -> fieldErrors.put(error.getField(), fieldMessage(error, result)));
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "Validation failed", fieldErrors, request);
    return ResponseEntity.badRequest().body(response);
  }

  /**
   * 필드 오류 한 건의 안내 문구(WP-1394). 바인딩 실패(값을 필드 타입으로 못 바꿈)는 Spring 기본 문구가 「Failed to convert property
   * value of type 'java.lang.String' to required type 'long'…」이라 자바 타입 이름이 그대로 나가므로, 경로·쿼리 형식 오류와
   * 같은 사람이 읽는 안내로 바꾼다. 제약 위반(@NotBlank 등)은 기존 문구를 그대로 쓴다.
   */
  private static String fieldMessage(FieldError error, BindingResult result) {
    return error.isBindingFailure()
        ? typeMismatchMessage(result.getFieldType(error.getField()))
        : error.getDefaultMessage();
  }

  /**
   * @Validated + @Min/@Max 등 쿼리 파라미터 제약 위반 시 400 반환
   */
  @ExceptionHandler(ConstraintViolationException.class)
  public ResponseEntity<ErrorResponse> handleConstraintViolation(
      ConstraintViolationException ex, HttpServletRequest request) {
    Map<String, String> fieldErrors = new HashMap<>();
    ex.getConstraintViolations()
        .forEach(
            v -> {
              String path = v.getPropertyPath().toString();
              String field = path.contains(".") ? path.substring(path.lastIndexOf('.') + 1) : path;
              fieldErrors.put(field, v.getMessage());
            });
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "Validation failed", fieldErrors, request);
    return ResponseEntity.badRequest().body(response);
  }

  @ExceptionHandler(UsernameAlreadyExistsException.class)
  public ResponseEntity<ErrorResponse> handleUsernameAlreadyExists(
      UsernameAlreadyExistsException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  @ExceptionHandler(EmailAlreadyExistsException.class)
  public ResponseEntity<ErrorResponse> handleEmailAlreadyExists(
      EmailAlreadyExistsException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  @ExceptionHandler(InvalidCredentialsException.class)
  public ResponseEntity<ErrorResponse> handleInvalidCredentials(
      InvalidCredentialsException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.UNAUTHORIZED, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(response);
  }

  /** 공개 셀프 회원가입이 닫힌 상태(부트스트랩 이후)에서 가입 시도 → 403. */
  @ExceptionHandler(com.workplace.auth.exception.SignupDisabledException.class)
  public ResponseEntity<ErrorResponse> handleSignupDisabled(
      com.workplace.auth.exception.SignupDisabledException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  @ExceptionHandler(InvalidTokenException.class)
  public ResponseEntity<ErrorResponse> handleInvalidToken(
      InvalidTokenException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.UNAUTHORIZED, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(response);
  }

  /** 운영자 권한 없는 사용자가 플랫폼 평면 로그인/접근 시도 → 403(권한상승 차단). */
  @ExceptionHandler(com.workplace.platform.exception.PlatformAccessDeniedException.class)
  public ResponseEntity<ErrorResponse> handlePlatformAccessDenied(
      com.workplace.platform.exception.PlatformAccessDeniedException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /** 운영자 콘솔에서 존재하지 않는 테넌트 id 조회/조작 → 404. */
  @ExceptionHandler(com.workplace.platform.exception.PlatformTenantNotFoundException.class)
  public ResponseEntity<ErrorResponse> handlePlatformTenantNotFound(
      com.workplace.platform.exception.PlatformTenantNotFoundException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /** 이미 해당 테넌트의 멤버인 사용자를 "기존 사용자 추가" 흐름으로 다시 추가하려는 시도 → 409. */
  @ExceptionHandler(com.workplace.platform.exception.TenantMemberAlreadyExistsException.class)
  public ResponseEntity<ErrorResponse> handleTenantMemberAlreadyExists(
      com.workplace.platform.exception.TenantMemberAlreadyExistsException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 테넌트 상태 전환 충돌(이미 삭제됨·삭제 상태 아님 등) — 409. */
  @ExceptionHandler(com.workplace.platform.exception.TenantStateConflictException.class)
  public ResponseEntity<ErrorResponse> handleTenantStateConflict(
      com.workplace.platform.exception.TenantStateConflictException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 비멤버/정지 테넌트 선택 시도 → 403. */
  @ExceptionHandler(TenantAccessDeniedException.class)
  public ResponseEntity<ErrorResponse> handleTenantAccessDenied(
      TenantAccessDeniedException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /** L3 위임 제안 승인/거부를 위임자가 아닌 사용자가 시도 → 403. */
  /** WP-589: AI 제안 카드는 AI 만 만든다 — 사람 호출자는 403. */
  @ExceptionHandler(com.workplace.messaging.exception.ProposalAgentOnlyException.class)
  public ResponseEntity<ErrorResponse> handleProposalAgentOnly(
      com.workplace.messaging.exception.ProposalAgentOnlyException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  @ExceptionHandler(com.workplace.messaging.exception.ProposalNotDelegatorException.class)
  public ResponseEntity<ErrorResponse> handleProposalNotDelegator(
      com.workplace.messaging.exception.ProposalNotDelegatorException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /** L3 위임 승인 override 프로젝트가 후보 밖 → 400. */
  @ExceptionHandler(com.workplace.messaging.exception.InvalidDelegationProjectException.class)
  public ResponseEntity<ErrorResponse> handleInvalidDelegationProject(
      com.workplace.messaging.exception.InvalidDelegationProjectException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST)
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** L3 위임 후보 프로젝트가 없음(위임자·AI 공유 프로젝트 0개) → 400. */
  @ExceptionHandler(com.workplace.messaging.exception.NoDelegationCandidateException.class)
  public ResponseEntity<ErrorResponse> handleNoDelegationCandidate(
      com.workplace.messaging.exception.NoDelegationCandidateException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST)
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /**
   * DB 무결성 위반 예외 처리.
   *
   * <p>OFFSET/LIMIT 음수 에러(페이지네이션 입력값 오류)는 클라이언트 잘못이므로 400으로 반환한다. 가리키는 행이 없어 난 외래 키 위반은
   * 404(WP-754). 그 외 DataIntegrityViolationException은 409로 처리하되, raw DB 에러 메시지를 그대로 노출하지 않는다.
   */
  @ExceptionHandler(DataIntegrityViolationException.class)
  public ResponseEntity<ErrorResponse> handleDataIntegrityViolation(
      DataIntegrityViolationException ex, HttpServletRequest request) {
    // 이슈 상태 복합 FK 위반 → 「상태가 방금 삭제됨」 409(WP-936). 서비스가 상태를 확인한 뒤 그 상태의 삭제가 커밋되면 쓰기가 이 FK 로
    // 실패한다 — 아래 일반 FK 404 보다 먼저, 제약 이름으로만 갈라 코드 있는 예외와 같은 응답을 낸다.
    if (ex.getMostSpecificCause() instanceof PSQLException p
        && p.getServerErrorMessage() != null
        && Keys.ISSUE__FK_ISSUE_STATUS_CATEGORY
            .getName()
            .equals(p.getServerErrorMessage().getConstraint())) {
      return handleCoded(new StatusDeletedException(ex), request);
    }

    String causeMsg = ex.getCause() != null ? ex.getCause().getMessage() : null;

    // 페이지네이션 음수 파라미터 → 입력값 오류(400). 화면 토스트로 그대로 나가는 문구라 한국어로 둔다(WP-774).
    if (causeMsg != null
        && (causeMsg.contains("OFFSET must not be negative")
            || causeMsg.contains("LIMIT must not be negative"))) {
      ErrorResponse response =
          buildError(HttpStatus.BAD_REQUEST, "페이지 번호와 크기는 0 이상이어야 합니다", null, request);
      return ResponseEntity.badRequest().body(response);
    }

    // NUL(U+0000) 입력 → 입력값 오류(400). text 는 22021, jsonb 의 \u0000 은 22P05 로 DB 가 거절한다. 정리하지 않는
    // 본문·검색어·jsonb
    // 값 어디서든 나는 같은 오류라 경로마다 막지 않고 여기서 한 번에 바꾼다(WP-739 — 충돌처럼 보이는 409 로 나갔다).
    if (hasSqlState(ex, "22021") || hasSqlState(ex, "22P05")) {
      ErrorResponse response =
          buildError(HttpStatus.BAD_REQUEST, "입력값에 쓸 수 없는 문자(NUL)가 들어 있습니다", null, request);
      return ResponseEntity.badRequest().body(response);
    }

    // 가리키는 행이 없어 난 외래 키 위반(insert or update … violates foreign key constraint) → 404.
    // 라벨·사이클·마일스톤·유형·커스텀
    // 필드·노트 부모를 지우는 요청과 그것을 붙이거나 바꾸는 요청이 겹쳐, 존재 확인을 지난 뒤 삭제가 커밋된 경우다 — 순차로는 「찾을 수 없습니다」인
    // 상황이라 충돌 409 대신 같은 404 로 맞춘다(WP-754). 지우려는 행을 다른 데이터가 아직 가리키는 위반(update or delete …)은 아래 409
    // 그대로.
    if (hasSqlState(ex, "23503")
        && causeMsg != null
        && causeMsg.contains("insert or update on table")) {
      ErrorResponse response =
          buildError(HttpStatus.NOT_FOUND, "참조한 항목을 찾을 수 없습니다. 방금 삭제되었을 수 있습니다", null, request);
      return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
    }

    // 화면 토스트로 그대로 나가는 문구라 한국어로 둔다(WP-705 — 영어 「Data integrity violation …」이 그대로 떴다).
    String message = "저장할 수 없는 값이 있어 요청을 처리하지 못했습니다";
    if (causeMsg != null) {
      if (causeMsg.contains("duplicate key")) {
        message = "이미 있는 항목과 겹쳐 처리하지 못했습니다";
      } else if (causeMsg.contains("foreign key")) {
        message = "연결된 다른 데이터가 있어 처리하지 못했습니다";
      } else if (causeMsg.contains("check constraint")) {
        message = "허용되지 않는 값이라 처리하지 못했습니다";
      }
      // 그 외 알 수 없는 케이스는 raw DB 메시지를 노출하지 않고 제네릭 메시지로 처리
    }
    ErrorResponse response = buildError(HttpStatus.CONFLICT, message, null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 원인 체인에 해당 SQLState 의 SQLException 이 있는지. */
  private static boolean hasSqlState(Throwable ex, String sqlState) {
    for (Throwable t = ex; t != null; t = t.getCause()) {
      if (t instanceof java.sql.SQLException sql && sqlState.equals(sql.getSQLState())) {
        return true;
      }
    }
    return false;
  }

  @ExceptionHandler(AccessDeniedException.class)
  public ResponseEntity<ErrorResponse> handleAccessDenied(
      AccessDeniedException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  @ExceptionHandler(UserNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleUserNotFound(
      UserNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  // 관리자의 개인 비서 이름 변경 차단 — 403.
  @ExceptionHandler(com.workplace.user.exception.PersonalAssistantRenameForbiddenException.class)
  public ResponseEntity<ErrorResponse> handlePersonalAssistantRenameForbidden(
      com.workplace.user.exception.PersonalAssistantRenameForbiddenException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  // 관리자의 개인 비서 삭제 차단 — 403 (WP-705).
  @ExceptionHandler(com.workplace.user.exception.PersonalAssistantDeleteForbiddenException.class)
  public ResponseEntity<ErrorResponse> handlePersonalAssistantDeleteForbidden(
      com.workplace.user.exception.PersonalAssistantDeleteForbiddenException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  // 관리자의 개인 비서 키 발급 차단 — 403 (WP-1153).
  @ExceptionHandler(com.workplace.auth.exception.PersonalAssistantKeyIssueForbiddenException.class)
  public ResponseEntity<ErrorResponse> handlePersonalAssistantKeyIssueForbidden(
      com.workplace.auth.exception.PersonalAssistantKeyIssueForbiddenException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  // 에이전트 실행 방식 규칙 위반(비서 에이전트를 EXTERNAL 로 등) — 409 (WP-371).
  @ExceptionHandler(AgentRuntimeConflictException.class)
  public ResponseEntity<ErrorResponse> handleAgentRuntimeConflict(
      AgentRuntimeConflictException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  @ExceptionHandler(ChannelNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleChannelNotFound(
      ChannelNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /** 채널 멤버 부서 아님(WP-1058) → 404. */
  @ExceptionHandler(com.workplace.messaging.exception.ChannelMemberGroupNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleChannelMemberGroupNotFound(
      com.workplace.messaging.exception.ChannelMemberGroupNotFoundException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.global.exception.StreamingGenerationNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleStreamingGenerationNotFound(
      com.workplace.global.exception.StreamingGenerationNotFoundException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.global.exception.StreamingGenerationForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleStreamingGenerationForbidden(
      com.workplace.global.exception.StreamingGenerationForbiddenException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /**
   * WP-190: 홈 채팅 동시 생성 거절 — 같은 대화 생성 중이면 409(웹은 토스트), 사용자 동시 생성 상한이면 429(웹은 입력창 위 상한 안내). 웹이 상태코드로
   * 안내를 고르므로 errors.code 로 사유를 함께 싣는다.
   */
  @ExceptionHandler({HomeChatSessionBusyException.class, HomeChatConcurrencyLimitException.class})
  public ResponseEntity<ErrorResponse> handleHomeChatRejected(
      RuntimeException ex, HttpServletRequest request) {
    boolean busy = ex instanceof HomeChatSessionBusyException;
    HttpStatus status = busy ? HttpStatus.CONFLICT : HttpStatus.TOO_MANY_REQUESTS;
    String code = busy ? HomeChatSessionBusyException.CODE : HomeChatConcurrencyLimitException.CODE;
    return ResponseEntity.status(status)
        .body(buildError(status, ex.getMessage(), Map.of("code", code), request));
  }

  /**
   * 코드 있는 도메인 예외 — 예외가 정한 상태와 errors(사유 코드)를 그대로 싣는다. WP-55 AI 메모리(웹 토스트·ai-agent 도구 오류 문구가 코드로
   * 가른다, 가득 참이면 errors.scope 도 WP-379), WP-386 공용 AI 메모리, WP-800 대기열 가져가기 거절(409), WP-936 상태가 방금
   * 삭제됨(409), WP-883 이슈 가져오기 거절, WP-933 구성요소 거절, WP-1084 채널 보관 해제 이름 겹침(409), WP-1246~1248 AI 실행
   * 위치·템플릿·실행 설정, WP-1286 AI 키 전용 API, WP-1630 프로젝트 리포트 「지금 생성」 거절, WP-1640 AI 연동 꺼짐(409
   * AI_DISABLED), WP-2306 작업 기록 없음(404 WORKLOG_NOT_FOUND).
   */
  @ExceptionHandler({
    AiMemoryException.class,
    com.workplace.home.exception.SharedAiMemoryException.class,
    com.workplace.issue.exception.IssueClaimRejectedException.class,
    StatusDeletedException.class,
    com.workplace.issue.exception.FieldDefConflictException.class,
    RequestedStatusNotFoundException.class,
    com.workplace.issue.exception.IssueImportException.class,
    com.workplace.issue.exception.IssueRelationException.class,
    com.workplace.issue.exception.IssueWorklogNotFoundException.class,
    com.workplace.component.exception.ComponentException.class,
    com.workplace.version.exception.VersionException.class,
    com.workplace.messaging.exception.ChannelUnarchiveNameTakenException.class,
    com.workplace.auth.exception.PersonalAssistantAdminChangeForbiddenException.class,
    com.workplace.agentruntime.exception.AgentRuntimeException.class,
    com.workplace.global.security.AgentOnlyException.class,
    com.workplace.agentaccount.exception.AgentAccountNotFoundException.class,
    com.workplace.agentaccount.exception.AgentAccountInUseException.class,
    com.workplace.agentaccount.exception.AgentAccountOrderMismatchException.class,
    com.workplace.user.exception.AgentOrderMismatchException.class,
    com.workplace.user.exception.AgentGroupNameTakenException.class,
    com.workplace.user.exception.AgentGroupNotFoundException.class,
    com.workplace.user.exception.AgentGroupOrderMismatchException.class,
    com.workplace.agentaccount.exception.AgentAccountGroupNameTakenException.class,
    com.workplace.agentaccount.exception.AgentAccountGroupNotFoundException.class,
    com.workplace.agentaccount.exception.AgentAccountGroupOrderMismatchException.class,
    com.workplace.agentaccount.exception.AgentAccountDuplicateException.class,
    com.workplace.agentaccount.exception.AgentAccountBindingException.class,
    com.workplace.agentaccount.exception.ModelProbeException.class,
    com.workplace.agentaccount.exception.GeniaLoginNotFoundException.class,
    com.workplace.agentaccount.exception.GeniaLoginUnavailableException.class,
    com.workplace.help.exception.HelpSectionNotFoundException.class,
    com.workplace.drive.exception.DriveUploadSessionException.class,
    com.workplace.wiki.recording.exception.RecordingException.class,
    com.workplace.wiki.exception.WikiAccessChangingException.class,
    com.workplace.wiki.exception.WikiEditPermissionLostException.class,
    com.workplace.wiki.exception.WikiCheckedStoreExpiredException.class,
    com.workplace.wiki.report.ProjectReportGenerateException.class,
    com.workplace.issue.exception.IssueAiDisabledException.class,
    com.workplace.calendar.exception.CalendarEventConflictException.class,
    com.workplace.user.exception.MemberConflictException.class,
    com.workplace.audit.exception.AuditLogExportLimitException.class,
    com.workplace.drive.exception.DriveMoveSourceChangedException.class,
    com.workplace.drive.m365.exception.M365NotConnectedException.class,
    com.workplace.drive.m365.exception.SharePointForbiddenException.class,
    com.workplace.drive.m365.exception.SharePointNotFoundException.class,
    com.workplace.drive.m365.exception.SharePointUploadException.class,
    com.workplace.drive.m365.exception.SharePointEditException.class,
    com.workplace.mail.exception.SharePointConsentRequiredException.class,
    com.workplace.mail.exception.SharePointWriteConsentRequiredException.class,
    com.workplace.board.exception.BoardAuthorshipForbiddenException.class,
    com.workplace.board.exception.BoardConflictException.class,
    com.workplace.board.exception.BoardPostConflictException.class,
    com.workplace.board.exception.BoardDraftGoneException.class,
    com.workplace.board.exception.BoardPostAlreadyRemindedException.class,
    com.workplace.board.exception.BoardCommentsDisabledException.class,
    com.workplace.user.exception.UserGroupSubtreeChangedException.class
  })
  public ResponseEntity<ErrorResponse> handleCoded(
      RuntimeException ex, HttpServletRequest request) {
    CodedException coded = (CodedException) ex;
    return ResponseEntity.status(coded.status())
        .body(buildError(coded.status(), ex.getMessage(), coded.errors(), request));
  }

  // 게시판 도메인(WP-3158) — 미존재(404) / 권한미달(403). 잘못된 입력은 IllegalArgumentException(400).
  @ExceptionHandler({
    com.workplace.board.exception.BoardNotFoundException.class,
    com.workplace.board.exception.BoardPostNotFoundException.class,
    com.workplace.board.exception.BoardDraftNotFoundException.class,
    com.workplace.board.exception.BoardCommentNotFoundException.class,
    com.workplace.board.exception.BoardFileNotFoundException.class
  })
  public ResponseEntity<ErrorResponse> handleBoardNotFound(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.board.exception.BoardForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleBoardForbidden(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  @ExceptionHandler(com.workplace.board.exception.BoardImageLimitException.class)
  public ResponseEntity<ErrorResponse> handleBoardImageLimit(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  // 드라이브 도메인 — 미존재(404) / 권한미달(403) / 잘못된 입력(400)
  @ExceptionHandler({
    com.workplace.drive.exception.DriveSpaceNotFoundException.class,
    com.workplace.drive.exception.DriveFolderNotFoundException.class,
    com.workplace.drive.exception.DriveFileNotFoundException.class,
    com.workplace.drive.exception.DriveNotInTrashException.class,
    com.workplace.drive.exception.DriveSpaceMemberNotFoundException.class,
    com.workplace.drive.exception.DriveUploadSessionNotFoundException.class
  })
  public ResponseEntity<ErrorResponse> handleDriveNotFound(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.drive.exception.DriveForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleDriveForbidden(
      com.workplace.drive.exception.DriveForbiddenException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  @ExceptionHandler({
    com.workplace.drive.exception.DriveInvalidRoleException.class,
    com.workplace.drive.exception.DriveInvalidTargetException.class
  })
  public ResponseEntity<ErrorResponse> handleDriveBadRequest(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  @ExceptionHandler(com.workplace.drive.exception.DriveShareLinkNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleShareLinkNotFound(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.drive.exception.DriveShareLinkGoneException.class)
  public ResponseEntity<ErrorResponse> handleShareLinkGone(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.GONE, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.GONE).body(response);
  }

  @ExceptionHandler(com.workplace.drive.exception.DriveShareLinkUnauthorizedException.class)
  public ResponseEntity<ErrorResponse> handleShareLinkUnauthorized(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.UNAUTHORIZED, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(response);
  }

  /** 공유 링크 비밀번호 브루트포스 잠금(#700) — 로그인 잠금(AccountLockedException)과 동일하게 429 반환. */
  @ExceptionHandler(com.workplace.drive.exception.DriveShareLinkLockedException.class)
  public ResponseEntity<ErrorResponse> handleShareLinkLocked(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.TOO_MANY_REQUESTS, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).body(response);
  }

  /** 전송 링크(WP-369) 없음·잘못된 토큰·비활성 테넌트·대상 파일 사라짐 — 404. 문구가 새 링크 발급을 안내한다. */
  @ExceptionHandler(com.workplace.drive.exception.DriveTransferLinkNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleTransferLinkNotFound(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /** 전송 링크(WP-369) 만료·이미 사용(일회용) — 410. */
  @ExceptionHandler(com.workplace.drive.exception.DriveTransferLinkGoneException.class)
  public ResponseEntity<ErrorResponse> handleTransferLinkGone(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.GONE, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.GONE).body(response);
  }

  /** 전송 링크(WP-369) 발급자의 권한 상실 — 403. */
  @ExceptionHandler(com.workplace.drive.exception.DriveTransferLinkForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleTransferLinkForbidden(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /** 업로드 링크 PUT 거부(WP-369) — 상태(400·409·415)는 예외가 정한다. 문구에 내부 id 없음. */
  @ExceptionHandler(com.workplace.drive.exception.DriveTransferUploadRejectedException.class)
  public ResponseEntity<ErrorResponse> handleTransferUploadRejected(
      com.workplace.drive.exception.DriveTransferUploadRejectedException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(ex.status(), ex.getMessage(), null, request);
    return ResponseEntity.status(ex.status()).body(response);
  }

  /**
   * 스테이징 업로드 링크(WP-421) 거부 — 상태는 예외가 정한다: 없음·잘못된 토큰·비활성 테넌트 404, 만료·사용됨 410, 발급자 권한 상실 403, PUT 본문
   * 거부 400·415·500. 문구에 내부 id 없음(새 링크 발급을 안내한다).
   */
  @ExceptionHandler(com.workplace.file.exception.StagedUploadRejectedException.class)
  public ResponseEntity<ErrorResponse> handleStagedUploadRejected(
      com.workplace.file.exception.StagedUploadRejectedException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(ex.status(), ex.getMessage(), null, request);
    return ResponseEntity.status(ex.status()).body(response);
  }

  // 위키 도메인 — 미존재(404) / 권한미달(403) / 잘못된 입력(400) / 낙관적 충돌(409)
  /**
   * 노트 공간·페이지 미존재 404(WP-558). 비멤버에게 볼 수 없는 페이지는 공간 404, 없는 페이지는 페이지 404 로 갈려 문구가 달랐다 — 그 차이가 페이지
   * 존재와 소속 공간 id 를 알려 줬다. 응답 문구는 하나로 고정하고(id 없음), 예외 원문(id 포함)은 로그에만 남긴다.
   */
  @ExceptionHandler({
    com.workplace.wiki.exception.WikiSpaceNotFoundException.class,
    com.workplace.wiki.exception.WikiPageNotFoundException.class
  })
  public ResponseEntity<ErrorResponse> handleWikiNotFound(
      RuntimeException ex, HttpServletRequest request) {
    log.debug("Wiki not found: {}", ex.getMessage());
    ErrorResponse response =
        buildError(HttpStatus.NOT_FOUND, "노트를 찾을 수 없거나 볼 수 없습니다", null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /** 노트 판 미존재 404(WP-297) — 페이지를 볼 수 있는 멤버에게만 닿는 경로라 원문을 그대로 쓴다. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiRevisionNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleWikiRevisionNotFound(
      com.workplace.wiki.exception.WikiRevisionNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.wiki.exception.WikiForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleWikiForbidden(
      com.workplace.wiki.exception.WikiForbiddenException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /**
   * 노트 공유 링크 — 지정한 사람이 아닌 로그인 사용자(WP-579). 없는 링크(404)와 달리 링크는 유효하므로 403 자체가 「접근 요청 가능」이고, 대기 요청· 최근
   * 거절 여부를 실어 받는 화면이 버튼(접근 요청·요청함·거절됨)을 고르게 한다.
   */
  @ExceptionHandler(com.workplace.wiki.exception.WikiShareForbiddenException.class)
  public ResponseEntity<com.workplace.wiki.dto.WikiShareForbiddenResponse> handleWikiShareForbidden(
      com.workplace.wiki.exception.WikiShareForbiddenException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.FORBIDDEN)
        .body(
            new com.workplace.wiki.dto.WikiShareForbiddenResponse(
                HttpStatus.FORBIDDEN.value(),
                HttpStatus.FORBIDDEN.getReasonPhrase(),
                ex.getMessage(),
                Instant.now().toString(),
                request.getRequestURI(),
                ex.requested(),
                ex.denied()));
  }

  /** 노트 공유 — 외부 공유가 꺼진 워크스페이스에서 외부 공개로 만들거나 바꿈(409, WP-579). 지금 정책과 부딪힌 것이라 400 이 아니다. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiExternalShareDisabledException.class)
  public ResponseEntity<ErrorResponse> handleWikiExternalShareDisabled(
      com.workplace.wiki.exception.WikiExternalShareDisabledException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 노트 공유 링크 — 다른 워크스페이스의 링크를 그 멤버가 엶(409, WP-579). 받는 화면이 tenantId 로 워크스페이스를 전환한다. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiShareOtherTenantException.class)
  public ResponseEntity<com.workplace.wiki.dto.WikiShareOtherTenantResponse>
      handleWikiShareOtherTenant(
          com.workplace.wiki.exception.WikiShareOtherTenantException ex,
          HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(
            new com.workplace.wiki.dto.WikiShareOtherTenantResponse(
                HttpStatus.CONFLICT.value(),
                HttpStatus.CONFLICT.getReasonPhrase(),
                ex.getMessage(),
                Instant.now().toString(),
                request.getRequestURI(),
                com.workplace.wiki.exception.WikiShareOtherTenantException.CODE,
                ex.tenantId()));
  }

  /** 노트 공유 링크 — 다른 워크스페이스의 외부 링크를 그 비멤버가 엶(409, WP-579). 받는 화면이 외부 보기를 그린다. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiSharePublicViewException.class)
  public ResponseEntity<com.workplace.wiki.dto.WikiSharePublicViewResponse>
      handleWikiSharePublicView(
          com.workplace.wiki.exception.WikiSharePublicViewException ex,
          HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(
            new com.workplace.wiki.dto.WikiSharePublicViewResponse(
                HttpStatus.CONFLICT.value(),
                HttpStatus.CONFLICT.getReasonPhrase(),
                ex.getMessage(),
                Instant.now().toString(),
                request.getRequestURI(),
                com.workplace.wiki.exception.WikiSharePublicViewException.CODE));
  }

  /**
   * 노트 외부 보기로 만료 전 내부 공유 링크를 엶(401, WP-579) — 받는 화면이 로그인 화면으로 보내고 로그인 뒤 이 링크로 돌아온다. 페이지·사람 정보는 싣지
   * 않는다.
   */
  @ExceptionHandler(com.workplace.wiki.exception.WikiShareLoginRequiredException.class)
  public ResponseEntity<com.workplace.wiki.dto.WikiShareLoginRequiredResponse>
      handleWikiShareLoginRequired(
          com.workplace.wiki.exception.WikiShareLoginRequiredException ex,
          HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
        .body(
            new com.workplace.wiki.dto.WikiShareLoginRequiredResponse(
                HttpStatus.UNAUTHORIZED.value(),
                HttpStatus.UNAUTHORIZED.getReasonPhrase(),
                ex.getMessage(),
                Instant.now().toString(),
                request.getRequestURI(),
                true));
  }

  /** 노트 공유 — 공유가 없는 페이지의 링크 재발급(404, WP-579). */
  @ExceptionHandler(com.workplace.wiki.exception.WikiShareNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleWikiShareNotFound(
      com.workplace.wiki.exception.WikiShareNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  @ExceptionHandler(com.workplace.wiki.exception.WikiInvalidRoleException.class)
  public ResponseEntity<ErrorResponse> handleWikiBadRequest(
      com.workplace.wiki.exception.WikiInvalidRoleException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  // #758 트리를 깨는 이동 요청(자기/후손 부모, 다른 공간 부모, 미존재 부모) — 요청 자체가 잘못된 것이라 400.
  @ExceptionHandler(com.workplace.wiki.exception.WikiInvalidMoveException.class)
  public ResponseEntity<ErrorResponse> handleWikiInvalidMove(
      com.workplace.wiki.exception.WikiInvalidMoveException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  // 이슈 본문 이미지(WP-199) — 거부(400: 빈 파일·크기 초과·형식 아님) / 임시 업로드 상한(409)
  @ExceptionHandler(com.workplace.issue.exception.IssueBodyImageRejectedException.class)
  public ResponseEntity<ErrorResponse> handleIssueBodyImageRejected(
      com.workplace.issue.exception.IssueBodyImageRejectedException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST)
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  @ExceptionHandler(com.workplace.issue.exception.IssueBodyImageLimitException.class)
  public ResponseEntity<ErrorResponse> handleIssueBodyImageLimit(
      com.workplace.issue.exception.IssueBodyImageLimitException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  // #759 저장 중 첨부 승격이 정리 스윕과 경합해 실패 — 재시도로 풀리므로 409.
  @ExceptionHandler(com.workplace.wiki.exception.WikiAttachmentPromoteRaceException.class)
  public ResponseEntity<ErrorResponse> handleWikiPromoteRace(
      com.workplace.wiki.exception.WikiAttachmentPromoteRaceException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  @ExceptionHandler(com.workplace.wiki.exception.WikiConflictException.class)
  public ResponseEntity<ErrorResponse> handleWikiConflict(
      com.workplace.wiki.exception.WikiConflictException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /**
   * 노트 동기화 서버 장애(WP-285) → 503. 본문 저장은 동기화 서버가 원본이라 우회 저장이 없으므로, 캐치올(500)보다 먼저 잡아 "잠시 후 재시도" 가능한 일시
   * 장애임을 알린다.
   */
  @ExceptionHandler(com.workplace.wiki.exception.CollabUnavailableException.class)
  public ResponseEntity<ErrorResponse> handleCollabUnavailable(
      com.workplace.wiki.exception.CollabUnavailableException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
        .body(buildError(HttpStatus.SERVICE_UNAVAILABLE, ex.getMessage(), null, request));
  }

  /** 동기화 서버가 제출 본문을 거부(빈 AI 본문·해석 불가 등, WP-289) → 400. 호출자가 본문을 고쳐야 하는 오류라 사유를 그대로 보인다. */
  @ExceptionHandler(com.workplace.wiki.exception.CollabBodyRejectedException.class)
  public ResponseEntity<ErrorResponse> handleCollabBodyRejected(
      com.workplace.wiki.exception.CollabBodyRejectedException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 동기화 서버의 병합 계산 실패(WP-289) → 502. 아무것도 적용되지 않았고 일시 장애(503)와 구분한다. */
  @ExceptionHandler(com.workplace.wiki.exception.CollabMergeFailedException.class)
  public ResponseEntity<ErrorResponse> handleCollabMergeFailed(
      com.workplace.wiki.exception.CollabMergeFailedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
        .body(buildError(HttpStatus.BAD_GATEWAY, ex.getMessage(), null, request));
  }

  /**
   * 개인 노트 공간 멤버(사람·부서) 변경·공간 삭제 시도 — 409(WP-495·1397, 드라이브의 DriveSpaceTypeNotEditableException 과 같은
   * 응답).
   */
  @ExceptionHandler(com.workplace.wiki.exception.WikiSpaceTypeNotEditableException.class)
  public ResponseEntity<ErrorResponse> handleWikiSpaceTypeNotEditable(
      com.workplace.wiki.exception.WikiSpaceTypeNotEditableException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 프로젝트 노트 공간 규칙 위반(WP-1480 — 수동 멤버 편집·삭제, 연결 조건) — 409. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiProjectSpaceConflictException.class)
  public ResponseEntity<ErrorResponse> handleWikiProjectSpaceConflict(
      com.workplace.wiki.exception.WikiProjectSpaceConflictException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 페이지 종류에 맞지 않는 저장(WP-1307 — HTML 문서에 마크다운 본문 등) — 409. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiPageKindMismatchException.class)
  public ResponseEntity<ErrorResponse> handleWikiPageKindMismatch(
      com.workplace.wiki.exception.WikiPageKindMismatchException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /**
   * 「HTML 문서」를 다른 사람이 편집 중(WP-1308) — 409. errors 에 code=HTML_LOCKED(도메인 오류 코드)·holderName 을 실어 화면이
   * version 충돌 409 와 가르고 「○○ 님이 편집 중」을 띄운다. MCP·AI 는 message 로 이유를 받는다.
   */
  @ExceptionHandler(com.workplace.wiki.exception.WikiHtmlLockedException.class)
  public ResponseEntity<ErrorResponse> handleWikiHtmlLocked(
      com.workplace.wiki.exception.WikiHtmlLockedException ex, HttpServletRequest request) {
    Map<String, String> errors = new HashMap<>();
    errors.put("code", com.workplace.wiki.exception.WikiHtmlLockedException.CODE);
    errors.put("holderName", ex.getHolderName());
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), errors, request));
  }

  /** 수정 잠금이 켜진 페이지를 고치려 함(WP-3210) — 409, errors.code=PAGE_EDIT_LOCKED. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiPageEditLockedException.class)
  public ResponseEntity<ErrorResponse> handleWikiPageEditLocked(
      com.workplace.wiki.exception.WikiPageEditLockedException ex, HttpServletRequest request) {
    Map<String, String> errors = new HashMap<>();
    errors.put("code", com.workplace.wiki.exception.WikiPageEditLockedException.CODE);
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), errors, request));
  }

  /** HTML 문서 원본 크기 상한 초과(WP-1307) — 413. */
  @ExceptionHandler(com.workplace.wiki.exception.WikiHtmlTooLargeException.class)
  public ResponseEntity<ErrorResponse> handleWikiHtmlTooLarge(
      com.workplace.wiki.exception.WikiHtmlTooLargeException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE)
        .body(buildError(HttpStatus.PAYLOAD_TOO_LARGE, ex.getMessage(), null, request));
  }

  /** 노트 공간 멤버가 아닌 사용자의 역할 변경 — 404(WP-667, 드라이브의 DriveSpaceMemberNotFoundException 과 같은 응답). */
  @ExceptionHandler(com.workplace.wiki.exception.WikiSpaceMemberNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleWikiSpaceMemberNotFound(
      com.workplace.wiki.exception.WikiSpaceMemberNotFoundException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /**
   * 팀 노트 공간의 마지막 OWNER 제거·강등 — 409(WP-496, 드라이브의 DriveLastOwnerException 과 같은 상태 코드. 문구에는 공간 이름이
   * 들어간다 — WP-785).
   */
  @ExceptionHandler(com.workplace.wiki.exception.WikiLastOwnerException.class)
  public ResponseEntity<ErrorResponse> handleWikiLastOwner(
      com.workplace.wiki.exception.WikiLastOwnerException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 위키 TEAM 공간 이름 중복 — 409(컨테이너류 이름 하드 차단 정책, #696). */
  @ExceptionHandler(com.workplace.wiki.exception.WikiSpaceNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleWikiSpaceNameDuplicated(
      com.workplace.wiki.exception.WikiSpaceNameDuplicatedException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 이름을 바꿀 수 없는 노트 스페이스(개인·프로젝트 노트 공간) — 400(WP-2271). */
  @ExceptionHandler(com.workplace.wiki.exception.WikiSpaceRenameNotAllowedException.class)
  public ResponseEntity<ErrorResponse> handleWikiSpaceRenameNotAllowed(
      com.workplace.wiki.exception.WikiSpaceRenameNotAllowedException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.badRequest().body(response);
  }

  // 노트 이미지 첨부 — 미존재(404, 바인딩 불일치 포함) / 거부(400, 빈 파일·크기 초과·형식 아님) / 한도 초과(409)
  @ExceptionHandler(com.workplace.wiki.exception.WikiAttachmentNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleWikiAttachmentNotFound(
      com.workplace.wiki.exception.WikiAttachmentNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.wiki.exception.WikiAttachmentRejectedException.class)
  public ResponseEntity<ErrorResponse> handleWikiAttachmentRejected(
      com.workplace.wiki.exception.WikiAttachmentRejectedException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  @ExceptionHandler(com.workplace.wiki.exception.WikiAttachmentLimitException.class)
  public ResponseEntity<ErrorResponse> handleWikiAttachmentLimit(
      com.workplace.wiki.exception.WikiAttachmentLimitException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  // 연락처 도메인 — 미존재/격리(404)
  @ExceptionHandler(com.workplace.contacts.exception.ContactNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleContactNotFound(
      com.workplace.contacts.exception.ContactNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(com.workplace.contacts.exception.ContactForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleContactForbidden(
      com.workplace.contacts.exception.ContactForbiddenException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /** 외부 연락처 이름+이메일 중복 소프트 경고(#790) — 409. force=true 재요청으로 강행 가능(하드 차단 아님). */
  @ExceptionHandler(com.workplace.contacts.exception.ContactDuplicateWarningException.class)
  public ResponseEntity<ErrorResponse> handleContactDuplicateWarning(
      com.workplace.contacts.exception.ContactDuplicateWarningException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  // 일정 도메인 — 미존재/비-owner(404)
  @ExceptionHandler(com.workplace.calendar.exception.CalendarEventNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleCalendarEventNotFound(
      com.workplace.calendar.exception.CalendarEventNotFoundException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  // 캘린더 컨테이너 — 미존재/비소유(404)
  @ExceptionHandler(com.workplace.calendar.exception.CalendarNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleCalendarNotFound(
      com.workplace.calendar.exception.CalendarNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  // 캘린더 컨테이너 — 기본 캘린더 삭제 거부(400)
  @ExceptionHandler(com.workplace.calendar.exception.DefaultCalendarDeletionException.class)
  public ResponseEntity<ErrorResponse> handleDefaultCalendarDeletion(
      com.workplace.calendar.exception.DefaultCalendarDeletionException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  // 공휴일 조회 기간 오류(from>to, 366일 초과) — 400(WP-3032)
  @ExceptionHandler(com.workplace.calendar.exception.HolidayRangeInvalidException.class)
  public ResponseEntity<ErrorResponse> handleHolidayRangeInvalid(
      com.workplace.calendar.exception.HolidayRangeInvalidException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  /** 연동 캘린더 강제 리셋 시도 → 409 Conflict. */
  @ExceptionHandler(com.workplace.calendar.exception.ExternalCalendarResetNotAllowedException.class)
  public ResponseEntity<ErrorResponse> handleExternalCalendarReset(
      com.workplace.calendar.exception.ExternalCalendarResetNotAllowedException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 외부 동기화 캘린더 로컬 삭제 시도 → 409 Conflict(#608). */
  @ExceptionHandler(
      com.workplace.calendar.exception.ExternalCalendarDeletionNotAllowedException.class)
  public ResponseEntity<ErrorResponse> handleExternalCalendarDeletion(
      com.workplace.calendar.exception.ExternalCalendarDeletionNotAllowedException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  // 읽기전용(외부 동기화) 캘린더·일정 쓰기 거부(409)
  @ExceptionHandler(com.workplace.calendar.exception.ReadOnlyCalendarException.class)
  public ResponseEntity<ErrorResponse> handleReadOnlyCalendar(
      com.workplace.calendar.exception.ReadOnlyCalendarException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  // ambient 트랜잭션(AI·채팅) 컨텍스트에서 외부 동기화 캘린더 쓰기 거부(409) — 후속 #548
  @ExceptionHandler(
      com.workplace.calendar.exception.ExternalCalendarWriteInTransactionException.class)
  public ResponseEntity<ErrorResponse> handleExternalCalendarWriteInTx(
      com.workplace.calendar.exception.ExternalCalendarWriteInTransactionException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 외부 공급자 일정 쓰기 실패 → 502(캐치올 500 회피, 사유 노출). */
  @ExceptionHandler(com.workplace.calendar.exception.ExternalCalendarWriteException.class)
  public ResponseEntity<ErrorResponse> handleExternalCalendarWrite(
      com.workplace.calendar.exception.ExternalCalendarWriteException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_GATEWAY, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(response);
  }

  /** 외부 캘린더 반복 일정 미지원 → 422. */
  @ExceptionHandler(
      com.workplace.calendar.exception.RecurringNotSupportedOnExternalCalendarException.class)
  public ResponseEntity<ErrorResponse> handleRecurringExternal(
      com.workplace.calendar.exception.RecurringNotSupportedOnExternalCalendarException ex,
      HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.UNPROCESSABLE_ENTITY, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).body(response);
  }

  /** 비주최자의 외부 일정 참석자 변경 시도 → 409. */
  @ExceptionHandler(
      com.workplace.calendar.exception.ExternalEventAttendeeNotOrganizerException.class)
  public ResponseEntity<ErrorResponse> handleExternalEventAttendeeNotOrganizer(
      com.workplace.calendar.exception.ExternalEventAttendeeNotOrganizerException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 주최자가 아닌 사용자의 일정 수정·삭제 → 403(WP-200). 일정은 보이므로 404 가 아닌 403. */
  @ExceptionHandler(com.workplace.calendar.exception.EventNotOrganizerException.class)
  public ResponseEntity<ErrorResponse> handleEventNotOrganizer(
      com.workplace.calendar.exception.EventNotOrganizerException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /** 외부 동기화 일정 인앱 RSVP 시도 → 409. */
  @ExceptionHandler(com.workplace.calendar.exception.ExternalEventRsvpNotSupportedException.class)
  public ResponseEntity<ErrorResponse> handleExternalEventRsvpNotSupported(
      com.workplace.calendar.exception.ExternalEventRsvpNotSupportedException ex,
      HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 외부 동기화 일정 캘린더 이동 미지원 → 422. */
  @ExceptionHandler(com.workplace.calendar.exception.ExternalEventMoveNotSupportedException.class)
  public ResponseEntity<ErrorResponse> handleExternalEventMove(
      com.workplace.calendar.exception.ExternalEventMoveNotSupportedException ex,
      HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.UNPROCESSABLE_ENTITY, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).body(response);
  }

  /** 참석자·반복 로컬 일정의 Outlook 캘린더 이동 미지원 → 422 (WP-2155). */
  @ExceptionHandler(com.workplace.calendar.exception.LocalToExternalMoveNotSupportedException.class)
  public ResponseEntity<ErrorResponse> handleLocalToExternalMove(
      com.workplace.calendar.exception.LocalToExternalMoveNotSupportedException ex,
      HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.UNPROCESSABLE_ENTITY, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).body(response);
  }

  // 사용자 그룹 도메인 — 미존재/격리(404)
  @ExceptionHandler(com.workplace.user.exception.UserGroupNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleUserGroupNotFound(
      com.workplace.user.exception.UserGroupNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  // 사용자 그룹 — SHARED 비권한자 쓰기(403)
  @ExceptionHandler(com.workplace.user.exception.UserGroupForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleUserGroupForbidden(
      com.workplace.user.exception.UserGroupForbiddenException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  // 사용자 그룹 — 사이클·잘못된 멤버 대상(400)
  @ExceptionHandler(com.workplace.user.exception.InvalidUserGroupException.class)
  public ResponseEntity<ErrorResponse> handleInvalidUserGroup(
      com.workplace.user.exception.InvalidUserGroupException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  // 이름 충돌(폴더 UNIQUE 제약 위반) / TEAM 공간 이름 중복(#696) / 저장 용량 초과 / TEAM 아닌 공간 변경·삭제 시도 — 409
  @ExceptionHandler({
    com.workplace.drive.exception.DriveDuplicateNameException.class,
    com.workplace.drive.exception.DriveSpaceNameDuplicatedException.class,
    com.workplace.drive.exception.DriveQuotaExceededException.class,
    com.workplace.drive.exception.DriveSpaceTypeNotEditableException.class,
    com.workplace.drive.exception.DriveLastOwnerException.class,
    com.workplace.drive.exception.DriveNotTextFileException.class,
    com.workplace.drive.exception.DriveNotPlayableException.class
  })
  public ResponseEntity<ErrorResponse> handleDriveConflict(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  @ExceptionHandler(ChannelNotMemberException.class)
  public ResponseEntity<ErrorResponse> handleChannelNotMember(
      ChannelNotMemberException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  @ExceptionHandler(ChannelForbiddenException.class)
  public ResponseEntity<ErrorResponse> handleChannelForbidden(
      ChannelForbiddenException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
  }

  /** 잘못된 DM 생성 요청 → 400. */
  @ExceptionHandler(InvalidDmRequestException.class)
  public ResponseEntity<ErrorResponse> handleInvalidDmRequest(
      InvalidDmRequestException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  /** 스레드 부모 부적합 → 400. */
  @ExceptionHandler(InvalidThreadParentException.class)
  public ResponseEntity<ErrorResponse> handleInvalidThreadParent(
      InvalidThreadParentException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
  }

  @ExceptionHandler({
    ChannelArchivedException.class,
    OwnershipTransferRequiredException.class,
    AgentCannotOwnChannelException.class,
    com.workplace.messaging.exception.ChannelNameDuplicatedException.class,
    com.workplace.messaging.exception.InactiveMemberException.class,
    com.workplace.messaging.exception.ChannelMemberGroupDuplicatedException.class
  })
  public ResponseEntity<ErrorResponse> handleChannelConflict(
      RuntimeException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  /** 메시지 첨부 파일 크기 한도 초과 — 400. */
  @ExceptionHandler(MessageAttachmentTooLargeException.class)
  public ResponseEntity<ErrorResponse> handleMessageAttachmentTooLarge(
      MessageAttachmentTooLargeException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 메시지당 첨부 개수 한도 초과 — 409. */
  @ExceptionHandler(MessageAttachmentLimitExceededException.class)
  public ResponseEntity<ErrorResponse> handleMessageAttachmentLimitExceeded(
      MessageAttachmentLimitExceededException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 바인딩 불가 첨부 파일(타 유저 소유/이미 바인딩됨/만료/없음) — 400. */
  @ExceptionHandler(InvalidMessageAttachmentException.class)
  public ResponseEntity<ErrorResponse> handleInvalidMessageAttachment(
      InvalidMessageAttachmentException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  // 메시지 수정의 keepFileIds 에 그 메시지에 지금 붙지 않은 첨부 id → 400(WP-1679)
  @ExceptionHandler(InvalidKeepFileIdsException.class)
  public ResponseEntity<ErrorResponse> handleInvalidKeepFileIds(
      InvalidKeepFileIdsException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  // 메시지 첨부 읽기에서 그 메시지에 붙지 않은(수정으로 뺀 것 포함) 파일 → 404(WP-1679)
  @ExceptionHandler(MessageAttachmentNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleMessageAttachmentNotFound(
      MessageAttachmentNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  // 본문도 첨부도 없는 빈 메시지 → 400
  @ExceptionHandler(EmptyMessageException.class)
  public ResponseEntity<ErrorResponse> handleEmptyMessage(
      EmptyMessageException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  // chat: 본문도 첨부도 드라이브 링크도 없는 빈 chat 메시지 → 400
  @ExceptionHandler(EmptyChatMessageException.class)
  public ResponseEntity<ErrorResponse> handleEmptyChatMessage(
      EmptyChatMessageException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  @ExceptionHandler(RoleNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleRoleNotFound(
      RoleNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  @ExceptionHandler(SystemRoleModificationException.class)
  public ResponseEntity<ErrorResponse> handleSystemRoleModification(
      SystemRoleModificationException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.badRequest().body(response);
  }

  // role: 사용자에게 할당된 커스텀 역할 삭제 시도 → 400 (#678)
  @ExceptionHandler(RoleAssignedException.class)
  public ResponseEntity<ErrorResponse> handleRoleAssigned(
      RoleAssignedException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.badRequest().body(response);
  }

  // issue: EPIC 을 완료로 바꾸는데 미완료 자식 이슈가 남아있음 → 400 (#710, #678 과 동일한 hard-block 정책)
  @ExceptionHandler(EpicHasIncompleteChildrenException.class)
  public ResponseEntity<ErrorResponse> handleEpicHasIncompleteChildren(
      EpicHasIncompleteChildrenException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.badRequest().body(response);
  }

  @ExceptionHandler(UserDeactivatedException.class)
  public ResponseEntity<ErrorResponse> handleUserDeactivated(
      UserDeactivatedException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.UNAUTHORIZED, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(response);
  }

  /**
   * 업로드 파일 크기가 제한을 초과했을 때 400 대신 명확한 메시지를 반환한다. Spring Boot 기본 동작은 500 또는 비구조화된 에러이므로 여기서 통일한다.
   *
   * <p>Tomcat 은 파트 머리글(파일명 포함) 한도 초과도 같은 예외로 올린다 — 그때는 크기가 아니라 파일 이름이 너무 길다고 안내한다(WP-560).
   */
  @ExceptionHandler(MaxUploadSizeExceededException.class)
  public ResponseEntity<ErrorResponse> handleMaxUploadSizeExceeded(
      MaxUploadSizeExceededException ex, HttpServletRequest request) {
    String message =
        isPartHeaderTooLarge(ex)
            ? "파일 이름이 너무 깁니다. 이름을 줄여 다시 올려 주세요."
            : "파일 크기가 허용 한도를 초과했습니다. 더 작은 파일을 업로드해주세요.";
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, message, null, request);
    return ResponseEntity.badRequest().body(response);
  }

  /** 원인 사슬에 Tomcat 의 파트 머리글 한도 초과(「Header section has more than N bytes」)가 있는지. */
  private static boolean isPartHeaderTooLarge(Throwable ex) {
    for (Throwable t = ex; t != null; t = t.getCause()) {
      String m = t.getMessage();
      if (m != null && m.contains("Header section has more than")) {
        return true;
      }
    }
    return false;
  }

  @ExceptionHandler(IllegalArgumentException.class)
  public ResponseEntity<ErrorResponse> handleIllegalArgument(
      IllegalArgumentException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request);
    return ResponseEntity.badRequest().body(response);
  }

  /**
   * Tomcat 의 InvalidParameterException(쿼리·본문 매개변수 파싱 실패) → 원인별 400/413 + 고정 한국어(WP-1949).
   * IllegalStateException 하위라 아래 handleIllegalState 에 잡혀 409 와 영어 원문이 노출되던 것을 막는다 — 더 구체적인 타입이라 이
   * 핸들러가 우선한다. 판정은 디스패처 앞 필터와 공유하는 {@link InvalidParameterResponses} 가 한다.
   */
  @ExceptionHandler(InvalidParameterException.class)
  public ResponseEntity<ErrorResponse> handleInvalidParameter(
      InvalidParameterException ex, HttpServletRequest request) {
    InvalidParameterResponses.Cause c =
        InvalidParameterResponses.reject(log, "전역 핸들러", request, ex);
    return ResponseEntity.status(c.status())
        .body(buildError(c.status(), c.message(), null, request));
  }

  /**
   * 비즈니스 규칙 위반(예: 마지막 ADMIN 비활성화 시도)에 대해 409 Conflict 반환. IllegalArgumentException(400)과 구별하여 상태
   * 충돌임을 명확히 한다.
   */
  @ExceptionHandler(IllegalStateException.class)
  public ResponseEntity<ErrorResponse> handleIllegalState(
      IllegalStateException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
  }

  @ExceptionHandler(AccountLockedException.class)
  public ResponseEntity<ErrorResponse> handleAccountLocked(
      AccountLockedException ex, HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.TOO_MANY_REQUESTS, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).body(response);
  }

  /** 지원하지 않는 HTTP 메서드로 요청 시 500 대신 405 반환 */
  /**
   * 요청 Content-Type 이 이 API 가 받는 형식과 다름(WP-632) → 415. 처리기가 없어 500 과 ERROR 스택이 남았다 — 로그인 전 공개 경로에서도
   * 누구나 요청마다 남길 수 있었다. 클라이언트 입력 오류라 로그는 남기지 않는다.
   */
  @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
  public ResponseEntity<ErrorResponse> handleMediaTypeNotSupported(
      HttpMediaTypeNotSupportedException ex, HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "지원하지 않는 요청 형식입니다", null, request);
    return ResponseEntity.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE).body(response);
  }

  /** 406(맞지 않는 Accept) 안내 문구 — 처리기와 Tomcat 오류 밸브가 같은 문구를 쓰도록 한 곳에 둔다(WP-1601). */
  public static final String NOT_ACCEPTABLE_MESSAGE = "지원하지 않는 응답 형식입니다. Accept 헤더를 확인해 주세요.";

  /**
   * 요청이 한도를 넘은 413 의 고정 안내 — 앱의 매개변수 한도 초과(InvalidParameterResponses)와 컨테이너 단계
   * 413(JsonErrorReportValve)이 함께 써서 두 문구가 갈라지지 않게 한다(WP-1949 리뷰 후속).
   */
  public static final String PAYLOAD_TOO_LARGE_MESSAGE = "요청이 너무 큽니다. 보내는 내용을 줄여 다시 시도해 주세요.";

  /**
   * 요청 Accept 가 매핑의 {@code produces}(SSE·HTML 등 고정 형식)와 맞지 않음(WP-1601) → 406. 처리기가 없어 catch-all 이
   * 받아 {@code Accept: application/json} 일 때만 JSON 500 이 나갔다(xml·text/plain 은 JSON 쓰기 실패로 기본 처리가 우연히
   * 406).
   *
   * <p>JSON 을 받을 수 있는 Accept 면 다른 오류와 같은 {@link ErrorResponse} 를 쓰고, 아니면 본문 없는 406 을 준다 — 처리기 안에서
   * 다시 실패해 기본 처리에 기대지 않기 위해서다. 실제 서버에서는 본문 없는 오류 응답을 Tomcat 의 {@code JsonErrorReportValve}(WP-732)가
   * 같은 문구({@link #NOT_ACCEPTABLE_MESSAGE})의 JSON 으로 채운다(Spring 의 형식 협상을 거치지 않아 다시 실패하지 않는다). 클라이언트
   * 입력 오류이고 로그인 전 공개 경로에서도 누구나 요청마다 낼 수 있으므로(WP-632 415 처리기와 같다) 로그는 남기지 않는다.
   */
  @ExceptionHandler(HttpMediaTypeNotAcceptableException.class)
  public ResponseEntity<ErrorResponse> handleNotAcceptable(
      HttpMediaTypeNotAcceptableException ex, HttpServletRequest request) {
    if (!acceptsJson(request)) {
      return ResponseEntity.status(HttpStatus.NOT_ACCEPTABLE).build();
    }
    ErrorResponse response =
        buildError(HttpStatus.NOT_ACCEPTABLE, NOT_ACCEPTABLE_MESSAGE, null, request);
    return ResponseEntity.status(HttpStatus.NOT_ACCEPTABLE)
        .contentType(MediaType.APPLICATION_JSON)
        .body(response);
  }

  /**
   * Accept 헤더(여러 줄은 Spring 이 합친 목록)가 application/json 을 받아들이는지(WP-1601). q=0 은 그 형식을 거절한다는 뜻이라 뺀다.
   * 파싱 실패는 받을 수 없는 것으로 본다.
   */
  private static boolean acceptsJson(HttpServletRequest request) {
    try {
      return new ServletServerHttpRequest(request)
          .getHeaders().getAccept().stream()
              .anyMatch(
                  t -> t.getQualityValue() > 0 && t.isCompatibleWith(MediaType.APPLICATION_JSON));
    } catch (InvalidMediaTypeException e) {
      return false;
    }
  }

  /**
   * multipart 본문을 읽지 못함(boundary 없음·본문 없음·multipart 가 아닌 요청, WP-632) → 400. 원인 문구는 서버 내부 표현이라 싣지
   * 않는다. 크기 초과({@link MaxUploadSizeExceededException})는 더 구체적인 처리기가 먼저 잡는다.
   */
  @ExceptionHandler(MultipartException.class)
  public ResponseEntity<ErrorResponse> handleMultipart(
      MultipartException ex, HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "파일 업로드 요청 형식이 올바르지 않습니다", null, request);
    return ResponseEntity.badRequest().body(response);
  }

  @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
  public ResponseEntity<ErrorResponse> handleMethodNotAllowed(
      HttpRequestMethodNotSupportedException ex, HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.METHOD_NOT_ALLOWED, "지원하지 않는 HTTP 메서드입니다.", null, request);
    return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED).body(response);
  }

  /**
   * 경로/쿼리 파라미터 타입 불일치 시 500 대신 400 반환. 예: {@code Long id} 파라미터에 "abc" 같은 비-숫자 문자열이 전달되거나, {@code
   * Boolean} 쿼리 파라미터에 "notbool" 같은 값이 전달되는 경우. 클라이언트 입력 오류이므로 400으로 분류하여 모니터링 SLO 오염과 5xx 알람 노이즈를
   * 방지한다.
   *
   * <p>{@code errors.<파라미터>} 문구는 「무엇이어야 하는지」만 사람이 읽는 말로 알린다(WP-1394). 예전엔 {@code long}·{@code
   * LocalDateTime} 같은 자바 타입 이름이 그대로 화면·AI 도구 결과에 보였다. 입력 값은 되돌려 주지 않는다 — 파라미터 이름이 이미 어느 값인지 알려 주고,
   * 긴 값을 그대로 되돌리는 일도 없앤다.
   */
  @ExceptionHandler(MethodArgumentTypeMismatchException.class)
  public ResponseEntity<ErrorResponse> handleTypeMismatch(
      MethodArgumentTypeMismatchException ex, HttpServletRequest request) {
    Map<String, String> fieldErrors =
        Map.of(ex.getName(), typeMismatchMessage(mismatchTargetType(ex)));
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "Validation failed", fieldErrors, request);
    return ResponseEntity.badRequest().body(response);
  }

  /**
   * 공백({@code %20}) 경로 변수가 변환 뒤 null 이 되는 모든 비원시형(박스형 Long·Integer, UUID 등)을 400 으로 거절한다(WP-1599).
   * 공백은 변환에서 빈 값 → null 이 되고, Spring 은 비원시형 경로 변수가 null 이면 {@link
   * MissingPathVariableException}(missingAfterConversion=true)을 던진다. 이 핸들러가 없으면 {@code Exception}
   * 핸들러로 떨어져 500 이 났다. 값은 왔는데 비었다 = 클라이언트 입력 오류이므로 {@code abc} 와 같은 400·문구로 맞춘다.
   *
   * <p>변환 이전의 진짜 누락(경로 템플릿과 메서드 파라미터 이름 불일치 같은 서버 코드 결함)은 400 으로 숨기지 않고 기존 500 처리에 넘긴다.
   */
  @ExceptionHandler(MissingPathVariableException.class)
  public ResponseEntity<ErrorResponse> handleMissingPathVariable(
      MissingPathVariableException ex, HttpServletRequest request) {
    if (!ex.isMissingAfterConversion()) {
      return handleException(ex, request);
    }
    // Optional<Long> 처럼 감싼 파라미터도 안쪽 타입(Long)으로 안내하려고 nested 타입을 쓴다(WP-1599).
    Map<String, String> fieldErrors =
        Map.of(
            ex.getVariableName(), typeMismatchMessage(ex.getParameter().getNestedParameterType()));
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "Validation failed", fieldErrors, request);
    return ResponseEntity.badRequest().body(response);
  }

  /**
   * 안내 문구를 고를 타입을 정한다(WP-1394). {@code @RequestParam List<Long> ids} 같은 컬렉션·배열 파라미터는 requiredType 이
   * List·배열이라 그대로 넘기면 「올바른 형식이 아닙니다」로만 나가므로, 원소 타입(Long)을 꺼내 「정수여야 합니다」처럼 안내한다. 원소 타입을 알 수 없거나 메서드
   * 파라미터 정보가 없으면 requiredType 을 그대로 쓴다.
   */
  static Class<?> mismatchTargetType(MethodArgumentTypeMismatchException ex) {
    Class<?> required = ex.getRequiredType();
    MethodParameter parameter = ex.getParameter();
    if (parameter == null) {
      return required;
    }
    // 배열·컬렉션이면 원소 타입, 그 밖(또는 원소 타입을 모르는 raw 컬렉션)은 null.
    TypeDescriptor element = new TypeDescriptor(parameter).getElementTypeDescriptor();
    return element != null ? element.getType() : required;
  }

  /** 「정수여야 합니다」로 안내할 타입(박싱형 기준 — 기본형은 {@link ClassUtils#resolvePrimitiveIfNecessary} 로 맞춘 뒤 본다). */
  private static final Set<Class<?>> INTEGER_TYPES =
      Set.of(Byte.class, Short.class, Integer.class, Long.class, BigInteger.class);

  /**
   * 파라미터가 받아야 하는 타입을 사람이 읽는 안내 문구로 바꾼다(WP-1394). 기본형({@code long.class})과 박싱형({@code Long.class})을
   * 함께 다루고, 타입을 모르거나(null) 목록에 없는 타입은 「올바른 형식이 아닙니다.」로 돌린다. enum 은 API 가 받는 상수 이름을 나열해 고칠 값을 바로 알 수
   * 있게 한다. 핸들러 단위 테스트가 매핑만 따로 확인할 수 있게 package-private 으로 둔다.
   */
  static String typeMismatchMessage(Class<?> type) {
    if (type == null) {
      return "올바른 형식이 아닙니다.";
    }
    // 기본형(long.class 등)을 박싱형으로 맞춰 아래 비교를 한 번씩만 한다.
    type = ClassUtils.resolvePrimitiveIfNecessary(type);
    // 정수 — 소수를 넣어도 틀리므로 「숫자」가 아니라 「정수」로 안내한다.
    if (INTEGER_TYPES.contains(type)) {
      return "정수여야 합니다.";
    }
    // 소수까지 받는 수(Float·Double·BigDecimal 등 나머지 Number 하위). Character 는 Number 가 아니라 여기 오지 않는다.
    if (Number.class.isAssignableFrom(type)) {
      return "숫자여야 합니다.";
    }
    // 날짜·시간 — 시간대가 필요한 타입은 예시에 Z(UTC)를 붙여, 안내대로 넣었는데 다시 틀리는 일이 없게 한다.
    // +09:00 같은 오프셋 예시는 쿼리 문자열에서 '+' 가 공백으로 풀려 그대로 따라 하면 또 틀리므로 쓰지 않는다.
    if (type == LocalDateTime.class) {
      return "날짜·시간 형식(예: 2026-01-31T09:00:00)이어야 합니다.";
    }
    if (type == OffsetDateTime.class || type == ZonedDateTime.class || type == Instant.class) {
      return "날짜·시간 형식(예: 2026-01-31T00:00:00Z)이어야 합니다.";
    }
    if (type == LocalDate.class) {
      return "날짜 형식(YYYY-MM-DD)이어야 합니다.";
    }
    if (type == LocalTime.class) {
      return "시간 형식(예: 09:00)이어야 합니다.";
    }
    if (type == Boolean.class) {
      return "true 또는 false 여야 합니다.";
    }
    if (type == UUID.class) {
      return "UUID 형식이어야 합니다.";
    }
    if (type.isEnum()) {
      // 상수 이름은 API 가 받는 값 그 자체라 내부 용어가 아니다 — 목록이 길어도 그대로 보여 준다.
      String values =
          Arrays.stream(type.getEnumConstants())
              .map(c -> ((Enum<?>) c).name())
              .collect(Collectors.joining(", "));
      return "다음 중 하나여야 합니다: " + values;
    }
    return "올바른 형식이 아닙니다.";
  }

  /**
   * 필수 쿼리 파라미터가 빠진 경우 500 대신 400 반환(WP-494). 예: 채널 캐치업의 {@code since} 누락. 타입 불일치와 같은 클라이언트 입력 오류라
   * 같은 형태(Validation failed + 파라미터별 메시지)로 응답한다.
   */
  /** 필수 multipart 파트(예: 첨부 업로드의 files)가 빠진 요청 → 500 대신 400, 빠진 파트 이름을 errors 에 싣는다(WP-512). */
  @ExceptionHandler(MissingServletRequestPartException.class)
  public ResponseEntity<ErrorResponse> handleMissingPart(
      MissingServletRequestPartException ex, HttpServletRequest request) {
    Map<String, String> fieldErrors = Map.of(ex.getRequestPartName(), "필수 파라미터입니다.");
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "Validation failed", fieldErrors, request);
    return ResponseEntity.badRequest().body(response);
  }

  @ExceptionHandler(MissingServletRequestParameterException.class)
  public ResponseEntity<ErrorResponse> handleMissingParameter(
      MissingServletRequestParameterException ex, HttpServletRequest request) {
    Map<String, String> fieldErrors = Map.of(ex.getParameterName(), "필수 파라미터입니다.");
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "Validation failed", fieldErrors, request);
    return ResponseEntity.badRequest().body(response);
  }

  /**
   * 요청 본문이 malformed JSON이거나 역직렬화에 실패한 경우 500 대신 400 반환. 같은 카테고리(클라이언트 입력 오류 → 4xx)이며 본문을 읽지 못한
   * 케이스이므로 400 Bad Request로 매핑한다. 원인 체인에 따라 문구가 갈린다 — 지원 범위 밖 날짜(WP-725)는 그 이유를, Jackson 길이 한도
   * 초과(WP-1387)는 「입력한 내용이 너무 깁니다」(+칸 경로)를, 그 밖은 공통 「요청 본문을 해석할 수 없습니다.」를 쓴다.
   */
  @ExceptionHandler(HttpMessageNotReadableException.class)
  public ResponseEntity<ErrorResponse> handleMessageNotReadable(
      HttpMessageNotReadableException ex, HttpServletRequest request) {
    // 원인 체인을 한 번 훑어 특별히 알릴 원인을 모은다.
    // - 지원 범위 밖 날짜(WP-725): 본문 해석 중에 걸린다 — 일반 문구 대신 그 이유를 그대로 알린다.
    // - Jackson 길이 한도(문자열·숫자·이름, WP-1387): 서비스의 크기 검사까지 가지 못하고 일반 문구로 나가 무엇을 줄일지 알 수 없었다.
    //   한도 자체는 바꾸지 않는다(메모리 보호). 중첩 깊이 초과는 「길다」가 아니라서 일반 문구로 둔다.
    //   칸 경로는 체인 안 Jackson 예외가 짚을 때만 errors 에 싣는다.
    //   Jackson 2 는 JsonMappingException 으로 감싸 경로를 붙였지만, Jackson 3 은 감싸지 않고 원래 예외
    //   (StreamConstraintsException 등, 모두 JacksonException)에 경로를 붙인다(WP-1609).
    boolean overLimit = false;
    String limitField = "";
    for (Throwable t = ex; t != null; t = t.getCause()) {
      if (t instanceof UnsupportedDateException) {
        return ResponseEntity.badRequest()
            .body(buildError(HttpStatus.BAD_REQUEST, t.getMessage(), null, request));
      }
      if (t instanceof tools.jackson.core.exc.StreamConstraintsException sce
          && sce.getOriginalMessage() != null
          && sce.getOriginalMessage().contains("length")) {
        overLimit = true;
      }
      if (limitField.isEmpty() && t instanceof tools.jackson.core.JacksonException je) {
        limitField = jsonPath(je.getPath());
      }
    }
    if (overLimit) {
      Map<String, String> limitErrors = limitField.isEmpty() ? null : Map.of(limitField, "너무 깁니다");
      return ResponseEntity.badRequest()
          .body(
              buildError(
                  HttpStatus.BAD_REQUEST,
                  "입력한 내용이 너무 깁니다. 내용을 줄여 다시 보내 주세요.",
                  limitErrors,
                  request));
    }
    // 값의 형식이 틀린 칸(예: 2026-02-30 날짜)이 짚이면 그 칸을 errors 에 싣는다(WP-744 — 어느 칸이 왜 틀렸는지 알 수 없었다).
    Map<String, String> fieldErrors = null;
    if (ex.getCause() instanceof tools.jackson.databind.exc.MismatchedInputException mie) {
      String field = jsonPath(mie.getPath());
      if (!field.isEmpty()) {
        // 받아야 할 타입을 알면 경로·쿼리 형식 오류와 같은 안내(「정수여야 합니다」 등)를 쓴다(WP-1394).
        fieldErrors =
            Map.of(
                field,
                mie.getTargetType() != null
                    ? typeMismatchMessage(mie.getTargetType())
                    : "형식이 올바르지 않습니다");
      }
    }
    ErrorResponse response =
        buildError(HttpStatus.BAD_REQUEST, "요청 본문을 해석할 수 없습니다.", fieldErrors, request);
    return ResponseEntity.badRequest().body(response);
  }

  /** Jackson 참조 경로를 검증 오류와 같은 꼴(「widgets[0].label」)로 만든다. */
  private static String jsonPath(
      java.util.List<tools.jackson.core.JacksonException.Reference> path) {
    StringBuilder sb = new StringBuilder();
    for (var ref : path) {
      if (ref.getPropertyName() != null) {
        if (!sb.isEmpty()) sb.append('.');
        sb.append(ref.getPropertyName());
      } else if (ref.getIndex() >= 0) {
        sb.append('[').append(ref.getIndex()).append(']');
      }
    }
    return sb.toString();
  }

  /** 존재하지 않는 API 경로 요청 시 500 대신 404 반환 */
  @ExceptionHandler(NoResourceFoundException.class)
  public ResponseEntity<ErrorResponse> handleNoResourceFound(
      NoResourceFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, "요청한 리소스를 찾을 수 없습니다.", null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /** 프로젝트(또는 프로젝트 내 리소스)를 찾을 수 없는 경우 404 반환. */
  @ExceptionHandler(ProjectNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleProjectNotFound(
      ProjectNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 프로젝트 접근 권한이 없는 경우 403 반환. */
  @ExceptionHandler(ProjectAccessDeniedException.class)
  public ResponseEntity<ErrorResponse> handleProjectAccessDenied(
      ProjectAccessDeniedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.FORBIDDEN)
        .body(buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request));
  }

  /** 프로젝트/멤버 관련 상태 충돌(key 중복, OWNER 최소 1명 등)인 경우 409 반환. */
  @ExceptionHandler(ProjectConflictException.class)
  public ResponseEntity<ErrorResponse> handleProjectConflict(
      ProjectConflictException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /**
   * 설정을 가져올 원본 프로젝트를 쓸 수 없는 경우(WP-2975) — 없음 404 · 권한 없음 403. 키 칸 409 와 갈라 보이도록 {@code errors} 에
   * {@code sourceKey} 칸으로 싣는다.
   */
  @ExceptionHandler(ProjectCopySourceException.class)
  public ResponseEntity<ErrorResponse> handleProjectCopySource(
      ProjectCopySourceException ex, HttpServletRequest request) {
    return ResponseEntity.status(ex.status())
        .body(
            buildError(
                ex.status(), ex.getMessage(), Map.of("sourceKey", ex.getMessage()), request));
  }

  /** 이슈를 찾을 수 없는 경우 404 반환. */
  @ExceptionHandler(IssueNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleIssueNotFound(
      IssueNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 이슈 코멘트를 찾을 수 없는 경우 404 반환. */
  @ExceptionHandler(IssueCommentNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleCommentNotFound(
      IssueCommentNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 잘못된 검색 cursor (또는 잘못된 검색 입력) 인 경우 400 반환. */
  @ExceptionHandler(InvalidCursorException.class)
  public ResponseEntity<ErrorResponse> handleInvalidCursor(
      InvalidCursorException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST)
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 해석 불가 이슈 필터 값 — 400 + errors{필드: 사유}. 필드 사유가 있어야 AI 도구가 어떤 값을 고칠지 안다(#841). */
  @ExceptionHandler(com.workplace.issue.exception.InvalidIssueFilterException.class)
  public ResponseEntity<ErrorResponse> handleInvalidIssueFilter(
      com.workplace.issue.exception.InvalidIssueFilterException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST)
        .body(
            buildError(
                HttpStatus.BAD_REQUEST,
                "이슈 필터 값을 해석할 수 없습니다.",
                Map.of(ex.getField(), ex.getMessage()),
                request));
  }

  /** 이슈 비즈니스 규칙 위반(잘못된 상태 전이 등)은 422 UNPROCESSABLE_ENTITY. */
  @ExceptionHandler(InvalidIssueOperationException.class)
  public ResponseEntity<ErrorResponse> handleInvalidIssueOp(
      InvalidIssueOperationException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
        .body(buildError(HttpStatus.UNPROCESSABLE_ENTITY, ex.getMessage(), null, request));
  }

  /** 라벨 없음 — 404. */
  @ExceptionHandler(LabelNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleLabelNotFound(
      LabelNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 라벨 이름 중복 — 409. */
  @ExceptionHandler(LabelNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleLabelNameDuplicated(
      LabelNameDuplicatedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 허용되지 않은 색상 토큰 — 400. */
  @ExceptionHandler(InvalidColorTokenException.class)
  public ResponseEntity<ErrorResponse> handleInvalidColorToken(
      InvalidColorTokenException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 이슈 프로젝트와 다른 라벨 부착 시도 — 400. */
  @ExceptionHandler(InvalidLabelForProjectException.class)
  public ResponseEntity<ErrorResponse> handleInvalidLabelForProject(
      InvalidLabelForProjectException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 사이클 없음 — 404. */
  @ExceptionHandler(CycleNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleCycleNotFound(
      CycleNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 사이클 이름 중복 — 409. */
  @ExceptionHandler(CycleNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleCycleNameDuplicated(
      CycleNameDuplicatedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 허용되지 않은 사이클 상태 — 400. */
  @ExceptionHandler(InvalidCycleStatusException.class)
  public ResponseEntity<ErrorResponse> handleInvalidCycleStatus(
      InvalidCycleStatusException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 사이클 종료일이 시작일보다 빠름 — 400. */
  @ExceptionHandler(InvalidCycleDateRangeException.class)
  public ResponseEntity<ErrorResponse> handleInvalidCycleDateRange(
      InvalidCycleDateRangeException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 마일스톤 없음 — 404. */
  @ExceptionHandler(MilestoneNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleMilestoneNotFound(
      MilestoneNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 마일스톤 이름 중복 — 409. */
  @ExceptionHandler(MilestoneNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleMilestoneNameDuplicated(
      MilestoneNameDuplicatedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 이슈 프로젝트와 다른 사이클 연결 시도 — 400. */
  @ExceptionHandler(InvalidCycleForProjectException.class)
  public ResponseEntity<ErrorResponse> handleInvalidCycleForProject(
      InvalidCycleForProjectException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 완료된 사이클로 이슈 이동 시도 — 400. */
  @ExceptionHandler(CompletedCycleNotAssignableException.class)
  public ResponseEntity<ErrorResponse> handleCompletedCycleNotAssignable(
      CompletedCycleNotAssignableException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 저장된 뷰 없음 — 404. */
  @ExceptionHandler(com.workplace.view.exception.SavedViewNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleSavedViewNotFound(
      com.workplace.view.exception.SavedViewNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 저장된 뷰 이름 중복 — 409. */
  @ExceptionHandler(com.workplace.view.exception.SavedViewNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleSavedViewNameDuplicated(
      com.workplace.view.exception.SavedViewNameDuplicatedException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 저장된 뷰 권한 없음 — 403. */
  @ExceptionHandler(com.workplace.view.exception.SavedViewAccessDeniedException.class)
  public ResponseEntity<ErrorResponse> handleSavedViewAccessDenied(
      com.workplace.view.exception.SavedViewAccessDeniedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.FORBIDDEN)
        .body(buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request));
  }

  /** 이슈 담당자로 비-멤버 사용자를 지정 — 400. */
  @ExceptionHandler(InvalidAssigneeForProjectException.class)
  public ResponseEntity<ErrorResponse> handleInvalidAssigneeForProject(
      InvalidAssigneeForProjectException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 이슈 첨부 매핑 또는 file row 미존재 — 404. */
  @ExceptionHandler(AttachmentNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleAttachmentNotFound(
      AttachmentNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 첨부 파일 사이즈 한도 초과 — 400. */
  @ExceptionHandler(AttachmentTooLargeException.class)
  public ResponseEntity<ErrorResponse> handleAttachmentTooLarge(
      AttachmentTooLargeException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /**
   * 스테이징 파일 클레임 거절(WP-421) — 400. 없는·남의·영구·만료·다른 곳에 묶인 파일을 같은 문구로 알려 존재·상태를 드러내지 않는다. 어느 id 인지는 응답에
   * 넣지 않고 debug 로그에만 남긴다(추적용).
   */
  @ExceptionHandler(StagedFileUnusableException.class)
  public ResponseEntity<ErrorResponse> handleStagedFileUnusable(
      StagedFileUnusableException ex, HttpServletRequest request) {
    log.debug("스테이징 파일 클레임 거절 fileId={}", ex.fileId());
    return ResponseEntity.badRequest()
        .body(
            buildError(
                HttpStatus.BAD_REQUEST, StagedFileUnusableException.USER_MESSAGE, null, request));
  }

  /** Drive/파일 업로드 시 허용되지 않은 MIME 타입 — 400. */
  @ExceptionHandler(UnsupportedUploadFileTypeException.class)
  public ResponseEntity<ErrorResponse> handleUnsupportedUploadFileType(
      UnsupportedUploadFileTypeException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** Drive/파일 업로드 시 카테고리별 크기 한도 초과 — 400. */
  @ExceptionHandler(FileSizeLimitExceededException.class)
  public ResponseEntity<ErrorResponse> handleFileSizeLimitExceeded(
      FileSizeLimitExceededException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /**
   * 파일 코어 not-found — 404. {@code file} 행 자체가 없는 경우(blob 유실은 {@link FileBlobMissingException} 참조).
   */
  @ExceptionHandler(FileNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleFileNotFound(
      FileNotFoundException ex, HttpServletRequest request) {
    ErrorResponse response = buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /**
   * 파일 원본(디스크 blob) 유실 — 404(#739). {@code file} 행은 있으나 스토리지에 바이트가 없는 경우로, drive 첨부·채팅/메일 첨부 등 file
   * 코어를 경유하는 모든 소비처에 공통 적용된다. 복구 불가이므로 메시지로 명확히 안내한다.
   */
  @ExceptionHandler(FileBlobMissingException.class)
  public ResponseEntity<ErrorResponse> handleFileBlobMissing(
      FileBlobMissingException ex, HttpServletRequest request) {
    ErrorResponse response =
        buildError(HttpStatus.NOT_FOUND, "파일 원본이 유실되어 복구할 수 없습니다", null, request);
    return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
  }

  /** 이슈당 첨부 개수 한도 초과 — 409. */
  @ExceptionHandler(AttachmentLimitExceededException.class)
  public ResponseEntity<ErrorResponse> handleAttachmentLimit(
      AttachmentLimitExceededException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 이슈 유형 정의를 찾을 수 없음 — 404. */
  @ExceptionHandler(TypeNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleTypeNotFound(
      TypeNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 이슈 템플릿을 찾을 수 없음 — 404(WP-2310). */
  @ExceptionHandler(com.workplace.issue.exception.IssueTemplateNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleIssueTemplateNotFound(
      com.workplace.issue.exception.IssueTemplateNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 같은 유형의 기본 템플릿 동시 변경 충돌 — 409(WP-2310). */
  @ExceptionHandler(com.workplace.issue.exception.IssueTemplateDefaultConflictException.class)
  public ResponseEntity<ErrorResponse> handleIssueTemplateDefaultConflict(
      com.workplace.issue.exception.IssueTemplateDefaultConflictException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 순서 저장 중 템플릿 목록이 바뀜 — 409(WP-2310 리뷰 후속). */
  @ExceptionHandler(com.workplace.issue.exception.IssueTemplateListChangedException.class)
  public ResponseEntity<ErrorResponse> handleIssueTemplateListChanged(
      com.workplace.issue.exception.IssueTemplateListChangedException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 같은 유형 안 템플릿 이름 중복 — 409(WP-2310). */
  @ExceptionHandler(com.workplace.issue.exception.IssueTemplateNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleIssueTemplateNameDuplicated(
      com.workplace.issue.exception.IssueTemplateNameDuplicatedException ex,
      HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 동일 프로젝트 내 유형 이름 중복 — 409. */
  @ExceptionHandler(TypeNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleTypeNameDuplicated(
      TypeNameDuplicatedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 시스템 유형(TASK/BUG/STORY/CHORE) 수정/삭제 시도 — 409. */
  @ExceptionHandler(SystemTypeImmutableException.class)
  public ResponseEntity<ErrorResponse> handleSystemTypeImmutable(
      SystemTypeImmutableException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 사용 중인 CUSTOM 유형 삭제 시도 — 409. */
  @ExceptionHandler(TypeInUseException.class)
  public ResponseEntity<ErrorResponse> handleTypeInUse(
      TypeInUseException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 다른 프로젝트의 유형 id 를 지정 — 400. */
  @ExceptionHandler(InvalidTypeForProjectException.class)
  public ResponseEntity<ErrorResponse> handleInvalidTypeForProject(
      InvalidTypeForProjectException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 프로젝트 상태를 찾을 수 없음(다른 프로젝트의 상태 포함) — 404 (WP-807). */
  @ExceptionHandler(StatusNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleStatusNotFound(
      StatusNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 같은 프로젝트에 같은 이름(대소문자·앞뒤 공백 무시)의 상태 — 409 (WP-807). */
  @ExceptionHandler(StatusNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleStatusNameDuplicated(
      StatusNameDuplicatedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 프로젝트 상태 상한(20개) 초과 추가 — 409 (WP-811). */
  @ExceptionHandler(StatusLimitExceededException.class)
  public ResponseEntity<ErrorResponse> handleStatusLimitExceeded(
      StatusLimitExceededException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 범주의 마지막 상태 삭제 — 409 (WP-809). */
  @ExceptionHandler(StatusLastInCategoryException.class)
  public ResponseEntity<ErrorResponse> handleStatusLastInCategory(
      StatusLastInCategoryException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** 활성 이슈가 있는 상태를 옮길 상태 없이 삭제 — 400 (WP-809). */
  @ExceptionHandler(StatusMoveTargetRequiredException.class)
  public ResponseEntity<ErrorResponse> handleStatusMoveTargetRequired(
      StatusMoveTargetRequiredException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 이 프로젝트·범주에 맞지 않는 상태 지정 — 400 (WP-807). */
  @ExceptionHandler(InvalidStatusForProjectException.class)
  public ResponseEntity<ErrorResponse> handleInvalidStatusForProject(
      InvalidStatusForProjectException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 개인 프로젝트 이슈에 TASK 가 아닌 유형 지정/변경 — 400. */
  @ExceptionHandler(com.workplace.issue.exception.PersonalProjectTypeFixedException.class)
  public ResponseEntity<ErrorResponse> handlePersonalProjectTypeFixed(
      com.workplace.issue.exception.PersonalProjectTypeFixedException ex,
      HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 허용되지 않은 유형 아이콘 — 400. */
  @ExceptionHandler(InvalidTypeIconException.class)
  public ResponseEntity<ErrorResponse> handleInvalidTypeIcon(
      InvalidTypeIconException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** SUBTASK 생성 시 parentNumber 누락 — 400. */
  @ExceptionHandler(com.workplace.issue.exception.SubtaskParentRequiredException.class)
  public ResponseEntity<ErrorResponse> handleSubtaskParentRequired(
      com.workplace.issue.exception.SubtaskParentRequiredException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 비SUBTASK 가 parentNumber 를 지정 — 400. */
  @ExceptionHandler(com.workplace.issue.exception.ParentNotAllowedException.class)
  public ResponseEntity<ErrorResponse> handleParentNotAllowed(
      com.workplace.issue.exception.ParentNotAllowedException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 이슈 시작일이 마감일보다 늦음 — 400. 타임라인 간트뷰. */
  @ExceptionHandler(com.workplace.issue.exception.InvalidIssueDateRangeException.class)
  public ResponseEntity<ErrorResponse> handleInvalidIssueDateRange(
      com.workplace.issue.exception.InvalidIssueDateRangeException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 부모가 없거나 다른 프로젝트/자기 자신 — 400. */
  @ExceptionHandler(com.workplace.issue.exception.InvalidParentException.class)
  public ResponseEntity<ErrorResponse> handleInvalidParent(
      com.workplace.issue.exception.InvalidParentException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** parent 가 SUBTASK 인 경우 — 1단계 트리 위반. 400. */
  @ExceptionHandler(com.workplace.issue.exception.ParentCannotBeSubtaskException.class)
  public ResponseEntity<ErrorResponse> handleParentCannotBeSubtask(
      com.workplace.issue.exception.ParentCannotBeSubtaskException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 에픽이 아닌 이슈에 에픽 색 지정 — 400(WP-1017). */
  @ExceptionHandler(com.workplace.issue.exception.NotAnEpicException.class)
  public ResponseEntity<ErrorResponse> handleNotAnEpic(
      com.workplace.issue.exception.NotAnEpicException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** SUBTASK 의 부모로 EPIC 지정 — 2단계 초과 계층 금지. 400. */
  @ExceptionHandler(SubtaskParentCannotBeEpicException.class)
  public ResponseEntity<ErrorResponse> handleSubtaskParentCannotBeEpic(
      SubtaskParentCannotBeEpicException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /**
   * 하위 태스크가 달린 이슈를 에픽으로 바꾸는데 변환 유형이 없다 — 400(WP-2098). errors 에 code·issueKeys(번호 순 키를 {@code ,} 로
   * 이은 문자열)를 실어 화면이 변환 확인 창을 띄우게 한다.
   */
  @ExceptionHandler(com.workplace.issue.exception.SubtaskConversionRequiredException.class)
  public ResponseEntity<ErrorResponse> handleSubtaskConversionRequired(
      com.workplace.issue.exception.SubtaskConversionRequiredException ex,
      HttpServletRequest request) {
    Map<String, String> errors = new HashMap<>();
    errors.put("code", com.workplace.issue.exception.SubtaskConversionRequiredException.CODE);
    errors.put("issueKeys", String.join(",", ex.getIssueKeys()));
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), errors, request));
  }

  /** 의존성 인자 유효성 위반(자기 자신/없는 이슈/다른 프로젝트) — 400. (Phase 4b) */
  @ExceptionHandler(com.workplace.issue.exception.InvalidDependencyException.class)
  public ResponseEntity<ErrorResponse> handleInvalidDependency(
      com.workplace.issue.exception.InvalidDependencyException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** 의존성 사이클 발생 — 409. (Phase 4b) */
  @ExceptionHandler(com.workplace.issue.exception.DependencyCycleException.class)
  public ResponseEntity<ErrorResponse> handleDependencyCycle(
      com.workplace.issue.exception.DependencyCycleException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** Phase 4c — 필드 정의 미존재 → 404. */
  @ExceptionHandler(com.workplace.issue.exception.FieldNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleFieldNotFound(
      com.workplace.issue.exception.FieldNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** Phase 4c — 동일 프로젝트 내 필드 이름 중복 → 409. */
  @ExceptionHandler(com.workplace.issue.exception.FieldNameDuplicatedException.class)
  public ResponseEntity<ErrorResponse> handleFieldNameDuplicated(
      com.workplace.issue.exception.FieldNameDuplicatedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(buildError(HttpStatus.CONFLICT, ex.getMessage(), null, request));
  }

  /** Phase 4c — 허용되지 않은 필드 타입 → 400. */
  @ExceptionHandler(com.workplace.issue.exception.InvalidFieldTypeException.class)
  public ResponseEntity<ErrorResponse> handleInvalidFieldType(
      com.workplace.issue.exception.InvalidFieldTypeException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** Phase 4c — options 누락/형식/중복 또는 비-SELECT 타입의 options 지정 → 400. */
  @ExceptionHandler(com.workplace.issue.exception.InvalidFieldOptionsException.class)
  public ResponseEntity<ErrorResponse> handleInvalidFieldOptions(
      com.workplace.issue.exception.InvalidFieldOptionsException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** Phase 4c — 필드 PATCH 에서 type 변경 시도 → 400. */
  @ExceptionHandler(com.workplace.issue.exception.TypeImmutableException.class)
  public ResponseEntity<ErrorResponse> handleTypeImmutable(
      com.workplace.issue.exception.TypeImmutableException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** Phase 4c — 다른 프로젝트의 필드 defId 를 PUT 에 포함 → 400. */
  @ExceptionHandler(com.workplace.issue.exception.InvalidFieldForProjectException.class)
  public ResponseEntity<ErrorResponse> handleInvalidFieldForProject(
      com.workplace.issue.exception.InvalidFieldForProjectException ex,
      HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** Phase 4c — 필드 값 모양/옵션 위반 → 400. */
  @ExceptionHandler(com.workplace.issue.exception.InvalidFieldValueException.class)
  public ResponseEntity<ErrorResponse> handleInvalidFieldValue(
      com.workplace.issue.exception.InvalidFieldValueException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  // issue: 이슈가 참조 중인 SELECT/MULTI_SELECT 옵션 삭제 시도 → 400 (#707, #678 과 동일한 하드 블록 정책)
  @ExceptionHandler(com.workplace.issue.exception.FieldOptionInUseException.class)
  public ResponseEntity<ErrorResponse> handleFieldOptionInUse(
      com.workplace.issue.exception.FieldOptionInUseException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** Phase 5a — HUMAN 유저에 키 발급/조회/회수 시도 → 400. */
  @ExceptionHandler(com.workplace.auth.exception.KeyTargetMustBeAgentException.class)
  public ResponseEntity<ErrorResponse> handleKeyTargetMustBeAgent(
      com.workplace.auth.exception.KeyTargetMustBeAgentException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /**
   * 멀티 프로바이더(anthropic/opencode): 허용되지 않은 provider·잘못된 payload·model 누락 → 400. 필드별 오류(WP-1496 —
   * 워크스페이스 ID 가 필요한 Anthropic 키면 errors.workspaceId)가 있으면 errors 로 싣는다.
   */
  @ExceptionHandler(com.workplace.auth.exception.InvalidProviderCredentialException.class)
  public ResponseEntity<ErrorResponse> handleInvalidProviderCredential(
      com.workplace.auth.exception.InvalidProviderCredentialException ex,
      HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), ex.getErrors(), request));
  }

  /** Phase 5a — 존재하지 않거나 user 와 불일치하는 키 id → 404. */
  @ExceptionHandler(com.workplace.auth.exception.KeyNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleKeyNotFound(
      com.workplace.auth.exception.KeyNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 사용자 PAT — 존재하지 않거나 caller 와 불일치하는 토큰 id → 404. */
  @ExceptionHandler(com.workplace.auth.exception.UserTokenNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleUserTokenNotFound(
      com.workplace.auth.exception.UserTokenNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** 사용자 PAT — 활성 테넌트 미선택 세션에서 발급 시도 → 400. */
  @ExceptionHandler(com.workplace.auth.exception.ActiveTenantRequiredException.class)
  public ResponseEntity<ErrorResponse> handleActiveTenantRequired(
      com.workplace.auth.exception.ActiveTenantRequiredException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** Phase 5c-2 후속 (#33) — AGENT 의 active OAuth 토큰 없음 → 404. */
  @ExceptionHandler(com.workplace.auth.exception.OAuthTokenNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleOAuthTokenNotFound(
      com.workplace.auth.exception.OAuthTokenNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** Phase 6a — chat thread 비-멤버가 쓰기/읽음 표시 등을 시도 → 403. */
  @ExceptionHandler(ChatThreadNotMemberException.class)
  public ResponseEntity<ErrorResponse> handleChatThreadNotMember(
      ChatThreadNotMemberException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.FORBIDDEN)
        .body(buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request));
  }

  /** #621 — 삭제된 이슈에 연결된 스레드로 메시지 전송 시도 → 404. */
  @ExceptionHandler(ChatThreadIssueDeletedException.class)
  public ResponseEntity<ErrorResponse> handleChatThreadIssueDeleted(
      ChatThreadIssueDeletedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** Phase 6a — 본인이 아닌 chat 메시지를 수정/삭제 시도 → 403. */
  @ExceptionHandler(ChatMessageAuthorMismatchException.class)
  public ResponseEntity<ErrorResponse> handleChatMessageAuthorMismatch(
      ChatMessageAuthorMismatchException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.FORBIDDEN)
        .body(buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request));
  }

  /** #358 — chat 첨부 바인딩 검증 실패(미소유·만료·이미바인딩·개수/크기 초과) → 400. */
  @ExceptionHandler(InvalidChatAttachmentException.class)
  public ResponseEntity<ErrorResponse> handleInvalidChatAttachment(
      InvalidChatAttachmentException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /** WP-242 — 추출 텍스트 구간 읽기 범위 오류(offset 음수·limit 1 미만) → 400. */
  @ExceptionHandler(InvalidTextRangeException.class)
  public ResponseEntity<ErrorResponse> handleInvalidTextRange(
      InvalidTextRangeException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /**
   * 첨부 페이지·이미지 보기 실패(WP-250) — 예외가 정한 상태(400/404/413/415/422/503)와 한국어 안내를 그대로 싣는다. 안내문은 모델이 다음 행동을
   * 고르는 데 쓰므로(예: 범위 밖이면 쪽수, 손상이면 다시 올려 달라고 하지 말 것) 예외 안에서 정한 문구를 바꾸지 않는다.
   */
  @ExceptionHandler(AttachmentViewException.class)
  public ResponseEntity<ErrorResponse> handleAttachmentView(
      AttachmentViewException ex, HttpServletRequest request) {
    HttpStatus status = HttpStatus.valueOf(ex.status());
    return ResponseEntity.status(status).body(buildError(status, ex.getMessage(), null, request));
  }

  /** 스레드 첨부가 아니거나 없는 fileId → 404(WP-242). */
  @ExceptionHandler(ChatAttachmentNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleChatAttachmentNotFound(
      ChatAttachmentNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** Phase 6a — chat 메시지 id 미존재 또는 soft-deleted → 404. */
  @ExceptionHandler(ChatMessageNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleChatMessageNotFound(
      ChatMessageNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** messaging 메시지 id 미존재 → 404. */
  @ExceptionHandler(MessageNotFoundException.class)
  public ResponseEntity<ErrorResponse> handleMessageNotFound(
      MessageNotFoundException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.NOT_FOUND)
        .body(buildError(HttpStatus.NOT_FOUND, ex.getMessage(), null, request));
  }

  /** messaging — 본인이 아닌 메시지를 수정/삭제 시도 → 403. */
  @ExceptionHandler(MessageAuthorMismatchException.class)
  public ResponseEntity<ErrorResponse> handleMessageAuthorMismatch(
      MessageAuthorMismatchException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.FORBIDDEN)
        .body(buildError(HttpStatus.FORBIDDEN, ex.getMessage(), null, request));
  }

  /**
   * #50 — 홈 채팅 불가(ai-agent 연동 비활성 또는 컴포저 AGENT 미설정) → 503 + 사유 메시지 노출. 캐치올(500)보다 우선 매칭되어 사용자에게
   * 명확·실행가능한 메시지를 전달한다.
   */
  @ExceptionHandler(HomeChatUnavailableException.class)
  public ResponseEntity<ErrorResponse> handleHomeChatUnavailable(
      HomeChatUnavailableException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
        .body(buildError(HttpStatus.SERVICE_UNAVAILABLE, ex.getMessage(), null, request));
  }

  /**
   * #50 — 개인·공용 비서가 모두 미설정, WP-2108 — 고른 비서 자격이 사용 한도 대기 중. 둘 다 503 + 사유 메시지다(한도 대기는 「사용 한도에
   * 걸렸어요(…)」 즉답 — ai-agent 를 부르지 않는다). 캐치올(500)보다 우선 매칭되어 사용자에게 설정 필요·한도 안내를 알린다.
   */
  @ExceptionHandler({
    com.workplace.auth.exception.HomeAssistantNotConfiguredException.class,
    com.workplace.auth.exception.AssistantLimitWaitingException.class
  })
  public ResponseEntity<ErrorResponse> handleAssistantUnavailable(
      RuntimeException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
        .body(buildError(HttpStatus.SERVICE_UNAVAILABLE, ex.getMessage(), null, request));
  }

  /** #50 — ai-agent compose 게이트웨이 오류 → 502 + 사유 메시지 노출(캐치올 500 으로 뭉개지지 않도록). */
  @ExceptionHandler(AiAgentComposeException.class)
  public ResponseEntity<ErrorResponse> handleAiAgentCompose(
      AiAgentComposeException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
        .body(buildError(HttpStatus.BAD_GATEWAY, ex.getMessage(), null, request));
  }

  /** AI 메시징(분류·캐치업) 호출 실패 → 502(캐치올 500 으로 뭉개지지 않도록 사유 메시지 노출). */
  @ExceptionHandler(com.workplace.messaging.exception.MessagingAiException.class)
  public ResponseEntity<ErrorResponse> handleMessagingAi(
      com.workplace.messaging.exception.MessagingAiException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
        .body(buildError(HttpStatus.BAD_GATEWAY, ex.getMessage(), null, request));
  }

  /** AI 이슈 요약(ai-agent) 호출 실패·빈 요약 → 502(형제 AI 예외와 동일, 캐치올 500 회피하고 사유 노출). */
  @ExceptionHandler(com.workplace.issue.exception.IssueAiException.class)
  public ResponseEntity<ErrorResponse> handleIssueAi(
      com.workplace.issue.exception.IssueAiException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
        .body(buildError(HttpStatus.BAD_GATEWAY, ex.getMessage(), null, request));
  }

  /** WP-301 노트 AI 요약(ai-agent) 호출 실패·빈 요약 → 502(형제 AI 예외와 동일, 캐치올 500 회피하고 사유 노출). */
  @ExceptionHandler(com.workplace.wiki.exception.WikiSummaryFailedException.class)
  public ResponseEntity<ErrorResponse> handleWikiSummaryFailed(
      com.workplace.wiki.exception.WikiSummaryFailedException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
        .body(buildError(HttpStatus.BAD_GATEWAY, ex.getMessage(), null, request));
  }

  /** Task10 — 모델 프로브(ai-agent POST /models/list) 호출 실패 → 502(형제 AI 예외와 동일, 캐치올 500 회피하고 사유 노출). */
  @ExceptionHandler(com.workplace.auth.exception.AssistantModelsProbeException.class)
  public ResponseEntity<ErrorResponse> handleAssistantModelsProbe(
      com.workplace.auth.exception.AssistantModelsProbeException ex, HttpServletRequest request) {
    return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
        .body(buildError(HttpStatus.BAD_GATEWAY, ex.getMessage(), null, request));
  }

  /** Task10 — 모델 프로브 baseURL 이 https/사설망 http 제약을 위반(SSRF 최소화) → 400. */
  @ExceptionHandler(com.workplace.auth.exception.UnsafeProbeUrlException.class)
  public ResponseEntity<ErrorResponse> handleUnsafeProbeUrl(
      com.workplace.auth.exception.UnsafeProbeUrlException ex, HttpServletRequest request) {
    return ResponseEntity.badRequest()
        .body(buildError(HttpStatus.BAD_REQUEST, ex.getMessage(), null, request));
  }

  /**
   * WP-1604 — 동시 요청끼리 행 잠금이 엇갈려 PostgreSQL 이 한쪽을 데드락으로 끊거나(DeadlockLoserDataAccessException) 잠금 대기에
   * 실패하면(CannotAcquireLockException) 둘의 부모인 PessimisticLockingFailureException 이 올라온다. 서버 오류가 아니라
   * 「다른 요청과 부딪힌」 일시적 충돌이라 캐치올 500 대신 409 + 재시도 안내로 돌려준다. 잠금 순서를 고정한 경로(setParent 등)에서 남은 경우의 안전망이다.
   */
  @ExceptionHandler(org.springframework.dao.PessimisticLockingFailureException.class)
  public ResponseEntity<ErrorResponse> handlePessimisticLockingFailure(
      org.springframework.dao.PessimisticLockingFailureException ex, HttpServletRequest request) {
    log.warn("동시 수정 잠금 충돌 — 409 로 응답: {}", ex.getMessage());
    return ResponseEntity.status(HttpStatus.CONFLICT)
        .body(
            buildError(
                HttpStatus.CONFLICT, "다른 요청과 동시에 수정되어 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요", null, request));
  }

  /**
   * 위키 인에디터 /ai 전용 executor(wikiAiStreamExecutor) 의 큐가 가득 찼을 때(동시 스트림 과다) AbortPolicy 가 던지는
   * TaskRejectedException → 503. 캐치올 500 으로 뭉개지지 않고 사용자에게 '잠시 후 재시도' 를 안내한다.
   */
  @ExceptionHandler(org.springframework.core.task.TaskRejectedException.class)
  public ResponseEntity<ErrorResponse> handleTaskRejected(
      org.springframework.core.task.TaskRejectedException ex, HttpServletRequest request) {
    log.warn("AI 스트림 executor 포화 — 요청 거부: {}", ex.getMessage());
    return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
        .body(
            buildError(
                HttpStatus.SERVICE_UNAVAILABLE, "AI 생성 요청이 많아요. 잠시 후 다시 시도해주세요.", null, request));
  }

  /**
   * #690 — HikariCP 커넥션 풀이 동시 요청을 감당 못해 커넥션 획득이 타임아웃되거나(SQLTransientConnectionException),
   * TenantAwareTransactionManager 가 tenant GUC 설정 중 SQLException 을 만나면 둘 다
   * CannotCreateTransactionException 으로 감싸져 올라온다. 캐치올 500("An unexpected error occurred")로 뭉개지면
   * 클라이언트가 재시도 가능한 일시적 상황인지 알 수 없으므로, 503 + 재시도 안내로 분리한다.
   */
  @ExceptionHandler(org.springframework.transaction.CannotCreateTransactionException.class)
  public ResponseEntity<ErrorResponse> handleCannotCreateTransaction(
      org.springframework.transaction.CannotCreateTransactionException ex,
      HttpServletRequest request) {
    log.warn("DB 커넥션 획득 실패 — 요청 거부: {}", ex.getMessage());
    return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
        .body(
            buildError(
                HttpStatus.SERVICE_UNAVAILABLE, "서버가 일시적으로 혼잡합니다. 잠시 후 다시 시도해주세요.", null, request));
  }

  /**
   * 감사 로그 CSV 스트림이 이미 시작된 뒤 실패한 경우(WP-2666 리뷰 후속). 응답이 200(text/csv)으로 커밋돼 있어 ErrorResponse(JSON)를
   * 쓰면 파일 끝에 JSON 바이트가 붙거나 2차 예외가 난다. 본문을 쓰지 않고 그대로 다시 던져 컨테이너가 연결을 끊게 한다 — 잘린 파일이 정상 완료로 보이지 않는다.
   * 원인은 컨트롤러가 이미 로그로 남겼다.
   */
  @ExceptionHandler(AuditLogExportAbortedException.class)
  public void handleAuditLogExportAborted(AuditLogExportAbortedException ex)
      throws AuditLogExportAbortedException {
    throw ex;
  }

  /**
   * SharePoint 내용 중계가 응답을 보내기 시작한 뒤 원본 읽기가 실패한 경우(WP-2991 리뷰 후속). 감사 로그 내보내기 중단과 같은 까닭으로 JSON 본문을
   * 쓰지 않고 다시 던져 연결을 끊는다 — 길이 없는 PDF 변환이 잘린 채 완료로 저장되지 않게. 원인은 컨트롤러가 이미 로그로 남겼다.
   */
  @ExceptionHandler(SharePointContentAbortedException.class)
  public void handleSharePointContentAborted(SharePointContentAbortedException ex)
      throws SharePointContentAbortedException {
    throw ex;
  }

  @ExceptionHandler(Exception.class)
  public ResponseEntity<ErrorResponse> handleException(Exception ex, HttpServletRequest request) {
    // SSE/async 스트림에 쓰던 중 클라이언트가 끊긴 경우(Broken pipe 등)는 정상 흐름이다.
    // 응답 content-type 이 이미 text/event-stream 이라 ErrorResponse(JSON) 직렬화도 불가하므로
    // (HttpMessageNotWritableException 유발), ERROR 로그·직렬화를 시도하지 않고 조용히 무시한다.
    if (isClientDisconnect(ex)) {
      log.debug("클라이언트 연결 종료로 응답 쓰기 불가 — 무시: {}", ex.toString());
      return null;
    }
    // #119 — catch-all 이 @ResponseStatus / ResponseStatusException 의 의도된 상태를 500 으로 덮지 않도록,
    // 선언된 상태가 있으면 그 상태로 응답한다. (Spring 의 ResponseStatusExceptionResolver 는 이 catch-all 매칭에
    // 가려 동작하지 못한다.) 정말 미선언인 예외만 500 으로 처리.
    ResponseEntity<ErrorResponse> declared = handleDeclaredStatus(ex, request);
    if (declared != null) {
      return declared;
    }
    log.error("Unhandled exception", ex);
    ErrorResponse response =
        buildError(HttpStatus.INTERNAL_SERVER_ERROR, "An unexpected error occurred", null, request);
    return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(response);
  }

  /**
   * 예외에 선언된 HTTP 상태(@ResponseStatus·ResponseStatusException·Spring ErrorResponse)를 추출하여 그 상태로 응답한다.
   * 선언이 없으면 {@code null} 을 반환해 호출부가 500 으로 처리하도록 한다.
   *
   * <p>로그 레벨: 4xx(클라이언트 오류)는 debug, 5xx(상위/서버 오류)는 warn — catch-all 의 {@code log.error(..., ex)} 풀
   * 스택트레이스 노이즈(#107 와 동일 뿌리)를 선언된 예외에는 남기지 않는다.
   */
  private ResponseEntity<ErrorResponse> handleDeclaredStatus(
      Exception ex, HttpServletRequest request) {
    HttpStatusCode statusCode = null;
    HttpHeaders headers = null;
    String message = ex.getMessage();
    if (ex instanceof ResponseStatusException rse) {
      statusCode = rse.getStatusCode();
      headers = rse.getHeaders();
      if (StringUtils.hasText(rse.getReason())) {
        message = rse.getReason();
      }
    } else if (ex instanceof org.springframework.web.ErrorResponse springError) {
      // WP-1602 — 개별 처리기가 없는 Spring 웹 예외(MissingRequestHeaderException 등)는 Spring ErrorResponse 를
      // 구현해
      // 제 상태 코드와 헤더(예: 405 의 Allow)를 이미 들고 있다. 이를 보지 않으면 클라이언트 오류가 500 + ERROR 스택으로
      // 나갔다(WP-1599·WP-1601 이 같은 뿌리). 문구는 ProblemDetail 의 detail(예외 메시지보다 짧다)을 쓴다.
      statusCode = springError.getStatusCode();
      headers = springError.getHeaders();
      String detail = springError.getBody().getDetail();
      if (StringUtils.hasText(detail)) {
        message = detail;
      }
    } else {
      ResponseStatus rs =
          AnnotatedElementUtils.findMergedAnnotation(ex.getClass(), ResponseStatus.class);
      if (rs != null) {
        statusCode = rs.code();
        if (StringUtils.hasText(rs.reason())) {
          message = rs.reason();
        }
      }
    }
    if (statusCode == null) {
      return null;
    }
    if (statusCode.is5xxServerError()) {
      log.warn("선언된 상태({})로 응답: {}", statusCode.value(), ex.toString());
    } else {
      log.debug("선언된 상태({})로 응답: {}", statusCode.value(), ex.toString());
    }
    HttpStatus status = HttpStatus.resolve(statusCode.value());
    ErrorResponse body =
        buildError(
            status != null ? status : HttpStatus.INTERNAL_SERVER_ERROR, message, null, request);
    return ResponseEntity.status(statusCode).headers(headers).body(body);
  }

  /**
   * 클라이언트 연결 종료로 인한 예외인지 원인 체인을 따라 판정한다. Broken pipe / Connection reset(소켓 강제 종료) 또는 Tomcat
   * ClientAbortException / Spring AsyncRequestNotUsableException(둘 다 클래스명으로 식별 — 하드 의존 회피)을 포함하면
   * true.
   */
  private static boolean isClientDisconnect(Throwable ex) {
    Throwable t = ex;
    for (int depth = 0; t != null && depth < 10; t = t.getCause(), depth++) {
      String name = t.getClass().getSimpleName();
      if ("ClientAbortException".equals(name) || "AsyncRequestNotUsableException".equals(name)) {
        return true;
      }
      String msg = t.getMessage();
      if (msg != null) {
        String lower = msg.toLowerCase(java.util.Locale.ROOT);
        if (lower.contains("broken pipe") || lower.contains("connection reset")) {
          return true;
        }
      }
      if (t.getCause() == t) {
        break; // 자기참조 원인 방어
      }
    }
    return false;
  }
}
