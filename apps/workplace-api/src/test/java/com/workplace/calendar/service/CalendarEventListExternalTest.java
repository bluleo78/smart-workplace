package com.workplace.calendar.service;

import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.CalendarEventResponse;
import com.workplace.calendar.repository.CalendarRepository;
import com.workplace.calendar.repository.EventAttendeeRepository;
import com.workplace.global.security.EncryptionService;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 일정 목록 응답의 external 이 상세와 같은지 검증한다(WP-2983) — 목록이 늘 false 라 MCP list_events 와 get_event 가 어긋났다.
 */
class CalendarEventListExternalTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired CalendarEventService eventService;
  @Autowired EventAttendeeRepository attendeeRepo;
  @Autowired CalendarRepository calendarRepo;
  @Autowired EncryptionService encryption;
  @Autowired PlatformTransactionManager txManager;

  private static final OffsetDateTime START = OffsetDateTime.parse("2026-07-10T09:00:00Z");

  /** 테스트용 HUMAN 사용자 시드 후 ID 반환. */
  private long seedUser() {
    String t = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    return dsl.insertInto(USER)
        .set(USER.USERNAME, "u_" + t)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, "User " + t)
        .set(USER.EMAIL, t + "@example.com")
        .set(USER.KIND, "HUMAN")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /** 외부(M365) 캘린더 컨테이너 삽입 — external_account_id + external_id 설정. */
  private long seedExternalCalendar(long uid) {
    long accId =
        dsl.insertInto(EMAIL_ACCOUNT)
            .set(EMAIL_ACCOUNT.USER_ID, uid)
            .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, uid + "@iacloud.kr")
            .set(EMAIL_ACCOUNT.PROVIDER, "M365_GRAPH")
            .set(EMAIL_ACCOUNT.OAUTH_REFRESH_TOKEN, encryption.encrypt("RT"))
            .set(EMAIL_ACCOUNT.OAUTH_ACCESS_TOKEN, encryption.encrypt("AT"))
            .set(EMAIL_ACCOUNT.OAUTH_TOKEN_EXPIRES_AT, OffsetDateTime.now().plusHours(1))
            .set(EMAIL_ACCOUNT.AI_ENABLED, false)
            .returning(EMAIL_ACCOUNT.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(CALENDAR)
        .set(CALENDAR.OWNER_ID, uid)
        .set(CALENDAR.NAME, "업무 캘린더")
        .set(CALENDAR.COLOR, "blue")
        .set(CALENDAR.IS_DEFAULT, false)
        .set(CALENDAR.POSITION, 0)
        .set(CALENDAR.EXTERNAL_ACCOUNT_ID, accId)
        .set(CALENDAR.EXTERNAL_ID, "cal-ext-" + UUID.randomUUID())
        .set(CALENDAR.IS_READ_ONLY, false)
        .returning(CALENDAR.ID)
        .fetchOne()
        .getId();
  }

  /** 동기화 일정(external_id 있음)만 목록에서 external=true 이고, 앱 단일·반복 회차는 false 다. 상세도 같은 값이다. */
  @Test
  void list_marks_external_only_for_synced_events() {
    TransactionTemplate tx = new TransactionTemplate(txManager);
    long ownerId = tx.execute(s -> seedUser());

    long[] ids =
        tx.execute(
            s -> {
              long extCal = seedExternalCalendar(ownerId);
              long appCal = calendarRepo.insert(ownerId, "기본", "blue", true, 0);
              long syncedId =
                  dsl.insertInto(CALENDAR_EVENT)
                      .set(CALENDAR_EVENT.OWNER_ID, ownerId)
                      .set(CALENDAR_EVENT.CALENDAR_ID, extCal)
                      .set(CALENDAR_EVENT.EXTERNAL_ID, "ext-evt-list-1")
                      .set(CALENDAR_EVENT.TITLE, "동기화 일정")
                      .set(CALENDAR_EVENT.STARTS_AT, START)
                      .set(CALENDAR_EVENT.ENDS_AT, START.plusHours(1))
                      .set(CALENDAR_EVENT.ALL_DAY, false)
                      .returning(CALENDAR_EVENT.ID)
                      .fetchOne()
                      .getId();
              long singleId =
                  eventService
                      .create(
                          ownerId,
                          new CalendarEventRequest(
                              "앱 단일",
                              null,
                              START.plusHours(2),
                              START.plusHours(3),
                              false,
                              null,
                              null,
                              null,
                              null,
                              null,
                              appCal))
                      .id();
              long recurId =
                  eventService
                      .create(
                          ownerId,
                          new CalendarEventRequest(
                              "앱 반복",
                              null,
                              START.plusHours(4),
                              START.plusHours(5),
                              false,
                              null,
                              null,
                              null,
                              "FREQ=DAILY;COUNT=3",
                              null,
                              appCal))
                      .id();
              return new long[] {syncedId, singleId, recurId};
            });

    List<CalendarEventResponse> list =
        tx.execute(s -> eventService.list(ownerId, START.minusDays(1), START.plusDays(7)));

    assertThat(list)
        .filteredOn(e -> e.id() == ids[0])
        .singleElement()
        .satisfies(e -> assertThat(e.external()).isTrue());
    assertThat(list)
        .filteredOn(e -> e.id() == ids[1])
        .singleElement()
        .satisfies(e -> assertThat(e.external()).isFalse());
    // 반복 앱 일정은 모든 가상 회차가 external=false
    assertThat(list)
        .filteredOn(e -> e.id() == ids[2])
        .hasSize(3)
        .allSatisfy(e -> assertThat(e.external()).isFalse());
    // 상세도 같은 값
    assertThat(tx.execute(s -> eventService.get(ownerId, ids[0])).external()).isTrue();
  }
}
