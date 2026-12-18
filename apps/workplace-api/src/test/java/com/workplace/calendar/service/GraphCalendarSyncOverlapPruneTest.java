package com.workplace.calendar.service;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.service.GraphCalendarFetcher.PersistResult;
import com.workplace.calendar.service.GraphCalendarFetcher.SyncScope;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.outbound.GraphCalendarClient.GraphAttendeeStatus;
import com.workplace.mail.outbound.GraphCalendarClient.GraphCalendar;
import com.workplace.mail.outbound.GraphCalendarClient.GraphDateTime;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEmail;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEvent;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEventAttendee;
import com.workplace.mail.outbound.GraphCalendarClient.GraphRecipient;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2986 — 동기화 구간 시작 전에 시작해 구간에 걸친 Outlook 일정을 지우면, 다음 동기화(persistCalendar)에서 Works 에서도 지워지고 그 일정의
 * 내부 참석자가 알림 대상(affectedAttendees)에 드는지 실제 저장소·DB 로 검증한다.
 *
 * <p>예전 prune 은 구간 안에서 시작한 일정만 지워, 구간 앞에서 시작해 구간에 걸친 일정은 Outlook 에서 지워도 Works 에 남았다.
 */
@DisplayName("Graph 동기화 → 구간에 걸친 삭제 일정 prune 과 참석자 알림 대상")
class GraphCalendarSyncOverlapPruneTest extends ExternalClientMockedTestBase {

  private static final long TENANT_ID = 1L;

  /** Graph calendarView 의 오프셋 없는 날짜시간 형식. */
  private static final DateTimeFormatter GRAPH_DT =
      DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.0000000");

  @Autowired GraphCalendarFetcher fetcher;
  @Autowired DSLContext dsl;
  @Autowired EncryptionService encryption;

  private long ownerId;
  private long accountId;
  private String ownerEmail;
  private long attendeeId;
  private String attendeeEmail;

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
    // 다른 테스트가 남긴 사용자와 이메일이 겹치지 않게 고유 주소를 쓴다(username 50자 제한 — 짧게).
    attendeeEmail = "o" + UUID.randomUUID().toString().substring(0, 8) + "@t.local";
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            s -> {
              ownerId = TestFixtures.createHuman(dsl);
              ownerEmail = "graph-overlap-" + ownerId + "@test.local";
              accountId =
                  dsl.insertInto(EMAIL_ACCOUNT)
                      .set(EMAIL_ACCOUNT.USER_ID, ownerId)
                      .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, ownerEmail)
                      .set(EMAIL_ACCOUNT.DISPLAY_NAME, "Graph 겹침 prune 테스트 계정")
                      .set(EMAIL_ACCOUNT.PROVIDER, "M365_GRAPH")
                      .set(EMAIL_ACCOUNT.OAUTH_REFRESH_TOKEN, encryption.encrypt("RT"))
                      .set(EMAIL_ACCOUNT.OAUTH_TOKEN_EXPIRES_AT, OffsetDateTime.now().plusHours(1))
                      .set(EMAIL_ACCOUNT.OAUTH_ACCESS_TOKEN, encryption.encrypt("FAKE_TOKEN"))
                      .set(EMAIL_ACCOUNT.AI_ENABLED, false)
                      .set(EMAIL_ACCOUNT.TENANT_ID, TENANT_ID)
                      .returning(EMAIL_ACCOUNT.ID)
                      .fetchOne()
                      .getId();
              attendeeId = TestFixtures.createHumanWithEmail(dsl, attendeeEmail);
            });
  }

  @AfterEach
  void tearDown() {
    final long uid = ownerId;
    final long aid = accountId;
    final long bid = attendeeId;
    cleanupInTenant(
        TENANT_ID,
        () -> {
          // 일정을 먼저 지워 참석자 행이 cascade 로 사라진 뒤 사람을 지운다.
          dsl.deleteFrom(CALENDAR_EVENT).where(CALENDAR_EVENT.OWNER_ID.eq(uid)).execute();
          dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(aid)).execute();
          dsl.execute("DELETE FROM \"user\" WHERE id IN (?, ?)", uid, bid);
        });
    TenantContext.clear();
  }

  @Test
  @DisplayName("구간 앞에서 시작해 구간에 걸친 일정을 Outlook 에서 지우면 다음 동기화에서 지워지고 참석자가 알림 대상이 된다")
  void persistCalendar_prunesDeletedEventSpanningWindowStart_andNotifiesItsAttendee() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    // 테스트용으로 잡은 임의 구간이다 — 운영의 Period.ofMonths(1) 윈도우가 아니다.
    OffsetDateTime from = now.minusDays(30);
    OffsetDateTime to = now.plusDays(90);
    GraphCalendar cal = new GraphCalendar("gcal", "업무", "lightBlue", "", true, true, null);

    // X: 구간 시작(from) 하루 전에 시작해 하루 뒤에 끝나는 일정 — 구간에 걸친다. 내부 참석자 1명.
    GraphEvent spanning =
        event("evt-span", from.minusDays(1), from.plusDays(1), List.of(attendeeEmail));
    // Y: 구간 안의 평범한 일정.
    GraphEvent inside = event("evt-in", now.plusDays(1), now.plusDays(1).plusHours(1), List.of());
    // 내 사서함 주소 묶음 — 운영처럼 정규화(소문자·앞뒤 공백 제거)한 값을 넘긴다.
    GraphCalendarFetcher.MyMailbox mine =
        new GraphCalendarFetcher.MyMailbox(
            Set.of(ownerEmail.strip().toLowerCase(java.util.Locale.ROOT)), false);

    fetcher.persistCalendar(
        new SyncScope(ownerId, accountId, ownerEmail, now, from, to),
        cal,
        List.of(spanning, inside),
        "lightBlue",
        mine,
        false);
    assertThat(storedEventIds()).containsExactlyInAnyOrder("evt-span", "evt-in");

    // 두 번째 동기화 — Outlook 에서 X 가 지워져 Y 만 온다. 방금 쓴 행이 since 가드에 막히지 않게 now 를 뒤로 민다.
    OffsetDateTime later = now.plusMinutes(5);
    PersistResult result =
        fetcher.persistCalendar(
            new SyncScope(ownerId, accountId, ownerEmail, later, from, to),
            cal,
            List.of(inside),
            "lightBlue",
            mine,
            false);

    assertThat(storedEventIds()).containsExactly("evt-in");
    assertThat(result.affectedAttendees()).contains(attendeeId);
  }

  private List<String> storedEventIds() {
    return new TransactionTemplate(txManager)
        .execute(
            s ->
                dsl.select(CALENDAR_EVENT.EXTERNAL_ID)
                    .from(CALENDAR_EVENT)
                    .where(CALENDAR_EVENT.OWNER_ID.eq(ownerId))
                    .fetch(CALENDAR_EVENT.EXTERNAL_ID));
  }

  /** 소유자가 주최하고 attendeeEmails 를 초대한 일정. */
  private GraphEvent event(
      String id, OffsetDateTime start, OffsetDateTime end, List<String> attendeeEmails) {
    List<GraphEventAttendee> attendees =
        attendeeEmails.stream()
            .map(
                e ->
                    new GraphEventAttendee(
                        new GraphEmail("참석자", e),
                        new GraphAttendeeStatus("accepted", null),
                        "required"))
            .toList();
    return new GraphEvent(
        id,
        "제목-" + id,
        null,
        null,
        new GraphDateTime(start.format(GRAPH_DT), "UTC"),
        new GraphDateTime(end.format(GRAPH_DT), "UTC"),
        false,
        null,
        new GraphRecipient(new GraphEmail("주최", ownerEmail)),
        attendees,
        false,
        "ical-" + id,
        null,
        null,
        null,
        null,
        null);
  }
}
