package com.workplace.auth.service;

import static com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL;
import static com.workplace.jooq.Tables.ASSISTANT_LOGIN_NOTICE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.repository.AssistantLoginNoticeRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-2175: 개인 비서 Gen:iA 로그인 만료 알림 스케줄러 서비스 — 만료 7일 전 1회·만료 1회를 자격증명 주인의 ACTIVE 소속 테넌트마다 넣는다. 스케줄러는
 * 요청 밖에서 자기 트랜잭션으로 발송하므로 비-@Transactional 로 두고(테스트 트랜잭션이 GUC 를 고정해 테넌트를 가르는 흐름을 재현할 수 없다), 끝에 직접
 * 정리한다. 매 테스트는 알림(notification) 행 수와 발송 이력(assistant_login_notice) 행 수를 함께 세어 「알림만 늘고 이력이 없거나 그
 * 반대」인 절반 상태가 되지 않는지 함께 고정한다.
 */
class AssistantLoginExpiryNoticeServiceIT extends IntegrationTestBase {

  /** 알림 종류 — Task 1 이 만든 두 계정 알림. */
  private static final String EXPIRING = "PERSONAL_ASSISTANT_LOGIN_EXPIRING";

  private static final String EXPIRED = "PERSONAL_ASSISTANT_LOGIN_EXPIRED";

  /** 문구 날짜의 기준 시간대 — 서비스(AssistantLoginExpiryNoticeService) 와 같은 KST 로 맞춘다. */
  private static final ZoneId KST = ZoneId.of("Asia/Seoul");

  @Autowired AssistantLoginExpiryNoticeService service;
  @Autowired AiAgentCredentialRepository credentialRepo;
  @Autowired AssistantLoginNoticeRepository noticeRepo;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> credentials = new ArrayList<>();
  private final List<Long> tenants = new ArrayList<>();

  @AfterEach
  void tearDown() {
    List<Long> userIds = new ArrayList<>(users);
    List<Long> credentialIds = new ArrayList<>(credentials);
    users.clear();
    credentials.clear();
    // 알림·발송 이력은 RLS 테이블 — 각 테넌트의 GUC 가 들어간 트랜잭션에서 지운다.
    List<Long> tenantIds = new ArrayList<>(tenants);
    tenantIds.add(1L);
    for (long tenantId : tenantIds) {
      cleanupInTenant(
          tenantId,
          () -> {
            baseDsl.deleteFrom(NOTIFICATION).where(NOTIFICATION.RECIPIENT_ID.in(userIds)).execute();
            baseDsl
                .deleteFrom(ASSISTANT_LOGIN_NOTICE)
                .where(ASSISTANT_LOGIN_NOTICE.CREDENTIAL_ID.in(credentialIds))
                .execute();
          });
    }
    tenants.clear();
    // 자격증명 → 사용자 순서로(global 테이블이라 GUC 불필요) — FK 로 남지 않게.
    baseDsl
        .deleteFrom(AI_AGENT_CREDENTIAL)
        .where(AI_AGENT_CREDENTIAL.ID.in(credentialIds))
        .execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
  }

  /** 자격증명 주인(HUMAN)과 그 사람의 개인 비서 AGENT · Gen:iA 로그인 자격 1건 — 만료 시각을 넣는다. */
  private long[] seed(OffsetDateTime loginExpiresAt) {
    long owner = TestFixtures.createHuman(baseDsl);
    long agent = TestFixtures.createPersonalAssistant(baseDsl, owner);
    long credentialId =
        credentialRepo.insert(
            agent,
            "anthropic",
            "iv:ct",
            "assistant",
            owner,
            null,
            "genia",
            "genia@example.com",
            loginExpiresAt);
    users.add(owner);
    users.add(agent);
    credentials.add(credentialId);
    return new long[] {owner, credentialId};
  }

  /**
   * 만료 시각 Instant → 자격증명에 넣는 OffsetDateTime(UTC — WP-2174 리뷰 후속의 toLoginOffsetDateTime 과 같은 기준).
   * login_expires_at 은 timestamptz 라 JVM 시간대와 무관하게 같은 순간으로 읽힌다.
   */
  private static OffsetDateTime at(Instant instant) {
    return instant.atOffset(ZoneOffset.UTC);
  }

  /** 알림 테이블에서 그 수신자·종류의 행 수 — RLS 라 발송과 같은 테넌트 GUC 로 센다. */
  private int notifications(long tenantId, long recipientId, String type) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl.fetchCount(
                baseDsl
                    .selectOne()
                    .from(NOTIFICATION)
                    .where(NOTIFICATION.RECIPIENT_ID.eq(recipientId))
                    .and(NOTIFICATION.TYPE.eq(type))));
  }

  /** 그 자격증명의 발송 이력 행 수 — 알림 수와 함께 세어 절반 상태를 막는다. */
  private int notices(long tenantId, long credentialId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl.fetchCount(
                baseDsl
                    .selectOne()
                    .from(ASSISTANT_LOGIN_NOTICE)
                    .where(ASSISTANT_LOGIN_NOTICE.CREDENTIAL_ID.eq(credentialId))));
  }

  /** 이미 보낸 회차의 이력을 미리 남긴다(스케줄러가 지난 회차에 보냈던 상태 재현). */
  private void preNotice(
      long tenantId, long ownerId, long credentialId, Instant loginExpiresAt, String kind) {
    callInTenant(
        tenantId,
        () -> noticeRepo.insertIfAbsent(tenantId, ownerId, credentialId, loginExpiresAt, kind));
  }

  /** 그 수신자·종류 알림의 본문 한 건(정확히 1건일 때). */
  private String message(long tenantId, long recipientId, String type) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(NOTIFICATION.MESSAGE)
                .from(NOTIFICATION)
                .where(NOTIFICATION.RECIPIENT_ID.eq(recipientId))
                .and(NOTIFICATION.TYPE.eq(type))
                .fetch(NOTIFICATION.MESSAGE)
                .get(0));
  }

  /** 발송 대상이 되는 ACTIVE 소속을 준다(테넌트 1). */
  private void activeMemberInDefaultTenant(long ownerId) {
    TestFixtures.ensureActiveMember(baseDsl, ownerId, 1L);
  }

  @Test
  void 만료_7일_전에_한_번_보낸다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    // 만료 시각을 KST 03:00(= UTC 전날 18:00) 에 고정한다 — KST 와 UTC 의 날짜가 갈리는 구간이라, 문구가 다시 UTC 기준으로 되어도
    // 매 실행 실패한다(시각을 그대로 두면 실행 시각에 따라 회귀를 37% 확률로만 잡는다).
    Instant expires =
        now.plus(6, ChronoUnit.DAYS)
            .atZone(KST)
            .withHour(3)
            .withMinute(0)
            .withSecond(0)
            .withNano(0)
            .toInstant();
    long[] p = seed(at(expires));
    activeMemberInDefaultTenant(p[0]);

    service.sendDue(now);

    assertThat(notifications(1L, p[0], EXPIRING)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(1);
    // 문구의 날짜 자리에 KST 기준 만료일(yyyy-MM-dd)이 실리는지 — UTC 날짜와 하루가 갈리므로 등가 비교로 회귀를 잡는다(최종 리뷰
    // Important 1).
    assertThat(message(1L, p[0], EXPIRING))
        .contains("개인 비서 Gen:iA 로그인이 " + expires.atZone(KST).toLocalDate() + " 만료됩니다");

    // 재실행해도 이력이 막아 1건 그대로.
    service.sendDue(now);
    assertThat(notifications(1L, p[0], EXPIRING)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(1);
  }

  @Test
  void 만료_되면_또_한_번_보낸다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.minus(1, ChronoUnit.HOURS);
    long[] p = seed(at(expires));
    activeMemberInDefaultTenant(p[0]);
    // 7일 전 회차는 이미 보냈어도 만료 알림은 별건(kind 가 다르다).
    preNotice(1L, p[0], p[1], expires, "EXPIRING");

    service.sendDue(now);

    assertThat(notifications(1L, p[0], EXPIRED)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(2);
    assertThat(message(1L, p[0], EXPIRED))
        .isEqualTo("개인 비서 Gen:iA 로그인이 만료됐습니다 — 다시 로그인해야 비서를 쓸 수 있습니다");

    service.sendDue(now);
    assertThat(notifications(1L, p[0], EXPIRED)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(2);
  }

  @Test
  void 이력이_있으면_다시_보내지_않는다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.minus(1, ChronoUnit.HOURS);
    long[] p = seed(at(expires));
    activeMemberInDefaultTenant(p[0]);
    preNotice(1L, p[0], p[1], expires, "EXPIRED");

    service.sendDue(now);
    service.sendDue(now);

    // 알림은 0, 이력은 미리 남긴 1건 그대로 — 알림만 늘거나 이력만 늘지 않는다.
    assertThat(notifications(1L, p[0], EXPIRED)).isEqualTo(0);
    assertThat(notices(1L, p[1])).isEqualTo(1);
  }

  @Test
  void 오래_만료된_자격증명도_첫_실행에_1건만() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.minus(30, ChronoUnit.DAYS);
    long[] p = seed(at(expires));
    activeMemberInDefaultTenant(p[0]);

    service.sendDue(now);
    assertThat(notifications(1L, p[0], EXPIRED)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(1);

    // 다음 주기 — 이력이 막아 한 건도 늘지 않는다(Review Focus 2).
    service.sendDue(now);
    assertThat(notifications(1L, p[0], EXPIRED)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(1);
  }

  @Test
  void ACTIVE_소속이_두_테넌트면_각_1건() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.plus(6, ChronoUnit.DAYS);
    long[] p = seed(at(expires));
    activeMemberInDefaultTenant(p[0]);
    long other = ensureFixtureTenant("assistant-login-expiry-notice-2t");
    tenants.add(other);
    TestFixtures.ensureActiveMember(baseDsl, p[0], other);

    service.sendDue(now);

    // 이력 PK 에 테넌트가 없으면 두 번째 발송이 삼켜져 한 곳에만 도착한다(Review Focus 3).
    assertThat(notifications(1L, p[0], EXPIRING)).isEqualTo(1);
    assertThat(notifications(other, p[0], EXPIRING)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(1);
    assertThat(notices(other, p[1])).isEqualTo(1);

    service.sendDue(now);
    assertThat(notifications(1L, p[0], EXPIRING)).isEqualTo(1);
    assertThat(notifications(other, p[0], EXPIRING)).isEqualTo(1);
    assertThat(notices(1L, p[1])).isEqualTo(1);
    assertThat(notices(other, p[1])).isEqualTo(1);
  }

  @Test
  void 비활성_소속에는_보내지_않는다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.plus(6, ChronoUnit.DAYS);
    long[] p = seed(at(expires));
    // 멤버십이 ACTIVE 가 아니면 보고 아무도 없는 곳에 보내지 않는다.
    baseDsl
        .insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, p[0])
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "SUSPENDED")
        .execute();

    service.sendDue(now);

    assertThat(notifications(1L, p[0], EXPIRING)).isEqualTo(0);
    assertThat(notices(1L, p[1])).isEqualTo(0);
  }

  @Test
  void 회수된_자격증명은_보내지_않는다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.plus(6, ChronoUnit.DAYS);
    long[] p = seed(at(expires));
    activeMemberInDefaultTenant(p[0]);
    // 연결 해제(회수)된 자격증명 — revoked_at NOT NULL(Review Focus 6).
    baseDsl
        .update(AI_AGENT_CREDENTIAL)
        .set(AI_AGENT_CREDENTIAL.REVOKED_AT, OffsetDateTime.now())
        .where(AI_AGENT_CREDENTIAL.ID.eq(p[1]))
        .execute();

    service.sendDue(now);

    assertThat(notifications(1L, p[0], EXPIRING)).isEqualTo(0);
    assertThat(notices(1L, p[1])).isEqualTo(0);
  }

  @Test
  void 만료_시각이_지난_뒤_7일_안은_EXPIRING로_보낸다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);

    // 경계 판정(배지 Task 5 와 같은 기준 — Review Focus 1): 7일 정각까지 EXPIRING, 그 밖은 아직 아님.
    assertThat(AssistantLoginExpiryNoticeService.kindFor(now, now)).isEqualTo("EXPIRED");
    assertThat(AssistantLoginExpiryNoticeService.kindFor(now.minus(1, ChronoUnit.SECONDS), now))
        .isEqualTo("EXPIRED");
    assertThat(AssistantLoginExpiryNoticeService.kindFor(now.plus(7, ChronoUnit.DAYS), now))
        .isEqualTo("EXPIRING");
    assertThat(
            AssistantLoginExpiryNoticeService.kindFor(
                now.plus(7, ChronoUnit.DAYS).plus(1, ChronoUnit.SECONDS), now))
        .isNull();
    assertThat(AssistantLoginExpiryNoticeService.kindFor(now.plus(8, ChronoUnit.DAYS), now))
        .isNull();
    assertThat(AssistantLoginExpiryNoticeService.kindFor(null, now)).isNull();
    assertThat(AssistantLoginExpiryNoticeService.noticeDue(now.plus(7, ChronoUnit.DAYS), now))
        .isTrue();
    assertThat(
            AssistantLoginExpiryNoticeService.noticeDue(
                now.plus(7, ChronoUnit.DAYS).plus(1, ChronoUnit.SECONDS), now))
        .isFalse();

    // 통합 — 7일 정각 자격증명만 발송되고, 7일+1초 자격증명은 남는다.
    long[] due = seed(at(now.plus(7, ChronoUnit.DAYS)));
    long[] notYet = seed(at(now.plus(7, ChronoUnit.DAYS).plus(1, ChronoUnit.SECONDS)));
    activeMemberInDefaultTenant(due[0]);
    activeMemberInDefaultTenant(notYet[0]);

    service.sendDue(now);

    assertThat(notices(1L, due[1])).isEqualTo(1);
    assertThat(notices(1L, notYet[1])).isEqualTo(0);
    assertThat(notifications(1L, due[0], EXPIRING)).isEqualTo(1);
    assertThat(notifications(1L, notYet[0], EXPIRING)).isEqualTo(0);
  }

  @Test
  void Genia_로그인_자격만_발송_대상이다() {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.plus(6, ChronoUnit.DAYS);
    // login_source 가 없는 자격은 만료 알림 대상이 아니다(리뷰 후속 ②) — 채팅 만료 판정과 같은
    // 기준(login_source = 'genia')이어야 알림과 판정이 갈리지 않는다. 앱이 만들 수 없는 행이라도
    // 직접 삽입·앞으로의 경로에서 지켜지는 방어 조건이다.
    long owner = TestFixtures.createHuman(baseDsl);
    long agent = TestFixtures.createPersonalAssistant(baseDsl, owner);
    long directKey =
        credentialRepo.insert(
            agent, "anthropic", "iv:ct", "assistant", owner, null, null, null, at(expires));
    users.add(owner);
    users.add(agent);
    credentials.add(directKey);
    activeMemberInDefaultTenant(owner);
    // 같은 주인의 Gen:iA 로그인 자격은 그대로 간다(대조 — 조건이 전체를 멈추지 않게).
    long[] genia = seed(at(expires));
    activeMemberInDefaultTenant(genia[0]);

    service.sendDue(now);

    assertThat(notifications(1L, owner, EXPIRING)).isZero();
    assertThat(notices(1L, directKey)).isZero();
    assertThat(notifications(1L, genia[0], EXPIRING)).isEqualTo(1);
    assertThat(notices(1L, genia[1])).isEqualTo(1);
  }

  @ParameterizedTest
  @ValueSource(strings = {"SUSPENDED", "DELETED", "PURGING"})
  void ACTIVE가_아닌_테넌트에는_보내지_않는다(String tenantStatus) {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant expires = now.plus(6, ChronoUnit.DAYS);
    long[] p = seed(at(expires));
    activeMemberInDefaultTenant(p[0]);
    long stopped = ensureFixtureTenant("assistant-login-expiry-notice-stopped");
    tenants.add(stopped);
    TestFixtures.ensureActiveMember(baseDsl, p[0], stopped);
    // 멤버십은 ACTIVE 여도 테넌트가 정지·삭제 중이면 보낼 수 없다 — 정지 워크스페이스는 알림을 받을
    // 이유가 없고, purge 전 정리와 발송 사이에 이 테넌트로 이력·알림 행이 새로 생기면 테넌트 삭제를
    // 방해할 수 있다(리뷰 후속 ③). 체크는 TENANT.STATUS = 'ACTIVE' 한 조건이라 네 상태가 같다.
    baseDsl.update(TENANT).set(TENANT.STATUS, tenantStatus).where(TENANT.ID.eq(stopped)).execute();
    try {
      service.sendDue(now);

      assertThat(notifications(stopped, p[0], EXPIRING)).isZero();
      assertThat(notices(stopped, p[1])).isZero();
      // 활성 테넌트는 그대로 — 정지 테넌트 한 곳이 발송 전체를 멈추지 않는다.
      assertThat(notifications(1L, p[0], EXPIRING)).isEqualTo(1);
      assertThat(notices(1L, p[1])).isEqualTo(1);
    } finally {
      baseDsl.update(TENANT).set(TENANT.STATUS, "ACTIVE").where(TENANT.ID.eq(stopped)).execute();
    }
  }
}
