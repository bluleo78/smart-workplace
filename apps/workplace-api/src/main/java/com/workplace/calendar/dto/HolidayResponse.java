package com.workplace.calendar.dto;

import java.time.LocalDate;

/** 공휴일 조회 응답 한 건. kind 는 HolidayKind 이름(PUBLIC·SUBSTITUTE·TEMPORARY)이다. */
public record HolidayResponse(LocalDate date, String name, String kind) {

  /** 도메인 값을 응답으로 바꾼다. */
  public static HolidayResponse from(Holiday h) {
    return new HolidayResponse(h.date(), h.name(), h.kind().name());
  }
}
