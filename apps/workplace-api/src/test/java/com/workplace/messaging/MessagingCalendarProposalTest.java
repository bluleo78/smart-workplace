package com.workplace.messaging;

import static com.workplace.jooq.Tables.MESSAGE;
import static com.workplace.jooq.Tables.MESSAGE_ACTION_PROPOSAL;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.calendar.service.RecurrenceExpander;
import com.workplace.global.tenant.TenantContext;
import com.workplace.messaging.dto.CreateProposalRequest;
import com.workplace.messaging.dto.MessageResponse;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.service.MessagingProposalService;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.access.AccessDeniedException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 일정 제안(calendar.create_event) propose 통합 테스트 — 프로젝트 후보 계산 없이 일정 payload 가 저장되는지. */
class MessagingCalendarProposalTest extends ExternalClientMockedTestBase {

  @Autowired MessagingProposalService proposalService;
  @Autowired ChannelRepository channelRepo;
  @Autowired ChannelMemberRepository memberRepo;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper objectMapper;

  @Autowired com.workplace.messaging.outbound.AiAgentMessagingClient aiClient;

  private long human;
  private long agentId;
  private long channelId;
  private final List<Long> extraUsers = new ArrayList<>();

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    dsl.execute("set app.tenant_id='1'");
    human = seedUser("cal_human", "HUMAN");
    agentId = seedUser("cal_agent", "AGENT");
    channelId = channelRepo.insertPublic("cal-ch-" + UUID.randomUUID(), human);
    memberRepo.add(channelId, human, "MEMBER");
    memberRepo.add(channelId, agentId, "MEMBER");
  }

  @AfterEach
  void tearDown() {
    // #512 누수 차단: 생성한 proposal/channel/user 를 테넌트 GUC 주입 트랜잭션 안에서 회수(RLS-안전).
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(MESSAGE_ACTION_PROPOSAL)
              .where(MESSAGE_ACTION_PROPOSAL.CHANNEL_ID.eq(channelId))
              .execute();
          channelRepo.hardDelete(channelId); // channel_member/message CASCADE
          dsl.deleteFrom(USER).where(USER.ID.in(human, agentId)).execute(); // user_role CASCADE
          dsl.deleteFrom(USER).where(USER.ID.in(extraUsers)).execute();
        });
  }

  @Test
  void propose_calendarEvent_storesEventPayloadWithoutProject() throws Exception {
    var req =
        new CreateProposalRequest(
            "calendar.create_event",
            "팀 동기화 미팅",
            null,
            null,
            null,
            human,
            null,
            OffsetDateTime.parse("2026-07-02T10:00:00+09:00"),
            OffsetDateTime.parse("2026-07-02T11:00:00+09:00"),
            false,
            "회의실 A",
            10,
            null,
            null,
            null);

    MessageResponse saved = proposalService.propose(agentId, channelId, req);

    // proposal enrich 응답에 일정 actionType 이 실려야 한다.
    assertThat(saved.proposal()).isNotNull();
    assertThat(saved.proposal().actionType()).isEqualTo("calendar.create_event");

    // payload 에 일정 필드가 저장되고, 이슈 전용 projectKey 는 없어야 한다.
    String payload = payloadOf(saved.id());
    JsonNode p = objectMapper.readTree(payload);
    assertThat(p.path("title").asString()).isEqualTo("팀 동기화 미팅");
    assertThat(p.path("startsAt").asString()).isEqualTo("2026-07-02T10:00:00+09:00");
    assertThat(p.path("location").asString()).isEqualTo("회의실 A");
    assertThat(p.has("projectKey")).isFalse();
  }

  /**
   * #848: 위임자에게 calendar:write 가 없으면 카드를 만들기 전에 거절한다 — 예전엔 PENDING 카드가 생기고 승인해야 403 이 났다. 거절 사유는 예외
   * 그대로 ai-agent 툴 결과로 돌아가 AI 가 사용자에게 설명한다. 카드 메시지·제안 행 모두 남지 않아야 한다.
   */
  @Test
  void propose_calendarEvent_delegatorWithoutCalendarWrite_createsNoCard() {
    long noRole = seedUserWithoutRole("cal_norole");
    memberRepo.add(channelId, noRole, "MEMBER");
    extraUsers.add(noRole);

    assertThatThrownBy(() -> proposalService.propose(agentId, channelId, calendarReq(noRole, null)))
        .isInstanceOf(AccessDeniedException.class)
        .hasMessageContaining("calendar:write");
    assertThat(countProposals()).isZero();
    assertThat(countMessages()).isZero();
  }

  /** #848: 승인 시점에야 드러나던 잘못된 반복 규칙도 제안 단계에서 400 사유로 돌려준다(카드 미생성). */
  @Test
  void propose_calendarEvent_invalidRecurrence_createsNoCard() {
    assertThatThrownBy(
            () -> proposalService.propose(agentId, channelId, calendarReq(human, "FREQ=SOMETIMES")))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(countProposals()).isZero();
    assertThat(countMessages()).isZero();
  }

  /** WP-2966: 회차가 0건인 규칙(2월 30일)은 제안 단계에서 거절하고 카드를 만들지 않는다. */
  @Test
  void propose_calendarEvent_noOccurrenceRecurrence_createsNoCard() {
    assertThatThrownBy(
            () ->
                proposalService.propose(
                    agentId, channelId, calendarReq(human, "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(RecurrenceExpander.NO_OCCURRENCE_MESSAGE);
    assertThat(countProposals()).isZero();
    assertThat(countMessages()).isZero();
  }

  /** WP-2966: 앞뒤 공백이 낀 반복 규칙은 정리된 값이 payload 에 저장된다. */
  @Test
  void propose_calendarEvent_trimsRecurrenceRuleInPayload() throws Exception {
    MessageResponse saved =
        proposalService.propose(agentId, channelId, calendarReq(human, "  FREQ=WEEKLY;BYDAY=MO  "));

    JsonNode p = objectMapper.readTree(payloadOf(saved.id()));
    assertThat(p.path("recurrenceRule").asString()).isEqualTo("FREQ=WEEKLY;BYDAY=MO");
  }

  /** WP-2966: 공백뿐인 반복 규칙은 payload 에 키로 남지 않는다(단일 일정으로 승인). */
  @Test
  void propose_calendarEvent_blankRecurrenceRule_omittedFromPayload() throws Exception {
    MessageResponse saved = proposalService.propose(agentId, channelId, calendarReq(human, "   "));

    JsonNode p = objectMapper.readTree(payloadOf(saved.id()));
    assertThat(p.has("recurrenceRule")).isFalse();
  }

  @Test
  void propose_calendarEvent_carriesShowAsInPayload() throws Exception {
    var req =
        new CreateProposalRequest(
            "calendar.create_event",
            "재택 근무",
            null,
            null,
            null,
            human,
            null,
            OffsetDateTime.parse("2026-07-02T10:00:00+09:00"),
            OffsetDateTime.parse("2026-07-02T11:00:00+09:00"),
            false,
            null,
            null,
            null,
            null,
            null,
            "workingElsewhere");

    MessageResponse saved = proposalService.propose(agentId, channelId, req);

    String payload = payloadOf(saved.id());
    assertThat(objectMapper.readTree(payload).path("showAs").asString())
        .isEqualTo("workingElsewhere");
    // 카드가 승인 전에 표시 형식을 보이도록 제안 응답에도 같은 값이 실려야 한다(WP-2928 최종 검토).
    assertThat(saved.proposal()).isNotNull();
    assertThat(saved.proposal().showAs()).isEqualTo("workingElsewhere");
  }

  /**
   * WP-2928 리뷰 후속: 기본값 busy 는 payload 에 싣지 않는다 — 롤링 배포 중 showAs 를 모르는 옛 파드가 승인할 때 모르는 필드로 거절하지 않게.
   * 효과는 같다(없으면 busy).
   */
  @Test
  void propose_calendarEvent_omitsDefaultBusyShowAs() throws Exception {
    var req =
        new CreateProposalRequest(
            "calendar.create_event",
            "회의",
            null,
            null,
            null,
            human,
            null,
            OffsetDateTime.parse("2026-07-02T10:00:00+09:00"),
            OffsetDateTime.parse("2026-07-02T11:00:00+09:00"),
            false,
            null,
            null,
            null,
            null,
            null,
            "busy");

    MessageResponse saved = proposalService.propose(agentId, channelId, req);

    String payload = payloadOf(saved.id());
    assertThat(objectMapper.readTree(payload).has("showAs")).isFalse();
  }

  /** 제안 메시지에 저장된 payload JSON 문자열. */
  private String payloadOf(long messageId) {
    return dsl.select(MESSAGE_ACTION_PROPOSAL.PAYLOAD)
        .from(MESSAGE_ACTION_PROPOSAL)
        .where(MESSAGE_ACTION_PROPOSAL.MESSAGE_ID.eq(messageId))
        .fetchOne()
        .value1()
        .data();
  }

  private CreateProposalRequest calendarReq(long delegator, String rrule) {
    return new CreateProposalRequest(
        "calendar.create_event",
        "사전검증 미팅",
        null,
        null,
        null,
        delegator,
        null,
        OffsetDateTime.parse("2026-07-02T10:00:00+09:00"),
        OffsetDateTime.parse("2026-07-02T11:00:00+09:00"),
        false,
        null,
        null,
        rrule,
        null,
        null);
  }

  private int countProposals() {
    return dsl.fetchCount(
        MESSAGE_ACTION_PROPOSAL, MESSAGE_ACTION_PROPOSAL.CHANNEL_ID.eq(channelId));
  }

  private int countMessages() {
    return dsl.fetchCount(MESSAGE, MESSAGE.CHANNEL_ID.eq(channelId));
  }

  /** 역할 없는 사용자(= calendar:write 없음) INSERT. */
  private long seedUserWithoutRole(String prefix) {
    String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    return dsl.insertInto(USER)
        .set(USER.USERNAME, prefix + "_" + suffix)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, prefix)
        .set(USER.EMAIL, prefix + "_" + suffix + "@example.com")
        .set(USER.KIND, "HUMAN")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  // ── 헬퍼 ──────────────────────────────────────────────────────────────────

  /** UUID suffix 유니크 유저 INSERT. USER_ROLE("USER") 함께 부여 — RLS 권한 분기 통과. */
  private long seedUser(String prefix, String kind) {
    String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "_" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "_" + suffix + "@example.com")
            .set(USER.KIND, kind)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    // WP-420: 역할 권한은 같은 테넌트의 ACTIVE 멤버일 때만 유효하다.
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    return id;
  }
}
