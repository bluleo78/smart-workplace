package com.workplace.notify.service;

import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.notify.dto.NotificationActor;
import com.workplace.notify.dto.NotificationApp;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.dto.NotificationSettingsResponse;
import com.workplace.notify.repository.NotificationSettingRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * AI 실행 환경 디스크 알림(WP-2361, AGENT_NODE_DISK) — 관리자 수신자마다 인박스 1행을 넣고, 「사람이」 칸을 끈 관리자는 거르며, 설정 줄은
 * 관리자에게만 보인다.
 */
class AgentNodeDiskNotificationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired NotificationService service;
  @Autowired NotificationSettingService settingService;
  @Autowired NotificationSettingRepository settingRepo;

  private final List<Long> userIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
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

  private long admin() {
    long id = member();
    TestFixtures.grantRole(dsl, id, "ADMIN");
    return id;
  }

  private int count(long recipient) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION.RECIPIENT_ID.eq(recipient).and(NOTIFICATION.TYPE.eq("AGENT_NODE_DISK")));
  }

  private boolean hasDiskRow(NotificationSettingsResponse r) {
    return r.apps().stream()
        .flatMap(x -> x.items().stream())
        .anyMatch(i -> i.item() == NotificationSettingItem.AGENT_NODE_DISK);
  }

  /** 관리자마다 1행 — type·message 그대로, 행위자 없음. */
  @Test
  void 관리자마다_한_행씩_넣는다() {
    long a = admin();
    long b = admin();

    service.createAgentNodeDiskAndFanOut(List.of(a, b), "노드 n1 디스크 91%", "1-n1-over");

    for (long r : List.of(a, b)) {
      var rows =
          dsl.selectFrom(NOTIFICATION)
              .where(NOTIFICATION.RECIPIENT_ID.eq(r))
              .and(NOTIFICATION.TYPE.eq("AGENT_NODE_DISK"))
              .fetch();
      assertThat(rows).hasSize(1);
      assertThat(rows.get(0).getMessage()).isEqualTo("노드 n1 디스크 91%");
      assertThat(rows.get(0).getActorId()).isNull();
    }
  }

  /** 「사람이」 칸을 끈 관리자는 받지 않는다. */
  @Test
  void 줄을_끈_관리자는_받지_않는다() {
    long a = admin();
    long b = admin();
    settingRepo.upsertCell(
        a, NotificationSettingItem.AGENT_NODE_DISK, NotificationActor.HUMAN, false);

    service.createAgentNodeDiskAndFanOut(List.of(a, b), "노드 n1 디스크 91%", "1-n1-over");

    assertThat(count(a)).isEqualTo(0);
    assertThat(count(b)).isEqualTo(1);
  }

  /** AI 앱 스위치를 끈 관리자도 받지 않는다. */
  @Test
  void AI_앱_스위치를_끄면_받지_않는다() {
    long a = admin();
    settingRepo.upsertApp(a, NotificationApp.AI, false);

    service.createAgentNodeDiskAndFanOut(List.of(a), "x", "1-n1-over");

    assertThat(count(a)).isEqualTo(0);
  }

  /** 설정 줄은 일반 멤버에게 없고 관리자에게만 있다. */
  @Test
  void 설정_줄은_관리자에게만_보인다() {
    assertThat(hasDiskRow(settingService.get(member()))).isFalse();
    assertThat(hasDiskRow(settingService.get(admin()))).isTrue();
  }
}
