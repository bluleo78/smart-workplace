package com.workplace.issue.service;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.CHAT_MESSAGE;
import static com.workplace.jooq.Tables.CHAT_THREAD;
import static com.workplace.jooq.Tables.ISSUE_RECURRENCE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;

import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.calendar.dto.CompanyHolidayRequest;
import com.workplace.calendar.service.CompanyHolidayService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueRecurrenceRequest;
import com.workplace.issue.outbound.IssueDomainEvents.IssueRecurringRunEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;

/**
 * 실행 일정의 「공휴일·회사 휴무일 건너뛰기」(WP-3036) 통합 테스트 — 건너뛴 다음 회차 계산, 저장값(켬·끔·한 번만·직접 실행), 실행 직전 건너뛰기(글 하나·실행
 * 없음·다음 회차 이동), 응답의 건너뛴 다음 실행.
 *
 * <p>공휴일은 마이그레이션 기본 표를 쓴다 — 2027-02-08(월, 설날)·02-09(화, 대체공휴일(설날)), 2027-03-01(월, 삼일절).
 */
@Transactional
@RecordApplicationEvents
class IssueRecurrenceSkipHolidaysTest extends IntegrationTestBase {

  private static final String WEEKDAYS = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
  private static final String EVERY_2H_ALL_DAYS =
      "FREQ=HOURLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR,SA,SU;UNTILTIME=18:00";
  private static final LocalTime NINE = LocalTime.of(9, 0);

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueService issueService;
  @Autowired IssueAssigneeRepository assigneeRepository;
  @Autowired PersonalAssistantRepository personalAssistantRepository;
  @Autowired AiAgentCredentialService credentialService;
  @Autowired IssueRecurrenceService recurrenceService;
  @Autowired IssueRecurrenceRules rules;
  @Autowired ApplicationEvents events;
  @Autowired CompanyHolidayService companyHolidayService;

  /** 공휴일 기간 조회 실패를 심기 위한 감시 — 평소에는 실제 판정을 그대로 부른다. */
  @MockitoSpyBean IssueRecurrenceSkipDays skipDaysSpy;

  private long owner;
  private long agent;
  private String key;
  private long issueId;
  private int number;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, owner, "USER");
    agent = withMembership(TestFixtures.createAgentWithToken(dsl, credentialService, owner));
    personalAssistantRepository.setAgentId(owner, agent);
    var project =
        projectService.create(owner, new CreateProjectRequest(null, "개인", null, "PERSONAL"));
    key = project.key();
    projectMemberRepository.insert(project.id(), agent, "MEMBER");
    var issue =
        issueService.create(
            owner,
            key,
            new CreateIssueRequest("새 메일 확인", "새 메일을 확인해 줘", null, null, null, null, null, null));
    issueId = issue.id();
    number = issue.number();
    assigneeRepository.add(issueId, agent, owner);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  // ───────────────────────────── 규칙 계산 ─────────────────────────────

  @Test
  void 평일_일정은_건너뛸_날을_빼고_다음_회차를_찾는다() {
    Set<LocalDate> skip = Set.of(LocalDate.of(2027, 2, 8), LocalDate.of(2027, 2, 9));
    assertThat(rules.nextRunAfter(WEEKDAYS, NINE, kst("2027-02-05T09:00"), skip::contains))
        .isEqualTo(kst("2027-02-10T09:00"));
  }

  @Test
  void 매월_일정은_건너뛴_달을_넘겨_다음_달로_간다() {
    assertThat(
            rules.nextRunAfter(
                "FREQ=MONTHLY;BYMONTHDAY=1",
                NINE,
                kst("2026-12-01T09:00"),
                d -> d.equals(LocalDate.of(2027, 1, 1))))
        .isEqualTo(kst("2027-02-01T09:00"));
  }

  @Test
  void 몇시간마다_일정은_건너뛴_날의_회차를_모두_빼고_다음_날_첫_회차로_간다() {
    assertThat(
            rules.nextRunAfter(
                EVERY_2H_ALL_DAYS,
                NINE,
                kst("2027-02-07T18:00"),
                d -> d.equals(LocalDate.of(2027, 2, 8))))
        .isEqualTo(kst("2027-02-09T09:00"));
  }

  @Test
  void 늘_건너뛰면_상한을_넘어_null_이다() {
    assertThat(rules.nextRunAfter("FREQ=DAILY", NINE, kst("2027-02-05T09:00"), d -> true)).isNull();
  }

  // ───────────────────────────── 저장 ─────────────────────────────

  @Test
  void 켠_값은_저장되고_조회된다_생략하면_끈다() {
    var on = recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    assertThat(on.skipHolidays()).isTrue();
    assertThat(recurrenceService.get(owner, key, number).orElseThrow().skipHolidays()).isTrue();
    assertThat(row(ISSUE_RECURRENCE.SKIP_HOLIDAYS)).isTrue();

    var off =
        recurrenceService.save(owner, key, number, new IssueRecurrenceRequest(WEEKDAYS, "09:00"));
    assertThat(off.skipHolidays()).isFalse();
    assertThat(row(ISSUE_RECURRENCE.SKIP_HOLIDAYS)).isFalse();
  }

  @Test
  void 한번만과_직접실행은_켜도_끈_채로_저장한다() {
    var manual = recurrenceService.save(owner, key, number, req("FREQ=MANUAL", true));
    assertThat(manual.skipHolidays()).isFalse();
    var once = recurrenceService.save(owner, key, number, req("FREQ=ONCE", true));
    assertThat(once.skipHolidays()).isFalse();
    assertThat(row(ISSUE_RECURRENCE.SKIP_HOLIDAYS)).isFalse();
  }

  @Test
  void 응답의_다음_실행은_켜면_건너뛴_값_끄면_원래_값이다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    setNextRunAt(kst("2027-02-08T09:00"));
    assertThat(recurrenceService.get(owner, key, number).orElseThrow().nextRunAt())
        .isEqualTo(kst("2027-02-10T09:00"));
    recurrenceService.save(owner, key, number, req(WEEKDAYS, false));
    setNextRunAt(kst("2027-02-08T09:00"));
    assertThat(recurrenceService.get(owner, key, number).orElseThrow().nextRunAt())
        .isEqualTo(kst("2027-02-08T09:00"));
  }

  // ───────────────────────────── 실행 직전 건너뛰기 ─────────────────────────────

  @Test
  void 공휴일_회차는_실행_없이_글을_남기고_다음_회차로_넘어간다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    int runCount = row(ISSUE_RECURRENCE.RUN_COUNT);
    setNextRunAt(kst("2027-02-08T09:00"));

    assertThat(recurrenceService.runDue(kst("2027-02-08T09:01"))).isZero();

    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
    assertThat(messages()).containsExactly("공휴일 건너뜀(설날) — 다음 실행 2월 10일(수) 09:00");
    // 저장하는 다음 회차는 원래 계산(그날 뒤 첫 회차) — 이튿날도 스케줄러가 깨어 글을 남긴다.
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-09T09:00"));
    assertThat(row(ISSUE_RECURRENCE.RUN_COUNT)).isEqualTo(runCount);
    assertThat(row(ISSUE_RECURRENCE.PENDING_RUN_ID)).isNull();
    assertThat(row(ISSUE_RECURRENCE.CONSECUTIVE_FAILURES)).isZero();
    assertThat(row(ISSUE_RECURRENCE.LAST_RUN_AT)).isNull();
    var work =
        dsl.select(AGENT_WORK.STATE, AGENT_WORK.NEXT_RUN_AT)
            .from(AGENT_WORK)
            .where(AGENT_WORK.ISSUE_ID.eq(issueId))
            .and(AGENT_WORK.ENDED_AT.isNull())
            .fetchOne();
    assertThat(work.get(AGENT_WORK.STATE)).isEqualTo("SCHEDULED");
    assertThat(work.get(AGENT_WORK.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-10T09:00"));
  }

  @Test
  void 멈춘_사이_지나간_공휴일_회차는_실행도_글도_없이_넘기고_놓친_평일_회차는_늦게_한_번_돈다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    setNextRunAt(kst("2027-02-08T09:00"));

    // 서버가 설 연휴 내내 멈췄다 평일에 깨어난 경우 — 회차 날짜(2/8)는 오늘(2/10)이 아니지만 공휴일 회차는 돌지 않는다.
    assertThat(recurrenceService.runDue(kst("2027-02-10T10:00"))).isZero();

    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
    assertThat(messages()).isEmpty();
    // 지난 2/9(대체공휴일)도 글 없이 넘기고, 놓친 2/10 09:00 평일 회차는 지금 이후로 당기지 않는다 — 사라지지 않게(WP-3036 리뷰 후속).
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-10T09:00"));
    // 다음 확인에서 늦은 회차로 한 번 돌고, 그다음은 지금 이후 첫 회차(2/11)다.
    assertThat(recurrenceService.runDue(kst("2027-02-10T10:01"))).isEqualTo(1);
    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).hasSize(1);
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-11T09:00"));
  }

  @Test
  void 지난_건너뛸_날이_여럿이면_한_번에_넘기고_첫_평일_회차를_남긴다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    // 2/10(수)를 회사 행사 임시공휴일로 — 2/8·2/9·2/10 이 모두 건너뛸 날이다.
    dsl.execute(
        "insert into public_holiday (holiday_date, name, kind, source) values"
            + " (date '2027-02-10', '임시공휴일', 'TEMPORARY', 'KASI')");
    setNextRunAt(kst("2027-02-08T09:00"));

    // 2/12(금) 10:00 에 깨어남 — 지난 2/9·2/10 은 글 없이 넘기고, 놓친 2/11(목) 회차를 늦은 회차로 남긴다.
    Instant wake = kst("2027-02-12T10:00");
    assertThat(recurrenceService.runDue(wake)).isZero();
    assertThat(messages()).isEmpty();
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-11T09:00"));
    // AI 작업의 다음 실행은 지난 2/11 이 아니라 곧(지금) 돈다고 보인다.
    var work =
        dsl.select(AGENT_WORK.NEXT_RUN_AT)
            .from(AGENT_WORK)
            .where(AGENT_WORK.ISSUE_ID.eq(issueId))
            .and(AGENT_WORK.ENDED_AT.isNull())
            .fetchOne(AGENT_WORK.NEXT_RUN_AT);
    assertThat(work.toInstant()).isEqualTo(wake);
  }

  @Test
  void 공휴일_표를_못_읽으면_지난_회차를_되살리지_않고_지금_이후로_넘긴다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    setNextRunAt(kst("2027-02-08T09:00"));
    // 실행 직전 판정(하루 조회)은 되지만 지난 날을 넘길 때 읽는 기간 조회만 실패하는 경우.
    doThrow(new IllegalStateException("holiday down")).when(skipDaysSpy).predicateFrom(any());

    assertThat(recurrenceService.runDue(kst("2027-02-10T10:00"))).isZero();

    // 2/9(대체공휴일)가 건너뛸 날인지 알 수 없으니 되살리지 않는다 — 지금 이후 첫 회차(2/11).
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-11T09:00"));
    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
  }

  @Test
  void 멈췄다_깨어난_날이_건너뛸_날이면_그날_글은_남긴다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    setNextRunAt(kst("2027-02-08T09:00"));

    // 2/8(설날) 회차를 놓치고 2/9(대체공휴일) 10:00 에 깨어남 — 지난 2/8 은 조용히 넘기되 오늘 2/9 회차는 남겨 그날 글을 쓴다.
    assertThat(recurrenceService.runDue(kst("2027-02-09T10:00"))).isZero();
    assertThat(messages()).isEmpty();
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-09T09:00"));

    assertThat(recurrenceService.runDue(kst("2027-02-09T10:01"))).isZero();
    assertThat(messages()).containsExactly("공휴일 건너뜀(대체공휴일) — 다음 실행 2월 10일(수) 09:00");
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-10T09:00"));
    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
  }

  @Test
  void 공휴일_밤_회차가_자정을_넘겨_늦게_잡혀도_실행도_글도_없다() {
    recurrenceService.save(owner, key, number, req("FREQ=DAILY", true));
    setNextRunAt(kst("2027-03-01T23:55"));

    // 삼일절 23:55 회차를 이튿날 00:01 에 집어도 회차 날짜는 공휴일이다.
    assertThat(recurrenceService.runDue(kst("2027-03-02T00:01"))).isZero();

    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
    assertThat(messages()).isEmpty();
  }

  @Test
  void 연휴_이틀은_각각_글_하나씩이고_다음_실행은_연휴_다음_날이다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    setNextRunAt(kst("2027-02-08T09:00"));
    recurrenceService.runDue(kst("2027-02-08T09:01"));
    recurrenceService.runDue(kst("2027-02-09T09:01"));

    assertThat(messages())
        .containsExactly(
            "공휴일 건너뜀(설날) — 다음 실행 2월 10일(수) 09:00", "공휴일 건너뜀(대체공휴일) — 다음 실행 2월 10일(수) 09:00");
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-10T09:00"));
    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
    // 연휴가 끝난 날은 지금처럼 돈다.
    assertThat(recurrenceService.runDue(kst("2027-02-10T09:01"))).isEqualTo(1);
  }

  @Test
  void 몇시간마다_일정은_공휴일_하루에_글_하나_실행_영회() {
    recurrenceService.save(owner, key, number, req(EVERY_2H_ALL_DAYS, true));
    setNextRunAt(kst("2027-03-01T09:00"));

    assertThat(recurrenceService.runDue(kst("2027-03-01T09:01"))).isZero();
    // 같은 날 뒤 시각에 다시 돌려도 다음 회차는 이미 이튿날이라 글이 늘지 않는다.
    assertThat(recurrenceService.runDue(kst("2027-03-01T11:01"))).isZero();

    assertThat(messages()).containsExactly("공휴일 건너뜀(삼일절) — 다음 실행 3월 2일(화) 09:00");
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-03-02T09:00"));
    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
  }

  @Test
  void 끈_일정은_공휴일에도_돈다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, false));
    setNextRunAt(kst("2027-02-08T09:00"));

    assertThat(recurrenceService.runDue(kst("2027-02-08T09:01"))).isEqualTo(1);
    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).hasSize(1);
    assertThat(messages()).isEmpty();
  }

  @Test
  void 저장_뒤_생긴_공휴일도_실행_직전에_다시_확인해_건너뛴다() {
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    // 2027-04-05(월)는 기본 표에 없다 — 저장 뒤 임시공휴일이 생긴 상황.
    dsl.execute(
        "insert into public_holiday (holiday_date, name, kind, source) values"
            + " (date '2027-04-05', '임시공휴일', 'TEMPORARY', 'KASI')");
    setNextRunAt(kst("2027-04-05T09:00"));

    assertThat(recurrenceService.runDue(kst("2027-04-05T09:01"))).isZero();
    assertThat(messages()).containsExactly("공휴일 건너뜀(임시공휴일) — 다음 실행 4월 6일(화) 09:00");
  }

  // ───────────────────────── 회사 휴무일(WP-3037) ─────────────────────────

  @Test
  void 회사_휴무일_회차는_실행_없이_회사_휴무일_건너뜀_글을_남긴다() {
    // 2027-02-04(목) 창립기념일 — 매년 반복. 공휴일 표에는 없는 평일이다.
    companyHolidayService.add(
        owner, new CompanyHolidayRequest(LocalDate.of(2027, 2, 4), "창립기념일", true));
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    setNextRunAt(kst("2027-02-04T09:00"));

    assertThat(recurrenceService.runDue(kst("2027-02-04T09:01"))).isZero();

    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).isEmpty();
    assertThat(messages()).containsExactly("회사 휴무일 건너뜀(창립기념일) — 다음 실행 2월 5일(금) 09:00");
    assertThat(row(ISSUE_RECURRENCE.NEXT_RUN_AT).toInstant()).isEqualTo(kst("2027-02-05T09:00"));
  }

  @Test
  void 매년_반복_회사_휴무일은_다음_해도_건너뛴다() {
    companyHolidayService.add(
        owner, new CompanyHolidayRequest(LocalDate.of(2027, 2, 4), "창립기념일", true));

    var days = skipDaysSpy.findBetween(LocalDate.of(2028, 2, 1), LocalDate.of(2028, 2, 10));

    // 2028-02-04(금) — 같은 월·일.
    assertThat(days.get(LocalDate.of(2028, 2, 4)))
        .isEqualTo(
            new IssueRecurrenceSkipDays.SkipDay(IssueRecurrenceSkipDays.Kind.COMPANY, "창립기념일"));
  }

  @Test
  void 회사_휴무일을_지우면_다시_돈다() {
    var created =
        companyHolidayService.add(
            owner, new CompanyHolidayRequest(LocalDate.of(2027, 2, 4), "창립기념일", false));
    recurrenceService.save(owner, key, number, req(WEEKDAYS, true));
    companyHolidayService.delete(owner, created.id());
    setNextRunAt(kst("2027-02-04T09:00"));

    assertThat(recurrenceService.runDue(kst("2027-02-04T09:01"))).isEqualTo(1);
    assertThat(events.stream(IssueRecurringRunEvent.class).toList()).hasSize(1);
    assertThat(messages()).isEmpty();
  }

  @Test
  void 공휴일과_겹치면_공휴일_글이다() {
    // 2027-03-01(월)은 삼일절 — 같은 날 회사 휴무일을 등록해도 공휴일이 이긴다.
    companyHolidayService.add(
        owner, new CompanyHolidayRequest(LocalDate.of(2027, 3, 1), "회사 쉬는 날", false));

    var day = skipDaysSpy.findBetween(LocalDate.of(2027, 3, 1), LocalDate.of(2027, 3, 1));

    assertThat(day.get(LocalDate.of(2027, 3, 1)).kind())
        .isEqualTo(IssueRecurrenceSkipDays.Kind.HOLIDAY);
    assertThat(day.get(LocalDate.of(2027, 3, 1)).name()).isEqualTo("삼일절");
  }

  // ───────────────────────────── 도우미 ─────────────────────────────

  private IssueRecurrenceRequest req(String rrule, boolean skip) {
    return new IssueRecurrenceRequest(rrule, "09:00", null, skip);
  }

  private static Instant kst(String local) {
    return LocalDateTime.parse(local).atZone(IssueRecurrenceRules.KST).toInstant();
  }

  private void setNextRunAt(Instant at) {
    dsl.update(ISSUE_RECURRENCE)
        .set(ISSUE_RECURRENCE.NEXT_RUN_AT, at.atOffset(ZoneOffset.UTC))
        .where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId))
        .execute();
  }

  private <T> T row(org.jooq.Field<T> field) {
    return dsl.select(field)
        .from(ISSUE_RECURRENCE)
        .where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId))
        .fetchOne(field);
  }

  /** 이 이슈 챗에 담당 AI 가 남긴 글(작성 순). */
  private List<String> messages() {
    return dsl.select(CHAT_MESSAGE.BODY)
        .from(CHAT_MESSAGE)
        .join(CHAT_THREAD)
        .on(CHAT_THREAD.ID.eq(CHAT_MESSAGE.THREAD_ID))
        .where(CHAT_THREAD.ISSUE_ID.eq(issueId))
        .and(CHAT_MESSAGE.AUTHOR_ID.eq(agent))
        .orderBy(CHAT_MESSAGE.ID)
        .fetch(CHAT_MESSAGE.BODY);
  }
}
