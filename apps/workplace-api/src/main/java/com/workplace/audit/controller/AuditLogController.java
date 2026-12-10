package com.workplace.audit.controller;

import com.workplace.audit.dto.AuditLogFilter;
import com.workplace.audit.dto.AuditLogResponse;
import com.workplace.audit.exception.AuditLogExportAbortedException;
import com.workplace.audit.service.AuditLogCsv;
import com.workplace.audit.service.AuditLogExportRows;
import com.workplace.audit.service.AuditLogExportService;
import com.workplace.audit.service.AuditLogService;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.export.CsvWriter;
import com.workplace.global.security.RequirePermission;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.time.SupportedDateTime;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** 감사 로그 REST API. @Validated 로 쿼리 파라미터 Bean Validation 활성화. */
@RestController
@RequestMapping("/api/v1/admin/audit-logs")
@Slf4j
@RequiredArgsConstructor
@Validated
public class AuditLogController {

  private final AuditLogService auditLogService;
  private final AuditLogExportService exportService;

  /**
   * 감사 로그 목록 조회
   *
   * <p>날짜 범위(startDate ~ endDate)를 포함한 복합 필터로 감사 로그를 페이지네이션 조회한다.
   */
  @GetMapping
  @RequirePermission("audit:read")
  public ResponseEntity<PageResponse<AuditLogResponse>> getAuditLogs(
      @RequestParam(required = false) String search,
      @RequestParam(required = false) Long userId,
      @RequestParam(required = false) String actionType,
      @RequestParam(required = false) String resource,
      @RequestParam(required = false) String result,
      // 기간은 받는 날짜 범위(1900~9999) 안만 — 극단 연도가 DB 조회까지 가 원인 모를 409 로 끝나던 것을 400 안내로(WP-899).
      @RequestParam(required = false)
          @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME)
          @SupportedDateTime
          LocalDateTime startDate,
      @RequestParam(required = false)
          @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME)
          @SupportedDateTime
          LocalDateTime endDate,
      @Min(value = 0, message = "page는 0 이상이어야 합니다") @RequestParam(defaultValue = "0") int page,
      // 한 번에 받는 양 상한(WP-644) — 구성원 목록(WP-552)과 같은 100. 상한이 없어 size=999999 로 수십만 행을 끌어올 수 있었다.
      @Min(value = 1, message = "size 는 1~100 이어야 합니다")
          @Max(value = 100, message = "size 는 1~100 이어야 합니다")
          @RequestParam(defaultValue = "20")
          int size) {
    // userId 파라미터: 특정 사용자(user_id)로 정확히 일치 필터링.
    // free-text search 와 별도로 동작해 동명이인/오타 노이즈 없이 사용자별 활동 추적이 가능하다 (#89).
    PageResponse<AuditLogResponse> logs =
        auditLogService.getAuditLogs(
            search, userId, actionType, resource, result, startDate, endDate, page, size);
    return ResponseEntity.ok(logs);
  }

  /**
   * 감사 로그 CSV 내보내기(WP-2656) — 목록과 같은 7개 필터로 거른 행 전체를 파일로 내려준다. 행은 키셋 페이지(1,000행)마다 서비스가 짧은 트랜잭션으로
   * 읽고(RLS, WP-2666), 스트림 람다는 테넌트를 다시 세워 쓰기만 한다. 리터럴 경로라 다른 매핑과 겹치지 않는다.
   */
  @GetMapping("/export")
  @RequirePermission("audit:read")
  public ResponseEntity<StreamingResponseBody> export(
      Authentication auth,
      @RequestParam(required = false) String search,
      @RequestParam(required = false) Long userId,
      @RequestParam(required = false) String actionType,
      @RequestParam(required = false) String resource,
      @RequestParam(required = false) String result,
      @RequestParam(required = false)
          @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME)
          @SupportedDateTime
          LocalDateTime startDate,
      @RequestParam(required = false)
          @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME)
          @SupportedDateTime
          LocalDateTime endDate) {
    Long me = (Long) auth.getPrincipal();
    Long tenantId = TenantContext.get();
    AuditLogExportService.Prepared p =
        exportService.prepare(
            new AuditLogFilter(search, userId, actionType, resource, result, startDate, endDate),
            me);
    return ResponseEntity.ok()
        .contentType(MediaType.parseMediaType("text/csv; charset=UTF-8"))
        .header(
            HttpHeaders.CONTENT_DISPOSITION,
            ContentDisposition.attachment()
                .filename(p.filename(), StandardCharsets.UTF_8)
                .build()
                .toString())
        .body(
            out -> {
              // 스트림 본문은 요청 스레드 밖에서 돌아 TenantContext 가 비므로 캡처한 테넌트를 다시 세운다(RLS). 페이지마다 서비스가 짧은
              // 트랜잭션을 연다. 이전 값을 기억했다가 복원한다(같은 스레드에서 쓰는 경우 호출자의 컨텍스트를 지우지 않게).
              Long previous = TenantContext.get();
              TenantContext.set(tenantId);
              try {
                CsvWriter.write(AuditLogCsv.HEADERS, new AuditLogExportRows(exportService, p), out);
              } catch (IOException e) {
                // 클라이언트가 끊은 경우 등 — 정상적인 일이라 소음 없이 debug 만 남기고 전파한다.
                log.debug("감사 로그 CSV 내보내기 쓰기 중 연결 끊김", e);
                throw e;
              } catch (RuntimeException e) {
                // 이미 200 으로 시작돼 상태를 바꿀 수 없다. 삼키면 잘린 CSV 가 정상 완료로 내려가 감사·심사 제출물이 조용히 불완전해지므로,
                // 로그를 남기고 전용 예외로 감싸 던진다 — GlobalExceptionHandler 가 JSON 오류 본문을 파일 뒤에 붙이지 않고 다시 던져
                // 연결이 끊기게 한다(받는 쪽이 실패로 안다).
                log.warn("감사 로그 CSV 내보내기 쓰기 중 실패", e);
                throw new AuditLogExportAbortedException(e);
              } finally {
                if (previous == null) {
                  TenantContext.clear();
                } else {
                  TenantContext.set(previous);
                }
              }
            });
  }
}
