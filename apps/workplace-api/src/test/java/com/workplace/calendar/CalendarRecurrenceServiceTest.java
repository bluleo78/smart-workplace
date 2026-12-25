package com.workplace.calendar;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.CALENDAR_EVENT_EXCEPTION;
import static com.workplace.jooq.Tables.CALENDAR_EVENT_NOTE;
import static com.workplace.jooq.Tables.EVENT_ATTENDEE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.CalendarEventResponse;
import com.workplace.calendar.dto.EditScope;
import com.workplace.calendar.exception.CalendarEventConflictException;
import com.workplace.calendar.service.CalendarEventService;
import com.workplace.calendar.service.CalendarService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 반복 일정 회차 전개 + 취소 회차 스킵 검증. 메서드 롤백 격리. */
@Transactional
class CalendarRecurrenceServiceTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired CalendarEventService service;
  @Autowired CalendarService calendarService;
  // 「전체 일정」 이동이 회차 노트까지 옮기는지 보려고 회의록 페이지를 직접 만든다(WP-1927).
  @Autowired WikiSpaceService wikiSpaceService;
  @Autowired WikiPageService wikiPageService;

  private static final OffsetDateTime BASE = OffsetDateTime.parse("2026-06-10T09:00:00Z");

  /** 「전체 일정」 이동(WP-1915) 테스트 9개가 공통으로 쓰는 시리즈 첫 회차. */
  private static final OffsetDateTime SERIES_FIRST = OffsetDateTime.parse("2026-11-24T03:00:00Z");

  /** 테스트용 사용자 삽입 후 ID 반환. */
  private long user() {
    String t = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    return dsl.insertInto(USER)
        .set(USER.USERNAME, "c_" + t)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, "U " + t)
        .set(USER.EMAIL, t + "@example.com")
        .set(USER.KIND, "HUMAN")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /** RRULE 포함 일정 요청 헬퍼. */
  private CalendarEventRequest recurringReq(String rrule, OffsetDateTime s, OffsetDateTime e) {
    return new CalendarEventRequest("회의", null, s, e, false, null, null, null, rrule, null, null);
  }

  /** 제목 지정 편집 요청 헬퍼(클라이언트가 회차 시작을 그대로 echo 하는 상황 모사). */
  private CalendarEventRequest editReq(String title, String rrule, OffsetDateTime s) {
    return new CalendarEventRequest(
        title, null, s, s.plusHours(1), false, null, null, null, rrule, null, null);
  }

  /** 마스터의 예외 행에 저장된 override_event_id 조회(없으면 null). */
  private Long overrideEventId(long masterId) {
    return dsl.select(CALENDAR_EVENT_EXCEPTION.OVERRIDE_EVENT_ID)
        .from(CALENDAR_EVENT_EXCEPTION)
        .where(CALENDAR_EVENT_EXCEPTION.EVENT_ID.eq(masterId))
        .fetchOne(CALENDAR_EVENT_EXCEPTION.OVERRIDE_EVENT_ID);
  }

  /** 마스터의 첫 예외 행 키(occurrence_date) — 「전체 일정」 이동 뒤 키가 함께 밀렸는지 확인할 때 쓴다(WP-1927). */
  private OffsetDateTime exceptionOccurrence(long masterId) {
    return dsl.select(CALENDAR_EVENT_EXCEPTION.OCCURRENCE_DATE)
        .from(CALENDAR_EVENT_EXCEPTION)
        .where(CALENDAR_EVENT_EXCEPTION.EVENT_ID.eq(masterId))
        .fetchOne(CALENDAR_EVENT_EXCEPTION.OCCURRENCE_DATE);
  }

  /** 마스터의 모든 예외 행 키(occurrence_date) — 예외가 여러 개일 때 이동 방향 검증에 쓴다(WP-1927). */
  private List<OffsetDateTime> exceptionOccurrences(long masterId) {
    return dsl.select(CALENDAR_EVENT_EXCEPTION.OCCURRENCE_DATE)
        .from(CALENDAR_EVENT_EXCEPTION)
        .where(CALENDAR_EVENT_EXCEPTION.EVENT_ID.eq(masterId))
        .fetch(CALENDAR_EVENT_EXCEPTION.OCCURRENCE_DATE);
  }

  /** 일정에 잇은 회차 노트 키(occurrence_start) — 이동 뒤 노트 연결이 함께 밀렸는지 확인할 때 쓴다(WP-1927). */
  private OffsetDateTime noteOccurrenceStart(long masterId) {
    return dsl.select(CALENDAR_EVENT_NOTE.OCCURRENCE_START)
        .from(CALENDAR_EVENT_NOTE)
        .where(CALENDAR_EVENT_NOTE.EVENT_ID.eq(masterId))
        .fetchOne(CALENDAR_EVENT_NOTE.OCCURRENCE_START);
  }

  /** 회의록 노트 한 장 — 노트 연결(linkNote)의 대상. 소유자가 팀 공간을 만들고 그 아래 페이지를 만든다(WP-1927). */
  private long notePage(long owner) {
    // 멤버십을 함께 준다 — 노트 공간 멤버 검증이 활성 테넌트 멤버를 요구하는 경로가 있어도 통과하도록.
    withMembership(owner);
    long spaceId =
        wikiSpaceService
            .createTeamSpace(owner, "이동노트-" + UUID.randomUUID().toString().substring(0, 8))
            .id();
    return wikiPageService.create(owner, spaceId, new CreatePageRequest(null, "이동 노트")).id();
  }

  /** THIS 수정 → 해당 회차만 오버라이드 일정으로 대체되고 나머지 회차는 그대로. */
  @Test
  void updateScopeThis_createsOverride_replacesOnlyThatOccurrence() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ2 = BASE.plusWeeks(1);

    // 2번째 회차만 제목 변경(THIS). 클라이언트는 회차 시작(occ2)을 그대로 보낸다.
    service.update(u, master.id(), editReq("수정회의", "FREQ=WEEKLY", occ2), EditScope.THIS, occ2);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));
    assertThat(r).hasSize(4);
    // occ2 슬롯은 오버라이드(단일 일정)로 대체 — 제목 변경, RRULE 없음.
    CalendarEventResponse at2 =
        r.stream()
            .filter(e -> e.startsAt().toInstant().equals(occ2.toInstant()))
            .findFirst()
            .orElseThrow();
    assertThat(at2.title()).isEqualTo("수정회의");
    assertThat(at2.recurrenceRule()).isNull();
    // 첫 회차는 원본 그대로.
    CalendarEventResponse at1 =
        r.stream()
            .filter(e -> e.startsAt().toInstant().equals(BASE.toInstant()))
            .findFirst()
            .orElseThrow();
    assertThat(at1.title()).isEqualTo("회의");
    // 예외 행에 override_event_id 가 연결됨.
    assertThat(overrideEventId(master.id())).isNotNull();
  }

  /** THIS 삭제 → 해당 회차만 취소되고 나머지는 유지. */
  @Test
  void deleteScopeThis_cancelsOnlyThatOccurrence() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ2 = BASE.plusWeeks(1);

    service.delete(u, master.id(), EditScope.THIS, occ2);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));
    assertThat(r).hasSize(3);
    assertThat(r).extracting(CalendarEventResponse::startsAt).doesNotContain(occ2);
  }

  /** ALL 삭제 → 마스터·예외·오버라이드 일정까지 모두 제거(가상 회차도 사라짐). */
  @Test
  void deleteScopeAll_removesMasterAndExpansion() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ2 = BASE.plusWeeks(1);
    // 오버라이드 1건을 만들어 예외+별도 일정 행을 생성해 둔다.
    service.update(u, master.id(), editReq("수정회의", "FREQ=WEEKLY", occ2), EditScope.THIS, occ2);

    service.delete(u, master.id(), EditScope.ALL, null);

    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(4))).isEmpty();
    // 예외 행과 오버라이드 별도 일정(고아) 모두 정리됨.
    assertThat(
            dsl.fetchCount(
                CALENDAR_EVENT_EXCEPTION, CALENDAR_EVENT_EXCEPTION.EVENT_ID.eq(master.id())))
        .isZero();
    assertThat(dsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.OWNER_ID.eq(u))).isZero();
  }

  /** THIS_AND_FOLLOWING 수정 → 시리즈가 분리되어 이전 회차는 옛 마스터, 이후 회차는 새 마스터로 반영. */
  @Test
  void updateScopeFollowing_splitsSeries() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ3 = BASE.plusWeeks(2);

    CalendarEventResponse newMaster =
        service.update(
            u, master.id(), editReq("후속", "FREQ=WEEKLY", occ3), EditScope.THIS_AND_FOLLOWING, occ3);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));
    assertThat(r).hasSize(4);
    // occ3 이전(BASE, +1w) → 옛 마스터·원제목.
    assertThat(r)
        .filteredOn(e -> e.startsAt().toInstant().isBefore(occ3.toInstant()))
        .hasSize(2)
        .allSatisfy(
            e -> {
              assertThat(e.title()).isEqualTo("회의");
              assertThat(e.masterEventId()).isEqualTo(master.id());
            });
    // occ3 이후(+2w, +3w) → 새 마스터·변경 제목.
    assertThat(r)
        .filteredOn(e -> !e.startsAt().toInstant().isBefore(occ3.toInstant()))
        .hasSize(2)
        .allSatisfy(
            e -> {
              assertThat(e.title()).isEqualTo("후속");
              assertThat(e.masterEventId()).isEqualTo(newMaster.id());
            });
  }

  /**
   * WP-662: 횟수(COUNT)로 끝나는 시리즈를 중간 회차부터 「이후 모든 일정」으로 고치면, 수정 창이 보낸 COUNT 는 시리즈 전체 횟수다 — 새 시리즈는 앞에서
   * 이미 지난 회차를 뺀 나머지만 가진다. 예전엔 새 시리즈가 COUNT=4 를 새로 세어 4회가 6회로 늘었다.
   */
  @Test
  void updateFollowing_countSeries_keepsTotalCount() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=4", BASE, BASE.plusHours(1)));
    OffsetDateTime occ3 = BASE.plusWeeks(2);

    CalendarEventResponse newMaster =
        service.update(
            u,
            master.id(),
            editReq("변경", "FREQ=WEEKLY;COUNT=4", occ3),
            EditScope.THIS_AND_FOLLOWING,
            occ3);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(10));
    assertThat(r)
        .extracting(e -> e.startsAt().toInstant())
        .containsExactly(
            BASE.toInstant(),
            BASE.plusWeeks(1).toInstant(),
            occ3.toInstant(),
            BASE.plusWeeks(3).toInstant());
    assertThat(newMaster.recurrenceRule()).isEqualTo("FREQ=WEEKLY;COUNT=2");
  }

  /** WP-662: 횟수를 늘려 저장하면 전체 횟수가 그만큼 — 4회를 6회로 바꾸면 앞 2회 + 뒤 4회. */
  @Test
  void updateFollowing_countSeries_changedCountIsTotal() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=4", BASE, BASE.plusHours(1)));
    OffsetDateTime occ3 = BASE.plusWeeks(2);

    service.update(
        u,
        master.id(),
        editReq("변경", "FREQ=WEEKLY;COUNT=6", occ3),
        EditScope.THIS_AND_FOLLOWING,
        occ3);

    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(10))).hasSize(6);
  }

  /** WP-662: 전체 횟수를 이 회차 앞에서 끝나게 줄이면 이후 회차가 하나도 없다 — 조용히 늘리거나 비우지 않고 400. */
  @Test
  void updateFollowing_countSeries_countEndingBeforeOccurrenceIsRejected() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=4", BASE, BASE.plusHours(1)));
    OffsetDateTime occ3 = BASE.plusWeeks(2);

    assertThatThrownBy(
            () ->
                service.update(
                    u,
                    master.id(),
                    editReq("변경", "FREQ=WEEKLY;COUNT=2", occ3),
                    EditScope.THIS_AND_FOLLOWING,
                    occ3))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("횟수");
    // 거절되면 원래 시리즈 그대로.
    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(10))).hasSize(4);
  }

  /** THIS_AND_FOLLOWING 삭제 → 해당 회차 이후가 모두 잘려 이전 회차만 남는다. */
  @Test
  void deleteScopeFollowing_truncatesSeries() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ3 = BASE.plusWeeks(2);

    service.delete(u, master.id(), EditScope.THIS_AND_FOLLOWING, occ3);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));
    assertThat(r).hasSize(2);
    assertThat(r)
        .extracting(CalendarEventResponse::startsAt)
        .containsExactly(BASE, BASE.plusWeeks(1));
  }

  /**
   * WP-663: 첫 회차에서 「이후 모든 일정」 삭제 → 남는 회차가 없으므로 시리즈 자체를 지운다. 예전엔 UNTIL 만 첫 회차 직전으로 잘라 회차 0개짜리 원본
   * 일정(상세 조회 200)이 남았다. 첫 회차에 고친 회차(오버라이드)가 있으면 그것도 함께 지운다.
   */
  @Test
  void deleteFollowing_fromFirstOccurrence_deletesWholeSeries() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", BASE, BASE.plusHours(1)));
    OffsetDateTime occ2 = BASE.plusWeeks(1);
    service.update(u, master.id(), editReq("수정회의", "FREQ=WEEKLY", occ2), EditScope.THIS, occ2);

    service.delete(u, master.id(), EditScope.THIS_AND_FOLLOWING, BASE);

    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(4))).isEmpty();
    assertThat(dsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.OWNER_ID.eq(u))).isZero();
  }

  /** WP-663: 첫 회차에서 「이후 모든 일정」으로 고치면 새 시리즈만 남는다 — 옛 시리즈는 회차가 0개라 지운다(빈 원본이 남지 않게). */
  @Test
  void updateFollowing_fromFirstOccurrence_leavesOnlyNewSeries() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", BASE, BASE.plusHours(1)));

    CalendarEventResponse newMaster =
        service.update(
            u,
            master.id(),
            editReq("변경", "FREQ=WEEKLY;COUNT=3", BASE),
            EditScope.THIS_AND_FOLLOWING,
            BASE);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(6));
    assertThat(r).hasSize(3).allSatisfy(e -> assertThat(e.title()).isEqualTo("변경"));
    assertThat(dsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.OWNER_ID.eq(u))).isEqualTo(1);
    assertThat(dsl.fetchExists(CALENDAR_EVENT, CALENDAR_EVENT.ID.eq(master.id()))).isFalse();
    assertThat(newMaster.recurrenceRule()).isEqualTo("FREQ=WEEKLY;COUNT=3");
  }

  /** 반복 일정의 THIS 인데 occurrenceDate 누락 → IllegalArgumentException(전역 핸들러 400). */
  @Test
  void updateScopeThis_withoutOccurrenceDate_rejected() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));

    assertThatThrownBy(
            () ->
                service.update(
                    u, master.id(), editReq("x", "FREQ=WEEKLY", BASE), EditScope.THIS, null))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /**
   * THIS 오버라이드가 있던 분할점에서 FOLLOWING 수정해도 그 슬롯에 중복이 생기지 않는다(잘려나가는 오버라이드 별도 일정까지 삭제 → 고아 ghost 없음).
   */
  @Test
  void updateFollowing_afterThisOverride_noDuplicateAtSplit() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ3 = BASE.plusWeeks(2);
    // occ3 회차를 THIS 로 단독 수정 → 오버라이드 별도 일정 생성.
    service.update(u, master.id(), editReq("단독수정", "FREQ=WEEKLY", occ3), EditScope.THIS, occ3);
    // 같은 occ3 를 분할점으로 FOLLOWING 수정.
    CalendarEventResponse newMaster =
        service.update(
            u, master.id(), editReq("후속", "FREQ=WEEKLY", occ3), EditScope.THIS_AND_FOLLOWING, occ3);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));
    assertThat(r).hasSize(4);
    // occ3 슬롯은 정확히 1건(잔존 오버라이드와의 중복 없음)이며 새 마스터의 후속 회차다.
    List<CalendarEventResponse> atOcc3 =
        r.stream().filter(e -> e.startsAt().toInstant().equals(occ3.toInstant())).toList();
    assertThat(atOcc3).hasSize(1);
    assertThat(atOcc3.get(0).title()).isEqualTo("후속");
    assertThat(atOcc3.get(0).masterEventId()).isEqualTo(newMaster.id());
    // 고아 없음: 잘린 옛 마스터 + 새 마스터 = 2건만 존재(오버라이드 별도 일정은 삭제됨).
    assertThat(dsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.OWNER_ID.eq(u))).isEqualTo(2);
  }

  /** 기존 오버라이드가 있던 회차를 DELETE/THIS 로 취소하면 회차가 사라지고 오버라이드 별도 일정도 고아로 남지 않는다. */
  @Test
  void deleteThis_overExistingOverride_removesOverrideEvent() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ2 = BASE.plusWeeks(1);
    service.update(u, master.id(), editReq("단독수정", "FREQ=WEEKLY", occ2), EditScope.THIS, occ2);

    service.delete(u, master.id(), EditScope.THIS, occ2);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));
    assertThat(r).hasSize(3);
    assertThat(r).extracting(CalendarEventResponse::startsAt).doesNotContain(occ2);
    // 고아 없음: 마스터 1건만 존재(오버라이드 별도 일정 삭제됨).
    assertThat(dsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.OWNER_ID.eq(u))).isEqualTo(1);
  }

  /**
   * override 별도 일정을 "그 회차의 scope" 인지 없이(occurrenceDate=null) 독립적으로 삭제해도(#816 — 프런트가 override 이벤트를
   * 단순 확인 다이얼로그로 삭제 요청하는 상황을 재현) 마스터가 다음 회차 전개 시 원본 데이터로 되살리지 않아야 한다. override_event_id 의 ON DELETE
   * CASCADE 로 exception 행이 통째로 사라지면 "취소됨" 기록이 없어져 재현되는 회귀를 방지.
   */
  @Test
  void deleteOverrideEventDirectly_withoutOccurrenceDate_cancelsInsteadOfRevivingMaster() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime occ1 = BASE;
    // 1번째 회차를 이동+제목변경(THIS) → override 별도 일정 생성.
    OffsetDateTime movedStart = BASE.plusDays(1);
    CalendarEventResponse overrideEvent =
        service.update(u, master.id(), editReq("반복테스트이벤트", null, movedStart), EditScope.THIS, occ1);

    // 프런트가 이동된 override 이벤트 자신의 id 로, scope/occurrenceDate 없이 단순 삭제 요청(버그 재현 조건).
    service.delete(u, overrideEvent.id(), EditScope.ALL, null);

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));
    // 원본 회차(occ1, BASE)가 되살아나지 않아야 함 — 총 3회(2,3,4주차)만 유지.
    assertThat(r).hasSize(3);
    assertThat(r).extracting(CalendarEventResponse::startsAt).doesNotContain(occ1);
    // 이동된 자리(movedStart)도 사라져야 함(삭제 의도 반영).
    assertThat(r).extracting(e -> e.startsAt().toInstant()).doesNotContain(movedStart.toInstant());
    // override 별도 일정 행 자체는 삭제되고, 예외 행은 취소 상태로 남아 마스터 확장에서 계속 스킵된다.
    assertThat(
            dsl.fetchExists(
                dsl.selectFrom(CALENDAR_EVENT).where(CALENDAR_EVENT.ID.eq(overrideEvent.id()))))
        .isFalse();
    var exceptionRow =
        dsl.selectFrom(CALENDAR_EVENT_EXCEPTION)
            .where(CALENDAR_EVENT_EXCEPTION.EVENT_ID.eq(master.id()))
            .and(CALENDAR_EVENT_EXCEPTION.OCCURRENCE_DATE.eq(occ1))
            .fetchOne();
    assertThat(exceptionRow).isNotNull();
    assertThat(exceptionRow.get(CALENDAR_EVENT_EXCEPTION.IS_CANCELLED)).isTrue();
    assertThat(exceptionRow.get(CALENDAR_EVENT_EXCEPTION.OVERRIDE_EVENT_ID)).isNull();
  }

  @Test
  void list_weeklyMaster_expandsAcrossWeeks() {
    long u = user();
    // 주간 반복 마스터 생성 — BASE 부터 4주.
    service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));

    assertThat(r).hasSize(4);
    assertThat(r).allSatisfy(e -> assertThat(e.recurrenceRule()).isEqualTo("FREQ=WEEKLY"));
    assertThat(r).extracting(CalendarEventResponse::occurrenceDate).doesNotContainNull();
    assertThat(r).extracting(CalendarEventResponse::masterEventId).doesNotContainNull();
    // 회차 시작 instant 가 주 단위로 정확히 전개되는지 단언(정렬 순서 포함).
    assertThat(r)
        .extracting(e -> e.startsAt().toInstant())
        .containsExactly(
            BASE.toInstant(),
            BASE.plusWeeks(1).toInstant(),
            BASE.plusWeeks(2).toInstant(),
            BASE.plusWeeks(3).toInstant());
  }

  /** ALL 수정으로 RRULE 자체를 교체하면(WEEKLY→DAILY) 전개가 새 규칙·새 제목으로 바뀐다. (기존 예외 stale 유지는 v1b 한계) */
  @Test
  void updateScopeAll_changesRecurrenceRule() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));

    CalendarEventRequest edit =
        new CalendarEventRequest(
            "매일회의",
            null,
            BASE,
            BASE.plusHours(1),
            false,
            null,
            null,
            null,
            "FREQ=DAILY",
            null,
            null);
    service.update(u, master.id(), edit, EditScope.ALL, null);

    // BASE 부터 7일 범위 → 일간 7회, 모두 새 제목.
    List<CalendarEventResponse> r = service.list(u, BASE.minusHours(1), BASE.plusDays(7));
    assertThat(r).hasSize(7);
    assertThat(r).allSatisfy(e -> assertThat(e.title()).isEqualTo("매일회의"));
    assertThat(r).allSatisfy(e -> assertThat(e.recurrenceRule()).isEqualTo("FREQ=DAILY"));
  }

  @Test
  void list_recurringWithCancelledOccurrence_skipsIt() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));

    // 2번째 회차(BASE+1주) 를 취소 예외로 직접 삽입.
    OffsetDateTime secondOccurrence = BASE.plusWeeks(1);
    dsl.insertInto(CALENDAR_EVENT_EXCEPTION)
        .set(CALENDAR_EVENT_EXCEPTION.EVENT_ID, master.id())
        .set(CALENDAR_EVENT_EXCEPTION.OCCURRENCE_DATE, secondOccurrence)
        .set(CALENDAR_EVENT_EXCEPTION.IS_CANCELLED, true)
        .execute();

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));

    // 4회 중 취소 1회 제외 → 3회.
    assertThat(r).hasSize(3);
    assertThat(r).extracting(CalendarEventResponse::startsAt).doesNotContain(secondOccurrence);
  }

  /** 쓰기 시점에 잘못된 RRULE 은 거부된다(IllegalArgumentException → 전역 핸들러 400). */
  @Test
  void create_invalidRecurrenceRule_rejected() {
    long u = user();
    assertThatThrownBy(() -> service.create(u, recurringReq("GARBAGE", BASE, BASE.plusHours(1))))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** DB 레벨로 손상된 RRULE 마스터가 섞여 있어도 list() 는 500 없이 정상 이벤트만 반환한다(per-master 격리). */
  @Test
  void list_corruptMasterRule_isolatedAndReturnsValidEvents() {
    long u = user();
    // 정상 주간 마스터.
    service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    // 손상된 규칙을 가진 마스터를 DB 에 직접 삽입(쓰기 검증 우회). V104 NOT NULL: calendar_id 필수.
    long calId = calendarService.ensureDefault(u);
    dsl.insertInto(CALENDAR_EVENT)
        .set(CALENDAR_EVENT.OWNER_ID, u)
        .set(CALENDAR_EVENT.TITLE, "손상")
        .set(CALENDAR_EVENT.STARTS_AT, BASE)
        .set(CALENDAR_EVENT.ENDS_AT, BASE.plusHours(1))
        .set(CALENDAR_EVENT.ALL_DAY, false)
        .set(CALENDAR_EVENT.CALENDAR_ID, calId)
        .set(CALENDAR_EVENT.RECURRENCE_RULE, "GARBAGE")
        .execute();

    List<CalendarEventResponse> r = service.list(u, BASE.minusDays(1), BASE.plusWeeks(4));

    // 손상 마스터는 스킵, 정상 주간 마스터 4회만 반환.
    assertThat(r).hasSize(4);
    assertThat(r).allSatisfy(e -> assertThat(e.recurrenceRule()).isEqualTo("FREQ=WEEKLY"));
  }

  /**
   * WP-541: 반복 규칙에 없는 회차 날짜로 「이 일정만」·「이후 모두」 수정·삭제는 400 으로 거절한다 — 그대로 받으면 수정은 엉뚱한 날짜에 독립 일정을 만들고,
   * 삭제는 아무 회차에도 닿지 않는 예외 행만 남겼다.
   */
  @Test
  void scopedEditOrDelete_withNonOccurrenceDate_isRejected() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY", BASE, BASE.plusHours(1)));
    OffsetDateTime fake = BASE.plusDays(1).plusMinutes(33);

    for (EditScope scope : List.of(EditScope.THIS, EditScope.THIS_AND_FOLLOWING)) {
      assertThatThrownBy(
              () ->
                  service.update(
                      u, master.id(), editReq("가짜 회차", "FREQ=WEEKLY", fake), scope, fake))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> service.delete(u, master.id(), scope, fake))
          .isInstanceOf(IllegalArgumentException.class);
    }
    assertThat(overrideEventId(master.id())).isNull();
    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(2)))
        .extracting(CalendarEventResponse::title)
        .containsOnly("회의");
  }

  /** WP-1915: 「전체 일정」은 끌린 회차의 절대 시각이 아니라 이동량만큼 시리즈 전체를 밀어야 한다. */
  @Test
  void updateScopeAll_withOccurrenceDate_shiftsSeriesByDelta() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);

    // 가운데 회차를 하루 뒤로 끌어 옮긴 뒤 「전체 일정」 — 이슈 본문 재현 4번.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", second.plusDays(1)),
        EditScope.ALL,
        second);

    assertThat(service.get(u, master.id()).startsAt()).isEqualTo(first.plusDays(1));
    assertThat(service.list(u, first.minusDays(1), first.plusWeeks(3).plusDays(1)))
        .extracting(e -> e.startsAt().toInstant())
        .containsExactly(
            first.plusDays(1).toInstant(),
            second.plusDays(1).toInstant(),
            first.plusWeeks(2).plusDays(1).toInstant());
  }

  /** WP-1915: 이동량이 0 이면(제목만 고친 뒤 「전체 일정」) 기준일은 그대로여야 한다 — 재기준이 앞 회차를 지우지 않는다. */
  @Test
  void updateScopeAll_withOccurrenceDate_zeroDeltaKeepsMasterStart() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);

    service.update(
        u, master.id(), editReq("제목만 변경", "FREQ=WEEKLY;COUNT=3", second), EditScope.ALL, second);

    assertThat(service.get(u, master.id()).startsAt()).isEqualTo(first);
    assertThat(service.list(u, first.minusDays(1), first.plusWeeks(3)))
        .extracting(e -> e.startsAt().toInstant())
        .containsExactly(first.toInstant(), second.toInstant(), first.plusWeeks(2).toInstant());
    assertThat(service.get(u, master.id()).title()).isEqualTo("제목만 변경");
  }

  /** WP-1915: override 행(이 회차만 고친 행, RRULE 없음)에 「전체 일정」을 주면 그 행만 바뀐다 — 마스터 기준일은 이동하지 않는다. */
  @Test
  void updateScopeAll_onOverrideRow_doesNotShift() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    service.update(
        u, master.id(), editReq("이 회차만", "FREQ=WEEKLY;COUNT=3", second), EditScope.THIS, second);
    Long overrideId = overrideEventId(master.id());

    service.update(
        u, overrideId, editReq("이 회차만 다시", null, second.plusDays(1)), EditScope.ALL, second);

    assertThat(service.get(u, overrideId).startsAt()).isEqualTo(second.plusDays(1));
    assertThat(service.get(u, master.id()).startsAt()).isEqualTo(first);
  }

  /** WP-1915: occurrenceDate 가 실제 회차가 아니면 「전체 일정」도 거절한다 — 아니면 엉뚱한 이동량으로 시리즈가 밀린다. */
  @Test
  void updateScopeAll_withNonOccurrenceDate_isRejected() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime fake = first.plusDays(1).plusMinutes(33);

    assertThatThrownBy(
            () ->
                service.update(
                    u,
                    master.id(),
                    editReq("가짜 회차", "FREQ=WEEKLY;COUNT=3", fake),
                    EditScope.ALL,
                    fake))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(service.get(u, master.id()).startsAt()).isEqualTo(first);
  }

  /**
   * WP-1915 반려 1·2: 원래 UNTIL 을 넘어선 자리로 옮겨도 통과해야 한다 — UNTIL 을 이동량만큼 함께 옮기고(WP-1915 반려 1), 사전검증도 이동 뒤
   * 조합(새 시작 + 옮긴 UNTIL)으로 검증하기 때문이다(WP-1915 반려 2). 이동 전 req.startsAt 기준으로 검증하면 맞는 이동도 400 으로 막혔다.
   */
  @Test
  void updateScopeAll_shiftPastUntil_movesUntilToo() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    String until = "FREQ=WEEKLY;UNTIL=20261206T235959Z";
    CalendarEventResponse master =
        service.create(u, recurringReq(until, first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);

    // 가운데 회차(12-01)를 12-20 으로 끌어 옮긴다 — 이동량 +19일, 원래 UNTIL(12-06)을 넘어선다.
    service.update(
        u, master.id(), editReq("회의", until, second.plusDays(19)), EditScope.ALL, second);

    CalendarEventResponse moved = service.get(u, master.id());
    assertThat(moved.startsAt()).isEqualTo(first.plusDays(19));
    // UNTIL 도 같은 이동량만큼 밀렸다 — 옮기지 않으면 새 범위(12-13~) 밖이라 마지막 회차가 잘린다.
    assertThat(moved.recurrenceRule()).contains("UNTIL=20261225T235959Z");
    assertThat(service.list(u, first.minusDays(1), first.plusDays(40)))
        .extracting(e -> e.startsAt().toInstant())
        .containsExactly(
            first.plusDays(19).toInstant(), first.plusDays(19).plusWeeks(1).toInstant());
  }

  /** WP-1915 반려 3: 「전체 일정」 + 실제가 아닌 회차는 실행이 아니라 사전검증(확인 카드)에서 걸린다 — 카드가 뜨고 승인해야 400 이 났다. */
  @Test
  void validateUpdatable_scopeAllWithNonOccurrenceDate_isRejectedBeforeCard() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime fake = first.plusDays(1).plusMinutes(33);

    assertThatThrownBy(
            () ->
                service.validateUpdatable(
                    u,
                    master.id(),
                    editReq("가짜 회차", "FREQ=WEEKLY;COUNT=3", fake),
                    EditScope.ALL,
                    fake))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(service.get(u, master.id()).startsAt()).isEqualTo(first);
  }

  /**
   * WP-1590 회귀 가드(코드 리뷰): 이동 경로는 UNTIL 을 먼저 밀어야 해 잘못된 값을 통과시킬 수 있다 — 밀어 버리면 validate 가 못 잡고 전역
   * 핸들러에서 500 이 된다. shiftUntil 이 원문을 그대로 두면 validateRecurrence 가 IllegalArgumentException(400)으로
   * 거절한다.
   */
  @Test
  void updateScopeAll_withMalformedUntil_isRejectedWithIllegalArgument() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(
            u, recurringReq("FREQ=WEEKLY;UNTIL=20261206T235959Z", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);

    assertThatThrownBy(
            () ->
                service.validateUpdatable(
                    u,
                    master.id(),
                    editReq("회의", "FREQ=WEEKLY;UNTIL=20261301T000000Z", second.plusDays(19)),
                    EditScope.ALL,
                    second))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(service.get(u, master.id()).startsAt()).isEqualTo(first);
  }

  /** WP-1915 후속: 반복을 푸는 「전체 일정」(req 의 RRULE 이 빈 문자열)은 이동량을 적용하지 않는다 — 편집한 회차 자리에 단일 일정이 남는다. */
  @Test
  void updateScopeAll_removingRecurrence_keepsEditedOccurrence() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime third = first.plusWeeks(2);

    service.update(u, master.id(), editReq("반복 끔", "", third), EditScope.ALL, third);

    CalendarEventResponse single = service.get(u, master.id());
    assertThat(single.recurrenceRule()).isNull();
    assertThat(single.startsAt()).isEqualTo(third);
  }

  /** WP-1915: 뒤로 끌어 옮겨도 이동량이 음수로 그대로 적용된다(앞으로 옮긴 경우의 거울). */
  @Test
  void updateScopeAll_withOccurrenceDate_negativeDeltaShiftsBackward() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);

    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", second.minusDays(2)),
        EditScope.ALL,
        second);

    assertThat(service.get(u, master.id()).startsAt()).isEqualTo(first.minusDays(2));
    assertThat(service.list(u, first.minusDays(3), first.plusWeeks(3)))
        .extracting(e -> e.startsAt().toInstant())
        .containsExactly(
            first.minusDays(2).toInstant(),
            second.minusDays(2).toInstant(),
            first.plusWeeks(2).minusDays(2).toInstant());
  }

  /**
   * WP-1927: 「전체 일정」 이동은 취소 예외 키(occurrence_date)도 같은 이동량만큼 옮겨야 한다 — 안 옮기면 예외가 옛 날짜에 남아 옮긴 자리의 회차가
   * 되살아난다.
   */
  @Test
  void updateScopeAll_movesCancelledExceptionWithSeries() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    // 가운데 회차를 취소(THIS 삭제)해 예외 행 하나를 만든다 — 키는 second.
    service.delete(u, master.id(), EditScope.THIS, second);

    // 첫 회차를 하루 뒤로 끌어 옮긴 뒤 「전체 일정」 — 이동량 +1일.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", first.plusDays(1)),
        EditScope.ALL,
        first);

    // 예외 키도 +1일 — 취소는 옮긴 시리즈의 가운데 회차에 그대로 붙어 있어야 한다.
    OffsetDateTime cancelled = exceptionOccurrence(master.id());
    assertThat(cancelled).isNotNull();
    assertThat(cancelled.toInstant()).isEqualTo(second.plusDays(1).toInstant());
    // 목록에 second+1d 회차가 없어야 한다 — 취소가 유지됐다는 뜻(예외 키가 안 밀리면 이 회차가 되살아난다).
    assertThat(service.list(u, first.minusDays(1), first.plusWeeks(3).plusDays(2)))
        .extracting(e -> e.startsAt().toInstant())
        .doesNotContain(second.plusDays(1).toInstant());
  }

  /**
   * WP-1927: 「전체 일정」 이동은 「이 회차만」 고친 오버라이드 일정의 시각도 옮겨야 한다 — 키만 옮기고 일정을 두면 회차 자리와 날짜가 갈라져 옛 날짜 일정이 하나
   * 더 보인다. 제목·내용은 이동으로 바뀌지 않아야 한다.
   */
  @Test
  void updateScopeAll_movesOverrideEventWithSeries() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    // 가운데 회차만 따로 고쳐 오버라이드 별도 일정과 예외 행을 만든다.
    service.update(
        u, master.id(), editReq("이 회차만", "FREQ=WEEKLY;COUNT=3", second), EditScope.THIS, second);
    Long overrideId = overrideEventId(master.id());
    assertThat(overrideId).isNotNull();

    // +1일 「전체 일정」 이동.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", second.plusDays(1)),
        EditScope.ALL,
        second);

    // 오버라이드 일정의 시각만 +1일, 제목은 그대로.
    CalendarEventResponse moved = service.get(u, overrideId);
    assertThat(moved.startsAt().toInstant()).isEqualTo(second.plusDays(1).toInstant());
    assertThat(moved.title()).isEqualTo("이 회차만");
    // 예외 키도 같은 이동량 — 일정과 키가 어긋나면 원본이 하나 더 생긴다.
    OffsetDateTime exc = exceptionOccurrence(master.id());
    assertThat(exc).isNotNull();
    assertThat(exc.toInstant()).isEqualTo(second.plusDays(1).toInstant());
  }

  /**
   * WP-1927: 「전체 일정」 이동은 회차에 잇은 노트 연결 키(occurrence_start)도 옮겨야 한다 — 안 옮기면 노트가 어디에도 붙지 않아 회차 화면에서
   * 사라진다.
   */
  @Test
  void updateScopeAll_movesOccurrenceNoteLink() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    long pageId = notePage(u);
    service.linkNote(u, master.id(), second, pageId);

    // +1일 「전체 일정」 이동.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", second.plusDays(1)),
        EditScope.ALL,
        second);

    // 노트 키가 +1일 로 옮겨졌는지.
    OffsetDateTime noteKey = noteOccurrenceStart(master.id());
    assertThat(noteKey).isNotNull();
    assertThat(noteKey.toInstant()).isEqualTo(second.plusDays(1).toInstant());
    // 옮긴 회차에서는 그 노트가 보이고, 옛 회차 날짜로는 없다.
    assertThat(service.getNote(u, master.id(), second.plusDays(1)).note().pageId())
        .isEqualTo(pageId);
    assertThat(service.getNote(u, master.id(), second).note()).isNull();
  }

  /**
   * WP-1927: 「전체 일정」 이동을 두 번 하면 예외 키도 두 번의 이동량만큼 쌓여 밀려야 한다(총 +3일) — 한 번만 옮기면 두 번째 이동 뒤 키가 다시 옛날짜로
   * 돌아간 것과 같아 취소 회차가 되살아난다.
   */
  @Test
  void updateScopeAll_twiceShiftsExceptionsTwice() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    service.delete(u, master.id(), EditScope.THIS, second);

    // +1일 이동 → 예외 키는 second+1d.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", first.plusDays(1)),
        EditScope.ALL,
        first);
    // 이어서 +2일(총 +3일) — 기준은 이미 옮겨진 시리즈의 첫 회차(first+1d). 취소돼 옮겨진 회차(second+1d)는 이동 기준이 될 수
    // 없다(WP-1927) — 화면에도 없는 회차를 끌 수 없으므로 실제 회차를 기준으로 삼는다.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", first.plusDays(3)),
        EditScope.ALL,
        first.plusDays(1));

    OffsetDateTime cancelled = exceptionOccurrence(master.id());
    assertThat(cancelled).isNotNull();
    assertThat(cancelled.toInstant()).isEqualTo(second.plusDays(3).toInstant());
  }

  /**
   * WP-1927: 이동량이 반복 주기와 같을 때(주간 시리즈 +7일) 예외 키 두 개가 서로의 자리를 스쳐야 한다 — 예외 테이블의 유니크 (event_id,
   * occurrence_date) 에 앞 행이 먼저 밀리면 아직 안 옮긴 뒷 행에 부딪혀 500 이 나기 때문이다. 갱신을 이동 방향과 반대로 하면 그 자리가 이미 비어
   * 있다.
   */
  @Test
  void updateScopeAll_shiftByWholePeriodDoesNotCollideOnExceptionKey() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    OffsetDateTime third = first.plusWeeks(2);
    // 회차 2·3 두 곳에 예외 행을 만든다 — 둘 다 옮길 것이므로 유니크 충돌 여지가 생긴다.
    service.delete(u, master.id(), EditScope.THIS, second);
    service.delete(u, master.id(), EditScope.THIS, third);
    assertThat(exceptionOccurrences(master.id())).hasSize(2);

    // 정확히 한 주(+7일) 끌어 옮긴다 — 옮긴 자리가 곧 옆 회차의 자리다.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", first.plusWeeks(1)),
        EditScope.ALL,
        first);

    // 예외 키는 옮긴 시리즈의 2·3 번째 회차(first+2주, first+3주)여야 하고 중복·누락이 없어야 한다.
    List<OffsetDateTime> moved = exceptionOccurrences(master.id());
    assertThat(moved).hasSize(2);
    assertThat(moved)
        .extracting(k -> k.toInstant())
        .containsExactlyInAnyOrder(third.toInstant(), first.plusWeeks(3).toInstant());
    // 취소는 그대로 — 옮긴 시리즈에서 2·3 회차는 보이지 않고 첫 회차만 남는다.
    assertThat(service.list(u, first.minusDays(1), first.plusWeeks(4)))
        .extracting(e -> e.startsAt().toInstant())
        .contains(second.toInstant())
        .doesNotContain(third.toInstant(), first.plusWeeks(3).toInstant());
  }

  /**
   * WP-1927: 이미 취소된 회차를 「전체 일정」 이동의 기준으로 받으면 거절해야 한다 — 취소 회차를 출발점으로 삼으면 이동량이 그 회차에 다시 붙어 취소 기록이
   * 어긋나고, 시리즈 전체가 이미 사라진 회차를 기준으로 밀린다.
   */
  @Test
  void updateScopeAll_onCancelledOccurrence_isRejected() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    // 두 번째 회차를 취소해 예외 행을 만든다.
    service.delete(u, master.id(), EditScope.THIS, second);

    assertThatThrownBy(
            () ->
                service.update(
                    u,
                    master.id(),
                    editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", second.plusDays(1)),
                    EditScope.ALL,
                    second))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("취소된 회차");

    // 거절됐으니 마스터 기준일과 예외 키는 그대로여야 한다.
    assertThat(service.get(u, master.id()).startsAt().toInstant()).isEqualTo(first.toInstant());
    assertThat(exceptionOccurrence(master.id()).toInstant()).isEqualTo(second.toInstant());
  }

  /**
   * WP-1927 반려 원칙(사전검증과 실행이 어긋나면 안 된다): 취소 회차 기준 이동은 실행이 아니라 확인 카드(validateUpdatable)에서 먼저 걸려야 한다 —
   * 카드가 뜨고 승인해야 400 이 나는 것을 막는다(WP-1915 반려 3 과 같은 취지).
   */
  @Test
  void validateUpdatable_scopeAllOnCancelledOccurrence_isRejectedBeforeCard() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    service.delete(u, master.id(), EditScope.THIS, second);

    assertThatThrownBy(
            () ->
                service.validateUpdatable(
                    u,
                    master.id(),
                    editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", second.plusDays(1)),
                    EditScope.ALL,
                    second))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("취소된 회차");
    assertThat(service.get(u, master.id()).startsAt().toInstant()).isEqualTo(first.toInstant());
    assertThat(exceptionOccurrence(master.id()).toInstant()).isEqualTo(second.toInstant());
  }

  /**
   * WP-1927: 「전체 일정」 이동이 BYDAY 규칙 요일까지 옮기는지 서비스 경로 전체에서 확인한다 — 규칙 후보를 고르는 배선이 후보 1(UNTIL 만 옮긴 원문)만
   * 쓰게 되면 회차가 이동량을 따르지 않아 이 테스트가 실패해야 한다.
   */
  @Test
  void updateScopeAll_movesBydayRuleWithSeries() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST; // 화요일
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;BYDAY=TU;COUNT=4", first, first.plusHours(1)));

    // 화요일 회차를 수요일로 끌어 옮긴다 — 이동량 +1일.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;BYDAY=TU;COUNT=4", first.plusDays(1)),
        EditScope.ALL,
        first);

    // 규칙의 요일까지 밀렸는지(BYDAY=TU → BYDAY=WE).
    assertThat(service.get(u, master.id()).recurrenceRule()).contains("BYDAY=WE");
    // 회차가 이동량만큼 이동했는지 — 옛 화요일 자리에는 아무것도 남지 않아야 한다.
    assertThat(service.list(u, first.minusDays(1), first.plusWeeks(4)))
        .extracting(e -> e.startsAt().toInstant())
        .containsExactlyInAnyOrder(
            first.plusDays(1).toInstant(),
            first.plusDays(8).toInstant(),
            first.plusDays(15).toInstant(),
            first.plusDays(22).toInstant());
  }

  /**
   * WP-1927 리뷰 후속: 이동량이 0 인 scope=ALL 수정(제목·규칙만 바꾸는 AI·MCP 경로)은 취소된 회차를 기준으로 받아야 한다 — 옮기지도 않는 요청에
   * 취소 회차 거절이 걸리면 그 회차가 있는 시리즈의 제목·규칙을 고칠 수 없다.
   */
  @Test
  void updateScopeAll_zeroDeltaOnCancelledOccurrence_isAllowed() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    service.delete(u, master.id(), EditScope.THIS, second);

    // 취소된 second 를 기준으로 이동량 0 인 「전체 일정」 수정 — 거절되지 않고 제목만 바뀐다.
    service.update(
        u, master.id(), editReq("제목만 변경", "FREQ=WEEKLY;COUNT=3", second), EditScope.ALL, second);

    assertThat(service.get(u, master.id()).title()).isEqualTo("제목만 변경");
    // 이동이 없으니 마스터 기준일·취소 키·회차 목록은 그대로여야 한다.
    assertThat(service.get(u, master.id()).startsAt().toInstant()).isEqualTo(first.toInstant());
    assertThat(exceptionOccurrence(master.id()).toInstant()).isEqualTo(second.toInstant());
    assertThat(service.list(u, first.minusDays(1), first.plusWeeks(3)))
        .extracting(e -> e.startsAt().toInstant())
        .containsExactly(first.toInstant(), first.plusWeeks(2).toInstant());
  }

  /** WP-1927 리뷰 후속: 같은 이동량 0 수정은 사전검증(확인 카드)에서도 걸리지 않아야 한다 — 실행만 풀고 카드가 막으면 진행할 수 없다. */
  @Test
  void validateUpdatable_scopeAllOnCancelledOccurrence_zeroDelta_isAllowed() {
    long u = user();
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", first, first.plusHours(1)));
    OffsetDateTime second = first.plusWeeks(1);
    service.delete(u, master.id(), EditScope.THIS, second);

    service.validateUpdatable(
        u, master.id(), editReq("제목만 변경", "FREQ=WEEKLY;COUNT=3", second), EditScope.ALL, second);

    // 사전검증은 쓰기가 없으므로 제목·기준일은 그대로 남는다.
    assertThat(service.get(u, master.id()).title()).isEqualTo("회의");
    assertThat(service.get(u, master.id()).startsAt().toInstant()).isEqualTo(first.toInstant());
  }

  /**
   * WP-1927 리뷰 후속: 「전체 일정」 이동으로 옮긴 오버라이드 일정의 참석자 응답도 「응답 필요」로 되돌아와야 한다 — 마스터만 알리면 옮긴 회차의 새 시각을 참석자가
   * 다시 확인하지 않는다.
   */
  @Test
  void updateScopeAll_movesOverride_resetsAttendeeRsvp() {
    long u = user();
    long guest = user();
    withMembership(guest); // 초대는 활성 구성원만 가능하다
    OffsetDateTime first = SERIES_FIRST;
    CalendarEventResponse master =
        service.create(
            u,
            new CalendarEventRequest(
                "회의",
                null,
                first,
                first.plusHours(1),
                false,
                null,
                null,
                null,
                "FREQ=WEEKLY;COUNT=3",
                List.of(guest),
                null));
    OffsetDateTime second = first.plusWeeks(1);
    // 가운데 회차만 따로 고쳐 오버라이드 일정을 만든다 — 참석자는 마스터에서 그대로 복제된다.
    service.update(
        u, master.id(), editReq("이 회차만", "FREQ=WEEKLY;COUNT=3", second), EditScope.THIS, second);
    Long overrideId = overrideEventId(master.id());
    assertThat(overrideId).isNotNull();
    service.respondRsvp(guest, overrideId, "ACCEPTED");
    assertThat(rsvpStatus(overrideId, guest)).isEqualTo("ACCEPTED");

    // +1일 「전체 일정」 이동 — 옮긴 오버라이드 일정의 응답도 다시 확인 대상이 된다.
    service.update(
        u,
        master.id(),
        editReq("매주 회의", "FREQ=WEEKLY;COUNT=3", second.plusDays(1)),
        EditScope.ALL,
        second);

    assertThat(rsvpStatus(overrideId, guest)).isEqualTo("NEEDS_ACTION");
  }

  /** 참석자 응답 상태 조회 — 이동 뒤 응답 초기화를 확인할 때 쓴다(WP-1927 리뷰 후속). */
  private String rsvpStatus(long eventId, long userId) {
    return dsl.select(EVENT_ATTENDEE.RSVP_STATUS)
        .from(EVENT_ATTENDEE)
        .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId))
        .and(EVENT_ATTENDEE.USER_ID.eq(userId))
        .fetchOne(EVENT_ATTENDEE.RSVP_STATUS);
  }

  /** WP-3558: 반복을 끈 뒤 남은 화면에서 고른 회차 삭제 — 남은 단일 일정을 통째로 지우지 않고 409 로 막는다. */
  @Test
  void delete_scopedOccurrence_afterRecurrenceTurnedOff_isConflict() {
    long u = user();
    long id = turnedOffSeries(u);

    for (EditScope scope : List.of(EditScope.THIS, EditScope.THIS_AND_FOLLOWING)) {
      for (OffsetDateTime occ : List.of(BASE.plusDays(1), BASE)) {
        assertThatThrownBy(() -> service.validateDeletable(u, id, scope, occ))
            .isInstanceOf(CalendarEventConflictException.class);
        assertThatThrownBy(() -> service.delete(u, id, scope, occ))
            .isInstanceOf(CalendarEventConflictException.class);
        assertThat(service.get(u, id, null).id()).isEqualTo(id);
      }
    }
  }

  /** WP-3558: 「전체 일정」은 사용자가 전체를 고른 것이라 반복이 꺼졌어도 지운다. */
  @Test
  void delete_all_afterRecurrenceTurnedOff_deletesEvent() {
    long u = user();
    long id = turnedOffSeries(u);

    service.delete(u, id, EditScope.ALL, BASE.plusDays(1));

    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(1))).isEmpty();
  }

  /** WP-3558: 단일로 본 뒤 반복이 된 일정을 「이 일정만」(회차 날짜 없음)으로 지우면 409 — 시리즈는 그대로다. */
  @Test
  void delete_thisWithoutOccurrence_onRecurring_isConflict() {
    long u = user();
    long id = service.create(u, recurringReq(null, BASE, BASE.plusHours(1))).id();
    service.update(u, id, recurringReq("FREQ=DAILY", BASE, BASE.plusHours(1)), EditScope.ALL, null);

    assertThatThrownBy(() -> service.validateDeletable(u, id, EditScope.THIS, null))
        .isInstanceOf(CalendarEventConflictException.class);
    assertThatThrownBy(() -> service.delete(u, id, EditScope.THIS, null))
        .isInstanceOf(CalendarEventConflictException.class);
    assertThat(service.list(u, BASE.minusDays(1), BASE.plusDays(3))).hasSize(3);
  }

  /** WP-3558: 여전히 단일인 일정의 「이 일정만」(회차 날짜 없음) 삭제는 지운다. */
  @Test
  void delete_thisWithoutOccurrence_onSingle_deletesEvent() {
    long u = user();
    long id = service.create(u, recurringReq(null, BASE, BASE.plusHours(1))).id();

    service.delete(u, id, EditScope.THIS, null);

    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(1))).isEmpty();
  }

  /** WP-3558: 떼어 낸 회차(override)를 THIS·회차 날짜 없이 지우면 그 회차가 취소되고 되살아나지 않는다. */
  @Test
  void delete_thisWithoutOccurrence_onOverride_cancelsOccurrence() {
    long u = user();
    CalendarEventResponse master =
        service.create(u, recurringReq("FREQ=WEEKLY;COUNT=3", BASE, BASE.plusHours(1)));
    OffsetDateTime second = BASE.plusWeeks(1);
    service.update(
        u, master.id(), editReq("이 회차만", "FREQ=WEEKLY;COUNT=3", second), EditScope.THIS, second);
    Long overrideId = overrideEventId(master.id());

    service.delete(u, overrideId, EditScope.THIS, null);

    assertThat(service.list(u, BASE.minusDays(1), BASE.plusWeeks(4)))
        .extracting(e -> e.startsAt().toInstant())
        .containsExactlyInAnyOrder(BASE.toInstant(), BASE.plusWeeks(2).toInstant());
    assertThat(dsl.fetchExists(CALENDAR_EVENT, CALENDAR_EVENT.ID.eq(overrideId))).isFalse();
  }

  /** 매일 반복으로 만든 뒤 반복을 끈 일정 — 옛 회차를 보고 있는 화면을 흉내 낼 때 쓴다(WP-3558). */
  private long turnedOffSeries(long owner) {
    long id = service.create(owner, recurringReq("FREQ=DAILY", BASE, BASE.plusHours(1))).id();
    // 빈 문자열이 「반복 끄기」다(WP-3351) — null 은 「안 보냄」이라 규칙이 남는다.
    service.update(owner, id, recurringReq("", BASE, BASE.plusHours(1)), EditScope.ALL, null);
    assertThat(service.get(owner, id, null).recurrenceRule()).isNull();
    return id;
  }
}
