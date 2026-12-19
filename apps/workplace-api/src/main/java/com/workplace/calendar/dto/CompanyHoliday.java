package com.workplace.calendar.dto;

import java.time.LocalDate;

/**
 * 회사 휴무일 한 건(WP-3037).
 *
 * @param id 행 id
 * @param date 날짜 — yearly 면 월·일만 뜻이 있다(등록한 해의 날짜를 그대로 보인다)
 * @param name 이름(50자 이하)
 * @param yearly 매년 같은 월·일에 반복
 */
public record CompanyHoliday(long id, LocalDate date, String name, boolean yearly) {}
