package com.workplace.calendar.holiday;

/** 공휴일 종류. DB public_holiday.kind 문자열과 이름이 같다. */
public enum HolidayKind {
  /** 법정 공휴일. */
  PUBLIC,
  /** 대체공휴일. */
  SUBSTITUTE,
  /** 임시공휴일. */
  TEMPORARY
}
