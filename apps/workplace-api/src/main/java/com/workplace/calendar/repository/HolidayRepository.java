package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.PUBLIC_HOLIDAY;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.dto.HolidayKind;
import com.workplace.global.util.NameOrder;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 전역 공휴일 표(public_holiday) 접근. 표에 tenant_id·RLS 가 없어 테넌트 컨텍스트 없이도 동작한다 — 요청 스레드(테넌트 GUC 설정)와 스케줄러
 * 스레드(TenantContext 비어 GUC 미설정) 어디서 불러도 같다.
 */
@Repository
@RequiredArgsConstructor
public class HolidayRepository {
  /** 공공 API(KASI)에서 받아 넣은 행의 source 값. */
  public static final String SOURCE_KASI = "KASI";

  private final DSLContext dsl;

  /** 양끝을 포함한 기간의 공휴일을 날짜·이름 순으로 돌려준다. */
  @Transactional(readOnly = true)
  public List<Holiday> findBetween(LocalDate from, LocalDate to) {
    return dsl.select(PUBLIC_HOLIDAY.HOLIDAY_DATE, PUBLIC_HOLIDAY.NAME, PUBLIC_HOLIDAY.KIND)
        .from(PUBLIC_HOLIDAY)
        .where(PUBLIC_HOLIDAY.HOLIDAY_DATE.between(from, to))
        .orderBy(PUBLIC_HOLIDAY.HOLIDAY_DATE, NameOrder.key(PUBLIC_HOLIDAY.NAME).asc())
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

  /**
   * 기간 안 공휴일 요약(WP-3037 — 설정 › 휴무일 화면의 올해 요약).
   *
   * @param count 기간 안 공휴일 날짜 수(같은 날 공휴일이 둘이어도 하루)
   * @param latestRefreshedAt KASI 출처 행의 가장 늦은 입력 시각(없으면 null) — DEFAULT(기본 표) 행은 마이그레이션 시각이라 갱신
   *     시각으로 보이면 안 되므로 뺀다
   */
  public record Summary(int count, OffsetDateTime latestRefreshedAt) {}

  /** 기간 안 공휴일 날짜 수와 공공 API(KASI) 마지막 갱신 시각을 한 번에 구한다. */
  @Transactional(readOnly = true)
  public Summary summarizeBetween(LocalDate from, LocalDate to) {
    return dsl.select(
            // 한 날짜에 공휴일이 둘(같은 날 두 명절)이어도 「올해 공휴일 N일」은 하루로 센다.
            DSL.countDistinct(PUBLIC_HOLIDAY.HOLIDAY_DATE),
            DSL.max(PUBLIC_HOLIDAY.UPDATED_AT).filterWhere(PUBLIC_HOLIDAY.SOURCE.eq(SOURCE_KASI)))
        .from(PUBLIC_HOLIDAY)
        .where(PUBLIC_HOLIDAY.HOLIDAY_DATE.between(from, to))
        .fetchSingle(r -> new Summary(r.value1(), r.value2()));
  }

  /** 기간 안에 공휴일 행이 하나라도 있는지(행을 읽지 않고 존재만 본다). */
  @Transactional(readOnly = true)
  public boolean existsBetween(LocalDate from, LocalDate to) {
    return dsl.fetchExists(PUBLIC_HOLIDAY, PUBLIC_HOLIDAY.HOLIDAY_DATE.between(from, to));
  }
}
