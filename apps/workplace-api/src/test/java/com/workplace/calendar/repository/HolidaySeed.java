package com.workplace.calendar.repository;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.dto.HolidayKind;
import java.time.LocalDate;
import java.util.List;

/** 테스트 지원: 마이그레이션(V409)이 넣는 2027 기본 공휴일. 테스트가 바꾼 해를 되돌릴 때 한곳의 목록을 같이 쓴다. */
final class HolidaySeed {
  private HolidaySeed() {}

  /** 2027 기본 행(24개). V409 와 같아야 한다. */
  static final List<Holiday> DEFAULT_2027 =
      List.of(
          h("2027-01-01", "신정", HolidayKind.PUBLIC),
          h("2027-02-06", "설날", HolidayKind.PUBLIC),
          h("2027-02-07", "설날", HolidayKind.PUBLIC),
          h("2027-02-08", "설날", HolidayKind.PUBLIC),
          h("2027-02-09", "대체공휴일(설날)", HolidayKind.SUBSTITUTE),
          h("2027-03-01", "삼일절", HolidayKind.PUBLIC),
          h("2027-05-01", "노동절", HolidayKind.PUBLIC),
          h("2027-05-03", "대체공휴일(노동절)", HolidayKind.SUBSTITUTE),
          h("2027-05-05", "어린이날", HolidayKind.PUBLIC),
          h("2027-05-13", "부처님오신날", HolidayKind.PUBLIC),
          h("2027-06-06", "현충일", HolidayKind.PUBLIC),
          h("2027-07-17", "제헌절", HolidayKind.PUBLIC),
          h("2027-07-19", "대체공휴일(제헌절)", HolidayKind.SUBSTITUTE),
          h("2027-08-15", "광복절", HolidayKind.PUBLIC),
          h("2027-08-16", "대체공휴일(광복절)", HolidayKind.SUBSTITUTE),
          h("2027-09-14", "추석", HolidayKind.PUBLIC),
          h("2027-09-15", "추석", HolidayKind.PUBLIC),
          h("2027-09-16", "추석", HolidayKind.PUBLIC),
          h("2027-10-03", "개천절", HolidayKind.PUBLIC),
          h("2027-10-04", "대체공휴일(개천절)", HolidayKind.SUBSTITUTE),
          h("2027-10-09", "한글날", HolidayKind.PUBLIC),
          h("2027-10-11", "대체공휴일(한글날)", HolidayKind.SUBSTITUTE),
          h("2027-12-25", "성탄절", HolidayKind.PUBLIC),
          h("2027-12-27", "대체공휴일(성탄절)", HolidayKind.SUBSTITUTE));

  private static Holiday h(String date, String name, HolidayKind kind) {
    return new Holiday(LocalDate.parse(date), name, kind);
  }
}
