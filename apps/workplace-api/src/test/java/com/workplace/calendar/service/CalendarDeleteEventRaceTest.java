package com.workplace.calendar.service;

import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.CalendarEventResponse;
import com.workplace.calendar.dto.CalendarRequest;
import com.workplace.calendar.dto.CalendarUserSettingUpdateRequest;
import com.workplace.calendar.dto.EditScope;
import com.workplace.calendar.exception.CalendarNotFoundException;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 캘린더 삭제와 일정 쓰기 경합(WP-2821) — 삭제는 일정을 기본 캘린더로 옮긴 뒤 캘린더 행을 지운다(ON DELETE CASCADE). 그 사이에 같은 캘린더로 일정이
 * 들어오면 201 을 받은 일정이 CASCADE 로 사라졌다. 삭제가 캘린더 행을 먼저 잠그고, 일정 쓰기는 같은 행을 KEY SHARE 로 잠가 서로 차례로 서야 한다.
 *
 * <p>커밋돼야 하는 흐름이라 롤백 격리 대신 @AfterEach 로 정리한다.
 */
class CalendarDeleteEventRaceTest extends IntegrationTestBase {

  @Autowired CalendarService calendarService;
  @Autowired CalendarEventService eventService;
  @Autowired CalendarUserSettingService settingService;

  private static final OffsetDateTime START = OffsetDateTime.parse("2026-12-25T09:00:00+09:00");

  private Long userId;
  private Long otherId;

  @AfterEach
  void cleanup() {
    for (Long id : new Long[] {userId, otherId}) {
      if (id == null) continue;
      long uid = id;
      cleanupInTenant(
          1L,
          () -> {
            baseDsl.deleteFrom(CALENDAR_EVENT).where(CALENDAR_EVENT.OWNER_ID.eq(uid)).execute();
            baseDsl.deleteFrom(CALENDAR).where(CALENDAR.OWNER_ID.eq(uid)).execute();
          });
      baseDsl.deleteFrom(USER).where(USER.ID.eq(uid)).execute();
    }
  }

  @Test
  void 삭제가_캘린더를_잡은_동안_같은_캘린더_일정_쓰기_잠금은_기다렸다가_404() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());

    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () -> calendarService.delete(uid, calendarId),
            () ->
                new TransactionTemplate(txManager)
                    .execute(
                        s -> {
                          calendarService.lockCalendarForEventWrite(uid, calendarId);
                          return null;
                        }));

    // 삭제가 커밋된 뒤에야 잠금이 풀려, 늦은 쓰기는 사라진 캘린더를 보고 404 가 된다(201 을 주고 지워지지 않는다).
    assertThat(late).isInstanceOf(CalendarNotFoundException.class);
    // 삭제는 그대로 커밋돼 캘린더 행이 사라졌다.
    assertThat(calendarExists(calendarId)).isFalse();
  }

  @Test
  void 일정_생성이_먼저_잡으면_삭제가_기다렸다가_새_일정도_기본_캘린더로_옮긴다() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long defaultId = inTenant(() -> calendarService.ensureDefault(uid));
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());
    AtomicLong createdId = new AtomicLong();

    // first 의 바깥 트랜잭션에 create 의 txTemplate 이 합류해, 일정 insert 뒤 커밋 전에 멈춘다.
    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () -> createdId.set(eventService.create(uid, req(calendarId)).id()),
            () -> {
              calendarService.delete(uid, calendarId);
              return null;
            });

    assertThat(late).isNull();
    // 삭제가 기다렸다가 새 일정까지 옮겼다 — 201 을 받은 일정이 사라지지 않는다.
    assertThat(eventCalendarId(createdId.get())).isEqualTo(defaultId);
    assertThat(calendarExists(calendarId)).isFalse();
  }

  @Test
  void 삭제가_먼저_잡으면_일정_생성은_404_이고_일정이_남지_않는다() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());

    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () -> calendarService.delete(uid, calendarId),
            () -> eventService.create(uid, req(calendarId)));

    assertThat(late).isInstanceOf(CalendarNotFoundException.class);
    assertThat(eventCount()).isZero();
  }

  @Test
  void 일정을_삭제중인_캘린더로_옮기는_수정은_404() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long defaultId = inTenant(() -> calendarService.ensureDefault(uid));
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());
    long eventId = inTenant(() -> eventService.create(uid, req(null)).id());

    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () -> calendarService.delete(uid, calendarId),
            () -> eventService.update(uid, eventId, req(calendarId), EditScope.ALL, null));

    assertThat(late).isInstanceOf(CalendarNotFoundException.class);
    assertThat(eventCalendarId(eventId)).isEqualTo(defaultId);
  }

  @Test
  void 같은_캘린더에_동시_생성은_서로_막히지_않는다() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());

    // first 가 create 후 커밋 전에 멈춘 동안(KEY SHARE 보유) second create 가 5초 안에 끝나야 한다 — 서로 공존한다.
    Object second =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> eventService.create(uid, req(calendarId)),
            () -> eventService.create(uid, req(calendarId)));

    assertThat(second).isInstanceOf(CalendarEventResponse.class);
    assertThat(eventCount()).isEqualTo(2);
  }

  @Test
  void 삭제와_같은_캘린더로_단일_일정을_수정해도_교착없이_기본_캘린더에_남는다() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long defaultId = inTenant(() -> calendarService.ensureDefault(uid));
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());
    long eventId = inTenant(() -> eventService.create(uid, req(calendarId)).id());

    // 삭제가 캘린더와 일정 행을 잡은 동안, 그 캘린더로 다시 저장하는 수정이 들어온다 — 같은 순서(캘린더 → 일정 행)로 잠가 교착이 없다.
    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () -> calendarService.delete(uid, calendarId),
            () -> eventService.update(uid, eventId, req(calendarId), EditScope.ALL, null));

    assertThat(late).isInstanceOf(CalendarNotFoundException.class);
    assertThat(eventCalendarId(eventId)).isEqualTo(defaultId);
    assertThat(calendarExists(calendarId)).isFalse();
  }

  @Test
  void 삭제와_반복_일정_이_회차_수정이_겹쳐도_교착없이_일정이_사라지지_않는다() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long defaultId = inTenant(() -> calendarService.ensureDefault(uid));
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());
    long masterId = inTenant(() -> eventService.create(uid, weeklyReq(calendarId)).id());

    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () -> calendarService.delete(uid, calendarId),
            () ->
                eventService.update(
                    uid, masterId, weeklyReq(null), EditScope.THIS, START.plusWeeks(1)));

    // 캘린더를 생략한 수정은 상속한 캘린더가 삭제돼도 404 가 아니다 — 마스터가 옮겨 간 기본 캘린더에서 성공한다.
    assertThat(late).isInstanceOf(CalendarEventResponse.class);
    assertThat(eventCount()).isEqualTo(2);
    assertThat(distinctEventCalendarIds()).containsExactly(defaultId);
    assertThat(eventCalendarId(masterId)).isEqualTo(defaultId);
    assertThat(calendarExists(calendarId)).isFalse();
  }

  @Test
  void 삭제중인_선호_캘린더로_캘린더를_생략한_생성은_기본_캘린더로_다시_해석된다() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long defaultId = inTenant(() -> calendarService.ensureDefault(uid));
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());
    inTenant(() -> settingService.update(uid, new CalendarUserSettingUpdateRequest(calendarId)));

    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () -> calendarService.delete(uid, calendarId),
            () -> eventService.create(uid, req(null)));

    // 선호 캘린더가 삭제돼도 404 가 아니라 Works(기본) 캘린더에 만들어진다.
    assertThat(late).isInstanceOf(CalendarEventResponse.class);
    assertThat(((CalendarEventResponse) late).calendarId()).isEqualTo(defaultId);
    assertThat(eventCalendarId(((CalendarEventResponse) late).id())).isEqualTo(defaultId);
    assertThat(calendarExists(calendarId)).isFalse();
  }

  @Test
  void 반복_일정_이_회차_수정이_먼저_잡으면_삭제가_기다렸다가_새_override_도_옮긴다() throws Exception {
    userId = TestFixtures.createHuman(baseDsl);
    long uid = userId;
    long defaultId = inTenant(() -> calendarService.ensureDefault(uid));
    long calendarId =
        inTenant(() -> calendarService.create(uid, new CalendarRequest("임시", "blue", null)).id());
    long masterId = inTenant(() -> eventService.create(uid, weeklyReq(calendarId)).id());

    Object late =
        RowLockWaits.race(
            txManager,
            1L,
            () ->
                eventService.update(
                    uid, masterId, weeklyReq(null), EditScope.THIS, START.plusWeeks(1)),
            () -> {
              calendarService.delete(uid, calendarId);
              return null;
            });

    assertThat(late).isNull();
    // 마스터 + 새로 생긴 override 가 모두 기본 캘린더로 옮겨졌다(CASCADE 로 지워지지 않는다).
    assertThat(eventCount()).isEqualTo(2);
    assertThat(distinctEventCalendarIds()).containsExactly(defaultId);
    assertThat(calendarExists(calendarId)).isFalse();
  }

  /** 매주 반복하는 일정 요청 — calendarId 가 null 이면 기존 캘린더를 상속한다. */
  private static CalendarEventRequest weeklyReq(Long calendarId) {
    return new CalendarEventRequest(
        "반복",
        null,
        START,
        START.plusHours(1),
        false,
        null,
        null,
        null,
        "FREQ=WEEKLY;COUNT=5",
        null,
        calendarId,
        null);
  }

  private List<Long> distinctEventCalendarIds() {
    long uid = userId;
    return inTenant(
        () ->
            baseDsl
                .selectDistinct(CALENDAR_EVENT.CALENDAR_ID)
                .from(CALENDAR_EVENT)
                .where(CALENDAR_EVENT.OWNER_ID.eq(uid))
                .fetch(CALENDAR_EVENT.CALENDAR_ID));
  }

  /** 제목·시각만 채운 요청 — calendarId 가 null 이면 기본 캘린더. */
  private static CalendarEventRequest req(Long calendarId) {
    return new CalendarEventRequest(
        "일정",
        null,
        START,
        START.plusHours(1),
        false,
        null,
        null,
        null,
        null,
        null,
        calendarId,
        null);
  }

  private long eventCount() {
    long uid = userId;
    return inTenant(
        () -> (long) baseDsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.OWNER_ID.eq(uid)));
  }

  private Long eventCalendarId(long eventId) {
    return inTenant(
        () ->
            baseDsl
                .select(CALENDAR_EVENT.CALENDAR_ID)
                .from(CALENDAR_EVENT)
                .where(CALENDAR_EVENT.ID.eq(eventId))
                .fetchOne(CALENDAR_EVENT.CALENDAR_ID));
  }

  private boolean calendarExists(long calendarId) {
    return inTenant(() -> baseDsl.fetchExists(CALENDAR, CALENDAR.ID.eq(calendarId)));
  }

  @Test
  void 남의_캘린더는_일정_쓰기_잠금에서_404() {
    userId = TestFixtures.createHuman(baseDsl);
    otherId = TestFixtures.createHuman(baseDsl);
    long owner = userId;
    long other = otherId;
    long calendarId =
        inTenant(() -> calendarService.create(owner, new CalendarRequest("남의", "blue", null)).id());

    assertThatThrownBy(
            () ->
                inTenant(
                    () -> {
                      calendarService.lockCalendarForEventWrite(other, calendarId);
                      return null;
                    }))
        .isInstanceOf(CalendarNotFoundException.class);
  }

  /** 테넌트 1 트랜잭션에서 실행한다(서비스 호출 스레드마다 TenantContext 를 세운다). */
  private <T> T inTenant(Supplier<T> body) {
    TenantContext.set(1L);
    try {
      return new TransactionTemplate(txManager).execute(s -> body.get());
    } finally {
      TenantContext.clear();
    }
  }
}
