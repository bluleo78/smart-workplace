package com.workplace.calendar.controller;

import com.workplace.calendar.dto.HolidayResponse;
import com.workplace.calendar.service.HolidayService;
import com.workplace.global.security.RequirePermission;
import java.time.LocalDate;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 공휴일 조회 REST(WP-3032). 테넌트와 무관한 전역 표를 기간으로 조회한다(calendar:read). */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/calendar/holidays")
@RequirePermission("calendar:read")
public class HolidayController {

  private final HolidayService service;

  /** from~to(양끝 포함, ISO 날짜) 공휴일 목록. 기간이 잘못되면 400. */
  @GetMapping
  public List<HolidayResponse> list(
      @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
      @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to) {
    return service.list(from, to).stream().map(HolidayResponse::from).toList();
  }
}
