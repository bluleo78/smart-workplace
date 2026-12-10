package com.workplace.audit.controller;

import com.workplace.audit.dto.AuditLogFilter;
import com.workplace.audit.dto.AuditLogResponse;
import com.workplace.audit.service.AuditLogCsv;
import com.workplace.audit.service.AuditLogExportService;
import com.workplace.audit.service.AuditLogService;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.export.CsvWriter;
import com.workplace.global.security.RequirePermission;
import com.workplace.global.time.SupportedDateTime;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import lombok.RequiredArgsConstructor;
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
   * 감사 로그 CSV 내보내기(WP-2656) — 목록과 같은 7개 필터로 거른 행 전체를 파일로 내려준다. 행은 서비스가 트랜잭션 안에서 모아 오고(RLS), 스트림 람다는
   * 쓰기만 한다. 리터럴 경로라 다른 매핑과 겹치지 않는다.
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
        .body(out -> CsvWriter.write(AuditLogCsv.HEADERS, rowsOf(p), out));
  }

  /**
   * 응답 행을 CSV 셀 목록으로 바꾸는 지연 Iterable — 쓰는 순간에 한 행씩 바꿔, 50,000건 내보내기에서 셀 목록 전체를 한 번 더 메모리에 만들지
   * 않는다(DB 조회는 이미 트랜잭션 안에서 끝났다).
   */
  private static Iterable<List<String>> rowsOf(AuditLogExportService.Prepared p) {
    return () -> p.rows().stream().map(AuditLogCsv::toRow).iterator();
  }
}
