package com.workplace.calendar.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.calendar.dto.CompanyHoliday;
import com.workplace.calendar.dto.CompanyHolidayDayResponse;
import com.workplace.calendar.dto.CompanyHolidayRequest;
import com.workplace.calendar.dto.HolidaySettingsResponse;
import com.workplace.calendar.exception.CompanyHolidayDuplicateException;
import com.workplace.calendar.exception.CompanyHolidayNotFoundException;
import com.workplace.calendar.exception.HolidayRangeInvalidException;
import com.workplace.calendar.repository.CompanyHolidayRepository;
import com.workplace.calendar.repository.HolidayRepository;
import com.workplace.global.util.InvisibleChars;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.LocalDate;
import java.time.Year;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 회사 휴무일 서비스(WP-3037) — 관리자의 추가·삭제·목록과, 실행 일정의 건너뛰기가 쓰는 기간 전개({@link #between}).
 *
 * <p>휴무일은 일회(그 날짜 하루)와 매년 반복(월·일)이 있다. 같은 날이 두 번 등록되지 않게 같은 날짜뿐 아니라 매년 행과 월·일이 같은 행도 중복으로 본다.
 */
@Service
@RequiredArgsConstructor
public class CompanyHolidayService {

  private static final ZoneId KST = ZoneId.of("Asia/Seoul");

  private static final String AUDIT_RESOURCE = "company_holiday";

  /** 휴무일 이름 최대 길이(앞뒤 공백을 뗀 뒤) — 열 길이와 같다. */
  private static final int NAME_MAX = 50;

  private final CompanyHolidayRepository repository;
  private final HolidayRepository publicHolidayRepository;
  private final AuditLogService auditLogService;
  private final UserRepository userRepository;

  /** 설정 화면용 — 올해(KST) 공휴일 건수·마지막 갱신 시각과 회사 휴무일 목록. */
  public HolidaySettingsResponse settings() {
    int year = LocalDate.now(KST).getYear();
    LocalDate from = LocalDate.of(year, 1, 1);
    LocalDate to = LocalDate.of(year, 12, 31);
    var summary = publicHolidayRepository.summarizeBetween(from, to);
    var refreshed = summary.latestRefreshedAt();
    return new HolidaySettingsResponse(
        summary.count(), refreshed == null ? null : refreshed.toInstant(), repository.findAll());
  }

  /**
   * 회사 휴무일을 추가한다. 같은 날짜이거나 월·일이 같고 둘 중 하나가 매년 반복이면 중복이다.
   *
   * @throws CompanyHolidayDuplicateException 이미 있는 휴무일
   */
  @Transactional
  public CompanyHoliday add(long actorId, CompanyHolidayRequest req) {
    // 길이·빈칸 검사는 앞뒤 공백을 뗀 이름으로 한다 — 공백(전각 포함)만이거나 50자 넘으면 400.
    // strip() 이 못 떼는 줄바꿈 없는 공백(U+00A0)·보이지 않는 글자도 함께 뗀다. 길이는 열(VARCHAR)과 같게 코드 포인트로 센다.
    String name = InvisibleChars.stripEdges(req.name());
    if (name.isEmpty() || name.codePointCount(0, name.length()) > NAME_MAX) {
      throw new IllegalArgumentException("이름은 1~" + NAME_MAX + "자로 입력해 주세요");
    }
    // 월·일 중복 판정이 동시 요청에 엇갈리지 않게 워크스페이스 단위로 줄 세운 뒤 검사한다(트랜잭션 끝에 풀림).
    repository.lockTenantForAdd();
    for (CompanyHoliday existing : repository.findAll()) {
      if (conflicts(existing, req.date(), req.yearly())) {
        throw new CompanyHolidayDuplicateException();
      }
    }
    CompanyHoliday created;
    try {
      created = repository.insert(actorId, req.date(), name, req.yearly());
    } catch (DuplicateKeyException e) {
      // 이 표의 유일 제약은 (tenant_id, holiday_date) 하나뿐이라 유일 위반은 곧 같은 날짜 중복(409)이다.
      throw new CompanyHolidayDuplicateException();
    }
    audit(actorId, "COMPANY_HOLIDAY_CREATED", "회사 휴무일 추가", created);
    return created;
  }

  /** 회사 휴무일을 지운다 — 없으면(다른 워크스페이스 행 포함) 404. 실제로 한 행을 지웠을 때만 감사 로그를 남긴다. */
  @Transactional
  public void delete(long actorId, long id) {
    // 한 문장으로 지우며 지운 행을 돌려받는다 — 없거나 동시에 지워졌으면 404, 감사는 실제로 지운 행만 남긴다.
    CompanyHoliday row = repository.delete(id).orElseThrow(CompanyHolidayNotFoundException::new);
    audit(actorId, "COMPANY_HOLIDAY_DELETED", "회사 휴무일 삭제", row);
  }

  /**
   * 양끝을 포함한 기간의 회사 휴무일을 날짜별 이름 목록으로 돌려준다(날짜 순, 같은 날은 이름순). 일회 행은 기간 안 날짜만, 매년 행은 기간에 걸친 각 해의 같은
   * 월·일로 펼친다 — 12/20~다음 해 12/19 처럼 해를 넘는 기간이면 두 해 모두 나온다. 2/29 는 윤년에만 나온다.
   */
  public Map<LocalDate, List<String>> between(LocalDate from, LocalDate to) {
    Map<LocalDate, List<String>> days = new TreeMap<>();
    // 이름순으로 읽은 차례대로 담는다 — 매년 행과 일회 행이 섞여도 같은 날 이름이 이름순이 된다.
    for (CompanyHoliday h : repository.findAllByName()) {
      for (LocalDate d : candidateDates(h, from, to)) {
        if (!d.isBefore(from) && !d.isAfter(to)) {
          days.computeIfAbsent(d, x -> new ArrayList<>()).add(h.name());
        }
      }
    }
    return days;
  }

  /**
   * 구성원용 읽기(WP-3171) — {@link #between} 결과를 날짜순·날짜 안 이름순의 평평한 목록으로 돌려준다.
   *
   * @throws HolidayRangeInvalidException from 이 to 보다 늦거나 기간이 366일을 넘을 때(공휴일 조회와 같은 규칙)
   */
  @Transactional(readOnly = true)
  public List<CompanyHolidayDayResponse> listForMembers(LocalDate from, LocalDate to) {
    HolidayService.requireValidRange(from, to);
    List<CompanyHolidayDayResponse> result = new ArrayList<>();
    // between 이 이미 날짜순·이름순이다 — 자바로 다시 세우면 영문이 한글보다 앞선다.
    between(from, to)
        .forEach(
            (date, names) ->
                names.forEach(n -> result.add(new CompanyHolidayDayResponse(date, n))));
    return result;
  }

  /** 휴무일 한 건이 [from, to] 에 걸쳐 가질 수 있는 날짜 후보 — 매년은 걸친 각 해의 같은 월·일, 일회는 그 날짜. 기간 판정은 호출부가 한다. */
  private static List<LocalDate> candidateDates(CompanyHoliday h, LocalDate from, LocalDate to) {
    if (!h.yearly()) {
      return List.of(h.date());
    }
    List<LocalDate> dates = new ArrayList<>();
    for (int year = from.getYear(); year <= to.getYear(); year++) {
      // 2/29 는 평년에 없다 — 3/1 로 밀지 않고 그 해는 건너뛴다.
      if (h.date().getMonthValue() == 2 && h.date().getDayOfMonth() == 29 && !Year.isLeap(year)) {
        continue;
      }
      dates.add(LocalDate.of(year, h.date().getMonth(), h.date().getDayOfMonth()));
    }
    return dates;
  }

  /** 새 행(date, yearly)과 기존 행이 같은 날을 가리키는지. */
  private static boolean conflicts(CompanyHoliday existing, LocalDate date, boolean yearly) {
    if (existing.date().equals(date)) return true;
    boolean sameMonthDay =
        existing.date().getMonth() == date.getMonth()
            && existing.date().getDayOfMonth() == date.getDayOfMonth();
    return sameMonthDay && (existing.yearly() || yearly);
  }

  /** 감사 로그 한 줄 — 행위자 이름은 사용자 테이블에서 읽는다. */
  private void audit(long actorId, String actionType, String description, CompanyHoliday h) {
    String username = userRepository.findById(actorId).map(UserResponse::username).orElse("system");
    Map<String, Object> meta = new LinkedHashMap<>();
    meta.put("date", h.date().toString());
    meta.put("name", h.name());
    meta.put("yearly", h.yearly());
    auditLogService.log(
        actorId,
        username,
        actionType,
        AUDIT_RESOURCE,
        String.valueOf(h.id()),
        description,
        null,
        null,
        "SUCCESS",
        null,
        meta);
  }
}
