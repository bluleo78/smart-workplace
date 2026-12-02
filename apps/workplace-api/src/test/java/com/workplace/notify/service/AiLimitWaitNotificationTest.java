package com.workplace.notify.service;

import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.awaitility.Awaitility.await;

import com.workplace.auth.outbound.AiLimitWaitNoticeEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.notify.dto.NotificationActor;
import com.workplace.notify.dto.NotificationApp;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.repository.NotificationSettingRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * AI 사용 한도 대기 알림(WP-2108, AI_ASSISTANT_LIMIT_WAIT) — 서비스가 수신자마다 인박스 1행을 넣고, 커밋 뒤 이벤트로도 들어가며, 범위별 설정
 * 줄(내 AI 비서 / AI 계정·공통 비서)과 AI 앱 스위치로 수신자를 거른다(WP-2236, AI 수신자는 늘 받음). 이벤트 경로가 AFTER_COMMIT
 * + @Async 라 @Transactional 을 쓰지 않는다(외부 트랜잭션 안에서는 AFTER_COMMIT 이 발화하지 않는다).
 */
class AiLimitWaitNotificationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired NotificationService service;
  @Autowired NotificationSettingRepository settingRepo;
  @Autowired ApplicationEventPublisher publisher;
  @Autowired TransactionTemplate tx;

  private final List<Long> userIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    // 사용자 삭제 → notification(recipient/actor FK) 동반 삭제.
    if (!userIds.isEmpty()) {
      dsl.deleteFrom(NOTIFICATION).where(NOTIFICATION.RECIPIENT_ID.in(userIds)).execute();
      dsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
    }
    userIds.clear();
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.ensureActiveMember(dsl, id, 1L);
    userIds.add(id);
    return id;
  }

  private int count(long recipient) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION
            .RECIPIENT_ID
            .eq(recipient)
            .and(NOTIFICATION.TYPE.eq("AI_ASSISTANT_LIMIT_WAIT")));
  }

  /** 수신자마다 1행 — type·status_name(scope)·message·actor 가 그대로 들어간다. */
  @Test
  void 수신자마다_한_행씩_넣는다() {
    long a = member();
    long b = member();
    long agent = TestFixtures.createAgentNoToken(dsl);
    userIds.add(agent);

    service.createAiLimitWaitAndFanOut(
        List.of(a, b), agent, "WORKSPACE_ASSISTANT", "공통 AI 비서가 사용 한도에 걸렸어요");

    for (long r : List.of(a, b)) {
      var rows =
          dsl.selectFrom(NOTIFICATION)
              .where(NOTIFICATION.RECIPIENT_ID.eq(r))
              .and(NOTIFICATION.TYPE.eq("AI_ASSISTANT_LIMIT_WAIT"))
              .fetch();
      assertThat(rows).hasSize(1);
      assertThat(rows.get(0).getStatusName()).isEqualTo("WORKSPACE_ASSISTANT");
      assertThat(rows.get(0).getMessage()).isEqualTo("공통 AI 비서가 사용 한도에 걸렸어요");
      assertThat(rows.get(0).getActorId()).isEqualTo(agent);
    }
  }

  /** 커밋 뒤 이벤트 경로 — 트랜잭션 안에서 발행한 AiLimitWaitNoticeEvent 가 커밋되면 수신자 인박스에 1행이 생긴다. */
  @Test
  void 커밋된_이벤트가_수신자_인박스에_들어간다() {
    long a = member();

    tx.executeWithoutResult(
        s ->
            publisher.publishEvent(
                new AiLimitWaitNoticeEvent(1L, List.of(a), null, "PERSONAL_ASSISTANT", "내 비서 대기")));

    await().atMost(Duration.ofSeconds(5)).untilAsserted(() -> assertThat(count(a)).isEqualTo(1));
  }

  /** 롤백되면 알리지 않는다 — AFTER_COMMIT 이라 커밋된 대기만 알린다. */
  @Test
  void 롤백된_이벤트는_알리지_않는다() {
    long a = member();

    tx.executeWithoutResult(
        s -> {
          publisher.publishEvent(
              new AiLimitWaitNoticeEvent(1L, List.of(a), null, "PERSONAL_ASSISTANT", "내 비서 대기"));
          s.setRollbackOnly();
        });

    com.workplace.support.AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(count(a)).isEqualTo(0);
  }

  @Autowired
  @org.springframework.beans.factory.annotation.Qualifier("notifyEventExecutor")
  java.util.concurrent.Executor notifyEventExecutor;

  /** 관리용 줄(AI 계정·공통 비서)을 끈 수신자는 AI 계정·공통 비서 알림을 받지 않는다. */
  @Test
  void 관리용_줄을_끈_수신자는_AI계정_알림을_받지_않는다() {
    long a = member();
    long b = member();
    settingRepo.upsertCell(
        a, NotificationSettingItem.AI_LIMIT_MANAGED, NotificationActor.AGENT, false);

    service.createAiLimitWaitAndFanOut(List.of(a, b), null, "AGENT_ACCOUNT", "AI 계정 대기");
    service.createAiLimitWaitAndFanOut(List.of(a, b), null, "WORKSPACE_ASSISTANT", "공통 비서 대기");

    assertThat(count(a)).isEqualTo(0);
    assertThat(count(b)).isEqualTo(2);
  }

  /** 관리용 줄을 꺼도 내 비서 알림은 받는다 — 줄이 범위별로 독립이다. */
  @Test
  void 관리용_줄을_꺼도_내_비서_알림은_받는다() {
    long a = member();
    settingRepo.upsertCell(
        a, NotificationSettingItem.AI_LIMIT_MANAGED, NotificationActor.AGENT, false);

    service.createAiLimitWaitAndFanOut(List.of(a), null, "PERSONAL_ASSISTANT", "내 비서 대기");

    assertThat(count(a)).isEqualTo(1);
  }

  /** 내 비서 줄을 끄면 내 비서 알림만 안 오고 AI 계정 알림은 온다. */
  @Test
  void 내_비서_줄을_끄면_내_비서_알림만_안_온다() {
    long a = member();
    settingRepo.upsertCell(
        a, NotificationSettingItem.AI_LIMIT_PERSONAL, NotificationActor.AGENT, false);

    service.createAiLimitWaitAndFanOut(List.of(a), null, "PERSONAL_ASSISTANT", "내 비서 대기");
    assertThat(count(a)).isEqualTo(0);
    service.createAiLimitWaitAndFanOut(List.of(a), null, "AGENT_ACCOUNT", "AI 계정 대기");
    assertThat(count(a)).isEqualTo(1);
  }

  /** AI 앱 스위치를 끄면 두 범위 모두 안 오고, 다시 켜면 돌아온다. */
  @Test
  void AI_앱_스위치를_끄면_둘_다_안_오고_다시_켜면_돌아온다() {
    long a = member();
    settingRepo.upsertApp(a, NotificationApp.AI, false);

    service.createAiLimitWaitAndFanOut(List.of(a), null, "PERSONAL_ASSISTANT", "내 비서 대기");
    service.createAiLimitWaitAndFanOut(List.of(a), null, "AGENT_ACCOUNT", "AI 계정 대기");
    assertThat(count(a)).isEqualTo(0);

    settingRepo.upsertApp(a, NotificationApp.AI, true);
    service.createAiLimitWaitAndFanOut(List.of(a), null, "PERSONAL_ASSISTANT", "내 비서 대기");
    assertThat(count(a)).isEqualTo(1);
    service.createAiLimitWaitAndFanOut(List.of(a), null, "AGENT_ACCOUNT", "AI 계정 대기");
    assertThat(count(a)).isEqualTo(2);
  }

  /** 설정을 바꾸지 않으면(기본 켬) 세 범위 모두 받는다. */
  @Test
  void 설정을_바꾸지_않으면_세_범위_모두_받는다() {
    long a = member();

    service.createAiLimitWaitAndFanOut(List.of(a), null, "PERSONAL_ASSISTANT", "내 비서 대기");
    service.createAiLimitWaitAndFanOut(List.of(a), null, "WORKSPACE_ASSISTANT", "공통 비서 대기");
    service.createAiLimitWaitAndFanOut(List.of(a), null, "AGENT_ACCOUNT", "AI 계정 대기");

    assertThat(count(a)).isEqualTo(3);
  }

  /** AI(에이전트) 수신자는 설정 행이 있어도 늘 받는다(filterRecipients 기존 규칙). */
  @Test
  void AI_수신자는_꺼도_받는다() {
    long agent = TestFixtures.createAgentNoToken(dsl);
    userIds.add(agent);
    settingRepo.upsertCell(
        agent, NotificationSettingItem.AI_LIMIT_MANAGED, NotificationActor.AGENT, false);
    settingRepo.upsertApp(agent, NotificationApp.AI, false);

    service.createAiLimitWaitAndFanOut(List.of(agent), null, "AGENT_ACCOUNT", "AI 계정 대기");

    assertThat(count(agent)).isEqualTo(1);
  }

  /** 유일한 수신자가 꺼 두면 아무것도 넣지 않고 예외도 없다. */
  @Test
  void 모두_걸러지면_아무것도_넣지_않는다() {
    long a = member();
    settingRepo.upsertCell(
        a, NotificationSettingItem.AI_LIMIT_MANAGED, NotificationActor.AGENT, false);

    assertThatCode(
            () -> service.createAiLimitWaitAndFanOut(List.of(a), null, "AGENT_ACCOUNT", "AI 계정 대기"))
        .doesNotThrowAnyException();

    assertThat(count(a)).isEqualTo(0);
  }
}
