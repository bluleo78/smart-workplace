package com.workplace.calendar.dto;

import java.time.Instant;
import java.util.List;

/**
 * 설정 › 휴무일 화면의 응답(WP-3037) — 공휴일 표 요약과 회사 휴무일 목록.
 *
 * @param publicHolidayCount 올해(KST) 공휴일 건수
 * @param publicHolidayRefreshedAt 올해 공휴일 행이 마지막으로 들어간 시각 — 올해 행이 없으면 null
 * @param companyHolidays 회사 휴무일(날짜 순)
 */
public record HolidaySettingsResponse(
    int publicHolidayCount,
    Instant publicHolidayRefreshedAt,
    List<CompanyHoliday> companyHolidays) {}
