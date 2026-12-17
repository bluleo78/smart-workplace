package com.workplace.calendar.repository;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * ExternalCalendarRepository 통합 테스트.
 *
 * <p>외부 일정 upsert 멱등성(같은 external_id → 같은 행 갱신)과 prune(keep 집합 외 삭제)를 검증한다. email_account FK 충족을 위해
 * 실제 email_account 행을 삽입한다.
 *
 * <p>RLS(FORCE) 통과를 위해 TenantContext + TransactionTemplate 패턴을 사용하고, setRollbackOnly 로 공유 DB를 오염시키지
 * 않는다.
 */
class ExternalCalendarRepositoryTest extends IntegrationTestBase {

  @Autowired private ExternalCalendarRepository repo;
  @Autowired private DSLContext dsl;

  /** 테스트에서 사용할 테넌트 id (시드 데이터 tenant#1). */
  private static final long TENANT_ID = 1L;

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  /**
   * email_account 픽스처 생성.
   *
   * <p>calendar.external_account_id FK(→ email_account.id) 충족을 위해 실제 행을 삽입한다. AI_ENABLED 기본값 false,
   * PROVIDER 기본값 'IMAP'.
   *
   * @param userId email_account.user_id
   * @return email_account.id
   */
  private long emailAccount(long userId) {
    long nano = System.nanoTime();
    return dsl.insertInto(
            EMAIL_ACCOUNT,
            EMAIL_ACCOUNT.USER_ID,
            EMAIL_ACCOUNT.EMAIL_ADDRESS,
            EMAIL_ACCOUNT.TENANT_ID,
            EMAIL_ACCOUNT.AI_ENABLED)
        .values(userId, "ext-cal-test-" + nano + "@test.local", TENANT_ID, false)
        .returning(EMAIL_ACCOUNT.ID)
        .fetchOne()
        .getId();
  }

  /** 테스트용 샘플 일정 행. */
  private ExternalCalendarRepository.ExternalEventRow sampleRow() {
    return sampleRow(null);
  }

  /** 표시 형식만 지정한 샘플 행(WP-2928) — 나머지 필드는 sampleRow() 와 같다. */
  private ExternalCalendarRepository.ExternalEventRow sampleRow(String showAs) {
    return new ExternalCalendarRepository.ExternalEventRow(
        "샘플 일정",
        null,
        OffsetDateTime.parse("2026-07-01T01:00:00Z"),
        OffsetDateTime.parse("2026-07-01T02:00:00Z"),
        false,
        null,
        null,
        null,
        null,
        null,
        showAs);
  }

  /**
   * DSLContext 로 calendar_event 제목 직접 조회.
   *
   * <p>titleOf 는 테스트 보조 — 생산 코드 노출 없이 DSL 직접 조회.
   */
  private String titleOf(long eventId) {
    return dsl.select(CALENDAR_EVENT.TITLE)
        .from(CALENDAR_EVENT)
        .where(CALENDAR_EVENT.ID.eq(eventId))
        .fetchOne(CALENDAR_EVENT.TITLE);
  }

  /**
   * DSLContext 로 calendar_event.updated_at 직접 조회.
   *
   * <p>updatedAtOf 는 테스트 보조 — prune 의 since(수집 시작)와 행의 연결 시각(updated_at)을 정확히 비교해야 하므로 삽입 시각을 직접 읽어
   * 쓴다.
   */
  private OffsetDateTime updatedAtOf(long eventId) {
    return dsl.select(CALENDAR_EVENT.UPDATED_AT)
        .from(CALENDAR_EVENT)
        .where(CALENDAR_EVENT.ID.eq(eventId))
        .fetchOne(CALENDAR_EVENT.UPDATED_AT);
  }

  /**
   * DSLContext 로 calendar_event 존재 여부 확인.
   *
   * <p>existsById 는 테스트 보조 — 생산 코드 노출 없이 DSL 직접 조회.
   */
  private boolean existsById(long eventId) {
    return dsl.fetchExists(CALENDAR_EVENT, CALENDAR_EVENT.ID.eq(eventId));
  }

  /** 같은 external_id 로 두 번 upsert 시 같은 행 id 를 반환하고 제목이 갱신된다. */
  @Test
  void upsertExternalEvent_isIdempotent_onSameExternalId() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);

              long calId =
                  repo.upsertExternalCalendar(
                      ownerId, accountId, "graphCal1", "업무", "blue", true, true);

              var row =
                  new ExternalCalendarRepository.ExternalEventRow(
                      "회의",
                      null,
                      OffsetDateTime.parse("2026-07-01T01:00:00Z"),
                      OffsetDateTime.parse("2026-07-01T02:00:00Z"),
                      false,
                      "회의실",
                      null,
                      null,
                      null,
                      null,
                      null);
              var firstUpsert = repo.upsertExternalEvent(ownerId, calId, "graphEvt1", row);
              long first = firstUpsert.id();
              // 새로 넣은 행은 변경으로 본다(WP-1733).
              assertThat(firstUpsert.changed()).isTrue();

              var row2 =
                  new ExternalCalendarRepository.ExternalEventRow(
                      "회의(수정)",
                      null,
                      row.startsAt(),
                      row.endsAt(),
                      false,
                      "회의실B",
                      null,
                      null,
                      null,
                      null,
                      null);
              var secondUpsert = repo.upsertExternalEvent(ownerId, calId, "graphEvt1", row2);
              long second = secondUpsert.id();

              // 같은 행 갱신 — id 는 동일
              assertThat(second).isEqualTo(first);
              assertThat(secondUpsert.changed()).isTrue();
              // 제목이 갱신됐는지 직접 확인
              assertThat(titleOf(first)).isEqualTo("회의(수정)");

              // 같은 값으로 다시 upsert — 갱신을 건너뛰어도 같은 id 를 돌려주고 변화 없음으로 알린다(WP-1733).
              var thirdUpsert = repo.upsertExternalEvent(ownerId, calId, "graphEvt1", row2);
              assertThat(thirdUpsert.id()).isEqualTo(first);
              assertThat(thirdUpsert.changed()).isFalse();

              status.setRollbackOnly();
              return null;
            });
  }

  /**
   * WP-2928 리뷰 후속: 표시 형식이 NULL 인 기존 행에 동기화 값 busy 가 오면 같은 값(NULL=busy)이라 「바뀜」이 아니다 — 첫 동기화에 모든 연동
   * 일정이 갱신되지 않게. busy 가 아닌 값으로 바뀌면 갱신 대상이다.
   */
  @Test
  void upsertExternalEvent_nullShowAsEqualsBusy_notChanged() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);
              long calId =
                  repo.upsertExternalCalendar(
                      ownerId, accountId, "graphCalShowAs", "업무", "blue", true, true);

              long id = repo.upsertExternalEvent(ownerId, calId, "evtShowAs", sampleRow()).id();
              OffsetDateTime before = updatedAtOf(id);

              var busy = sampleRow("busy");
              var busyUpsert = repo.upsertExternalEvent(ownerId, calId, "evtShowAs", busy);
              assertThat(busyUpsert.id()).isEqualTo(id);
              assertThat(busyUpsert.changed()).isFalse();
              assertThat(updatedAtOf(id)).isEqualTo(before);

              var tentative = sampleRow("tentative");
              assertThat(repo.upsertExternalEvent(ownerId, calId, "evtShowAs", tentative).changed())
                  .isTrue();

              status.setRollbackOnly();
              return null;
            });
  }

  /** pruneEventsNotIn 은 keep 집합에 없는 external_id 를 가진 일정만 삭제한다. */
  @Test
  void pruneEventsNotIn_deletes_only_missing() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);

              long calId =
                  repo.upsertExternalCalendar(ownerId, accountId, "c", "업무", "blue", true, true);
              long keep = repo.upsertExternalEvent(ownerId, calId, "keep", sampleRow()).id();
              long gone = repo.upsertExternalEvent(ownerId, calId, "gone", sampleRow()).id();

              // from/to 는 sampleRow 의 고정 starts_at 을 기준으로 잡는다.
              // ⚠️ now() 기준 상대 윈도우를 쓰면 실제 시각이 픽스처 날짜에서 멀어지는 순간
              //    픽스처가 윈도우 밖으로 빠져 삭제 0건이 되는 시한폭탄이 된다.
              OffsetDateTime anchor = sampleRow().startsAt();
              OffsetDateTime from = anchor.minusMonths(1);
              OffsetDateTime to = anchor.plusMonths(3);
              // since 는 행보다 뒤 — 수집 시작이 연결 시각 뒤라 가드를 지나 삭제 대상이 된다(WP-2156).
              var deleted =
                  repo.pruneEventsNotIn(
                      calId, Set.of("keep"), from, to, updatedAtOf(gone).plusHours(1));

              // 지운 일정 id 를 돌려준다(WP-1733 — 참석자 알림용).
              assertThat(deleted).containsExactly(gone);
              assertThat(existsById(keep)).isTrue();
              assertThat(existsById(gone)).isFalse();

              status.setRollbackOnly();
              return null;
            });
  }

  /**
   * pruneEventsNotIn 은 since(수집 시작)보다 뒤에 연결·갱신된 행을 하나도 지우지 않는다(WP-2156 경합 방어).
   *
   * <p>같은 트랜잭션에 넣은 세 행의 updated_at 은 모두 t0(DEFAULT now() = 트랜잭션 시각) — since 가 t0 보다 앞이거나 정확히 t0
   * 이면(경계) 세 행 모두 삭제에서 제외돼야 한다.
   */
  @Test
  void pruneEventsNotIn_keeps_rows_linked_after_since() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);
              long calId =
                  repo.upsertExternalCalendar(ownerId, accountId, "c", "업무", "blue", true, true);
              long keepId = repo.upsertExternalEvent(ownerId, calId, "keep", sampleRow()).id();
              long oldId = repo.upsertExternalEvent(ownerId, calId, "old", sampleRow()).id();
              long newId = repo.upsertExternalEvent(ownerId, calId, "new", sampleRow()).id();

              OffsetDateTime anchor = sampleRow().startsAt();
              OffsetDateTime from = anchor.minusMonths(1);
              OffsetDateTime to = anchor.plusMonths(3);
              OffsetDateTime t0 = updatedAtOf(keepId);

              // 가드: 수집 시작이 삽입 시각보다 앞이면 세 행 모두 updated_at >= since → 삭제 없음.
              var deletedBefore =
                  repo.pruneEventsNotIn(calId, Set.of("keep"), from, to, t0.minusHours(1));
              assertThat(deletedBefore).isEmpty();
              assertThat(existsById(keepId)).isTrue();
              assertThat(existsById(oldId)).isTrue();
              assertThat(existsById(newId)).isTrue();

              // 경계: since == t0 도 보호 — 조건이 updated_at < since 이라 정확히 같은 시각 행은 살아남는다.
              var deletedAtBoundary = repo.pruneEventsNotIn(calId, Set.of("keep"), from, to, t0);
              assertThat(deletedAtBoundary).isEmpty();
              assertThat(existsById(keepId)).isTrue();
              assertThat(existsById(oldId)).isTrue();
              assertThat(existsById(newId)).isTrue();

              status.setRollbackOnly();
              return null;
            });
  }

  /**
   * pruneEventsNotIn 은 since 보다 앞에 연결된 행은 여전히 삭제한다(WP-2156 회귀 — 가드 때문에 prune 이 멈추지 않는다).
   *
   * <p>keep 집합의 행은 가드와 무관하게 유지된다.
   */
  @Test
  void pruneEventsNotIn_deletes_rows_linked_before_since() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);
              long calId =
                  repo.upsertExternalCalendar(ownerId, accountId, "c", "업무", "blue", true, true);
              long keepId = repo.upsertExternalEvent(ownerId, calId, "keep", sampleRow()).id();
              long oldId = repo.upsertExternalEvent(ownerId, calId, "old", sampleRow()).id();
              long newId = repo.upsertExternalEvent(ownerId, calId, "new", sampleRow()).id();

              OffsetDateTime anchor = sampleRow().startsAt();
              OffsetDateTime from = anchor.minusMonths(1);
              OffsetDateTime to = anchor.plusMonths(3);
              OffsetDateTime t0 = updatedAtOf(keepId);

              // 수집 시작이 삽입 시각 뒤 → keep 외 두 행은 삭제 대상.
              var deleted = repo.pruneEventsNotIn(calId, Set.of("keep"), from, to, t0.plusHours(1));
              assertThat(deleted).containsExactlyInAnyOrder(oldId, newId);
              assertThat(existsById(keepId)).isTrue();
              assertThat(existsById(oldId)).isFalse();
              assertThat(existsById(newId)).isFalse();

              status.setRollbackOnly();
              return null;
            });
  }

  /**
   * findPruneCandidateExternalIds 는 pruneEventsNotIn 과 같은 조건으로 읽기만 한다(WP-2988) — 후보와 실제 삭제 대상이 어긋나면
   * 확인 없이 지우거나 확인 대상을 놓친다.
   */
  @Test
  void findPruneCandidateExternalIds_matchesPruneCondition() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);
              long calId =
                  repo.upsertExternalCalendar(ownerId, accountId, "c", "업무", "blue", true, true);
              OffsetDateTime anchor = sampleRow().startsAt();
              OffsetDateTime from = anchor.minusMonths(1);
              OffsetDateTime to = anchor.plusMonths(3);
              long a = repo.upsertExternalEvent(ownerId, calId, "a", sampleRow()).id();
              repo.upsertExternalEvent(ownerId, calId, "b", sampleRow());
              // 구간 밖(하한보다 훨씬 앞에서 끝남) — 후보가 아니다.
              repo.upsertExternalEvent(
                  ownerId,
                  calId,
                  "c",
                  rowAt(anchor.minusMonths(3), anchor.minusMonths(3).plusHours(1)));
              OffsetDateTime since = updatedAtOf(a).plusHours(1);

              var candidates =
                  repo.findPruneCandidateExternalIds(calId, Set.of("b"), from, to, since);
              assertThat(candidates).containsExactly("a");
              // 읽기만 한다 — 아직 지워지지 않았다.
              assertThat(existsById(a)).isTrue();

              var deleted = repo.pruneEventsNotIn(calId, Set.of("b"), from, to, since);
              assertThat(deleted).containsExactly(a);

              status.setRollbackOnly();
              return null;
            });
  }

  /** 시작·끝만 바꾼 샘플 행(WP-2986) — 나머지 필드는 sampleRow() 와 같다. */
  private ExternalCalendarRepository.ExternalEventRow rowAt(
      OffsetDateTime startsAt, OffsetDateTime endsAt) {
    return new ExternalCalendarRepository.ExternalEventRow(
        "샘플 일정", null, startsAt, endsAt, false, null, null, null, null, null, null);
  }

  /** 종일 샘플 행(WP-2986) — rowAt 과 같되 all_day=true. */
  private ExternalCalendarRepository.ExternalEventRow allDayRowAt(
      OffsetDateTime startsAt, OffsetDateTime endsAt) {
    return new ExternalCalendarRepository.ExternalEventRow(
        "종일 일정", null, startsAt, endsAt, true, null, null, null, null, null, null);
  }

  /**
   * 종일 일정은 UTC 자정으로 저장돼 Graph 가 보는 실제 시각과 최대 14시간 어긋난다(WP-2986) — 그래서 prune 하한에 하루 여유를 둔다. 끝이
   * from+1일 이하인 종일 일정은 남기고, 그보다 확실히 뒤에 끝나는 종일 일정만 지운다.
   */
  @Test
  void pruneEventsNotIn_gives_all_day_events_one_day_margin() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);
              long calId =
                  repo.upsertExternalCalendar(ownerId, accountId, "c", "업무", "blue", true, true);
              OffsetDateTime from = OffsetDateTime.parse("2026-07-01T00:00:00Z");
              OffsetDateTime to = from.plusMonths(3);
              // (a) 끝이 from 뒤 9시간 — 실제로는 구간 앞에 끝났을 수 있어 유지
              long nearEdge =
                  repo.upsertExternalEvent(
                          ownerId, calId, "ad-a", allDayRowAt(from.minusDays(1), from.plusHours(9)))
                      .id();
              // (c) 끝이 정확히 from+1일 — 여유 경계(엄격)라 유지
              long atMargin =
                  repo.upsertExternalEvent(
                          ownerId, calId, "ad-c", allDayRowAt(from.minusDays(1), from.plusDays(1)))
                      .id();
              // (d) from 에 시작하는 종일 일정 — 구간 안 시작은 여유와 상관없이 삭제 대상
              long startsAtFrom =
                  repo.upsertExternalEvent(
                          ownerId, calId, "ad-d", allDayRowAt(from, from.plusDays(1)))
                      .id();
              // (b) 끝이 from+3일 — 확실히 구간에 걸쳐 삭제 대상
              long spanning =
                  repo.upsertExternalEvent(
                          ownerId, calId, "ad-b", allDayRowAt(from.minusDays(2), from.plusDays(3)))
                      .id();

              OffsetDateTime since = updatedAtOf(spanning).plusHours(1);
              var deleted = repo.pruneEventsNotIn(calId, Set.of(), from, to, since);

              assertThat(deleted).containsExactlyInAnyOrder(spanning, startsAtFrom);
              assertThat(existsById(startsAtFrom)).isFalse();
              assertThat(existsById(spanning)).isFalse();
              assertThat(existsById(nearEdge)).isTrue();
              assertThat(existsById(atMargin)).isTrue();

              status.setRollbackOnly();
              return null;
            });
  }

  /**
   * pruneEventsNotIn 은 구간과 겹치는 일정을 지운다(WP-2986) — 구간 시작 전에 시작해 구간에 걸친 일정도 calendarView 가 돌려주므로 응답에
   * 없으면 지워야 한다. 구간 앞에 끝난 일정·from 에 딱 끝난 일정·from 직전에 시작한 길이 0 일정·to 이후 시작 일정(#502)은 남긴다.
   */
  @Test
  void pruneEventsNotIn_uses_overlap_with_window() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);
              long calId =
                  repo.upsertExternalCalendar(ownerId, accountId, "c", "업무", "blue", true, true);
              OffsetDateTime from = OffsetDateTime.parse("2026-07-01T00:00:00Z");
              OffsetDateTime to = from.plusMonths(3);
              // (a) 구간 시작 전에 시작해 구간에 걸친 일정 — 삭제 대상
              long spanning =
                  repo.upsertExternalEvent(
                          ownerId, calId, "a", rowAt(from.minusDays(2), from.plusDays(5)))
                      .id();
              // (b) 구간 앞에 끝난 오래된 일정 — 유지
              long before =
                  repo.upsertExternalEvent(
                          ownerId, calId, "b", rowAt(from.minusDays(10), from.minusDays(1)))
                      .id();
              // (c) from 에 딱 끝난 일정 — 유지(끝 경계 엄격)
              long endsAtFrom =
                  repo.upsertExternalEvent(ownerId, calId, "c2", rowAt(from.minusDays(2), from))
                      .id();
              // (d) to 에 시작하는 일정 — 유지(write-through 먼 미래 일정, #502)
              long atTo =
                  repo.upsertExternalEvent(ownerId, calId, "d", rowAt(to, to.plusHours(1))).id();
              // (e) from 30초 전에 시작한 길이 0 일정 — 저장 끝은 시작+1분(normalizedEnd)이라 from 뒤지만 실제로는 구간 앞에
              // 끝나 응답에 없다. 유지
              long zeroLength =
                  repo.upsertExternalEvent(
                          ownerId,
                          calId,
                          "e",
                          rowAt(from.minusSeconds(30), from.minusSeconds(30).plusMinutes(1)))
                      .id();
              // (f) from 에 시작하는 일정 — 구간 안 시작은 예전처럼 삭제 대상
              long startsAtFrom =
                  repo.upsertExternalEvent(ownerId, calId, "f", rowAt(from, from.plusMinutes(1)))
                      .id();

              OffsetDateTime since = updatedAtOf(spanning).plusHours(1);
              var deleted = repo.pruneEventsNotIn(calId, Set.of(), from, to, since);

              assertThat(deleted).containsExactlyInAnyOrder(spanning, startsAtFrom);
              assertThat(existsById(spanning)).isFalse();
              assertThat(existsById(startsAtFrom)).isFalse();
              assertThat(existsById(zeroLength)).isTrue();
              assertThat(existsById(before)).isTrue();
              assertThat(existsById(endsAtFrom)).isTrue();
              assertThat(existsById(atTo)).isTrue();

              status.setRollbackOnly();
              return null;
            });
  }

  /** upsertExternalEvent 는 ExternalEventRow.iCalUid 를 calendar_event.ical_uid 에 저장한다. */
  @Test
  void upsertExternalEvent_persists_icalUid() {
    new TransactionTemplate(txManager)
        .execute(
            status -> {
              long ownerId = TestFixtures.createHuman(dsl);
              long accountId = emailAccount(ownerId);
              long calId =
                  repo.upsertExternalCalendar(
                      ownerId, accountId, "graphCal1", "업무", "blue", true, true);

              var row =
                  new ExternalCalendarRepository.ExternalEventRow(
                      "회의",
                      null,
                      OffsetDateTime.parse("2026-07-01T01:00:00Z"),
                      OffsetDateTime.parse("2026-07-01T02:00:00Z"),
                      false,
                      "회의실",
                      "ICAL-UID-1",
                      null,
                      null,
                      null,
                      null);
              long id = repo.upsertExternalEvent(ownerId, calId, "graphEvt1", row).id();

              String stored =
                  dsl.select(CALENDAR_EVENT.ICAL_UID)
                      .from(CALENDAR_EVENT)
                      .where(CALENDAR_EVENT.ID.eq(id))
                      .fetchOne(CALENDAR_EVENT.ICAL_UID);
              assertThat(stored).isEqualTo("ICAL-UID-1");

              status.setRollbackOnly();
              return null;
            });
  }
}
