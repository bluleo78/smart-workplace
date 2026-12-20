package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.PUBLIC_HOLIDAY;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.dto.HolidayKind;
import com.workplace.support.IntegrationTestBase;
import java.time.LocalDate;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** 공휴일 표 기본 데이터와 저장소 동작. 다른 테스트가 시드에 기대므로 바꾼 해는 끝에 기본 행으로 되돌린다. */
class HolidayRepositoryTest extends IntegrationTestBase {
  @Autowired HolidayRepository repo;
  @Autowired DSLContext dsl;

  /** 2027 을 마이그레이션 기본 행으로 되돌린다. */
  @AfterEach
  void restoreDefault2027() {
    repo.replaceYear(2027, HolidaySeed.DEFAULT_2027, "DEFAULT");
  }

  private static Holiday h(String date, String name, HolidayKind kind) {
    return new Holiday(LocalDate.parse(date), name, kind);
  }

  private int count(int year) {
    return dsl.fetchCount(
        PUBLIC_HOLIDAY,
        PUBLIC_HOLIDAY.HOLIDAY_DATE.between(LocalDate.of(year, 1, 1), LocalDate.of(year, 12, 31)));
  }

  @Test
  void seed_2026December_hasChristmas() {
    assertThat(repo.findBetween(LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 31)))
        .containsExactly(h("2026-12-25", "성탄절", HolidayKind.PUBLIC));
  }

  @Test
  void seed_substituteName() {
    LocalDate d = LocalDate.of(2027, 2, 9);
    assertThat(repo.findBetween(d, d))
        .containsExactly(h("2027-02-09", "대체공휴일(설날)", HolidayKind.SUBSTITUTE));
  }

  @Test
  void seed_laborAndConstitutionDay() {
    assertThat(repo.findBetween(LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 1)))
        .containsExactly(h("2026-05-01", "노동절", HolidayKind.PUBLIC));
    assertThat(repo.findBetween(LocalDate.of(2027, 7, 19), LocalDate.of(2027, 7, 19)))
        .containsExactly(h("2027-07-19", "대체공휴일(제헌절)", HolidayKind.SUBSTITUTE));
  }

  /** 한 날짜에 공휴일이 둘이어도 올해 공휴일 「일」 수는 하루로 센다. */
  @Test
  void summarizeBetween_countsDistinctDates() {
    repo.replaceYear(
        2027,
        List.of(
            h("2027-05-05", "어린이날", HolidayKind.PUBLIC),
            h("2027-05-05", "부처님오신날", HolidayKind.PUBLIC),
            h("2027-06-06", "현충일", HolidayKind.PUBLIC)),
        "KASI");

    var summary = repo.summarizeBetween(LocalDate.of(2027, 1, 1), LocalDate.of(2027, 12, 31));
    assertThat(summary.count()).isEqualTo(2);
  }

  @Test
  void seed_counts() {
    assertThat(count(2026)).isEqualTo(22);
    assertThat(count(2027)).isEqualTo(24);
  }

  @Test
  void replaceYear_replacesOnlyThatYear() {
    repo.replaceYear(2027, List.of(h("2027-03-03", "임시공휴일", HolidayKind.TEMPORARY)), "KASI");

    assertThat(repo.findBetween(LocalDate.of(2027, 1, 1), LocalDate.of(2027, 12, 31)))
        .containsExactly(h("2027-03-03", "임시공휴일", HolidayKind.TEMPORARY));
    assertThat(count(2026)).isEqualTo(22);
  }

  @Test
  void samePk_twoNamesSameDay() {
    repo.replaceYear(
        2027,
        List.of(
            h("2027-05-05", "어린이날", HolidayKind.PUBLIC),
            h("2027-05-05", "부처님오신날", HolidayKind.PUBLIC)),
        "KASI");

    LocalDate d = LocalDate.of(2027, 5, 5);
    assertThat(repo.existsOn(d)).isTrue();
    assertThat(repo.findBetween(d, d)).hasSize(2);
  }
}
