package com.workplace.calendar;

import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.service.CalendarEventService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;

/**
 * 참석자 초대 및 RSVP 변경 시 알림이 생성되는지 통합 검증. AFTER_COMMIT 이벤트를 경유하므로 @Transactional 미사용 — 외부 트랜잭션 내에서는
 * AFTER_COMMIT 이 발화하지 않아 검증이 무력화된다.
 */
@DisplayName("캘린더 초대/RSVP 알림 통합")
class CalendarAttendeeNotifyTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired CalendarEventService service;

  // 알림은 커밋 뒤 이 풀에서 만들어진다 — 「알림 없음」은 풀이 빈 뒤 센다(고정 500ms 대기 대신, WP-1028).
  @Autowired
  @Qualifier("notifyEventExecutor")
  Executor notifyEventExecutor;

  private final List<Long> createdEventIds = new ArrayList<>();
  private final List<Long> createdUserIds = new ArrayList<>();

  private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-07-01T09:00:00Z");

  /** 참석자 초대는 현재 테넌트 구성원만 허용하므로(#852) 테넌트 컨텍스트가 필요하다. */
  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    // calendar_event 삭제 → event_attendee, notification(event_id FK ON DELETE CASCADE) 동반 삭제.
    if (!createdEventIds.isEmpty()) {
      dsl.deleteFrom(CALENDAR_EVENT).where(CALENDAR_EVENT.ID.in(createdEventIds)).execute();
    }
    if (!createdUserIds.isEmpty()) {
      dsl.deleteFrom(USER).where(USER.ID.in(createdUserIds)).execute();
    }
    createdEventIds.clear();
    createdUserIds.clear();
  }

  /** 테스트용 HUMAN 사용자 시드 후 ID 반환. */
  private long seedUser(String prefix) {
    String t = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    long id =
        withMembership(
            dsl.insertInto(USER)
                .set(USER.USERNAME, prefix + "_" + t)
                .set(USER.PASSWORD, "pw")
                .set(USER.NAME, prefix + " " + t)
                .set(USER.EMAIL, prefix + "_" + t + "@example.com")
                .set(USER.KIND, "HUMAN")
                .returning(USER.ID)
                .fetchOne()
                .getId());
    createdUserIds.add(id);
    return id;
  }

  /** 테스트용 AGENT 사용자 시드 후 ID 반환. */
  private long seedAgent(String prefix) {
    String t = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    long id =
        withMembership(
            dsl.insertInto(USER)
                .set(USER.USERNAME, prefix + "_" + t)
                .set(USER.PASSWORD, "pw")
                .set(USER.NAME, prefix + " " + t)
                .set(USER.EMAIL, prefix + "_" + t + "@example.com")
                .set(USER.KIND, "AGENT")
                .returning(USER.ID)
                .fetchOne()
                .getId());
    createdUserIds.add(id);
    return id;
  }

  /** 일정 요청 헬퍼. */
  private CalendarEventRequest newReq(
      String title, OffsetDateTime s, OffsetDateTime e, List<Long> attendees) {
    return new CalendarEventRequest(
        title, null, s, e, false, null, null, null, null, attendees, null);
  }

  /** notification 행 수 조회 헬퍼 — type 및 recipient/event 조건. */
  private int notifCount(long recipientId, long eventId, String type) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION
            .RECIPIENT_ID
            .eq(recipientId)
            .and(NOTIFICATION.EVENT_ID.eq(eventId))
            .and(NOTIFICATION.TYPE.eq(type)));
  }

  @Test
  @DisplayName("일정 생성 시 HUMAN 초대자에게 CALENDAR_INVITED 알림이 생성된다")
  void create_invitesHuman_createsInvitedNotification() {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest))).id();
    createdEventIds.add(eventId);

    // AFTER_COMMIT + @Async 비동기 알림 생성 대기
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(guest, eventId, "CALENDAR_INVITED")).isEqualTo(1));
  }

  @Test
  @DisplayName("AGENT 초대자에게는 CALENDAR_INVITED 알림이 생성되지 않는다")
  void create_invitesAgent_noNotification() throws Exception {
    long org = seedUser("org");
    long agent = seedAgent("agent");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(agent))).id();
    createdEventIds.add(eventId);

    // 알림 풀이 받은 일을 다 마친 뒤 알림 없음 확인
    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(notifCount(agent, eventId, "CALENDAR_INVITED")).isEqualTo(0);
  }

  @Test
  @DisplayName("inviteAttendees() 시 HUMAN 초대자에게 CALENDAR_INVITED 알림이 생성된다")
  void inviteAttendees_createsInvitedNotification() {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of())).id();
    createdEventIds.add(eventId);

    service.inviteAttendees(org, eventId, List.of(guest));

    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(guest, eventId, "CALENDAR_INVITED")).isEqualTo(1));
  }

  @Test
  @DisplayName("WP-540: 이미 참석 중인 사람을 다시 초대하면 초대 알림이 또 생기지 않는다")
  void inviteAttendees_existingAttendee_noDuplicateNotification() throws Exception {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest))).id();
    createdEventIds.add(eventId);
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(guest, eventId, "CALENDAR_INVITED")).isEqualTo(1));
    service.respondRsvp(guest, eventId, "ACCEPTED");

    // 같은 사람을 다시 초대(API·MCP update_event 경로) — 참석자 행은 그대로라 알림도 없어야 한다.
    service.inviteAttendees(org, eventId, List.of(guest));

    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(notifCount(guest, eventId, "CALENDAR_INVITED")).isEqualTo(1);
    assertThat(service.get(guest, eventId).myRsvpStatus()).isEqualTo("ACCEPTED");
  }

  @Test
  @DisplayName("RSVP 변경 시 주최자에게 CALENDAR_RSVP_CHANGED 알림이 생성된다")
  void rsvp_notifiesOrganizer() {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest))).id();
    createdEventIds.add(eventId);

    service.respondRsvp(guest, eventId, "DECLINED");

    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(1));
  }

  @Test
  @DisplayName("주최자 본인 RSVP 변경 시 자기 자신에게 알림이 생성되지 않는다(self-notify 방지)")
  void rsvp_bySelf_noSelfNotification() throws Exception {
    long org = seedUser("org");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of())).id();
    createdEventIds.add(eventId);

    // org 가 ORGANIZER/ACCEPTED 이므로 RSVP 갱신 — 행이 있으면 성공, 주최자=수신자 → self-notify 없음
    // (org 가 attendee 행이 있어야 respondRsvp 통과)
    // → 이미 ORGANIZER/ACCEPTED 이므로 ACCEPTED 로 RSVP 갱신
    service.respondRsvp(org, eventId, "ACCEPTED");

    AsyncPools.awaitIdle(notifyEventExecutor);
    // 주최자 == actor → self-notify 없음
    assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(0);
  }

  /** 참석자 행 존재 여부 — 알림을 꺼도 초대(참석자 행)는 그대로 생겨야 한다. */
  private boolean isAttendee(long eventId, long userId) {
    return service.get(userId, eventId).myRsvpStatus() != null;
  }

  @Test
  @DisplayName("WP-348: notify=false 로 만들면 초대는 되지만 CALENDAR_INVITED 알림은 생기지 않는다")
  void create_notifyFalse_invitesWithoutNotification() throws Exception {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId =
        service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest)), false).id();
    createdEventIds.add(eventId);

    // 알림 풀이 받은 일을 다 마친 뒤 알림 없음 확인
    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(notifCount(guest, eventId, "CALENDAR_INVITED")).isEqualTo(0);
    assertThat(isAttendee(eventId, guest)).isTrue();
  }

  @Test
  @DisplayName("WP-348: create(.., true) 는 기존과 같이 CALENDAR_INVITED 알림을 만든다")
  void create_notifyTrue_createsInvitedNotification() {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId =
        service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest)), true).id();
    createdEventIds.add(eventId);

    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(guest, eventId, "CALENDAR_INVITED")).isEqualTo(1));
  }

  @Test
  @DisplayName("WP-348: inviteAttendees(.., false) 는 참석자만 추가하고 알림은 만들지 않는다")
  void inviteAttendees_notifyFalse_addsWithoutNotification() throws Exception {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of())).id();
    createdEventIds.add(eventId);

    service.inviteAttendees(org, eventId, List.of(guest), false);

    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(notifCount(guest, eventId, "CALENDAR_INVITED")).isEqualTo(0);
    assertThat(isAttendee(eventId, guest)).isTrue();
  }

  /** 주최자에게 간 CALENDAR_RSVP_CHANGED 알림의 created_at — 합침(refresh)이 시각을 올렸는지 확인용. */
  private OffsetDateTime rsvpNotifCreatedAt(long recipientId, long eventId) {
    return dsl.select(NOTIFICATION.CREATED_AT)
        .from(NOTIFICATION)
        .where(NOTIFICATION.RECIPIENT_ID.eq(recipientId))
        .and(NOTIFICATION.EVENT_ID.eq(eventId))
        .and(NOTIFICATION.TYPE.eq("CALENDAR_RSVP_CHANGED"))
        .fetchOne(NOTIFICATION.CREATED_AT);
  }

  @Test
  @DisplayName("WP-2372: 같은 응답을 다시 눌러도 알림이 늘지 않는다")
  void rsvp_sameStatusAgain_noExtraNotification() throws Exception {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest))).id();
    createdEventIds.add(eventId);
    service.respondRsvp(guest, eventId, "DECLINED");
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(1));
    // 합치기 경로도 개수는 1 로 두므로, 같은 응답이 알림 경로에 아예 들어가지 않았는지 created_at 불변으로 가린다.
    OffsetDateTime before = rsvpNotifCreatedAt(org, eventId);

    service.respondRsvp(guest, eventId, "DECLINED");

    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(1);
    assertThat(rsvpNotifCreatedAt(org, eventId)).isEqualTo(before);
  }

  @Test
  @DisplayName("WP-2372: 읽기 전에 응답을 바꾸면 새 알림을 만들지 않고 기존 알림 시각만 올린다")
  void rsvp_changedWhileUnread_refreshesInsteadOfInserting() throws Exception {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest))).id();
    createdEventIds.add(eventId);
    service.respondRsvp(guest, eventId, "DECLINED");
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(1));
    OffsetDateTime first = rsvpNotifCreatedAt(org, eventId);

    service.respondRsvp(guest, eventId, "ACCEPTED");

    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(1);
    assertThat(rsvpNotifCreatedAt(org, eventId)).isAfter(first);
  }

  @Test
  @DisplayName("WP-2372: 알림을 읽은 뒤 응답을 바꾸면 새 알림이 생긴다")
  void rsvp_changedAfterRead_createsNewNotification() throws Exception {
    long org = seedUser("org");
    long guest = seedUser("g");
    long eventId = service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest))).id();
    createdEventIds.add(eventId);
    service.respondRsvp(guest, eventId, "DECLINED");
    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(1));
    dsl.update(NOTIFICATION)
        .set(NOTIFICATION.READ_AT, OffsetDateTime.now())
        .where(NOTIFICATION.RECIPIENT_ID.eq(org))
        .and(NOTIFICATION.EVENT_ID.eq(eventId))
        .execute();

    service.respondRsvp(guest, eventId, "ACCEPTED");

    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(2));
  }

  @Test
  @DisplayName("WP-2372: 서로 다른 참석자의 응답 알림은 합치지 않는다")
  void rsvp_differentAttendees_notMerged() throws Exception {
    long org = seedUser("org");
    long guest1 = seedUser("g1");
    long guest2 = seedUser("g2");
    long eventId =
        service.create(org, newReq("미팅", NOW, NOW.plusHours(1), List.of(guest1, guest2))).id();
    createdEventIds.add(eventId);

    service.respondRsvp(guest1, eventId, "DECLINED");
    service.respondRsvp(guest2, eventId, "DECLINED");

    await()
        .atMost(Duration.ofSeconds(3))
        .untilAsserted(
            () -> assertThat(notifCount(org, eventId, "CALENDAR_RSVP_CHANGED")).isEqualTo(2));
  }
}
