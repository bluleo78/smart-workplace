package com.workplace.calendar.controller;

import com.workplace.calendar.dto.CompanyHoliday;
import com.workplace.calendar.dto.CompanyHolidayRequest;
import com.workplace.calendar.dto.HolidaySettingsResponse;
import com.workplace.calendar.service.CompanyHolidayService;
import com.workplace.global.security.RequirePermission;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 회사 휴무일 관리자 API(WP-3037) — 설정 › 휴무일 화면이 부른다. 모두 {@code holiday:manage} 권한(시스템 ADMIN 역할)이 있어야 한다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/admin/holidays")
@RequirePermission("holiday:manage")
public class CompanyHolidayAdminController {

  private final CompanyHolidayService service;

  /** 올해 공휴일 요약 + 회사 휴무일 목록. */
  @GetMapping
  public ResponseEntity<HolidaySettingsResponse> settings() {
    return ResponseEntity.ok(service.settings());
  }

  /** 회사 휴무일 추가(201) — 이미 있는 날이면 409. */
  @PostMapping
  public ResponseEntity<CompanyHoliday> add(
      Authentication auth, @Valid @RequestBody CompanyHolidayRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(service.add((Long) auth.getPrincipal(), req));
  }

  /** 회사 휴무일 삭제(204) — 없으면 404. */
  @DeleteMapping("/{id}")
  public ResponseEntity<Void> delete(Authentication auth, @PathVariable long id) {
    service.delete((Long) auth.getPrincipal(), id);
    return ResponseEntity.noContent().build();
  }
}
