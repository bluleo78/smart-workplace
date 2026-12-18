package com.workplace.calendar.service;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.outbound.GraphCalendarClient;
import com.workplace.mail.outbound.GraphCalendarClient.GraphCalendar;
import com.workplace.mail.outbound.GraphCalendarClient.GraphDateTime;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEmail;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEvent;
import com.workplace.mail.outbound.GraphCalendarClient.GraphRecipient;
import com.workplace.mail.service.GraphTokenService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.time.OffsetDateTime;
import java.time.Period;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Stream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.JacksonException;

/**
 * WP-2988 — Outlook 동기화가 calendarView 에 안 온 기존 일정을 지우기 전에 Graph 단건 조회로 정말 지워졌는지 확인하는지, 목 Graph 로
 * sync() 전체를 돌려 검증한다. 구간 밖으로 옮긴 일정·서쪽 시간대 경계 종일 일정은 남고, 정말 지운(404)·취소된 일정만 지워진다.
 */
@DisplayName("Graph 동기화 → 지우기 전 단건 확인(WP-2988)")
class GraphCalendarSyncPruneConfirmTest extends ExternalClientMockedTestBase {

  private static final long TENANT_ID = 1L;
  private static final String CAL_ID = "gcal";
  private static final String TOKEN = "tok";

  /** Graph calendarView 의 오프셋 없는 날짜시간 형식. */
  private static final DateTimeFormatter GRAPH_DT =
      DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.0000000");

  @Autowired GraphCalendarFetcher fetcher;
  @Autowired GraphCalendarClient graphClient;
  @Autowired GraphTokenService tokenService;
  @Autowired DSLContext dsl;
  @Autowired EncryptionService encryption;

  private long ownerId;
  private long accountId;
  private String ownerEmail;
  private final GraphCalendar cal =
      new GraphCalendar(CAL_ID, "업무", "lightBlue", "", true, true, null);

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            s -> {
              ownerId = TestFixtures.createHuman(dsl);
              ownerEmail = "graph-confirm-" + ownerId + "@test.local";
              accountId =
                  dsl.insertInto(EMAIL_ACCOUNT)
                      .set(EMAIL_ACCOUNT.USER_ID, ownerId)
                      .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, ownerEmail)
                      .set(EMAIL_ACCOUNT.DISPLAY_NAME, "Graph 삭제 확인 테스트 계정")
                      .set(EMAIL_ACCOUNT.PROVIDER, "M365_GRAPH")
                      .set(EMAIL_ACCOUNT.OAUTH_REFRESH_TOKEN, encryption.encrypt("RT"))
                      .set(EMAIL_ACCOUNT.OAUTH_TOKEN_EXPIRES_AT, OffsetDateTime.now().plusHours(1))
                      .set(EMAIL_ACCOUNT.OAUTH_ACCESS_TOKEN, encryption.encrypt("FAKE_TOKEN"))
                      .set(EMAIL_ACCOUNT.AI_ENABLED, false)
                      .set(EMAIL_ACCOUNT.TENANT_ID, TENANT_ID)
                      .returning(EMAIL_ACCOUNT.ID)
                      .fetchOne()
                      .getId();
            });
    when(tokenService.getAccessToken(anyLong(), anyLong())).thenReturn(TOKEN);
    when(graphClient.listCalendars(TOKEN)).thenReturn(List.of(cal));
  }

  @AfterEach
  void tearDown() {
    final long uid = ownerId;
    final long aid = accountId;
    cleanupInTenant(
        TENANT_ID,
        () -> {
          dsl.deleteFrom(CALENDAR_EVENT).where(CALENDAR_EVENT.OWNER_ID.eq(uid)).execute();
          dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(aid)).execute();
          dsl.execute("DELETE FROM \"user\" WHERE id = ?", uid);
        });
    TenantContext.clear();
  }

  @Test
  @DisplayName("구간 밖으로 옮긴 일정은 지워지지 않고 새 시각으로 남는다")
  void movedOutOfWindow_isKeptWithNewTime() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    GraphEvent original = event("evt-moved", now.plusDays(1), now.plusDays(1).plusHours(1), false);
    firstSync(original);

    OffsetDateTime newStart = now.plusDays(200);
    GraphEvent moved = event("evt-moved", newStart, newStart.plusHours(1), false);
    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-moved")).thenReturn(Optional.of(moved));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-moved");
    OffsetDateTime stored =
        dsl.select(CALENDAR_EVENT.STARTS_AT)
            .from(CALENDAR_EVENT)
            .where(CALENDAR_EVENT.OWNER_ID.eq(ownerId))
            .fetchOne(CALENDAR_EVENT.STARTS_AT);
    assertThat(stored.toInstant()).isEqualTo(newStart.toInstant());
  }

  @Test
  @DisplayName("서쪽 시간대 구간 끝 경계 종일 일정은 calendarView 에 안 와도 지워지지 않는다")
  void westBoundaryAllDay_isKept() {
    // 구간 끝(to) 날짜의 UTC 자정 종일 일정 — starts_at < to 지만 Outlook 쪽 실제 시작은 구간 밖이다.
    OffsetDateTime start =
        OffsetDateTime.now(ZoneOffset.UTC).plus(Period.ofMonths(3)).truncatedTo(ChronoUnit.DAYS);
    GraphEvent allDay = event("evt-allday", start, start.plusDays(1), true);
    firstSync(allDay);
    long rowId = rowId("evt-allday");

    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-allday")).thenReturn(Optional.of(allDay));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-allday");
    assertThat(rowId("evt-allday")).isEqualTo(rowId);
  }

  @Test
  @DisplayName("Outlook 에서 정말 지운 일정(단건 404)은 지워진다")
  void deletedInOutlook_isPruned() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-del", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-del")).thenReturn(Optional.empty());
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).isEmpty();
  }

  @Test
  @DisplayName("단건 조회가 취소된 일정을 돌려주면 지워진다")
  void cancelled_isPruned() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-cancel", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    GraphEvent cancelled =
        withCancelled(event("evt-cancel", now.plusDays(1), now.plusDays(1).plusHours(1), false));
    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-cancel")).thenReturn(Optional.of(cancelled));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).isEmpty();
  }

  @Test
  @DisplayName("단건 조회가 404 아닌 오류면 지우지 않는다")
  void lookupError_keepsRow() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-err", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-err")).thenThrow(new GraphHttpException(500));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-err");
  }

  @ParameterizedTest
  @ValueSource(ints = {500, 503, 408, 423})
  @DisplayName("단건 조회가 지나가는 HTTP 오류(5xx·408·423)면 지우지 않는다(리뷰 후속)")
  void transientHttpError_keepsRow(int status) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-tr", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-tr")).thenThrow(new GraphHttpException(status));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-tr");
  }

  @Test
  @DisplayName("단건 조회가 네트워크 오류면 지우지 않는다(리뷰 후속)")
  void networkError_keepsRow() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-net", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-net"))
        .thenThrow(new MailSyncException("Graph API 네트워크 오류", new IOException("reset")));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-net");
  }

  /** 다시 해도 같은 오류 — 403·400 ErrorInvalidIdMalformed·응답 파싱 실패·HTTP·네트워크가 아닌 예외(이상한 id 의 URI 오류 등). */
  static Stream<RuntimeException> permanentFailures() {
    return Stream.of(
        new GraphHttpException(403, "ErrorAccessDenied"),
        new GraphHttpException(400, "ErrorInvalidIdMalformed"),
        new MailSyncException("Graph API 네트워크 오류", new JacksonException("bad json") {}),
        new IllegalArgumentException("bad uri"));
  }

  @ParameterizedTest
  @MethodSource("permanentFailures")
  @DisplayName("단건 조회가 다시 해도 같은 오류면 매 회차 남기지 않고 지운다(리뷰 후속)")
  void permanentFailure_isPruned(RuntimeException failure) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-perm", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-perm")).thenThrow(failure);
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).isEmpty();
  }

  @Test
  @DisplayName("단건 조회가 다른 id 의 일정을 돌려주면 upsert 하지 않고 지우지도 않는다")
  void mismatchedId_isKeptNotUpserted() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-a", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    GraphEvent other = event("evt-other", now.plusDays(2), now.plusDays(2).plusHours(1), false);
    stubView();
    when(graphClient.getEvent(TOKEN, CAL_ID, "evt-a")).thenReturn(Optional.of(other));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-a");
  }

  @Test
  @DisplayName("calendarView 가 취소로 돌려준 일정은 단건 조회 없이 지워진다")
  void cancelledInView_skipsLookup() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    GraphEvent original = event("evt-vc", now.plusDays(1), now.plusDays(1).plusHours(1), false);
    firstSync(original);

    when(graphClient.listCalendarView(eq(TOKEN), eq(CAL_ID), any(), any()))
        .thenReturn(List.of(withCancelled(original)));
    fetcher.sync(ownerId, accountId, account());

    verify(graphClient, never()).getEvent(any(), any(), any());
    assertThat(storedEventIds()).isEmpty();
  }

  @Test
  @DisplayName("후보가 확인 상한을 넘으면 넘는 일정은 지우지 않는다")
  void overLimit_keepsRest() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    int total = GraphCalendarFetcher.PRUNE_CONFIRM_LIMIT + 1;
    List<GraphEvent> events = new ArrayList<>();
    for (int i = 0; i < total; i++) {
      events.add(event("evt-" + i, now.plusDays(1), now.plusDays(1).plusHours(1), false));
    }
    firstSync(events.toArray(new GraphEvent[0]));
    assertThat(storedEventIds()).hasSize(total);

    stubView();
    when(graphClient.getEvent(any(), any(), any())).thenReturn(Optional.empty());
    fetcher.sync(ownerId, accountId, account());

    // 상한만큼만 확인해 지우고 나머지 1건은 안전 쪽으로 남긴다.
    verify(graphClient, times(GraphCalendarFetcher.PRUNE_CONFIRM_LIMIT))
        .getEvent(any(), any(), any());
    assertThat(storedEventIds()).hasSize(1);
  }

  @Test
  @DisplayName("단건 조회가 429 면 멈추고 남은 후보를 모두 지우지 않는다")
  void rateLimited_stopsAndKeepsAll() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(
        event("evt-r1", now.plusDays(1), now.plusDays(1).plusHours(1), false),
        event("evt-r2", now.plusDays(2), now.plusDays(2).plusHours(1), false),
        event("evt-r3", now.plusDays(3), now.plusDays(3).plusHours(1), false));

    stubView();
    when(graphClient.getEvent(any(), any(), any())).thenThrow(new GraphHttpException(429));
    fetcher.sync(ownerId, accountId, account());

    verify(graphClient, times(1)).getEvent(any(), any(), any());
    assertThat(storedEventIds()).containsExactlyInAnyOrder("evt-r1", "evt-r2", "evt-r3");
  }

  @Test
  @DisplayName("처음 동기화(로컬 달력 없음)는 단건 조회를 하지 않는다")
  void firstSync_noLookup() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    firstSync(event("evt-first", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    verify(graphClient, never()).getEvent(any(), any(), any());
    assertThat(storedEventIds()).containsExactly("evt-first");
  }

  // ── 공유받은 다른 사서함 달력(WP-2990) ──────────────────────────────────────────

  private static GraphCalendar calOf(boolean isDefault, String ownerAddress) {
    GraphEmail owner = ownerAddress == null ? null : new GraphEmail("소유", ownerAddress);
    return new GraphCalendar("c", "달력", "lightBlue", "", isDefault, false, owner);
  }

  @Test
  @DisplayName("isOwnMailbox — 기본 달력만 내 것, owner 모름·빈 묶음은 아님, 묶음 안 주소(대소문자·공백 무시)는 내 것")
  void isOwnMailbox_table() {
    Set<String> mine = Set.of("a@x", "alias@x");
    assertThat(GraphCalendarFetcher.isOwnMailbox(calOf(true, "b@x"), mine)).isTrue();
    assertThat(GraphCalendarFetcher.isOwnMailbox(calOf(false, null), mine)).isFalse();
    assertThat(GraphCalendarFetcher.isOwnMailbox(calOf(false, "b@x"), Set.of())).isFalse();
    assertThat(GraphCalendarFetcher.isOwnMailbox(calOf(false, " A@X "), mine)).isTrue();
    assertThat(GraphCalendarFetcher.isOwnMailbox(calOf(false, "Alias@X"), mine)).isTrue();
    assertThat(GraphCalendarFetcher.isOwnMailbox(calOf(false, "b@x"), mine)).isFalse();
  }

  @Test
  @DisplayName("isOtherMailbox — 기본 달력·owner 모름·내 주소 모름·대소문자/공백만 다름·별칭은 내 것, 묶음에 없는 주소만 남의 것")
  void isOtherMailbox_table() {
    Set<String> mine = Set.of("a@x", "alias@x");
    assertThat(GraphCalendarFetcher.isOtherMailbox(calOf(true, "b@x"), mine)).isFalse();
    assertThat(GraphCalendarFetcher.isOtherMailbox(calOf(false, null), mine)).isFalse();
    assertThat(GraphCalendarFetcher.isOtherMailbox(calOf(false, "b@x"), Set.of())).isFalse();
    assertThat(GraphCalendarFetcher.isOtherMailbox(calOf(false, " A@X "), mine)).isFalse();
    assertThat(GraphCalendarFetcher.isOtherMailbox(calOf(false, "Alias@X"), mine)).isFalse();
    assertThat(GraphCalendarFetcher.isOtherMailbox(calOf(false, "b@x"), mine)).isTrue();
  }

  /** 기본 달력과 별칭 주소를 owner 로 돌려주는 내 보조 달력 "own2" 에 일정을 넣는 첫 동기화. */
  private GraphCalendar aliasSecondaryFirstSync(GraphEvent evt) {
    GraphCalendar mine =
        new GraphCalendar(
            CAL_ID, "업무", "lightBlue", "", true, true, new GraphEmail("나", ownerEmail));
    GraphCalendar secondary =
        new GraphCalendar(
            "own2", "프로젝트", "lightBlue", "", false, true, new GraphEmail("나", "alias@corp.test"));
    when(graphClient.listCalendars(TOKEN)).thenReturn(List.of(mine, secondary));
    stubView();
    when(graphClient.listCalendarView(eq(TOKEN), eq("own2"), any(), any()))
        .thenReturn(List.of(evt));
    fetcher.sync(ownerId, accountId, account());
    ageStoredRows();
    when(graphClient.listCalendarView(eq(TOKEN), eq("own2"), any(), any())).thenReturn(List.of());
    return secondary;
  }

  @Test
  @DisplayName("owner 가 내 별칭 주소인 보조 달력은 공유로 보지 않고 소속 확인(getEvent)을 한다(WP-2990 리뷰 후속)")
  void aliasOwnerSecondaryCalendar_usesMembershipCheck() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    when(graphClient.getMyMailboxAddresses(TOKEN))
        .thenReturn(Set.of(ownerEmail, " Alias@Corp.Test "));
    aliasSecondaryFirstSync(
        event("evt-own2", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    when(graphClient.getEvent(TOKEN, "own2", "evt-own2")).thenReturn(Optional.empty());
    fetcher.sync(ownerId, accountId, account());

    verify(graphClient).getEvent(TOKEN, "own2", "evt-own2");
    verify(graphClient, never()).getSharedCalendarEvent(any(), any(), any());
    assertThat(storedEventIds()).isEmpty();
  }

  @Test
  @DisplayName("내 별칭을 읽지 못하면 기본 달력 owner 로만 판정해 공유 달력의 옮긴 일정을 지키며 동기화는 이어 간다")
  void myAddressesReadFails_sharedCalendarStillSkipsMembershipCheck() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    when(graphClient.getMyMailboxAddresses(TOKEN)).thenThrow(new GraphHttpException(403));
    sharedFirstSync(event("evt-sh", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    OffsetDateTime newStart = now.plusDays(200);
    when(graphClient.getSharedCalendarEvent(TOKEN, "shared", "evt-sh"))
        .thenReturn(Optional.of(event("evt-sh", newStart, newStart.plusHours(1), false)));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-sh");
    verify(graphClient, never()).getEvent(any(), eq("shared"), any());
  }

  @Test
  @DisplayName("공유 달력이 없으면 내 별칭(/me)을 읽지 않는다")
  void noSharedCalendar_doesNotReadMyAddresses() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    when(graphClient.listCalendars(TOKEN))
        .thenReturn(
            List.of(
                new GraphCalendar(
                    CAL_ID, "업무", "lightBlue", "", true, true, new GraphEmail("나", ownerEmail))));
    firstSync(event("evt-1", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    verify(graphClient, never()).getMyMailboxAddresses(any());
  }

  @Test
  @DisplayName(
      "공유 달력 A 에서 B 로 옮겨 B 의 calendarView 에 온 일정은 A 경로 단건 조회로 찾아도 A 에서 지워 한 번만 보인다(WP-2990 리뷰 후속)")
  void sharedCalendar_movedToOtherCalendar_isNotDuplicated() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    GraphEvent evt = event("evt-sh", now.plusDays(1), now.plusDays(1).plusHours(1), false);
    GraphCalendar mine =
        new GraphCalendar(
            CAL_ID, "업무", "lightBlue", "", true, true, new GraphEmail("나", ownerEmail));
    GraphCalendar sharedA =
        new GraphCalendar(
            "shared",
            "동료 A",
            "lightBlue",
            "",
            false,
            false,
            new GraphEmail("동료", "colleague@other.test"));
    GraphCalendar sharedB =
        new GraphCalendar(
            "shared-b",
            "동료 B",
            "lightGreen",
            "",
            false,
            false,
            new GraphEmail("동료", "colleague@other.test"));
    when(graphClient.listCalendars(TOKEN)).thenReturn(List.of(mine, sharedA, sharedB));
    stubView();
    when(graphClient.listCalendarView(eq(TOKEN), eq("shared"), any(), any()))
        .thenReturn(List.of(evt));
    when(graphClient.listCalendarView(eq(TOKEN), eq("shared-b"), any(), any()))
        .thenReturn(List.of());
    fetcher.sync(ownerId, accountId, account());
    ageStoredRows();

    // A→B 로 옮김: A 의 calendarView 에서 빠지고 B 에 온다. Exchange id 가 사서함 전역이라 A 경로 단건 조회로도 읽힌다.
    when(graphClient.listCalendarView(eq(TOKEN), eq("shared"), any(), any())).thenReturn(List.of());
    when(graphClient.listCalendarView(eq(TOKEN), eq("shared-b"), any(), any()))
        .thenReturn(List.of(evt));
    when(graphClient.getSharedCalendarEvent(TOKEN, "shared", "evt-sh"))
        .thenReturn(Optional.of(evt));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-sh");
  }

  /** 기본 달력(내 사서함, 일정 없음)과 동료에게 공유받은 달력 "shared" 를 돌려주게 한다. */
  private void stubSharedCalendars() {
    GraphCalendar mine =
        new GraphCalendar(
            CAL_ID, "업무", "lightBlue", "", true, true, new GraphEmail("나", ownerEmail));
    GraphCalendar shared =
        new GraphCalendar(
            "shared",
            "동료",
            "lightBlue",
            "",
            false,
            false,
            new GraphEmail("동료", "colleague@other.test"));
    when(graphClient.listCalendars(TOKEN)).thenReturn(List.of(mine, shared));
    stubView();
  }

  /** 공유 달력에 일정을 넣는 첫 동기화. */
  private void sharedFirstSync(GraphEvent evt) {
    stubSharedCalendars();
    when(graphClient.listCalendarView(eq(TOKEN), eq("shared"), any(), any()))
        .thenReturn(List.of(evt));
    fetcher.sync(ownerId, accountId, account());
    ageStoredRows();
    when(graphClient.listCalendarView(eq(TOKEN), eq("shared"), any(), any())).thenReturn(List.of());
  }

  @Test
  @DisplayName("공유 달력에서 구간 밖으로 옮긴 일정은 소속 확인 없이 단건 조회로 남는다")
  void sharedCalendar_movedOutOfWindow_isKeptWithNewTime() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    sharedFirstSync(event("evt-sh", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    OffsetDateTime newStart = now.plusDays(200);
    GraphEvent moved = event("evt-sh", newStart, newStart.plusHours(1), false);
    when(graphClient.getSharedCalendarEvent(TOKEN, "shared", "evt-sh"))
        .thenReturn(Optional.of(moved));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).containsExactly("evt-sh");
    OffsetDateTime stored =
        dsl.select(CALENDAR_EVENT.STARTS_AT)
            .from(CALENDAR_EVENT)
            .where(CALENDAR_EVENT.OWNER_ID.eq(ownerId))
            .fetchOne(CALENDAR_EVENT.STARTS_AT);
    assertThat(stored.toInstant()).isEqualTo(newStart.toInstant());
    verify(graphClient, never()).getEvent(any(), eq("shared"), any());
  }

  @Test
  @DisplayName("공유 달력에서 단건 조회가 404 면 지워진다")
  void sharedCalendar_deleted404_isPruned() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    sharedFirstSync(event("evt-sh", now.plusDays(1), now.plusDays(1).plusHours(1), false));

    when(graphClient.getSharedCalendarEvent(TOKEN, "shared", "evt-sh"))
        .thenReturn(Optional.empty());
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).isEmpty();
  }

  @Test
  @DisplayName("공유 달력에서 단건 조회가 취소 일정을 돌려주면 지워진다")
  void sharedCalendar_cancelled_isPruned() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    GraphEvent original = event("evt-sh", now.plusDays(1), now.plusDays(1).plusHours(1), false);
    sharedFirstSync(original);

    when(graphClient.getSharedCalendarEvent(TOKEN, "shared", "evt-sh"))
        .thenReturn(Optional.of(withCancelled(original)));
    fetcher.sync(ownerId, accountId, account());

    assertThat(storedEventIds()).isEmpty();
  }

  @Test
  @DisplayName("내 보조 달력(owner 가 내 주소)은 공유로 보지 않고 소속 확인(getEvent)을 한다")
  void ownSecondaryCalendar_usesMembershipCheck() {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS);
    GraphCalendar mine =
        new GraphCalendar(
            CAL_ID, "업무", "lightBlue", "", true, true, new GraphEmail("나", ownerEmail));
    GraphCalendar secondary =
        new GraphCalendar(
            "own2",
            "프로젝트",
            "lightBlue",
            "",
            false,
            true,
            new GraphEmail("나", ownerEmail.toUpperCase()));
    when(graphClient.listCalendars(TOKEN)).thenReturn(List.of(mine, secondary));
    stubView();
    when(graphClient.listCalendarView(eq(TOKEN), eq("own2"), any(), any()))
        .thenReturn(
            List.of(event("evt-own2", now.plusDays(1), now.plusDays(1).plusHours(1), false)));
    fetcher.sync(ownerId, accountId, account());
    ageStoredRows();

    when(graphClient.listCalendarView(eq(TOKEN), eq("own2"), any(), any())).thenReturn(List.of());
    when(graphClient.getEvent(TOKEN, "own2", "evt-own2")).thenReturn(Optional.empty());
    fetcher.sync(ownerId, accountId, account());

    verify(graphClient).getEvent(TOKEN, "own2", "evt-own2");
    verify(graphClient, never()).getSharedCalendarEvent(any(), any(), any());
    assertThat(storedEventIds()).isEmpty();
  }

  /** 첫 동기화 — calendarView 가 주어진 일정을 돌려주고, 저장 뒤 since 가드를 피하게 행 갱신 시각을 과거로 당긴다. */
  private void firstSync(GraphEvent... events) {
    when(graphClient.listCalendarView(eq(TOKEN), eq(CAL_ID), any(), any()))
        .thenReturn(List.of(events));
    fetcher.sync(ownerId, accountId, account());
    ageStoredRows();
  }

  /** 저장한 행의 갱신 시각을 과거로 당겨 다음 동기화의 since 가드를 피한다. */
  private void ageStoredRows() {
    dsl.update(CALENDAR_EVENT)
        .set(CALENDAR_EVENT.UPDATED_AT, OffsetDateTime.now().minusHours(1))
        .where(CALENDAR_EVENT.OWNER_ID.eq(ownerId))
        .execute();
  }

  /** 두 번째 동기화 — calendarView 에 일정이 하나도 안 온다. */
  private void stubView() {
    when(graphClient.listCalendarView(eq(TOKEN), eq(CAL_ID), any(), any())).thenReturn(List.of());
  }

  private EmailAccountResponse account() {
    return new EmailAccountResponse(
        accountId,
        ownerEmail,
        "U",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        false,
        null,
        MailProvider.M365_GRAPH,
        "WORK");
  }

  private List<String> storedEventIds() {
    return dsl.select(CALENDAR_EVENT.EXTERNAL_ID)
        .from(CALENDAR_EVENT)
        .where(CALENDAR_EVENT.OWNER_ID.eq(ownerId))
        .fetch(CALENDAR_EVENT.EXTERNAL_ID);
  }

  private long rowId(String externalId) {
    return dsl.select(CALENDAR_EVENT.ID)
        .from(CALENDAR_EVENT)
        .where(CALENDAR_EVENT.OWNER_ID.eq(ownerId).and(CALENDAR_EVENT.EXTERNAL_ID.eq(externalId)))
        .fetchOne(CALENDAR_EVENT.ID);
  }

  private static GraphEvent withCancelled(GraphEvent e) {
    return new GraphEvent(
        e.id(),
        e.subject(),
        null,
        null,
        e.start(),
        e.end(),
        e.isAllDay(),
        null,
        e.organizer(),
        null,
        true,
        e.iCalUId(),
        null,
        null,
        null,
        null,
        null);
  }

  private GraphEvent event(String id, OffsetDateTime start, OffsetDateTime end, boolean allDay) {
    return new GraphEvent(
        id,
        "제목-" + id,
        null,
        null,
        new GraphDateTime(start.withOffsetSameInstant(ZoneOffset.UTC).format(GRAPH_DT), "UTC"),
        new GraphDateTime(end.withOffsetSameInstant(ZoneOffset.UTC).format(GRAPH_DT), "UTC"),
        allDay,
        null,
        new GraphRecipient(new GraphEmail("주최", ownerEmail)),
        List.of(),
        false,
        "ical-" + id,
        null,
        null,
        null,
        null,
        null);
  }
}
