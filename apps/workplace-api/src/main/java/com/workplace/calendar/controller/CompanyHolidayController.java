package com.workplace.calendar.controller;

import com.workplace.calendar.dto.CompanyHolidayDayResponse;
import com.workplace.calendar.service.CompanyHolidayService;
import com.workplace.global.security.RequirePermission;
import java.time.LocalDate;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 회사 휴일 읽기 REST — 구성원용 읽기(빈 시간 추천이 회사 휴일을 빼려고, WP-3171).
 *
 * <p>관리자 API({@link CompanyHolidayAdminController})와 달리 calendar:read 만 있으면 읽는다.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/calendar/company-holidays")
@RequirePermission("calendar:read")
public class CompanyHolidayController {

  private final CompanyHolidayService service;

  /** from~to(양끝 포함, ISO 날짜) 회사 휴일을 날짜순으로. 기간이 잘못되면 400. */
  @GetMapping
  public List<CompanyHolidayDayResponse> list(
      @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
      @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
    return service.listForMembers(from, to);
  }
}
