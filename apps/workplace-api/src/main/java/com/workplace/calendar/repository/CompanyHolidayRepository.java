package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.COMPANY_HOLIDAY;

import com.workplace.calendar.dto.CompanyHoliday;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.NameOrder;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.OrderField;
import org.jooq.Record;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 회사 휴무일 표(company_holiday) 접근(WP-3037). 표는 tenant_id·RLS 가 있어 요청 스레드의 테넌트 GUC 가 행을 걸러 준다 — 쿼리에
 * tenant 조건을 따로 쓰지 않고 INSERT 의 tenant_id 는 GUC 기본값에 맡긴다.
 */
@Repository
@RequiredArgsConstructor
public class CompanyHolidayRepository {
  /**
   * 회사 휴무일 추가 잠금 전용 classId — 2-인자 pg_advisory_xact_lock(classId, tenantId). 다른 잠금 classId 와 겹치지 않게
   * 따로 둔다.
   */
  private static final int ADD_LOCK_CLASS = 0x43484f4c; // "CHOL"

  private final DSLContext dsl;

  /**
   * 이 워크스페이스의 휴무일 추가를 한 줄로 세우는 트랜잭션 advisory 락. 월·일 중복 판정(읽기 후 쓰기)이 동시 요청에 엇갈려 같은 월·일이 두 번 들어가는 것을
   * 막는다(유일 제약은 같은 날짜만 막는다). 트랜잭션 안에서만 의미가 있고 커밋·롤백 때 풀린다.
   */
  public void lockTenantForAdd() {
    dsl.execute(
        "SELECT pg_advisory_xact_lock(?, ?)", ADD_LOCK_CLASS, (int) TenantContext.require());
  }

  /** 이 워크스페이스의 회사 휴무일 전부(날짜·id 순) — 관리자 목록·중복 판정용. 건수가 작아 서비스가 메모리에서 판정한다. */
  @Transactional(readOnly = true)
  public List<CompanyHoliday> findAll() {
    return fetchOrderedBy(COMPANY_HOLIDAY.HOLIDAY_DATE, COMPANY_HOLIDAY.ID);
  }

  /** 같은 행을 이름순(한글 먼저)·id 순으로 — 기간 전개가 날짜별 이름을 이 차례대로 담는다. */
  @Transactional(readOnly = true)
  public List<CompanyHoliday> findAllByName() {
    return fetchOrderedBy(NameOrder.key(COMPANY_HOLIDAY.NAME), COMPANY_HOLIDAY.ID);
  }

  /** 전체 조회 — 정렬만 다르다. */
  private List<CompanyHoliday> fetchOrderedBy(OrderField<?>... order) {
    return dsl.select(
            COMPANY_HOLIDAY.ID,
            COMPANY_HOLIDAY.HOLIDAY_DATE,
            COMPANY_HOLIDAY.NAME,
            COMPANY_HOLIDAY.YEARLY)
        .from(COMPANY_HOLIDAY)
        .orderBy(order)
        .fetch(CompanyHolidayRepository::toDto);
  }

  /** 한 건 추가하고 만들어진 행을 돌려준다(같은 날짜가 이미 있으면 유일 제약 위반 예외). */
  @Transactional
  public CompanyHoliday insert(long actorId, LocalDate date, String name, boolean yearly) {
    long id =
        dsl.insertInto(COMPANY_HOLIDAY)
            .set(COMPANY_HOLIDAY.HOLIDAY_DATE, date)
            .set(COMPANY_HOLIDAY.NAME, name)
            .set(COMPANY_HOLIDAY.YEARLY, yearly)
            .set(COMPANY_HOLIDAY.CREATED_BY, actorId)
            .returning(COMPANY_HOLIDAY.ID)
            .fetchOne()
            .getId();
    return new CompanyHoliday(id, date, name, yearly);
  }

  /** 한 건 지우고 지운 행을 돌려준다 — 없으면(다른 워크스페이스 행은 RLS 로 안 보인다) 빈 값. */
  @Transactional
  public Optional<CompanyHoliday> delete(long id) {
    return dsl.deleteFrom(COMPANY_HOLIDAY)
        .where(COMPANY_HOLIDAY.ID.eq(id))
        .returning(
            COMPANY_HOLIDAY.ID,
            COMPANY_HOLIDAY.HOLIDAY_DATE,
            COMPANY_HOLIDAY.NAME,
            COMPANY_HOLIDAY.YEARLY)
        .fetchOptional()
        .map(CompanyHolidayRepository::toDto);
  }

  /** 조회 행(id·날짜·이름·매년 여부) → DTO. 전체 조회·delete 가 같은 열을 읽는다. */
  private static CompanyHoliday toDto(Record r) {
    return new CompanyHoliday(
        r.get(COMPANY_HOLIDAY.ID),
        r.get(COMPANY_HOLIDAY.HOLIDAY_DATE),
        r.get(COMPANY_HOLIDAY.NAME),
        r.get(COMPANY_HOLIDAY.YEARLY));
  }
}
