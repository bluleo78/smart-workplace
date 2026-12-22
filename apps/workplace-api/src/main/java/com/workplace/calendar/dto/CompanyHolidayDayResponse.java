package com.workplace.calendar.dto;

import java.time.LocalDate;

/** 구성원용 회사 휴일 응답 한 건(WP-3171) — 매년 반복을 기간 안 실제 날짜로 펼친 뒤의 날짜와 이름이다. */
public record CompanyHolidayDayResponse(LocalDate date, String name) {}
