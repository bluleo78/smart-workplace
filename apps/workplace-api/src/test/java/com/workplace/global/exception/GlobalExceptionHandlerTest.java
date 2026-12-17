package com.workplace.global.exception;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.audit.exception.AuditLogExportAbortedException;
import com.workplace.drive.exception.DriveInvalidTargetException;
import com.workplace.drive.m365.exception.SharePointContentAbortedException;
import com.workplace.file.exception.FileBlobMissingException;
import com.workplace.file.exception.FileNotFoundException;
import com.workplace.file.exception.FileSizeLimitExceededException;
import com.workplace.file.exception.UnsupportedUploadFileTypeException;
import com.workplace.global.dto.ErrorResponse;
import java.io.CharConversionException;
import java.io.IOException;
import org.apache.tomcat.util.http.InvalidParameterException;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.multipart.MultipartException;

/**
 * GlobalExceptionHandler 단위 테스트 — 클라이언트 연결 종료(Broken pipe 등) 노이즈 억제 검증.
 *
 * <p>의존성이 없는 @RestControllerAdvice 라 Spring 컨텍스트 없이 직접 인스턴스화한다.
 */
class GlobalExceptionHandlerTest {

  private final GlobalExceptionHandler handler = new GlobalExceptionHandler();
  private final MockHttpServletRequest request =
      new MockHttpServletRequest("GET", "/api/v1/messaging/stream");

  @Test
  void brokenPipe_는_무시되어_null_을_반환한다() {
    // SSE 스트림에 쓰다 클라이언트가 끊긴 경우 — ErrorResponse 직렬화를 시도하지 않는다.
    assertThat(handler.handleException(new IOException("Broken pipe"), request)).isNull();
  }

  @Test
  void 원인체인에_brokenPipe_가_있어도_무시한다() {
    Exception ex = new IllegalStateException("wrap", new IOException("Broken pipe"));
    assertThat(handler.handleException(ex, request)).isNull();
  }

  @Test
  void connectionReset_도_무시한다() {
    assertThat(handler.handleException(new IOException("Connection reset by peer"), request))
        .isNull();
  }

  @Test
  void 감사로그_내보내기_중단은_오류_본문을_쓰지_않고_다시_던진다() {
    // WP-2666 리뷰 후속 — 이미 text/csv 200 으로 시작된 응답에 JSON 오류 본문을 붙이지 않고, 연결이 끊기도록 그대로 던진다.
    AuditLogExportAbortedException ex =
        new AuditLogExportAbortedException(new RuntimeException("boom"));
    assertThatThrownBy(() -> handler.handleAuditLogExportAborted(ex)).isSameAs(ex);
  }

  @Test
  void SharePoint_내용_중계_중단은_오류_본문을_쓰지_않고_다시_던진다() {
    // WP-2991 리뷰 후속 — 이미 커밋된 내용 응답에 JSON 을 붙이지 않고 연결이 끊기도록 그대로 던진다.
    SharePointContentAbortedException ex =
        new SharePointContentAbortedException(new IOException("idle timeout"));
    assertThatThrownBy(() -> handler.handleSharePointContentAborted(ex)).isSameAs(ex);
  }

  @Test
  void 일반_예외는_500_을_반환한다() {
    ResponseEntity<ErrorResponse> res =
        handler.handleException(new RuntimeException("boom"), request);
    assertThat(res).isNotNull();
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
    assertThat(res.getBody()).isNotNull();
  }

  @Test
  void executor_포화_TaskRejected_는_503_을_반환한다() {
    // wikiAiStreamExecutor 큐 포화 시 AbortPolicy → TaskRejectedException → 깔끔한 503.
    ResponseEntity<ErrorResponse> res =
        handler.handleTaskRejected(
            new org.springframework.core.task.TaskRejectedException("queue full"), request);
    assertThat(res).isNotNull();
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().message()).contains("잠시 후");
  }

  @Test
  void 동시_로그인_등으로_커넥션풀_고갈시_CannotCreateTransaction_은_503_을_반환한다() {
    // #690: HikariCP 풀 고갈(SQLTransientConnectionException)이 CannotCreateTransactionException 으로
    // 감싸져 올라올 때, 캐치올 500("An unexpected error occurred")에 뭉개지지 않고 재시도 가능한 503 이어야 한다.
    ResponseEntity<ErrorResponse> res =
        handler.handleCannotCreateTransaction(
            new org.springframework.transaction.CannotCreateTransactionException(
                "Could not open JDBC Connection for transaction"),
            request);
    assertThat(res).isNotNull();
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().message()).contains("잠시 후");
  }

  @Test
  void 지원하지_않는_파일형식은_400_을_반환한다() {
    // #587: FileUploadService.uploadSingleFile()이 던지는 이 예외가 핸들러 부재로
    // Exception.class 폴백(500)에 떨어지던 회귀 방지.
    ResponseEntity<ErrorResponse> res =
        handler.handleUnsupportedUploadFileType(
            new UnsupportedUploadFileTypeException("application/x-msdownload"), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().message()).contains("지원하지 않는 파일 형식");
  }

  @Test
  void 파일_크기_한도_초과는_400_을_반환한다() {
    // #587: 같은 이유로 500 폴백에 떨어지던 회귀 방지.
    ResponseEntity<ErrorResponse> res =
        handler.handleFileSizeLimitExceeded(
            new FileSizeLimitExceededException("IMAGE", 10L * 1024 * 1024, "a.png"), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().message()).isEqualTo("이미지 파일은 최대 10MB까지 업로드할 수 있습니다: a.png");
  }

  @Test
  void 이동_복사_대상이_자신의_하위폴더면_한국어_메시지로_400_을_반환한다() {
    // #594: DriveInvalidTargetException 이 개발자용 영문 메시지를 그대로 담아 던져
    // 프론트 토스트에 "invalid move/copy target: ..." 원문이 노출되던 회귀 방지.
    ResponseEntity<ErrorResponse> res =
        handler.handleDriveBadRequest(
            new DriveInvalidTargetException("폴더 자신 또는 하위 폴더로는 이동/복사할 수 없습니다."), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().message()).doesNotContainIgnoringCase("invalid move/copy target");
    assertThat(res.getBody().message()).contains("하위 폴더로는 이동/복사할 수 없습니다");
  }

  /**
   * WP-632: multipart 본문을 읽지 못하면(boundary 없음·본문 없음·multipart 가 아닌 요청) 500 대신 400 + 한국어 안내. 원인 문구는
   * 서버 내부 표현이라 싣지 않는다.
   */
  @Test
  void 깨진_multipart_요청은_400과_안내를_반환한다() {
    ResponseEntity<ErrorResponse> res =
        handler.handleMultipart(
            new MultipartException("Failed to parse multipart servlet request"), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().message()).isEqualTo("파일 업로드 요청 형식이 올바르지 않습니다");
  }

  @Test
  void 파일_코어_not_found_는_404_를_반환한다() {
    // #666: FileUploadService.getFileContentTrusted() 등이 blob 유실(디스크에 파일 없음) 시
    // 던지는 file 코어 FileNotFoundException 이 핸들러 부재로 Exception.class 폴백(500)에
    // 떨어지던 회귀 방지 — drive 미리보기/다운로드뿐 아니라 채팅·메일 첨부 등 공통 소비처에 영향.
    ResponseEntity<ErrorResponse> res =
        handler.handleFileNotFound(new FileNotFoundException(83L), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    assertThat(res.getBody()).isNotNull();
    // 문구에 내부 id 를 싣지 않는다(WP-619)
    assertThat(res.getBody().message()).isEqualTo("파일을 찾을 수 없습니다").doesNotContain("83");
  }

  @Test
  void 파일_원본_유실은_404와_유실_메시지를_반환한다() {
    // #739: FileUploadService.getFileContentTrusted() 등이 던지는 FileBlobMissingException(행은
    // 있으나 디스크 blob 이 없음)이 기존 FileNotFoundException 과 구분된 안내 메시지로 매핑되는지 검증.
    ResponseEntity<ErrorResponse> res =
        handler.handleFileBlobMissing(new FileBlobMissingException(83L), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().message()).isEqualTo("파일 원본이 유실되어 복구할 수 없습니다");
  }

  @Test
  void streamingGenerationNotFound_는_404_를_반환한다() {
    var ex = new com.workplace.global.exception.StreamingGenerationNotFoundException("corr-1");
    ResponseEntity<ErrorResponse> res = handler.handleStreamingGenerationNotFound(ex, request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    assertThat(res.getBody().message()).contains("corr-1");
  }

  @Test
  void streamingGenerationForbidden_는_403_을_반환한다() {
    var ex = new com.workplace.global.exception.StreamingGenerationForbiddenException("corr-2");
    ResponseEntity<ErrorResponse> res = handler.handleStreamingGenerationForbidden(ex, request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    assertThat(res.getBody().message()).contains("corr-2");
  }

  @Test
  void 첨부_이미지_보기_실패는_예외의_상태와_한국어_안내를_싣는다() {
    // WP-250: 범위 밖이면 400 + 쪽수가 든 안내 — 모델이 올바른 쪽으로 다시 부르게.
    ResponseEntity<ErrorResponse> res =
        handler.handleAttachmentView(
            new com.workplace.fileai.exception.AttachmentViewException("PAGE_OUT_OF_RANGE", 3),
            request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody().message()).isEqualTo("이 PDF 는 3쪽입니다. 1~3 사이 페이지를 지정하세요.");

    ResponseEntity<ErrorResponse> down =
        handler.handleAttachmentView(
            com.workplace.fileai.exception.AttachmentViewException.workerUnavailable(), request);
    assertThat(down.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    assertThat(down.getBody().status()).isEqualTo(503);
  }

  @Test
  void 데드락_PessimisticLockingFailure_는_409_와_재시도_안내를_반환한다() {
    // WP-1604: 동시 요청끼리 잠금이 엇갈려 PostgreSQL 이 한쪽을 데드락으로 끊으면 500 이 아니라 재시도 가능한 409 여야 한다.
    ResponseEntity<ErrorResponse> res =
        handler.handlePessimisticLockingFailure(
            new org.springframework.dao.DeadlockLoserDataAccessException(
                "deadlock detected", new RuntimeException("40P01")),
            request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
    assertThat(res.getBody()).isNotNull();
    assertThat(res.getBody().status()).isEqualTo(409);
    assertThat(res.getBody().message()).isEqualTo("다른 요청과 동시에 수정되어 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요");
  }

  @Test
  void 데드락_예외는_스프링_핸들러_선택에서도_409_핸들러로_간다() throws Exception {
    // WP-1604: 캐치올(Exception) 핸들러보다 구체 유형 핸들러가 골라지는지 — 스프링의 실제 선택 규칙으로 확인한다.
    var resolver =
        new org.springframework.web.method.annotation.ExceptionHandlerMethodResolver(
            GlobalExceptionHandler.class);
    var method =
        resolver.resolveMethod(
            new org.springframework.dao.DeadlockLoserDataAccessException("deadlock", null));
    assertThat(method).isNotNull();
    assertThat(method.getName()).isEqualTo("handlePessimisticLockingFailure");
  }

  /** 413 코드의 InvalidParameterException 은 413 + 크기 안내(WP-1949). */
  @Test
  void 매개변수_413_은_413_과_크기_안내() {
    ResponseEntity<ErrorResponse> res =
        handler.handleInvalidParameter(new InvalidParameterException("x", 413), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.PAYLOAD_TOO_LARGE);
    assertThat(res.getBody().message())
        .isEqualTo(InvalidParameterResponses.Cause.TOO_LARGE.message());
  }

  /** 원인 없는 InvalidParameterException(개수 초과 등)은 400 + 일반 안내. */
  @Test
  void 매개변수_그_밖은_400_과_일반_안내() {
    ResponseEntity<ErrorResponse> res =
        handler.handleInvalidParameter(new InvalidParameterException("x"), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody().message()).isEqualTo(InvalidParameterResponses.Cause.OTHER.message());
  }

  /** % 디코딩 실패(CharConversionException) 원인이면 400 + %25 인코딩 안내. */
  @Test
  void 매개변수_퍼센트_디코딩_실패는_400_과_퍼센트_안내() {
    ResponseEntity<ErrorResponse> res =
        handler.handleInvalidParameter(
            new InvalidParameterException("x", new CharConversionException("y")), request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody().message())
        .isEqualTo(InvalidParameterResponses.Cause.INVALID_PERCENT_ENCODING.message());
  }

  /** 문자셋 디코딩 실패(CharacterCodingException) 원인이면 %25 안내가 아니라 UTF-8 안내(WP-1949 리뷰 후속). */
  @Test
  void 매개변수_문자셋_디코딩_실패는_400_과_UTF8_안내() {
    ResponseEntity<ErrorResponse> res =
        handler.handleInvalidParameter(
            new InvalidParameterException("x", new java.nio.charset.MalformedInputException(1)),
            request);
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(res.getBody().message())
        .isEqualTo(InvalidParameterResponses.Cause.INVALID_CHARSET.message());
  }
}
