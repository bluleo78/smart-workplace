package com.workplace.calendar.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 지우려는 회사 휴무일이 없음(다른 워크스페이스의 행 포함, WP-3037) — 404. */
@ResponseStatus(HttpStatus.NOT_FOUND)
public class CompanyHolidayNotFoundException extends RuntimeException {
  public CompanyHolidayNotFoundException() {
    super("휴무일을 찾을 수 없습니다");
  }
}
