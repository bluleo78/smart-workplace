package com.workplace.notify.service;

import static com.workplace.notify.dto.NotificationActor.AGENT;
import static com.workplace.notify.dto.NotificationActor.HUMAN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.notify.dto.NotificationApp;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.dto.NotificationSettingsResponse;
import com.workplace.notify.dto.UpdateNotificationSettingsRequest;
import com.workplace.notify.dto.UpdateNotificationSettingsRequest.CellChange;
import com.workplace.notify.exception.NotificationSettingCellNotFoundException;
import com.workplace.notify.repository.NotificationSettingRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link NotificationSettingService#filterRecipients} 판정 — 행위자 kind 로 열 선택, 칸 없는 열은 하나뿐인 칸으로,
 * 기본값·저장값·앱 스위치, AGENT 수신자는 항상 통과, 입력 순서 유지. 알림 생성 경로(후속 태스크)가 이 판정 하나에 기대므로 여기서 규칙을 고정한다.
 */
@Transactional
class NotificationSettingServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired NotificationSettingService service;
  @Autowired NotificationSettingRepository repo;

  long humanActor;
  long agentActor;
  long a;
  long b;
  long ai;

  @BeforeEach
  void setUp() {
    humanActor = TestFixtures.createHuman(dsl);
    agentActor = TestFixtures.createAgentNoToken(dsl);
    a = TestFixtures.createHuman(dsl);
    b = TestFixtures.createHuman(dsl);
    ai = TestFixtures.createAgentNoToken(dsl);
  }

  @Test
  void defaults_pickColumnByActorKind() {
    // 할당: 사람이 켬 / AI가 끔
    assertThat(
            service.filterRecipients(
                List.of(a, b), NotificationSettingItem.ISSUE_ASSIGNED, humanActor))
        .containsExactly(a, b);
    assertThat(
            service.filterRecipients(
                List.of(a, b), NotificationSettingItem.ISSUE_ASSIGNED, agentActor))
        .isEmpty();
    // 상태 변경: 사람이 끔
    assertThat(
            service.filterRecipients(
                List.of(a), NotificationSettingItem.ISSUE_STATUS_CHANGED, humanActor))
        .isEmpty();
  }

  @Test
  void agentRecipients_alwaysPass_andOrderKept() {
    repo.upsertApp(ai, NotificationApp.ISSUE, false);
    assertThat(
            service.filterRecipients(
                List.of(b, ai, a), NotificationSettingItem.ISSUE_ASSIGNED, agentActor))
        .containsExactly(ai);
    assertThat(
            service.filterRecipients(
                List.of(b, ai, a), NotificationSettingItem.ISSUE_ASSIGNED, humanActor))
        .containsExactly(b, ai, a);
  }

  @Test
  void storedValueOverridesDefault_andAppOffWins() {
    repo.upsertCell(a, NotificationSettingItem.ISSUE_ASSIGNED, AGENT, true);
    assertThat(
            service.filterRecipients(
                List.of(a, b), NotificationSettingItem.ISSUE_ASSIGNED, agentActor))
        .containsExactly(a);

    repo.upsertApp(a, NotificationApp.ISSUE, false);
    assertThat(
            service.filterRecipients(
                List.of(a, b), NotificationSettingItem.ISSUE_ASSIGNED, agentActor))
        .isEmpty();
    // 다른 앱 스위치는 영향 없음
    assertThat(service.filterRecipients(List.of(a), NotificationSettingItem.CHAT_DM, humanActor))
        .containsExactly(a);
  }

  @Test
  void missingColumn_fallsBackToTheOnlyColumn() {
    // 리마인더(행위자 없음) → 「사람이」 칸
    repo.upsertCell(a, NotificationSettingItem.CALENDAR_REMINDER, HUMAN, false);
    assertThat(
            service.filterRecipients(
                List.of(a, b), NotificationSettingItem.CALENDAR_REMINDER, null))
        .containsExactly(b);
    // AI 전용 항목을 사람이 일으켜도 「AI가」 칸으로 판정
    repo.upsertCell(b, NotificationSettingItem.ISSUE_AI_NEEDS_INPUT, AGENT, false);
    assertThat(
            service.filterRecipients(
                List.of(a, b), NotificationSettingItem.ISSUE_AI_NEEDS_INPUT, humanActor))
        .containsExactly(a);
  }

  @Test
  void emptyRecipients() {
    assertThat(service.filterRecipients(List.of(), NotificationSettingItem.CHAT_DM, humanActor))
        .isEmpty();
  }

  /** 테넌트 1 의 활성 ADMIN. */
  private long admin() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.ensureActiveMember(dsl, id, 1L);
    TestFixtures.grantRole(dsl, id, "ADMIN");
    return id;
  }

  /** 테넌트 1 의 일반 멤버. */
  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.ensureActiveMember(dsl, id, 1L);
    return id;
  }

  private static List<NotificationSettingItem> aiItems(NotificationSettingsResponse r) {
    return r.apps().stream()
        .filter(x -> x.app() == NotificationApp.AI)
        .flatMap(x -> x.items().stream())
        .map(NotificationSettingsResponse.ItemSettings::item)
        .toList();
  }

  @Test
  void get_admin_seesAllThreeAiRows() {
    NotificationSettingsResponse r = service.get(admin());
    assertThat(aiItems(r))
        .containsExactly(
            NotificationSettingItem.AI_LIMIT_PERSONAL,
            NotificationSettingItem.AI_LIMIT_MANAGED,
            NotificationSettingItem.AGENT_NODE_DISK);
    assertThat(r.apps().get(r.apps().size() - 1).app()).isEqualTo(NotificationApp.AI);
    r.apps()
        .get(r.apps().size() - 1)
        .items()
        .forEach(
            i -> {
              // 노드 디스크 줄(WP-2361)은 행위자 없는 알림이라 「사람이」 칸만 있다.
              boolean disk = i.item() == NotificationSettingItem.AGENT_NODE_DISK;
              assertThat(i.human()).isEqualTo(disk ? Boolean.TRUE : null);
              assertThat(i.agent()).isEqualTo(disk ? null : Boolean.TRUE);
            });
  }

  @Test
  void get_nonAdmin_seesOnlyPersonalRow() {
    assertThat(aiItems(service.get(member())))
        .containsExactly(NotificationSettingItem.AI_LIMIT_PERSONAL);
  }

  @Test
  void update_nonAdmin_managedCell_throws_andNothingSaved() {
    long u = member();
    var req =
        new UpdateNotificationSettingsRequest(
            null,
            List.of(
                new CellChange(NotificationSettingItem.ISSUE_ASSIGNED, HUMAN, false),
                new CellChange(NotificationSettingItem.AI_LIMIT_MANAGED, AGENT, false)));
    assertThatThrownBy(() -> service.update(u, req))
        .isInstanceOf(NotificationSettingCellNotFoundException.class);
    var issue =
        service.get(u).apps().stream()
            .filter(x -> x.app() == NotificationApp.ISSUE)
            .flatMap(x -> x.items().stream())
            .filter(i -> i.item() == NotificationSettingItem.ISSUE_ASSIGNED)
            .findFirst()
            .orElseThrow();
    assertThat(issue.human()).isTrue();
  }

  @Test
  void update_admin_managedCell_saved() {
    long u = admin();
    var res =
        service.update(
            u,
            new UpdateNotificationSettingsRequest(
                null,
                List.of(new CellChange(NotificationSettingItem.AI_LIMIT_MANAGED, AGENT, false))));
    var managed =
        res.apps().stream()
            .flatMap(x -> x.items().stream())
            .filter(i -> i.item() == NotificationSettingItem.AI_LIMIT_MANAGED)
            .findFirst()
            .orElseThrow();
    assertThat(managed.agent()).isFalse();
  }
}
