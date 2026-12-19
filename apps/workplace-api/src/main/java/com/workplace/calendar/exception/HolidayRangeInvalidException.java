package com.workplace.calendar.exception;

/** 공휴일 조회 기간이 잘못됨(from 이 to 보다 늦거나 366일 초과, WP-3032) — 400. 한 번에 긁어 가는 것을 막으려고 기간 상한을 둔다. */
public class HolidayRangeInvalidException extends RuntimeException {
  public HolidayRangeInvalidException(String message) {
    super(message);
  }
}
