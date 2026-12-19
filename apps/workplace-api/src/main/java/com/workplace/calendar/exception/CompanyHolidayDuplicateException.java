package com.workplace.calendar.exception;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ResponseStatus;

/** 같은 날(또는 매년 반복과 월·일이 같은 날)의 회사 휴무일이 이미 있음(WP-3037) — 409. */
@ResponseStatus(HttpStatus.CONFLICT)
public class CompanyHolidayDuplicateException extends RuntimeException {
  public CompanyHolidayDuplicateException() {
    super("이미 있는 휴무일입니다");
  }
}
