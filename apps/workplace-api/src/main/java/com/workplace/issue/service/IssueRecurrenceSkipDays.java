package com.workplace.issue.service;

import com.workplace.calendar.dto.Holiday;
import com.workplace.calendar.service.CompanyHolidayService;
import com.workplace.calendar.service.HolidayService;
import com.workplace.issue.dto.IssueRecurrenceRow;
import java.time.Instant;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * 실행 일정이 건너뛸 날의 판정(WP-3036) — 한 곳에서 정한다. 건너뛸 날은 공휴일({@link HolidayService} — 전역 공휴일 표)과 회사 휴무일의
 * 합이다. 회사 휴무일은 관리자가 등록한 워크스페이스별 휴무일이다({@link CompanyHolidayService}, WP-3037). 같은 날 둘 다면 공휴일이 이긴다(글
 * 머리가 「공휴일 건너뜀」).
 *
 * <p>이슈 모듈이 calendar.service 를 읽는 선례는 {@link com.workplace.calendar.service.RecurrenceExpander} 를
 * 쓰는 {@link IssueRecurrenceRules} 와 같다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class IssueRecurrenceSkipDays {

  /** 건너뛸 날의 종류 — 글 머리를 가른다. */
  public enum Kind {
    /** 공휴일(대체·임시 공휴일 포함). */
    HOLIDAY,
    /** 회사 휴무일. */
    COMPANY
  }

  /**
   * 건너뛸 날 하나.
   *
   * @param name 이름 — 같은 날 공휴일이 여럿이면 {@code ·} 로 이은 이름
   */
  public record SkipDay(Kind kind, String name) {}

  /** 표시용 다음 실행 계산이 한 번에 읽는 공휴일 기간(일) — {@code HolidayService} 의 조회 상한(366일)에 맞춘다. */
  static final int WINDOW_DAYS = 366;

  private final HolidayService holidayService;
  private final CompanyHolidayService companyHolidayService;
  private final IssueRecurrenceRules rules;

  /**
   * 그 날짜가 건너뛸 날이면 그 날의 정보. 공휴일 표는 호출 때마다 읽으므로 저장 뒤 바뀐 표도 반영한다. 공휴일 조회가 실패해도 실행·표시를 막지 않는다 — 실패하면
   * 경고만 남기고 건너뛸 날이 아닌 것으로 본다(회차는 평소처럼 돌고 화면은 저장값을 보인다).
   */
  public Optional<SkipDay> findSafely(LocalDate date) {
    try {
      return Optional.ofNullable(findBetween(date, date).get(date));
    } catch (RuntimeException e) {
      log.warn("[recurrence] 공휴일 조회 실패 — 건너뛸 날이 아닌 것으로 본다. date={}", date, e);
      return Optional.empty();
    }
  }

  /** 양끝을 포함한 기간의 건너뛸 날(날짜 순). 기간은 {@value #WINDOW_DAYS}일 이하여야 한다. */
  public Map<LocalDate, SkipDay> findBetween(LocalDate from, LocalDate to) {
    Map<LocalDate, Set<String>> names = new LinkedHashMap<>();
    for (Holiday h : holidayService.list(from, to)) {
      names.computeIfAbsent(h.date(), d -> new LinkedHashSet<>()).add(displayName(h.name()));
    }
    Map<LocalDate, SkipDay> days = new LinkedHashMap<>();
    names.forEach((d, n) -> days.put(d, new SkipDay(Kind.HOLIDAY, String.join("·", n))));
    // 회사 휴무일(WP-3037) — 공휴일이 없는 날만 putIfAbsent 로 넣어 같은 날이면 공휴일이 이긴다.
    companyHolidayService
        .between(from, to)
        .forEach((d, n) -> days.putIfAbsent(d, new SkipDay(Kind.COMPANY, String.join("·", n))));
    return days;
  }

  /** 표시용 이름 — 끝의 괄호 한 덩이를 뗀다(「대체공휴일(설날)」 → 「대체공휴일」). 괄호만 있는 이름은 그대로 둔다. */
  static String displayName(String name) {
    String stripped = name.replaceFirst("\\s*\\([^()]*\\)$", "");
    return stripped.isBlank() ? name : stripped;
  }

  /** from 날짜부터 {@value #WINDOW_DAYS}일 안의 건너뛸 날을 한 번 읽어 두고 판정하는 술어 — 다음 실행 계산이 날짜마다 표를 읽지 않게 한다. */
  public Predicate<LocalDate> predicateFrom(LocalDate from) {
    Map<LocalDate, SkipDay> days = findBetween(from, from.plusDays(WINDOW_DAYS));
    return days::containsKey;
  }

  /**
   * 화면·AI 작업에 보일 다음 실행 — 건너뛰기를 켠 일정이면 저장된 다음 회차({@code next_run_at})가 건너뛸 날일 때 그 뒤 첫 건너뛰지 않는 회차로
   * 바꾼다. 실행 직전 규칙({@code IssueRecurrenceService#runOne} — 회차 날짜가 건너뛸 날이면 늦은 회차도 실행하지 않는다)과 같다. 끈
   * 일정·다음 회차가 없는 일정은 저장값 그대로다.
   */
  public Instant displayNext(IssueRecurrenceRow row) {
    Instant stored = row.nextRunAt();
    if (stored == null || !row.skipHolidays()) return stored;
    return displayNext(row.rrule(), row.runTime(), stored);
  }

  /** 저장된 다음 회차(stored)를 건너뛸 날을 뺀 실제 다음 실행으로. */
  public Instant displayNext(String rrule, java.time.LocalTime runTime, Instant stored) {
    if (stored == null) return null;
    LocalDate date = stored.atZone(IssueRecurrenceRules.KST).toLocalDate();
    try {
      // 공휴일은 저장된 회차 날짜부터 한 번만 읽어 판정과 다음 회차 찾기에 함께 쓴다.
      Predicate<LocalDate> skip = predicateFrom(date);
      if (!skip.test(date)) return stored;
      return rules.nextRunAfter(rrule, runTime, stored, skip);
    } catch (RuntimeException e) {
      log.warn("[recurrence] 공휴일 기간 조회 실패 — 저장값을 그대로 보인다. date={}", date, e);
      return stored;
    }
  }
}
