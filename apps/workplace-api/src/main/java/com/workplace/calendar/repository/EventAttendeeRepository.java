package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EVENT_ATTENDEE;
import static com.workplace.jooq.Tables.USER;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * event_attendee 테이블 jOOQ 접근. 테넌트 격리는 RLS(FORCE)가 보장. 주최자(ORGANIZER) 포함 참석자 목록 단일 쿼리를 위한 RFC5545 모델
 * 구현.
 */
@Repository
public class EventAttendeeRepository {

  private final DSLContext dsl;

  public EventAttendeeRepository(DSLContext dsl) {
    this.dsl = dsl;
  }

  /**
   * 참석자 행 + user 메타(이름/kind) 조인 결과 레코드.
   *
   * <p>내부 사용자: userId non-null, externalEmail null. 외부 참석자: userId null, externalEmail non-null,
   * kind="EXTERNAL".
   */
  public record AttendeeRow(
      long eventId,
      Long userId,
      String username,
      String name,
      String kind,
      Long invitedByUserId,
      String role,
      String rsvpStatus,
      OffsetDateTime invitedAt,
      OffsetDateTime respondedAt,
      String externalEmail) {}

  /**
   * 참석자 1명 삽입(tenant_id는 GUC DEFAULT가 채움). 중복은 무시(ON CONFLICT DO NOTHING). 주최자 자신이 삽입될 때는
   * invitedByUserId=null.
   *
   * @return 새로 넣었으면 true, 이미 참석자라 무시됐으면 false(초대 알림을 새 참석자에게만 보내려고 — WP-540)
   */
  public boolean insert(
      long eventId, long userId, Long invitedByUserId, String role, String rsvpStatus) {
    return dsl.insertInto(EVENT_ATTENDEE)
            .set(EVENT_ATTENDEE.EVENT_ID, eventId)
            .set(EVENT_ATTENDEE.USER_ID, userId)
            .set(EVENT_ATTENDEE.INVITED_BY_USER_ID, invitedByUserId)
            .set(EVENT_ATTENDEE.ROLE, role)
            .set(EVENT_ATTENDEE.RSVP_STATUS, rsvpStatus)
            .onConflict(EVENT_ATTENDEE.EVENT_ID, EVENT_ATTENDEE.USER_ID)
            .doNothing()
            .execute()
        > 0;
  }

  /**
   * 내부 참석자 여러 명을 한 번에 삽입(WP-1112) — 큰 조직을 한꺼번에 초대할 때 사람마다 INSERT 하지 않게 한 문장으로 넣는다. 이미 참석자인 사람은 그대로
   * 둔다(ON CONFLICT DO NOTHING).
   *
   * @param rsvpByUser 넣을 사람 → RSVP 초기값(빈 맵이면 아무것도 하지 않는다)
   * @return 새로 넣은 user_id(이미 참석자라 무시된 사람은 빠진다 — 초대 알림을 새 참석자에게만 보내려고, WP-540)
   */
  public Set<Long> insertAll(
      long eventId, Map<Long, String> rsvpByUser, Long invitedByUserId, String role) {
    if (rsvpByUser.isEmpty()) return Set.of();
    var insert =
        dsl.insertInto(
            EVENT_ATTENDEE,
            EVENT_ATTENDEE.EVENT_ID,
            EVENT_ATTENDEE.USER_ID,
            EVENT_ATTENDEE.INVITED_BY_USER_ID,
            EVENT_ATTENDEE.ROLE,
            EVENT_ATTENDEE.RSVP_STATUS);
    for (var e : rsvpByUser.entrySet()) {
      insert = insert.values(eventId, e.getKey(), invitedByUserId, role, e.getValue());
    }
    return new HashSet<>(
        insert
            .onConflict(EVENT_ATTENDEE.EVENT_ID, EVENT_ATTENDEE.USER_ID)
            .doNothing()
            .returning(EVENT_ATTENDEE.USER_ID)
            .fetch(EVENT_ATTENDEE.USER_ID));
  }

  /**
   * 외부(우리 user 아님) 참석자 삽입. user_id=NULL, external_email/name 으로 식별. 중복은 무시(ON CONFLICT DO NOTHING —
   * event_attendee_external_uq 부분 인덱스).
   */
  public void insertExternal(
      long eventId, String email, String displayName, String role, String rsvpStatus) {
    dsl.insertInto(EVENT_ATTENDEE)
        .set(EVENT_ATTENDEE.EVENT_ID, eventId)
        .set(EVENT_ATTENDEE.EXTERNAL_EMAIL, email)
        .set(EVENT_ATTENDEE.EXTERNAL_NAME, displayName)
        .set(EVENT_ATTENDEE.ROLE, role)
        .set(EVENT_ATTENDEE.RSVP_STATUS, rsvpStatus)
        .onDuplicateKeyIgnore()
        .execute();
  }

  /** 한 캘린더 소속 일정들의 내부 참석자 userId(중복 제거, user_id NULL 인 외부 참석자 제외). 캘린더 초기화 통지 수신자 수집용. */
  public List<Long> findInternalUserIdsByCalendar(long calendarId) {
    return dsl.selectDistinct(EVENT_ATTENDEE.USER_ID)
        .from(EVENT_ATTENDEE)
        .join(CALENDAR_EVENT)
        .on(CALENDAR_EVENT.ID.eq(EVENT_ATTENDEE.EVENT_ID))
        .where(CALENDAR_EVENT.CALENDAR_ID.eq(calendarId))
        .and(EVENT_ATTENDEE.USER_ID.isNotNull())
        .fetch(EVENT_ATTENDEE.USER_ID);
  }

  /**
   * 한 캘린더 소속 일정별 내부 참석자 userId(외부 참석자 제외) — 외부 동기화가 바뀌거나 지워질 일정의 참석자에게 알리려고 변경 *전* 명단을 한 번에
   * 읽는다(WP-1733). 동기화 구간 [from, to) 과 겹치는 일정만 읽는다 — 동기화가 고치거나(calendarView 는 구간과 겹치는 일정) 지우는(구간과
   * 겹침, WP-2986) 일정은 모두 여기에 들고, 지난 일정 전부를 10분마다 읽지 않으려고. 참석자가 없는 일정은 맵에 없다.
   */
  public Map<Long, Set<Long>> findInternalUserIdsByEventInCalendar(
      long calendarId, OffsetDateTime from, OffsetDateTime to) {
    Map<Long, Set<Long>> out = new HashMap<>();
    dsl.select(EVENT_ATTENDEE.EVENT_ID, EVENT_ATTENDEE.USER_ID)
        .from(EVENT_ATTENDEE)
        .join(CALENDAR_EVENT)
        .on(CALENDAR_EVENT.ID.eq(EVENT_ATTENDEE.EVENT_ID))
        .where(CALENDAR_EVENT.CALENDAR_ID.eq(calendarId))
        .and(CALENDAR_EVENT.STARTS_AT.lt(to))
        .and(CALENDAR_EVENT.ENDS_AT.ge(from))
        .and(EVENT_ATTENDEE.USER_ID.isNotNull())
        .forEach(r -> out.computeIfAbsent(r.value1(), k -> new HashSet<>()).add(r.value2()));
    return out;
  }

  /** 주어진 일정들의 내부 참석자 userId(중복 제거, 외부 참석자 제외) — 동기화로 바뀐 일정의 변경 *후* 명단 수집용(WP-1733). */
  public Set<Long> findInternalUserIdsByEvents(Collection<Long> eventIds) {
    if (eventIds.isEmpty()) return Set.of();
    return new HashSet<>(
        dsl.selectDistinct(EVENT_ATTENDEE.USER_ID)
            .from(EVENT_ATTENDEE)
            .where(EVENT_ATTENDEE.EVENT_ID.in(eventIds))
            .and(EVENT_ATTENDEE.USER_ID.isNotNull())
            .fetch(EVENT_ATTENDEE.USER_ID));
  }

  /** 단일 이벤트의 참석자 목록 조회. findByEvents 위임으로 코드 중복 제거. */
  public List<AttendeeRow> findByEvent(long eventId) {
    return findByEvents(List.of(eventId));
  }

  /**
   * 배치 조회(event_id IN ...) — list 렌더링 시 N+1 쿼리 회피. ORGANIZER 먼저, 이후 초대 순서대로 정렬.
   *
   * <p>외부 참석자(user_id NULL)를 포함하기 위해 USER 를 LEFT JOIN 으로 변경. 외부 참석자는 username/name/kind 가 null 이므로
   * externalEmail 필드에 email, kind 를 "EXTERNAL" 로 매핑한다.
   */
  public List<AttendeeRow> findByEvents(Collection<Long> eventIds) {
    if (eventIds.isEmpty()) return List.of();
    return dsl.select(
            EVENT_ATTENDEE.EVENT_ID,
            EVENT_ATTENDEE.USER_ID,
            USER.USERNAME,
            USER.NAME,
            USER.KIND,
            EVENT_ATTENDEE.INVITED_BY_USER_ID,
            EVENT_ATTENDEE.ROLE,
            EVENT_ATTENDEE.RSVP_STATUS,
            EVENT_ATTENDEE.INVITED_AT,
            EVENT_ATTENDEE.RESPONDED_AT,
            EVENT_ATTENDEE.EXTERNAL_EMAIL,
            EVENT_ATTENDEE.EXTERNAL_NAME)
        .from(EVENT_ATTENDEE)
        .leftJoin(USER)
        .on(USER.ID.eq(EVENT_ATTENDEE.USER_ID))
        .where(EVENT_ATTENDEE.EVENT_ID.in(eventIds))
        .orderBy(EVENT_ATTENDEE.ROLE.desc(), EVENT_ATTENDEE.INVITED_AT.asc()) // ORGANIZER 먼저
        .fetch(
            r -> {
              // 외부 참석자: user_id IS NULL → kind="EXTERNAL", name=external_name
              boolean isExternal = r.get(EVENT_ATTENDEE.USER_ID) == null;
              return new AttendeeRow(
                  r.get(EVENT_ATTENDEE.EVENT_ID),
                  r.get(EVENT_ATTENDEE.USER_ID),
                  isExternal ? null : r.get(USER.USERNAME),
                  isExternal ? r.get(EVENT_ATTENDEE.EXTERNAL_NAME) : r.get(USER.NAME),
                  isExternal ? "EXTERNAL" : r.get(USER.KIND),
                  r.get(EVENT_ATTENDEE.INVITED_BY_USER_ID),
                  r.get(EVENT_ATTENDEE.ROLE),
                  r.get(EVENT_ATTENDEE.RSVP_STATUS),
                  r.get(EVENT_ATTENDEE.INVITED_AT),
                  r.get(EVENT_ATTENDEE.RESPONDED_AT),
                  r.get(EVENT_ATTENDEE.EXTERNAL_EMAIL));
            });
  }

  /**
   * 일정 id 별 참석자 행 수(주최자·외부 참석자 포함)를 쿼리 한 번에 센다(WP-1703, N+1 금지) — 목록 응답의 attendeeCount 와 같은 셈. 행이
   * 없는 일정은 결과에 없다(0 으로 본다). 빈 입력은 쿼리 없이 빈 맵.
   */
  public Map<Long, Integer> countByEvents(Collection<Long> eventIds) {
    Map<Long, Integer> out = new HashMap<>();
    if (eventIds == null || eventIds.isEmpty()) return out;
    dsl.select(EVENT_ATTENDEE.EVENT_ID, DSL.count())
        .from(EVENT_ATTENDEE)
        .where(EVENT_ATTENDEE.EVENT_ID.in(eventIds))
        .groupBy(EVENT_ATTENDEE.EVENT_ID)
        .fetch()
        .forEach(r -> out.put(r.value1(), r.value2()));
    return out;
  }

  /** 이벤트에 특정 사용자가 참석자로 등록되어 있는지 확인. 권한 검사 등에 사용. */
  public boolean existsForUser(long eventId, long userId) {
    return dsl.fetchExists(
        dsl.selectFrom(EVENT_ATTENDEE)
            .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId))
            .and(EVENT_ATTENDEE.USER_ID.eq(userId)));
  }

  /** 내부 참석자의 현재 RSVP 상태 — 참석자 행이 없으면 빈 값(WP-2372). 응답을 바꾸기 전에 읽어 「같은 응답을 다시 눌렀는지」 가리는 데 쓴다. */
  public Optional<String> findRsvpStatus(long eventId, long userId) {
    return dsl.select(EVENT_ATTENDEE.RSVP_STATUS)
        .from(EVENT_ATTENDEE)
        .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId))
        .and(EVENT_ATTENDEE.USER_ID.eq(userId))
        // 같은 사람의 응답 요청이 동시에 두 번 들어와도 둘 다 옛 값을 읽고 알림을 두 번 내지 않도록 행을 잠가 읽는다(트랜잭션 안에서 부른다).
        .forUpdate()
        .fetchOptional(EVENT_ATTENDEE.RSVP_STATUS);
  }

  /** RSVP 상태 업데이트 + responded_at 기록. 반환값: 실제 영향 받은 행 수(0=참석자 미존재). */
  public int updateRsvp(long eventId, long userId, String rsvpStatus) {
    return dsl.update(EVENT_ATTENDEE)
        .set(EVENT_ATTENDEE.RSVP_STATUS, rsvpStatus)
        .set(EVENT_ATTENDEE.RESPONDED_AT, OffsetDateTime.now())
        .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId))
        .and(EVENT_ATTENDEE.USER_ID.eq(userId))
        .execute();
  }

  /**
   * 시간이 바뀐 일정의 응답을 「응답 필요」로 되돌린다(WP-712) — 새 시간에 다시 답하게 한다(Google·Outlook 방식). 주최자 행과 AI(AGENT)
   * 참석자는 그대로 둔다 — 주최자는 응답 대상이 아니고, AI 는 항상 수락으로 고정돼 다시 답할 방법이 없다. 외부 이메일 참석자(user_id null)는 되돌린다.
   */
  public int resetRsvpForReschedule(long eventId) {
    return dsl.update(EVENT_ATTENDEE)
        .set(EVENT_ATTENDEE.RSVP_STATUS, "NEEDS_ACTION")
        .setNull(EVENT_ATTENDEE.RESPONDED_AT)
        .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId))
        .and(EVENT_ATTENDEE.ROLE.ne("ORGANIZER"))
        .and(
            EVENT_ATTENDEE
                .USER_ID
                .isNull()
                .or(
                    EVENT_ATTENDEE.USER_ID.notIn(
                        dsl.select(USER.ID).from(USER).where(USER.KIND.eq("AGENT")))))
        .execute();
  }

  /** 이벤트에서 특정 참석자 제거. 반환값: 실제 삭제된 행 수(0=원래 미등록). */
  public int deleteByEventAndUser(long eventId, long userId) {
    return dsl.deleteFrom(EVENT_ATTENDEE)
        .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId))
        .and(EVENT_ATTENDEE.USER_ID.eq(userId))
        .execute();
  }

  /** 외부 참석자 RSVP 갱신 — external_email 기준. */
  public int updateRsvpByExternalEmail(long eventId, String externalEmail, String rsvpStatus) {
    return dsl.update(EVENT_ATTENDEE)
        .set(EVENT_ATTENDEE.RSVP_STATUS, rsvpStatus)
        .set(EVENT_ATTENDEE.RESPONDED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(
            EVENT_ATTENDEE
                .EVENT_ID
                .eq(eventId)
                .and(EVENT_ATTENDEE.EXTERNAL_EMAIL.equalIgnoreCase(externalEmail)))
        .execute();
  }

  /** 주최자 외 참석자(내부·외부 이메일)가 한 명이라도 있는지 — Outlook 전환 적격 판정용, 행을 모두 읽지 않는다(WP-2155). */
  public boolean existsNonOrganizer(long eventId) {
    return dsl.fetchExists(
        dsl.select(EVENT_ATTENDEE.ID)
            .from(EVENT_ATTENDEE)
            .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId).and(EVENT_ATTENDEE.ROLE.ne("ORGANIZER"))));
  }

  /** 해당 이벤트에서 userId 가 ORGANIZER 역할인지 확인. */
  public boolean isOrganizer(long eventId, long userId) {
    return dsl.fetchExists(
        dsl.select(EVENT_ATTENDEE.ID)
            .from(EVENT_ATTENDEE)
            .where(
                EVENT_ATTENDEE
                    .EVENT_ID
                    .eq(eventId)
                    .and(EVENT_ATTENDEE.USER_ID.eq(userId))
                    .and(EVENT_ATTENDEE.ROLE.eq("ORGANIZER"))));
  }

  /**
   * eventIds 중 주인이 그 일정의 주최자(ORGANIZER 행)인 일정 id — 같은 미팅의 동기화 사본이 여러 장일 때 주최자 달력의 사본을 고르는 데
   * 쓴다(WP-871). 동기화 사본에는 주최자가 ORGANIZER 행으로 실리므로, 그 행의 사용자가 사본 주인과 같으면 주최자 사본이다. 빈 목록이면 DB 를 읽지
   * 않는다.
   */
  public Set<Long> organizerOwnedEventIds(Collection<Long> eventIds) {
    if (eventIds.isEmpty()) {
      return Set.of();
    }
    return dsl.select(EVENT_ATTENDEE.EVENT_ID)
        .from(EVENT_ATTENDEE)
        .join(CALENDAR_EVENT)
        .on(CALENDAR_EVENT.ID.eq(EVENT_ATTENDEE.EVENT_ID))
        .where(EVENT_ATTENDEE.EVENT_ID.in(eventIds))
        .and(EVENT_ATTENDEE.ROLE.eq("ORGANIZER"))
        .and(EVENT_ATTENDEE.USER_ID.eq(CALENDAR_EVENT.OWNER_ID))
        .fetchSet(EVENT_ATTENDEE.EVENT_ID);
  }

  /**
   * userId 가 이 일정의 비주최자인지(WP-200 수정·삭제 차단 판정) — 내 행이 ATTENDEE 이거나, 다른 내부 사용자가 ORGANIZER 면 true. 외부
   * 이메일 주최자는 별칭으로 온 내 미팅일 수 있어 차단 근거로 쓰지 않는다. 행 조회 없이 EXISTS 한 번.
   */
  public boolean isNonOrganizer(long eventId, long userId) {
    return dsl.fetchExists(
        dsl.select(EVENT_ATTENDEE.ID)
            .from(EVENT_ATTENDEE)
            .where(EVENT_ATTENDEE.EVENT_ID.eq(eventId))
            .and(
                EVENT_ATTENDEE
                    .USER_ID
                    .eq(userId)
                    .and(EVENT_ATTENDEE.ROLE.eq("ATTENDEE"))
                    .or(
                        EVENT_ATTENDEE
                            .ROLE
                            .eq("ORGANIZER")
                            .and(EVENT_ATTENDEE.USER_ID.isNotNull())
                            .and(EVENT_ATTENDEE.USER_ID.ne(userId)))));
  }

  /** 외부 참석자 삭제 — external_email 기준. */
  public int deleteByEventAndExternalEmail(long eventId, String externalEmail) {
    return dsl.deleteFrom(EVENT_ATTENDEE)
        .where(
            EVENT_ATTENDEE
                .EVENT_ID
                .eq(eventId)
                .and(EVENT_ATTENDEE.EXTERNAL_EMAIL.equalIgnoreCase(externalEmail)))
        .execute();
  }
}
