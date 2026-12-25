package com.workplace.action;

import static com.workplace.jooq.Tables.CALENDAR;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.calendar.exception.ExternalCalendarWriteInTransactionException;
import com.workplace.calendar.repository.EventAttendeeRepository;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3603 Outlook 일정 확인 카드 사전검증 통합 테스트 — 승인은 트랜잭션 안에서 실행돼 Graph 를 부를 수 없으므로, 만들기·수정·삭제 모두 카드를 만들기
 * 전에 거절해야 한다. 계정이 끊겨 실행이 로컬로 처리하는 일정과 Works 일정은 그대로 통과해야 한다.
 */
@Transactional
class ConfirmActionOutlookEventValidateTest extends IntegrationTestBase {

  private static final String MESSAGE =
      "Outlook 캘린더의 일정은 여기서 대신 만들거나 바꾸거나 지울 수 없습니다. 캘린더 화면에서 직접 해 주세요.";
  private static final String STARTS = "2026-07-10T09:00:00Z";
  private static final String ENDS = "2026-07-10T10:00:00Z";

  @Autowired ConfirmActionDispatcher dispatcher;
  @Autowired ObjectMapper objectMapper;
  @Autowired DSLContext dsl;
  @Autowired EventAttendeeRepository attendeeRepo;
  @Autowired EncryptionService encryption;

  /** 호출자(USER 역할 — calendar:write 보유). */
  private long owner;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    owner = seedHuman();
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("Outlook 일정 삭제는 범위·회차 날짜와 상관없이 사전검증에서 Outlook 안내로 거절")
  void deleteOutlookEvent_rejectedAtValidate() {
    long eventId = seedEvent(seedExternalCalendar(owner));
    for (String scope : List.of("THIS", "THIS_AND_FOLLOWING", "ALL")) {
      for (String occurrence : List.of("", ",\"occurrenceDate\":\"" + STARTS + "\"")) {
        String json = "{\"id\":" + eventId + ",\"scope\":\"" + scope + "\"" + occurrence + "}";
        assertThatThrownBy(() -> dispatcher.validate(owner, "calendar.delete_event", params(json)))
            .as(json)
            .isInstanceOf(ExternalCalendarWriteInTransactionException.class)
            .hasMessage(MESSAGE);
      }
    }
  }

  @Test
  @DisplayName("Outlook 일정은 제목만 바꾸는 수정도 사전검증에서 거절")
  void updateOutlookEvent_rejectedAtValidate() {
    long calendarId = seedExternalCalendar(owner);
    long eventId = seedEvent(calendarId);
    assertThatThrownBy(
            () ->
                dispatcher.validate(owner, "calendar.update_event", updateParams(eventId, "새 제목")))
        .isInstanceOf(ExternalCalendarWriteInTransactionException.class)
        .hasMessage(MESSAGE);
  }

  @Test
  @DisplayName("Outlook 캘린더를 지정한 일정 만들기는 사전검증에서 거절")
  void createInOutlookCalendar_rejectedAtValidate() {
    long calendarId = seedExternalCalendar(owner);
    assertThatThrownBy(
            () -> dispatcher.validate(owner, "calendar.create_event", createParams(calendarId)))
        .isInstanceOf(ExternalCalendarWriteInTransactionException.class)
        .hasMessage(MESSAGE);
  }

  @Test
  @DisplayName("계정 연결이 끊긴 동기화 일정은 실행이 로컬로 처리하므로 사전검증도 통과")
  void disconnectedAccountEvent_passesValidate() {
    // 캘린더의 외부 계정이 호출자 것이 아니면 실행은 계정을 찾지 못해 로컬로만 처리한다.
    long eventId = seedEvent(seedExternalCalendar(seedHuman()));
    JsonNode delete = params("{\"id\":" + eventId + "}");

    assertThatCode(
            () ->
                dispatcher.validate(owner, "calendar.update_event", updateParams(eventId, "새 제목")))
        .doesNotThrowAnyException();
    assertThatCode(() -> dispatcher.validate(owner, "calendar.delete_event", delete))
        .doesNotThrowAnyException();

    dispatcher.confirm(owner, "calendar.delete_event", delete);
    assertThat(dsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.ID.eq(eventId))).isZero();
  }

  @Test
  @DisplayName("Works 일정의 만들기·수정·삭제는 사전검증을 통과하고 승인하면 반영된다")
  void localEvent_stillWorks() {
    long calendarId = seedLocalCalendar();
    JsonNode create = createParams(calendarId);
    dispatcher.validate(owner, "calendar.create_event", create);
    dispatcher.confirm(owner, "calendar.create_event", create);
    long eventId =
        dsl.select(CALENDAR_EVENT.ID)
            .from(CALENDAR_EVENT)
            .where(CALENDAR_EVENT.CALENDAR_ID.eq(calendarId))
            .fetchOne(CALENDAR_EVENT.ID);

    JsonNode update = updateParams(eventId, "새 제목");
    dispatcher.validate(owner, "calendar.update_event", update);
    dispatcher.confirm(owner, "calendar.update_event", update);
    assertThat(
            dsl.select(CALENDAR_EVENT.TITLE)
                .from(CALENDAR_EVENT)
                .where(CALENDAR_EVENT.ID.eq(eventId))
                .fetchOne(CALENDAR_EVENT.TITLE))
        .isEqualTo("새 제목");

    JsonNode delete = params("{\"id\":" + eventId + "}");
    dispatcher.validate(owner, "calendar.delete_event", delete);
    assertThat(dispatcher.confirm(owner, "calendar.delete_event", delete))
        .isEqualTo(Map.of("deleted", eventId));
    assertThat(dsl.fetchCount(CALENDAR_EVENT, CALENDAR_EVENT.ID.eq(eventId))).isZero();
  }

  private JsonNode params(String json) {
    try {
      return objectMapper.readTree(json);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  private JsonNode createParams(long calendarId) {
    return params(
        "{\"title\":\"회의\",\"startsAt\":\""
            + STARTS
            + "\",\"endsAt\":\""
            + ENDS
            + "\",\"allDay\":false,\"calendarId\":"
            + calendarId
            + "}");
  }

  private JsonNode updateParams(long eventId, String title) {
    return params(
        "{\"id\":"
            + eventId
            + ",\"title\":\""
            + title
            + "\",\"startsAt\":\""
            + STARTS
            + "\",\"endsAt\":\""
            + ENDS
            + "\",\"allDay\":false}");
  }

  /** HUMAN 유저 + USER 역할 + 테넌트#1 ACTIVE 멤버십. */
  private long seedHuman() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, id, "USER");
    TestFixtures.ensureActiveMember(dsl, id, 1L);
    return id;
  }

  /** 호출자 소유의 외부(M365) 쓰기 캘린더 — 연결 계정의 주인은 accountOwner(호출자가 아니면 연결이 끊긴 상태). */
  private long seedExternalCalendar(long accountOwner) {
    long accountId =
        dsl.insertInto(EMAIL_ACCOUNT)
            .set(EMAIL_ACCOUNT.USER_ID, accountOwner)
            .set(EMAIL_ACCOUNT.EMAIL_ADDRESS, accountOwner + "@iacloud.kr")
            .set(EMAIL_ACCOUNT.PROVIDER, "M365_GRAPH")
            .set(EMAIL_ACCOUNT.OAUTH_REFRESH_TOKEN, encryption.encrypt("RT"))
            .set(EMAIL_ACCOUNT.OAUTH_ACCESS_TOKEN, encryption.encrypt("AT"))
            .set(EMAIL_ACCOUNT.OAUTH_TOKEN_EXPIRES_AT, OffsetDateTime.now().plusHours(1))
            .set(EMAIL_ACCOUNT.AI_ENABLED, false)
            .set(EMAIL_ACCOUNT.TENANT_ID, 1L)
            .returning(EMAIL_ACCOUNT.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(CALENDAR)
        .set(CALENDAR.OWNER_ID, owner)
        .set(CALENDAR.NAME, "외부캘린더")
        .set(CALENDAR.COLOR, "blue")
        .set(CALENDAR.IS_DEFAULT, false)
        .set(CALENDAR.POSITION, 0)
        .set(CALENDAR.EXTERNAL_ACCOUNT_ID, accountId)
        .set(CALENDAR.EXTERNAL_ID, "ext-cal-3603")
        .set(CALENDAR.IS_READ_ONLY, false)
        .set(CALENDAR.TENANT_ID, 1L)
        .returning(CALENDAR.ID)
        .fetchOne()
        .getId();
  }

  private long seedLocalCalendar() {
    return dsl.insertInto(CALENDAR)
        .set(CALENDAR.OWNER_ID, owner)
        .set(CALENDAR.NAME, "개인")
        .set(CALENDAR.COLOR, "green")
        .set(CALENDAR.IS_DEFAULT, false)
        .set(CALENDAR.POSITION, 1)
        .set(CALENDAR.TENANT_ID, 1L)
        .returning(CALENDAR.ID)
        .fetchOne()
        .getId();
  }

  /** 동기화 일정(external_id 보유) + 주최자 행. */
  private long seedEvent(long calendarId) {
    long eventId =
        dsl.insertInto(CALENDAR_EVENT)
            .set(CALENDAR_EVENT.OWNER_ID, owner)
            .set(CALENDAR_EVENT.CALENDAR_ID, calendarId)
            .set(CALENDAR_EVENT.TITLE, "외부일정")
            .set(CALENDAR_EVENT.STARTS_AT, OffsetDateTime.parse(STARTS))
            .set(CALENDAR_EVENT.ENDS_AT, OffsetDateTime.parse(ENDS))
            .set(CALENDAR_EVENT.ALL_DAY, false)
            .set(CALENDAR_EVENT.EXTERNAL_ID, "EXT-EVT-3603")
            .set(CALENDAR_EVENT.TENANT_ID, 1L)
            .returning(CALENDAR_EVENT.ID)
            .fetchOne()
            .getId();
    attendeeRepo.insert(eventId, owner, owner, "ORGANIZER", "ACCEPTED");
    return eventId;
  }
}
