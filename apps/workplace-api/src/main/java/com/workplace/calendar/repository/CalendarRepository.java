package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;

import com.workplace.calendar.dto.CalendarResponse;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.Record1;
import org.jooq.SelectConditionStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** calendar 컨테이너 jOOQ 접근. 소유자 스코프 + 테넌트 RLS 는 GUC 로 자동 격리. */
@Repository
@RequiredArgsConstructor
public class CalendarRepository {
  private final DSLContext dsl;

  /**
   * 소유자의 캘린더 목록(position, id 정렬). 연동 캘린더는 email_account JOIN 으로 출처(이메일/공급자) 노출, 비활성 외부 계정의 캘린더는
   * 제외(즉시 hide).
   */
  public List<CalendarResponse> listByOwner(long ownerId) {
    return dsl.select(CALENDAR.asterisk(), EMAIL_ACCOUNT.EMAIL_ADDRESS, EMAIL_ACCOUNT.PROVIDER)
        .from(CALENDAR)
        .leftJoin(EMAIL_ACCOUNT)
        .on(CALENDAR.EXTERNAL_ACCOUNT_ID.eq(EMAIL_ACCOUNT.ID))
        .where(CALENDAR.OWNER_ID.eq(ownerId))
        .and(visibleExternalCondition())
        .orderBy(CALENDAR.POSITION.asc(), CALENDAR.ID.asc())
        .fetch(CalendarRepository::toResponse);
  }

  /**
   * 외부 캘린더 가시성 조건: 로컬 캘린더(external_account_id IS NULL)이거나, 연결된 메일 계정이 활성(disabled_at IS NULL)일 때만
   * 보인다. 계정 soft-delete 시 그 계정의 외부 캘린더를 메일과 동일하게 즉시 숨기기 위함.
   */
  private static Condition visibleExternalCondition() {
    return CALENDAR
        .EXTERNAL_ACCOUNT_ID
        .isNull()
        .or(
            DSL.exists(
                DSL.selectOne()
                    .from(EMAIL_ACCOUNT)
                    .where(EMAIL_ACCOUNT.ID.eq(CALENDAR.EXTERNAL_ACCOUNT_ID))
                    .and(EMAIL_ACCOUNT.DISABLED_AT.isNull())));
  }

  /** 캘린더 생성 — 생성 id 반환. tenant_id 는 GUC DEFAULT 가 채움. */
  public long insert(long ownerId, String name, String color, boolean isDefault, int position) {
    return dsl.insertInto(CALENDAR)
        .set(CALENDAR.OWNER_ID, ownerId)
        .set(CALENDAR.NAME, name)
        .set(CALENDAR.COLOR, color)
        .set(CALENDAR.IS_DEFAULT, isDefault)
        .set(CALENDAR.POSITION, position)
        .returning(CALENDAR.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 기본 캘린더를 없을 때만 넣는다(WP-757) — 이미 있거나 다른 트랜잭션이 막 넣었으면 유일 인덱스(uq_calendar_default)에서 아무것도 하지 않고
   * empty. 같은 사용자의 첫 요청 둘이 동시에 들어와도 늦은 쪽이 409 로 실패하지 않게 한다. 먼저 넣은 쪽이 아직 커밋 전이면 그 커밋까지 기다린다.
   */
  public Optional<Long> insertDefaultIfAbsent(long ownerId, String name, String color) {
    return dsl.insertInto(CALENDAR)
        .set(CALENDAR.OWNER_ID, ownerId)
        .set(CALENDAR.NAME, name)
        .set(CALENDAR.COLOR, color)
        .set(CALENDAR.IS_DEFAULT, true)
        .set(CALENDAR.POSITION, 0)
        .onConflictDoNothing()
        .returning(CALENDAR.ID)
        .fetchOptional(CALENDAR.ID);
  }

  /** 소유자 본인 캘린더 단건. */
  public Optional<CalendarResponse> findByIdForOwner(long ownerId, long id) {
    return dsl.select(CALENDAR.asterisk(), EMAIL_ACCOUNT.EMAIL_ADDRESS, EMAIL_ACCOUNT.PROVIDER)
        .from(CALENDAR)
        .leftJoin(EMAIL_ACCOUNT)
        .on(CALENDAR.EXTERNAL_ACCOUNT_ID.eq(EMAIL_ACCOUNT.ID))
        .where(CALENDAR.ID.eq(id))
        .and(CALENDAR.OWNER_ID.eq(ownerId))
        .and(visibleExternalCondition())
        .fetchOptional()
        .map(CalendarRepository::toResponse);
  }

  /** 소유자 id(권한 검증용). */
  public Optional<Long> findOwnerId(long id) {
    return ownerIdOf(id).fetchOptional(CALENDAR.OWNER_ID);
  }

  /** 캘린더 하나의 소유자 id 조회 — 잠금 없는 읽기와 두 잠금 읽기가 같은 쿼리를 쓴다. */
  private SelectConditionStep<Record1<Long>> ownerIdOf(long id) {
    return dsl.select(CALENDAR.OWNER_ID).from(CALENDAR).where(CALENDAR.ID.eq(id));
  }

  /**
   * 소유자 id 를 읽으며 캘린더 행을 쓰기 잠금(FOR UPDATE)한다 — 캘린더 삭제용(WP-2821). 삭제는 일정을 기본 캘린더로 옮긴 뒤 행을 지우는데(ON
   * DELETE CASCADE), 이 잠금이 그 사이에 같은 캘린더로 들어오는 일정 쓰기({@link #lockForEventWrite})를 삭제 커밋까지 세워 둔다.
   */
  public Optional<Long> lockForUpdate(long id) {
    return ownerIdOf(id).forUpdate().fetchOptional(CALENDAR.OWNER_ID);
  }

  /**
   * 소유자 id 를 읽으며 캘린더 행을 FOR KEY SHARE 로 잠근다 — 일정 생성·이동용(WP-2821). 일정 쓰기끼리는 서로 막지 않고(KEY SHARE 는
   * 공유), 삭제의 FOR UPDATE 와만 충돌해 삭제 중인 캘린더로 일정이 들어가 CASCADE 로 사라지는 것을 막는다.
   */
  public Optional<Long> lockForEventWrite(long id) {
    return ownerIdOf(id).forKeyShare().fetchOptional(CALENDAR.OWNER_ID);
  }

  /** 기본 캘린더 여부. */
  public boolean isDefault(long id) {
    return Boolean.TRUE.equals(
        dsl.select(CALENDAR.IS_DEFAULT)
            .from(CALENDAR)
            .where(CALENDAR.ID.eq(id))
            .fetchOne(CALENDAR.IS_DEFAULT));
  }

  /** 읽기전용(외부 동기화) 컨테이너 여부. 존재하지 않는 id 는 false 반환. */
  public boolean isReadOnly(long calendarId) {
    return Boolean.TRUE.equals(
        dsl.select(CALENDAR.IS_READ_ONLY)
            .from(CALENDAR)
            .where(CALENDAR.ID.eq(calendarId))
            .fetchOne(CALENDAR.IS_READ_ONLY));
  }

  /** 소유자의 기본 캘린더 id(없으면 empty). */
  public Optional<Long> findDefaultId(long ownerId) {
    return dsl.select(CALENDAR.ID)
        .from(CALENDAR)
        .where(CALENDAR.OWNER_ID.eq(ownerId))
        .and(CALENDAR.IS_DEFAULT.isTrue())
        .fetchOptional(CALENDAR.ID);
  }

  /** name/color/position 부분 갱신(null 은 건너뜀) + updated_at. */
  public void update(long id, String name, String color, Integer position) {
    var step = dsl.update(CALENDAR).set(CALENDAR.UPDATED_AT, OffsetDateTime.now());
    if (name != null) step = step.set(CALENDAR.NAME, name);
    if (color != null) step = step.set(CALENDAR.COLOR, color);
    if (position != null) step = step.set(CALENDAR.POSITION, position);
    step.where(CALENDAR.ID.eq(id)).execute();
  }

  /** 캘린더의 외부 동기화 참조 — external_account_id/external_id/is_read_only. 미존재 시 empty. */
  public record CalendarExternalRef(Long externalAccountId, String externalId, boolean readOnly) {}

  /** 컨테이너의 외부 참조 조회(외부 쓰기 라우팅 판정용). */
  public Optional<CalendarExternalRef> findExternalRef(long calendarId) {
    return dsl.select(CALENDAR.EXTERNAL_ACCOUNT_ID, CALENDAR.EXTERNAL_ID, CALENDAR.IS_READ_ONLY)
        .from(CALENDAR)
        .where(CALENDAR.ID.eq(calendarId))
        .fetchOptional()
        .map(
            r ->
                new CalendarExternalRef(
                    r.get(CALENDAR.EXTERNAL_ACCOUNT_ID),
                    r.get(CALENDAR.EXTERNAL_ID),
                    Boolean.TRUE.equals(r.get(CALENDAR.IS_READ_ONLY))));
  }

  /**
   * 연결 계정 자신의 사서함 달력인가(WP-801) — 여기 만든 M365 일정만 태그를 Outlook 범주로 써 넣을 수 있다(CalendarEventRepository 의
   * ownWritableCopy 와 같은 조건). 새 일정에 태그를 실었을 때 Graph 에 일정을 만들기 전에 확인한다.
   */
  public boolean isOwnMailbox(long calendarId) {
    return Boolean.TRUE.equals(
        dsl.select(CALENDAR.IS_OWN_MAILBOX)
            .from(CALENDAR)
            .where(CALENDAR.ID.eq(calendarId))
            .fetchOne(CALENDAR.IS_OWN_MAILBOX));
  }

  /** 삭제. */
  public void delete(long id) {
    dsl.deleteFrom(CALENDAR).where(CALENDAR.ID.eq(id)).execute();
  }

  /** 소유자 캘린더의 최대 position(없으면 -1 → 신규는 0). */
  public int maxPosition(long ownerId) {
    Integer max =
        dsl.select(org.jooq.impl.DSL.max(CALENDAR.POSITION))
            .from(CALENDAR)
            .where(CALENDAR.OWNER_ID.eq(ownerId))
            .fetchOne(0, Integer.class);
    return max == null ? -1 : max;
  }

  /** 외부 연동(M365 등) 캘린더 여부 — external_account_id 보유 시 true. */
  public boolean isExternal(long calendarId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(CALENDAR)
            .where(CALENDAR.ID.eq(calendarId))
            .and(CALENDAR.EXTERNAL_ACCOUNT_ID.isNotNull()));
  }

  /** 한 캘린더의 모든 일정 하드 삭제(event_attendee 는 FK ON DELETE CASCADE). 삭제 건수 반환. */
  public int deleteAllEventsByCalendar(long calendarId) {
    return dsl.deleteFrom(CALENDAR_EVENT)
        .where(CALENDAR_EVENT.CALENDAR_ID.eq(calendarId))
        .execute();
  }

  /** 한 캘린더의 모든 일정을 다른 캘린더로 이동(비기본 삭제 시 데이터 보존). */
  public void moveEventsToCalendar(long fromCalendarId, long toCalendarId) {
    dsl.update(CALENDAR_EVENT)
        .set(CALENDAR_EVENT.CALENDAR_ID, toCalendarId)
        .where(CALENDAR_EVENT.CALENDAR_ID.eq(fromCalendarId))
        .execute();
  }

  private static CalendarResponse toResponse(Record r) {
    return new CalendarResponse(
        r.get(CALENDAR.ID),
        r.get(CALENDAR.NAME),
        r.get(CALENDAR.COLOR),
        r.get(CALENDAR.IS_DEFAULT),
        r.get(CALENDAR.POSITION),
        Boolean.TRUE.equals(r.get(CALENDAR.IS_READ_ONLY)),
        r.get(EMAIL_ACCOUNT.EMAIL_ADDRESS), // 로컬 캘린더는 JOIN 행 없어 null
        r.get(EMAIL_ACCOUNT.PROVIDER), // 로컬 캘린더는 null
        // WP-2172: 로컬(외부 계정 없음) 또는 본인 메일함 캘린더만 태그 가능 — 생성 검사(WP-801)와 같은 기준
        r.get(CALENDAR.EXTERNAL_ACCOUNT_ID) == null
            || Boolean.TRUE.equals(r.get(CALENDAR.IS_OWN_MAILBOX)));
  }
}
