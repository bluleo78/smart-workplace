package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.PUBLIC_HOLIDAY;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.dto.HolidayKind;
import java.time.LocalDate;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 전역 공휴일 표(public_holiday) 접근. 표에 tenant_id·RLS 가 없어 테넌트 컨텍스트 없이도 동작한다 — 요청 스레드(테넌트 GUC 설정)와 스케줄러
 * 스레드(TenantContext 비어 GUC 미설정) 어디서 불러도 같다.
 */
@Repository
@RequiredArgsConstructor
public class HolidayRepository {
  private final DSLContext dsl;

  /** 양끝을 포함한 기간의 공휴일을 날짜·이름 순으로 돌려준다. */
  @Transactional(readOnly = true)
  public List<Holiday> findBetween(LocalDate from, LocalDate to) {
    return dsl.select(PUBLIC_HOLIDAY.HOLIDAY_DATE, PUBLIC_HOLIDAY.NAME, PUBLIC_HOLIDAY.KIND)
        .from(PUBLIC_HOLIDAY)
        .where(PUBLIC_HOLIDAY.HOLIDAY_DATE.between(from, to))
        .orderBy(PUBLIC_HOLIDAY.HOLIDAY_DATE, PUBLIC_HOLIDAY.NAME)
        .fetch(
            r ->
                new Holiday(
                    r.get(PUBLIC_HOLIDAY.HOLIDAY_DATE),
                    r.get(PUBLIC_HOLIDAY.NAME),
                    HolidayKind.valueOf(r.get(PUBLIC_HOLIDAY.KIND))));
  }

  /** 그 날짜가 공휴일인지(주말 여부는 따지지 않는다). */
  @Transactional(readOnly = true)
  public boolean existsOn(LocalDate date) {
    return dsl.fetchExists(PUBLIC_HOLIDAY, PUBLIC_HOLIDAY.HOLIDAY_DATE.eq(date));
  }

  /**
   * 그 해(1/1~12/31) 행을 모두 지우고 새로 넣는다. 한 트랜잭션이라 중간 실패 시 이전 행이 그대로 남는다.
   *
   * @param source 출처(DEFAULT·KASI)
   */
  @Transactional
  public void replaceYear(int year, List<Holiday> holidays, String source) {
    dsl.deleteFrom(PUBLIC_HOLIDAY)
        .where(
            PUBLIC_HOLIDAY.HOLIDAY_DATE.between(
                LocalDate.of(year, 1, 1), LocalDate.of(year, 12, 31)))
        .execute();
    if (holidays.isEmpty()) {
      return;
    }
    // 여러 행을 INSERT 한 문장으로 넣는다(DB 왕복 1번). 같은 (날짜, 이름)이 중복돼 들어와도 한 행으로 합친다.
    var insert =
        dsl.insertInto(
            PUBLIC_HOLIDAY,
            PUBLIC_HOLIDAY.HOLIDAY_DATE,
            PUBLIC_HOLIDAY.NAME,
            PUBLIC_HOLIDAY.KIND,
            PUBLIC_HOLIDAY.SOURCE);
    for (Holiday h : holidays) {
      insert = insert.values(h.date(), h.name(), h.kind().name(), source);
    }
    insert.onConflictDoNothing().execute();
  }

  /** 기간 안에 공휴일 행이 하나라도 있는지(행을 읽지 않고 존재만 본다). */
  @Transactional(readOnly = true)
  public boolean existsBetween(LocalDate from, LocalDate to) {
    return dsl.fetchExists(PUBLIC_HOLIDAY, PUBLIC_HOLIDAY.HOLIDAY_DATE.between(from, to));
  }
}
