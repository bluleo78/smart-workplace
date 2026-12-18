package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;

import com.workplace.global.validation.ShowAs;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 외부 공급자(M365 Graph 등)에서 동기화된 캘린더 컨테이너·일정의 upsert/prune/reconcile.
 *
 * <p>calendar 및 calendar_event 테이블의 external_id / external_account_id 컬럼(V106)을 이용해 멱등 upsert를
 * 수행한다. 외부 일정은 사용자가 직접 편집하지 않으므로 recurrence_rule · color 를 항상 null 로 저장하고, 컨테이너 색만 적용한다.
 */
@Repository
@RequiredArgsConstructor
public class ExternalCalendarRepository {

  private final DSLContext dsl;

  /**
   * 외부 달력 컨테이너 upsert.
   *
   * <p>(external_account_id, external_id) 충돌 시 name/color/is_read_only 를 갱신, 신규이면 is_default=false,
   * position=0 으로 INSERT. tenant_id 는 GUC DEFAULT 가 채운다.
   *
   * @param ownerId 달력 소유자 user id
   * @param externalAccountId email_account.id (FK)
   * @param externalId 공급자 측 달력 식별자
   * @param name 달력 이름
   * @param color 달력 색
   * @param readOnly Graph canEdit=false 이면 true (공휴일·생일 달력 등 편집 불가 컨테이너). 재동기화 시 doUpdate 에도 반영해
   *     canEdit 변화를 즉시 반영한다.
   * @param ownMailbox 연결 계정 자신의 사서함 달력인지(Graph owner = 기본 달력의 owner, WP-716). 편집 권한으로 공유받은 동료 달력은
   *     false — 앱 태그를 Outlook 범주로 써 넣지 못한다. 재동기화 때도 갱신한다.
   * @return 컨테이너 calendar.id
   */
  public long upsertExternalCalendar(
      long ownerId,
      long externalAccountId,
      String externalId,
      String name,
      String color,
      boolean readOnly,
      boolean ownMailbox) {
    return dsl.insertInto(CALENDAR)
        .set(CALENDAR.OWNER_ID, ownerId)
        .set(CALENDAR.EXTERNAL_ACCOUNT_ID, externalAccountId)
        .set(CALENDAR.EXTERNAL_ID, externalId)
        .set(CALENDAR.NAME, name)
        .set(CALENDAR.COLOR, color)
        .set(CALENDAR.IS_READ_ONLY, readOnly)
        .set(CALENDAR.IS_OWN_MAILBOX, ownMailbox)
        .set(CALENDAR.IS_DEFAULT, false)
        .set(CALENDAR.POSITION, 0)
        // 부분 유니크 인덱스(WHERE external_account_id IS NOT NULL) 기준 충돌
        .onConflict(CALENDAR.EXTERNAL_ACCOUNT_ID, CALENDAR.EXTERNAL_ID)
        .where(CALENDAR.EXTERNAL_ACCOUNT_ID.isNotNull())
        .doUpdate()
        .set(CALENDAR.NAME, name)
        .set(CALENDAR.COLOR, color)
        .set(CALENDAR.IS_READ_ONLY, readOnly) // canEdit 변화 반영 — 배포 후 첫 동기화에서 기존 RO 정정
        .set(CALENDAR.IS_OWN_MAILBOX, ownMailbox) // 배포 후 첫 동기화에서 옛 행(기본 FALSE)을 채운다
        .set(CALENDAR.UPDATED_AT, OffsetDateTime.now())
        .returning(CALENDAR.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 이미 저장된 외부 달력의 내 사서함 표시(is_own_mailbox)를 읽는다 — 처음 보는 달력이면 false(WP-2996 리뷰 후속). /me 별칭을 읽지 못한
   * 회차에 저장값을 유지하려고 쓴다.
   */
  public boolean isOwnMailbox(long externalAccountId, String externalId) {
    return dsl.select(CALENDAR.IS_OWN_MAILBOX)
        .from(CALENDAR)
        .where(CALENDAR.EXTERNAL_ACCOUNT_ID.eq(externalAccountId))
        .and(CALENDAR.EXTERNAL_ID.eq(externalId))
        .fetchOptional(CALENDAR.IS_OWN_MAILBOX)
        .map(Boolean.TRUE::equals)
        .orElse(false);
  }

  /**
   * 외부 일정 upsert — 실제로 바뀌었는지도 함께 돌려준다(WP-1733).
   *
   * <p>(calendar_id, external_id) 충돌 시 동기화 필드 중 하나라도 다를 때만 갱신한다({@code DO UPDATE ... WHERE (기존 값)
   * IS DISTINCT FROM (새 값)}). 값이 모두 같으면 갱신하지 않아 RETURNING 이 비고, 이때는 기존 id 를 따로 읽어 changed=false 로
   * 돌려준다 — 바뀐 일정의 내부 참석자에게만 동기화 알림을 보내려고. updated_at 은 비교하지 않고 실제 갱신 때만 바꾼다. recurrence_rule ·
   * color 는 항상 null(외부 일정은 펼친 occurrence, 컨테이너 색 상속).
   *
   * @param ownerId 일정 소유자 user id
   * @param calendarId 소속 컨테이너 calendar.id
   * @param externalId 공급자 측 일정 식별자
   * @param row 일정 데이터
   * @return calendar_event.id 와 이번 호출로 새로 넣었거나 값이 바뀌었는지
   */
  public ExternalEventUpsert upsertExternalEvent(
      long ownerId, long calendarId, String externalId, ExternalEventRow row) {
    // 동기화가 덮어쓰는 필드 중 하나라도 새 값(EXCLUDED)과 다르면 갱신 대상 — NULL 끼리는 같다고 본다(IS DISTINCT FROM).
    Condition differs =
        DSL.or(
            CALENDAR_EVENT.TITLE.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.TITLE)),
            CALENDAR_EVENT.DESCRIPTION.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.DESCRIPTION)),
            CALENDAR_EVENT.STARTS_AT.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.STARTS_AT)),
            CALENDAR_EVENT.ENDS_AT.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.ENDS_AT)),
            CALENDAR_EVENT.ALL_DAY.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.ALL_DAY)),
            CALENDAR_EVENT.LOCATION.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.LOCATION)),
            CALENDAR_EVENT.ICAL_UID.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.ICAL_UID)),
            CALENDAR_EVENT.ONLINE_MEETING_URL.isDistinctFrom(
                DSL.excluded(CALENDAR_EVENT.ONLINE_MEETING_URL)),
            CALENDAR_EVENT.SERIES_MASTER_ID.isDistinctFrom(
                DSL.excluded(CALENDAR_EVENT.SERIES_MASTER_ID)),
            CALENDAR_EVENT.EXTERNAL_TYPE.isDistinctFrom(DSL.excluded(CALENDAR_EVENT.EXTERNAL_TYPE)),
            // 표시 형식만 바뀌어도 갱신 대상(WP-2928). NULL 은 busy 로 읽으므로 양쪽을 기본값으로 채워 비교한다 — 기존 행(NULL)과
            // 동기화 값 busy 를 「바뀜」으로 잡아 첫 동기화에 모든 연동 일정의 updated_at 이 갱신되지 않게.
            DSL.coalesce(CALENDAR_EVENT.SHOW_AS, DSL.inline(ShowAs.DEFAULT))
                .isDistinctFrom(
                    DSL.coalesce(
                        DSL.excluded(CALENDAR_EVENT.SHOW_AS), DSL.inline(ShowAs.DEFAULT))));
    Optional<Long> written =
        dsl.insertInto(CALENDAR_EVENT)
            .set(CALENDAR_EVENT.OWNER_ID, ownerId)
            .set(CALENDAR_EVENT.CALENDAR_ID, calendarId)
            .set(CALENDAR_EVENT.EXTERNAL_ID, externalId)
            .set(CALENDAR_EVENT.TITLE, row.title())
            .set(CALENDAR_EVENT.DESCRIPTION, row.description())
            .set(CALENDAR_EVENT.STARTS_AT, row.startsAt())
            .set(CALENDAR_EVENT.ENDS_AT, row.endsAt())
            .set(CALENDAR_EVENT.ALL_DAY, row.allDay())
            .set(CALENDAR_EVENT.LOCATION, row.location())
            .set(CALENDAR_EVENT.ICAL_UID, row.iCalUid())
            .set(CALENDAR_EVENT.ONLINE_MEETING_URL, row.onlineMeetingUrl())
            .set(CALENDAR_EVENT.SERIES_MASTER_ID, row.seriesMasterId())
            .set(CALENDAR_EVENT.EXTERNAL_TYPE, row.externalType())
            .set(CALENDAR_EVENT.SHOW_AS, row.showAs())
            // 부분 유니크 인덱스(WHERE external_id IS NOT NULL) 기준 충돌
            .onConflict(CALENDAR_EVENT.CALENDAR_ID, CALENDAR_EVENT.EXTERNAL_ID)
            .where(CALENDAR_EVENT.EXTERNAL_ID.isNotNull())
            .doUpdate()
            .set(CALENDAR_EVENT.TITLE, row.title())
            .set(CALENDAR_EVENT.DESCRIPTION, row.description())
            .set(CALENDAR_EVENT.STARTS_AT, row.startsAt())
            .set(CALENDAR_EVENT.ENDS_AT, row.endsAt())
            .set(CALENDAR_EVENT.ALL_DAY, row.allDay())
            .set(CALENDAR_EVENT.LOCATION, row.location())
            .set(CALENDAR_EVENT.ICAL_UID, row.iCalUid())
            .set(CALENDAR_EVENT.ONLINE_MEETING_URL, row.onlineMeetingUrl())
            .set(CALENDAR_EVENT.SERIES_MASTER_ID, row.seriesMasterId())
            .set(CALENDAR_EVENT.EXTERNAL_TYPE, row.externalType())
            .set(CALENDAR_EVENT.SHOW_AS, row.showAs())
            .set(CALENDAR_EVENT.UPDATED_AT, OffsetDateTime.now())
            // 값이 모두 같으면 갱신하지 않는다 — 행이 돌아오지 않는 것으로 「변화 없음」을 안다.
            .where(differs)
            .returning(CALENDAR_EVENT.ID)
            .fetchOptional()
            .map(r -> r.getId());
    if (written.isPresent()) {
      return new ExternalEventUpsert(written.get(), true);
    }
    // 변화 없음 — 갱신을 건너뛰어 RETURNING 이 비었으니 기존 행 id 를 읽는다(같은 tx 안이라 충돌 행이 반드시 있다).
    long id =
        dsl.select(CALENDAR_EVENT.ID)
            .from(CALENDAR_EVENT)
            .where(CALENDAR_EVENT.CALENDAR_ID.eq(calendarId))
            .and(CALENDAR_EVENT.EXTERNAL_ID.eq(externalId))
            .fetchSingle(CALENDAR_EVENT.ID);
    return new ExternalEventUpsert(id, false);
  }

  /**
   * 외부 일정 upsert 결과(WP-1733).
   *
   * @param id calendar_event.id
   * @param changed 새로 넣었거나 동기화 필드가 실제로 바뀌었으면 true
   */
  public record ExternalEventUpsert(long id, boolean changed) {}

  /**
   * 동기 창에서 수신되지 않은 외부 일정 삭제 — 단, 동기화 구간 [from, to) 과 겹치는 일정만 prune 대상(calendarView 와 같은 기준,
   * WP-2986). 구간 앞에 시작한 일정은 끝이 하한(시간 일정 from+1분·종일 from+1일) 뒤일 때만 지운다 — 저장 시각과 Graph 가 보는 실제 시각의
   * 차이를 덮는다.
   *
   * <p>윈도우 밖(예: 미래로 멀리 떨어진 write-through 생성 일정)은 calendarView 가 가져오지 못해 keep 에 들지 않으므로, 날짜 경계를 두지
   * 않으면 잘못 삭제된다(#502 — #501 stranded 버그의 거울상).
   *
   * <p>이 시각 뒤에 연결·갱신된 행은 그 동기화의 정리가 모른다 — 수집 시작 뒤에 external_id 가 붙은 행을 같은 동기화가 지우지 않도록 건너뛰고 다음 동기화에
   * 맡긴다(WP-2156 경합). {@link #eventIdsWithCategoriesWrittenAfter} 와 같은 관점이다.
   *
   * @param calendarId 대상 컨테이너 id
   * @param keepExternalIds 유지할 external_id 집합
   * @param from 동기화 윈도우 시작 — 겹침 판정의 하한
   * @param to 동기화 윈도우 끝(배타) — 이 시각 전에 시작하는 일정만 대상
   * @param since 동기화 수집 시작 시각(앱 서버 시계) — 이 시각 이후(같은 시각 포함)에 갱신된 행은 삭제하지 않는다
   * @return 삭제된 일정 id — 지워진 일정의 내부 참석자에게 알리려고 돌려준다(WP-1733, 참석자 행은 cascade 로 함께 사라지므로 명단은 호출자가 삭제
   *     전에 읽어 둔다)
   */
  public List<Long> pruneEventsNotIn(
      long calendarId,
      Set<String> keepExternalIds,
      OffsetDateTime from,
      OffsetDateTime to,
      OffsetDateTime since) {
    Condition cond = pruneCondition(calendarId, keepExternalIds, from, to, since);
    return dsl.deleteFrom(CALENDAR_EVENT)
        .where(cond)
        .returning(CALENDAR_EVENT.ID)
        .fetch(CALENDAR_EVENT.ID);
  }

  /**
   * prune 후보 external_id 를 읽기만 한다(WP-2988) — 삭제 전에 Graph 단건 조회로 정말 지워졌는지 확인할 대상이다. {@link
   * #pruneEventsNotIn} 과 같은 조건({@link #pruneCondition})을 써서 후보와 실제 삭제 대상이 어긋나지 않는다.
   *
   * @param calendarId 대상 컨테이너 id
   * @param keepExternalIds 유지할 external_id 집합
   * @param from 동기화 윈도우 시작
   * @param to 동기화 윈도우 끝(배타)
   * @param since 동기화 수집 시작 시각 — 이 시각 이후 갱신된 행은 후보가 아니다
   * @return 후보 external_id
   */
  public List<String> findPruneCandidateExternalIds(
      long calendarId,
      Set<String> keepExternalIds,
      OffsetDateTime from,
      OffsetDateTime to,
      OffsetDateTime since) {
    return dsl.select(CALENDAR_EVENT.EXTERNAL_ID)
        .from(CALENDAR_EVENT)
        .where(pruneCondition(calendarId, keepExternalIds, from, to, since))
        // 확인 상한(PRUNE_CONFIRM_LIMIT)이 늘 같은 행에 걸려 나머지가 영영 확인 안 되지 않도록 회차마다 순서를 섞는다(WP-2988).
        .orderBy(DSL.rand())
        .fetch(CALENDAR_EVENT.EXTERNAL_ID);
  }

  /** prune 대상 조건(WP-2988 에서 추출) — 삭제({@link #pruneEventsNotIn})와 후보 조회가 같은 조건을 공유한다. */
  private Condition pruneCondition(
      long calendarId,
      Set<String> keepExternalIds,
      OffsetDateTime from,
      OffsetDateTime to,
      OffsetDateTime since) {
    Condition cond =
        CALENDAR_EVENT
            .CALENDAR_ID
            .eq(calendarId)
            .and(CALENDAR_EVENT.EXTERNAL_ID.isNotNull())
            // 구간과 겹치는 일정(calendarView 와 같은 기준, WP-2986) — 구간 안 시작은 늘, 구간 앞 시작은 끝이 하한 뒤일 때 대상이다.
            // 하한 여유: 시간 일정 1분(길이 0 일정은 끝을 시작+1분으로 저장 — normalizedEnd), 종일 1일(UTC 자정 저장이라 실제 시각과 최대
            // 14h 차이).
            .and(
                CALENDAR_EVENT
                    .STARTS_AT
                    .ge(from)
                    .or(
                        CALENDAR_EVENT.ENDS_AT.gt(
                            DSL.when(CALENDAR_EVENT.ALL_DAY.isTrue(), DSL.val(from.plusDays(1)))
                                .otherwise(DSL.val(from.plusMinutes(1))))))
            .and(CALENDAR_EVENT.STARTS_AT.lt(to));
    if (!keepExternalIds.isEmpty()) {
      cond = cond.and(CALENDAR_EVENT.EXTERNAL_ID.notIn(keepExternalIds));
    }
    // 수집 시작 뒤에 연결·갱신된 행은 이 동기화가 모른다 — 같은 수준의 AND 로만 붙여 keep 조건을 침범하지 않는다(WP-2156).
    cond = cond.and(CALENDAR_EVENT.UPDATED_AT.lt(since));
    return cond;
  }

  /**
   * 주어진 일정 중 앱에서 Outlook 범주를 {@code since} 이후에 써 넣은 일정 id(WP-716) — 동기화가 수집을 시작한 뒤 앱이 범주를 써 넣었다면 그
   * 동기화가 가진 범주는 써 넣기 전 값이라, 그 일정의 범주 연결은 건너뛰고 다음 동기화에 맡긴다.
   *
   * @param since 동기화 수집 시작 시각(앱 서버 시계 — 써 넣기 표시와 같은 시계)
   */
  public Set<Long> eventIdsWithCategoriesWrittenAfter(
      Collection<Long> eventIds, OffsetDateTime since) {
    if (eventIds.isEmpty()) return Set.of();
    return new HashSet<>(
        dsl.select(CALENDAR_EVENT.ID)
            .from(CALENDAR_EVENT)
            .where(CALENDAR_EVENT.ID.in(eventIds))
            .and(CALENDAR_EVENT.CATEGORIES_WRITTEN_AT.gt(since))
            .fetch(CALENDAR_EVENT.ID));
  }

  /**
   * 계정에 속한 외부 컨테이너 id 목록.
   *
   * <p>공급자 측에서 삭제된 달력을 감지하기 위한 reconcile 용도.
   *
   * @param externalAccountId email_account.id
   * @return calendar.id 목록
   */
  public List<Long> listExternalCalendarIds(long externalAccountId) {
    return dsl.select(CALENDAR.ID)
        .from(CALENDAR)
        .where(CALENDAR.EXTERNAL_ACCOUNT_ID.eq(externalAccountId))
        .fetch(CALENDAR.ID);
  }

  /**
   * (계정, 공급자 달력 id) 로 기존 외부 컨테이너 id 를 찾는다.
   *
   * <p>동기화에 실패한 달력을 reconcile-delete 대상에서 빼는 데 쓴다(WP-1710) — 공급자에는 그대로 있는 달력이므로 지우면 안 된다.
   *
   * @param externalAccountId email_account.id
   * @param externalId 공급자 측 달력 식별자
   * @return calendar.id, 아직 로컬에 없으면 empty
   */
  public Optional<Long> findExternalCalendarId(long externalAccountId, String externalId) {
    return dsl.select(CALENDAR.ID)
        .from(CALENDAR)
        .where(CALENDAR.EXTERNAL_ACCOUNT_ID.eq(externalAccountId))
        .and(CALENDAR.EXTERNAL_ID.eq(externalId))
        .fetchOptional(CALENDAR.ID);
  }

  /**
   * 외부 컨테이너 삭제.
   *
   * <p>calendar_event 는 calendar_id FK ON DELETE CASCADE 로 함께 삭제된다.
   *
   * @param calendarId 삭제할 컨테이너 id
   */
  public void deleteExternalCalendar(long calendarId) {
    dsl.deleteFrom(CALENDAR).where(CALENDAR.ID.eq(calendarId)).execute();
  }

  /**
   * 외부 일정 데이터 record.
   *
   * <p>recurrence_rule · color 는 외부 일정에서 사용하지 않으므로 포함하지 않는다.
   *
   * <p>iCalUid: 공급자 표준 미팅 식별자(모든 참석자 사서함 동일값). 순수 로컬 이벤트엔 없어 nullable. 조회 시점 크로스소스 중복 제거 키로 쓰인다.
   *
   * <p>onlineMeetingUrl: Graph onlineMeeting.joinUrl(WP-710). 회의가 아니거나 주소가 없으면 null — 갱신 때도 덮어써 회의가
   * 해제된 일정의 옛 주소가 남지 않게 한다.
   *
   * <p>seriesMasterId·externalType: 반복 회의 회차·예외 회차의 Graph 시리즈 마스터 id 와 Graph 일정 종류(WP-716 —
   * singleInstance | occurrence | exception). 단일 일정의 마스터 id 는 null. 앱에서 시리즈 마스터에 범주를 써 넣은 뒤 Outlook
   * 에서 바뀌어 보이는 같은 시리즈의 occurrence 행만 태그를 함께 바꾸는 데 쓴다.
   *
   * <p>showAs: 표시 형식(WP-2928) — Graph showAs 를 {@code ShowAs.normalize} 로 거친 값. 알 수 없거나 없으면 null(읽을
   * 때 busy). 동기화가 덮어쓰는 필드라 Outlook 에서 바꾼 값이 앱에도 반영된다.
   */
  public record ExternalEventRow(
      String title,
      String description,
      OffsetDateTime startsAt,
      OffsetDateTime endsAt,
      boolean allDay,
      String location,
      String iCalUid,
      String onlineMeetingUrl,
      String seriesMasterId,
      String externalType,
      String showAs) {}
}
