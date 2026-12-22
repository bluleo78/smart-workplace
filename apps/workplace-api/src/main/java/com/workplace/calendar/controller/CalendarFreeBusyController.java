package com.workplace.calendar.controller;

import com.workplace.calendar.dto.FreeBusyResponse;
import com.workplace.calendar.service.FreeBusyService;
import com.workplace.global.security.RequirePermission;
import com.workplace.global.time.SupportedDateTime;
import java.time.OffsetDateTime;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 참석자 바쁨 조회 API(WP-3170) — 다른 구성원의 바쁜 구간만 돌려준다(제목·장소·일정 id 없음). 읽기=calendar:read.
 *
 * <p>@Validated: 쿼리 파라미터 시각의 지원 범위({@link SupportedDateTime}) 검사를 켠다.
 */
@RestController
@Validated
@RequiredArgsConstructor
@RequestMapping("/api/v1/calendar/free-busy")
@RequirePermission("calendar:read")
public class CalendarFreeBusyController {
  private final FreeBusyService service;

  /** userIds 각자의 [from,to) 바쁜 구간. excludeEventId 는 옮기는 일정 자신을 빼는 데 쓴다(호출자가 접근할 수 있는 일정만 따른다). */
  @GetMapping
  public ResponseEntity<FreeBusyResponse> query(
      @AuthenticationPrincipal Long callerId,
      @RequestParam List<Long> userIds,
      @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) @SupportedDateTime
          OffsetDateTime from,
      @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) @SupportedDateTime
          OffsetDateTime to,
      @RequestParam(required = false) Long excludeEventId) {
    return ResponseEntity.ok(service.query(callerId, userIds, from, to, excludeEventId));
  }
}
