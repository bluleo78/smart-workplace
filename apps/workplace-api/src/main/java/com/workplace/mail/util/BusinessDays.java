package com.workplace.mail.util;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;

/** 영업일 계산(WP-2394) — 회신 대기 「지연」 판정에 쓰는 순수 함수. 주말(토·일)만 빼고 공휴일은 보지 않는다(설계 「하지 않음」 — 공휴일 달력 없음). */
public final class BusinessDays {

  private BusinessDays() {}

  /**
   * since 로부터 businessDays 영업일이 지났는지. since 를 zone 의 현지 날짜·시각으로 보고, 주말을 건너뛰며 영업일을 더한 날의 같은 현지 시각이
   * now 이하이면 true. since 가 주말이면 다음 월요일 00:00 을 기준으로 센다 — 금요일 오후에 보낸 메일의 3영업일은 다음 주 수요일 같은 시각, 토요일에
   * 보낸 메일은 목요일 00:00 이다.
   *
   * @param since 기준 시각(원본 메일 또는 마지막 중간 답 시각)
   * @param businessDays 더할 영업일 수(0 이상)
   * @param now 지금
   * @param zone 영업일을 셀 시간대(사용자 시간대 — KST)
   */
  public static boolean isPast(
      OffsetDateTime since, int businessDays, OffsetDateTime now, ZoneId zone) {
    LocalDateTime local = since.atZoneSameInstant(zone).toLocalDateTime();
    LocalDate day = local.toLocalDate();
    LocalTime time = local.toLocalTime();
    if (isWeekend(day)) {
      // 주말에 시작한 기다림은 다음 영업일 첫 순간부터 센다
      while (isWeekend(day)) {
        day = day.plusDays(1);
      }
      time = LocalTime.MIDNIGHT;
    }
    for (int i = 0; i < businessDays; i++) {
      day = day.plusDays(1);
      while (isWeekend(day)) {
        day = day.plusDays(1);
      }
    }
    return !day.atTime(time).atZone(zone).toInstant().isAfter(now.toInstant());
  }

  /** 토·일이면 true. */
  private static boolean isWeekend(LocalDate day) {
    DayOfWeek d = day.getDayOfWeek();
    return d == DayOfWeek.SATURDAY || d == DayOfWeek.SUNDAY;
  }
}
