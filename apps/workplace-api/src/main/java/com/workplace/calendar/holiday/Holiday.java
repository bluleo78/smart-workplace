package com.workplace.calendar.holiday;

import java.time.LocalDate;

/**
 * 공휴일 한 건.
 *
 * @param date 공휴일 날짜
 * @param name 공휴일 이름(같은 날 둘 이상일 수 있다)
 * @param kind 종류
 */
public record Holiday(LocalDate date, String name, HolidayKind kind) {}
