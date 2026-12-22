package com.workplace.calendar.service;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.exception.HolidayRangeInvalidException;
import com.workplace.calendar.repository.HolidayRepository;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/** 공휴일 조회 서비스. 전역 표(public_holiday)를 읽기만 한다. */
@Service
@RequiredArgsConstructor
public class HolidayService {

  /** 한 번에 조회할 수 있는 최대 일수(to − from). */
  static final long MAX_RANGE_DAYS = 366;

  private final HolidayRepository repository;

  /**
   * 양끝을 포함한 기간의 공휴일을 날짜·이름 순으로 돌려준다.
   *
   * @throws HolidayRangeInvalidException from 이 to 보다 늦거나 to − from 이 366일을 넘을 때
   */
  public List<Holiday> list(LocalDate from, LocalDate to) {
    requireValidRange(from, to);
    return repository.findBetween(from, to);
  }

  /**
   * 조회 기간이 올바른지 확인한다 — 공휴일·회사 휴무일 조회가 같은 규칙을 쓴다.
   *
   * @throws HolidayRangeInvalidException from 이 to 보다 늦거나 to − from 이 366일을 넘을 때
   */
  static void requireValidRange(LocalDate from, LocalDate to) {
    if (from.isAfter(to)) {
      throw new HolidayRangeInvalidException("시작일은 종료일보다 늦을 수 없습니다.");
    }
    if (ChronoUnit.DAYS.between(from, to) > MAX_RANGE_DAYS) {
      throw new HolidayRangeInvalidException("조회 기간은 최대 1년(시작일부터 366일 뒤까지)입니다.");
    }
  }

  /**
   * 그 날짜가 공휴일인지 돌려준다. WP-3023 이 이 메서드를 쓴다. 주말 여부는 따지지 않는다 — 토·일이라도 공휴일 표에 없으면 false 이며, 주말 판정은 호출자의
   * 몫이다.
   */
  public boolean isHoliday(LocalDate date) {
    return repository.existsOn(date);
  }
}
