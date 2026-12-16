package com.workplace.notify.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.tenant.TenantContext;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.dto.NotificationType;
import com.workplace.notify.push.InboxPushRequestedEvent;
import com.workplace.notify.push.PushCategory;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;

/**
 * 개인 비서 Gen:iA 로그인 만료 알림(WP-2175) — 만료 7일 전 1회·만료 시 1회를 자격증명 주인의 인박스에 넣는다. 같은 만료(자격증명+만료 시각)에는 발송
 * 이력 테이블이 막아 다시 보내지 않으므로(스케줄러 쪽), 여기서는 인박스에 행이 1건 생기는지·지정 문구가 실리는지·SSE fan-out 이벤트가 나오는지·두 종류가 설정 줄
 * 없는 계정 알림인지만 본다.
 */
@Transactional
@RecordApplicationEvents
class AssistantLoginExpiryNotificationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired NotificationService service;
  @Autowired ApplicationEvents events;

  private long user;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    user = TestFixtures.createHuman(dsl);
    TestFixtures.ensureActiveMember(dsl, user, 1L);
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  /** 만료 7일 전 알림 — 수신자 인박스에 1건, message 는 지정 문구 전체(만료일 포함)이고 fan-out 이벤트도 함께 나온다. */
  @Test
  void 만료_7일_전_알림은_수신자_인박스에_1건_생긴다() {
    service.createPersonalAssistantLoginExpiringAndFanOut(user, "2026-12-07");

    assertThat(service.listRecent(user, 10, 0))
        .singleElement()
        .satisfies(
            n -> {
              assertThat(n.type()).isEqualTo("PERSONAL_ASSISTANT_LOGIN_EXPIRING");
              assertThat(n.message())
                  .isEqualTo("개인 비서 Gen:iA 로그인이 2026-12-07 만료됩니다 — 지금 다시 로그인하면 끊기지 않습니다");
              assertThat(n.actorId()).isNull();
            });
    // fan-out 검증 — registry.fanOut 이 빠져도 인박스 행만 보는 assertion 은 알아채지 못한다(모범:
    // OAuthAppConnectedNotificationTest).
    assertThat(events.stream(InboxPushRequestedEvent.class))
        .singleElement()
        .satisfies(
            e -> {
              assertThat(e.tenantId()).isEqualTo(1L);
              assertThat(e.type()).isEqualTo(NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRING);
              assertThat(e.category()).isEqualTo(PushCategory.MENTION);
              assertThat(e.recipientIds()).containsExactly(user);
              assertThat(e.actorId()).isNull();
            });
  }

  /** 만료 알림 — 수신자 인박스에 1건, message 는 지정 문구 전체이고 fan-out 이벤트도 함께 나온다. 만료 시각은 문구에 없다(별도 인자 없음). */
  @Test
  void 만료_알림은_수신자_인박스에_1건_생긴다() {
    service.createPersonalAssistantLoginExpiredAndFanOut(user);

    assertThat(service.listRecent(user, 10, 0))
        .singleElement()
        .satisfies(
            n -> {
              assertThat(n.type()).isEqualTo("PERSONAL_ASSISTANT_LOGIN_EXPIRED");
              assertThat(n.message()).isEqualTo("개인 비서 Gen:iA 로그인이 만료됐습니다 — 다시 로그인해야 비서를 쓸 수 있습니다");
              assertThat(n.actorId()).isNull();
            });
    // fan-out 검증 — 위와 같은 이유(모범: OAuthAppConnectedNotificationTest).
    assertThat(events.stream(InboxPushRequestedEvent.class))
        .singleElement()
        .satisfies(
            e -> {
              assertThat(e.tenantId()).isEqualTo(1L);
              assertThat(e.type()).isEqualTo(NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRED);
              assertThat(e.category()).isEqualTo(PushCategory.MENTION);
              assertThat(e.recipientIds()).containsExactly(user);
              assertThat(e.actorId()).isNull();
            });
  }

  /** 설정 줄 없는 계정 알림 — 두 종류 모두 NotificationSettingItem.of 가 IllegalArgumentException. */
  @Test
  void 두_알림은_설정_줄이_없는_계정_알림이다() {
    assertThatThrownBy(
            () -> NotificationSettingItem.of(NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRING))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () -> NotificationSettingItem.of(NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRED))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
