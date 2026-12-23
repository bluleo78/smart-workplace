package com.workplace.notify.dto;

import static com.workplace.notify.dto.NotificationActor.AGENT;
import static com.workplace.notify.dto.NotificationActor.HUMAN;
import static com.workplace.notify.dto.NotificationSettingItem.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * 알림 설정 항목 상수 단위 테스트 — 기본값이 코드 상수라 스펙 §4 표가 유일한 근거다. 표 22줄 전체(칸 없음 포함)를 그대로 옮겨 단언해 기본값 오타가 통과하지 못하게
 * 한다.
 */
class NotificationSettingItemTest {

  /** 스펙 §4 표 한 줄 — 앱, 「사람이」 기본값, 「AI가」 기본값(null = 칸 없음). */
  private record Row(
      NotificationSettingItem item, NotificationApp app, Boolean human, Boolean agent) {}

  /** 스펙 §4 표(화면 순서 그대로). */
  private static final List<Row> SPEC =
      List.of(
          new Row(ISSUE_ASSIGNED, NotificationApp.ISSUE, true, false),
          new Row(ISSUE_COMMENTED, NotificationApp.ISSUE, true, false),
          new Row(ISSUE_STATUS_CHANGED, NotificationApp.ISSUE, false, false),
          new Row(ISSUE_PRIORITY_CHANGED, NotificationApp.ISSUE, false, false),
          new Row(ISSUE_MENTIONED, NotificationApp.ISSUE, true, true),
          new Row(ISSUE_AI_NEEDS_INPUT, NotificationApp.ISSUE, null, true),
          new Row(ISSUE_AI_REVIEW_REQUESTED, NotificationApp.ISSUE, null, true),
          new Row(ISSUE_AI_FAILED, NotificationApp.ISSUE, null, true),
          new Row(CHAT_DM, NotificationApp.CHAT, true, true),
          new Row(CHAT_CHANNEL_MENTION, NotificationApp.CHAT, true, true),
          new Row(CALENDAR_INVITED, NotificationApp.CALENDAR, true, true),
          new Row(CALENDAR_EVENT_UPDATED, NotificationApp.CALENDAR, true, true),
          new Row(CALENDAR_EVENT_CANCELED, NotificationApp.CALENDAR, true, true),
          new Row(CALENDAR_RSVP_CHANGED, NotificationApp.CALENDAR, true, true),
          new Row(CALENDAR_REMINDER, NotificationApp.CALENDAR, true, null),
          new Row(WIKI_SHARED, NotificationApp.WIKI, true, true),
          new Row(WIKI_ACCESS_REQUESTED, NotificationApp.WIKI, true, true),
          new Row(WIKI_ACCESS_APPROVED, NotificationApp.WIKI, true, true),
          new Row(BOARD_NEW_POST, NotificationApp.BOARD, true, true),
          new Row(BOARD_MUST_READ_REMINDER, NotificationApp.BOARD, true, true),
          new Row(BOARD_DRAFT_REVIEW, NotificationApp.BOARD, true, true),
          new Row(APPROVAL_TURN, NotificationApp.APPROVAL, true, null),
          new Row(APPROVAL_REFERENCE, NotificationApp.APPROVAL, true, null),
          new Row(APPROVAL_RESULT, NotificationApp.APPROVAL, true, null),
          new Row(APPROVAL_APPROVER_UNAVAILABLE, NotificationApp.APPROVAL, true, null),
          new Row(AI_LIMIT_PERSONAL, NotificationApp.AI, null, true),
          new Row(AI_LIMIT_MANAGED, NotificationApp.AI, null, true),
          new Row(AGENT_NODE_DISK, NotificationApp.AI, true, null));

  @Test
  void everyNotificationType_mapsToAnItem() {
    for (NotificationType t : NotificationType.values()) {
      // 개인 비서 연결 회수(WP-1170)는 설정 없이 늘 보내는 계정 알림이라 줄이 없다 — 아래 테스트가 따로 본다.
      // 새 앱 연결(WP-1686)도 같은 계정 알림이라 줄이 없다.
      // 메일 발송 실패(WP-1786)도 같은 계정 알림이라 줄이 없다(MailSendFailedNotificationTest 가 따로 본다).
      // 회신 대기 지연(WP-2394)도 같은 계정 알림이라 줄이 없다(MailTodoReplyWatchServiceTest 가 알림을 본다).
      // 개인 비서 Gen:iA 로그인 만료 7일 전·만료(WP-2175)도 같은 계정 알림이라 줄이 없다(AssistantLoginExpiryNotificationTest
      // 가 따로 본다).
      if (t == NotificationType.PERSONAL_ASSISTANT_REVOKED
          || t == NotificationType.OAUTH_APP_CONNECTED
          || t == NotificationType.MAIL_SEND_FAILED
          || t == NotificationType.MAIL_TODO_DELAYED
          || t == NotificationType.AI_ASSISTANT_LIMIT_WAIT
          || t == NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRING
          || t == NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRED) continue;
      assertThat(NotificationSettingItem.of(t)).isNotNull();
    }
  }

  @Test
  void personalAssistantRevoked_hasNoSettingItem() {
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> NotificationSettingItem.of(NotificationType.PERSONAL_ASSISTANT_REVOKED))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 새 앱 연결(WP-1686)은 모르는 연결을 알아채게 하는 계정 알림이라 설정 줄이 없고 늘 보낸다. */
  @Test
  void oauthAppConnected_hasNoSettingItem() {
    assertThatThrownBy(() -> NotificationSettingItem.of(NotificationType.OAUTH_APP_CONNECTED))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 워크플로우 되돌림 한도(WP-1985)는 AI 작업 실패와 같은 「실패」 줄로 받는다(설계 §10). */
  @Test
  void workflowVisitLimit_sharesAiFailedItem() {
    assertThat(NotificationSettingItem.of(NotificationType.WORKFLOW_VISIT_LIMIT))
        .isEqualTo(NotificationSettingItem.of(NotificationType.AI_WORK_FAILED))
        .isEqualTo(ISSUE_AI_FAILED);
  }

  @Test
  void mentionTypes_shareOneItem() {
    assertThat(NotificationSettingItem.of(NotificationType.ISSUE_COMMENT_MENTION))
        .isEqualTo(ISSUE_MENTIONED);
    assertThat(NotificationSettingItem.of(NotificationType.ISSUE_CHAT_MENTION))
        .isEqualTo(ISSUE_MENTIONED);
    assertThat(NotificationSettingItem.of(NotificationType.REMINDER)).isEqualTo(CALENDAR_REMINDER);
  }

  @Test
  void defaults_matchSpecTable() {
    // 선언 순서 = 화면 순서 = 표 순서, 그리고 표에 없는 항목이 없다.
    assertThat(Arrays.asList(NotificationSettingItem.values()))
        .containsExactlyElementsOf(SPEC.stream().map(Row::item).toList());
    for (Row r : SPEC) {
      assertThat(r.item().app()).as("%s app", r.item()).isEqualTo(r.app());
      assertCell(r.item(), HUMAN, r.human());
      assertCell(r.item(), AGENT, r.agent());
    }
  }

  private static void assertCell(
      NotificationSettingItem item, NotificationActor actor, Boolean expected) {
    if (expected == null) {
      assertThat(item.has(actor)).as("%s/%s 칸 없음", item, actor).isFalse();
      assertThatThrownBy(() -> item.defaultFor(actor)).isInstanceOf(IllegalArgumentException.class);
    } else {
      assertThat(item.has(actor)).as("%s/%s 칸 있음", item, actor).isTrue();
      assertThat(item.defaultFor(actor)).as("%s/%s 기본값", item, actor).isEqualTo(expected);
    }
  }

  /** 결재 알림(WP-3196) 6종 매핑 — 완료·반려·보류는 「결과」 한 줄, 네 줄 모두 「AI가」 칸이 없다. */
  @Test
  void approvalTypes_mapToApprovalItems() {
    assertThat(NotificationSettingItem.of(NotificationType.APPROVAL_TURN)).isEqualTo(APPROVAL_TURN);
    assertThat(NotificationSettingItem.of(NotificationType.APPROVAL_REFERENCE))
        .isEqualTo(APPROVAL_REFERENCE);
    assertThat(NotificationSettingItem.of(NotificationType.APPROVAL_APPROVED))
        .isEqualTo(APPROVAL_RESULT);
    assertThat(NotificationSettingItem.of(NotificationType.APPROVAL_REJECTED))
        .isEqualTo(APPROVAL_RESULT);
    assertThat(NotificationSettingItem.of(NotificationType.APPROVAL_HELD))
        .isEqualTo(APPROVAL_RESULT);
    assertThat(NotificationSettingItem.of(NotificationType.APPROVAL_APPROVER_UNAVAILABLE))
        .isEqualTo(APPROVAL_APPROVER_UNAVAILABLE);
    assertThat(APPROVAL_TURN.has(AGENT)).isFalse();
    assertThat(APPROVAL_REFERENCE.has(AGENT)).isFalse();
    assertThat(APPROVAL_RESULT.has(AGENT)).isFalse();
    assertThat(APPROVAL_APPROVER_UNAVAILABLE.has(AGENT)).isFalse();
    // 행위자가 AI 여도 칸이 없으면 사람 칸으로 판정한다.
    assertThat(APPROVAL_TURN.column(AGENT)).isEqualTo(HUMAN);
  }

  @Test
  void column_fallsBackToTheOnlyColumn() {
    assertThat(ISSUE_AI_REVIEW_REQUESTED.column(HUMAN)).isEqualTo(AGENT);
    assertThat(ISSUE_AI_NEEDS_INPUT.column(AGENT)).isEqualTo(AGENT);
    assertThat(CALENDAR_REMINDER.column(AGENT)).isEqualTo(HUMAN);
    assertThat(ISSUE_ASSIGNED.column(AGENT)).isEqualTo(AGENT);
    assertThat(ISSUE_ASSIGNED.column(HUMAN)).isEqualTo(HUMAN);
  }

  /** AI 사용 한도 알림(WP-2236) — 개인 비서만 개인 줄, 나머지(null 포함)는 관리용 줄. */
  @Test
  void forLimitScope_mapsScopes() {
    assertThat(forLimitScope("PERSONAL_ASSISTANT")).isEqualTo(AI_LIMIT_PERSONAL);
    assertThat(forLimitScope("WORKSPACE_ASSISTANT")).isEqualTo(AI_LIMIT_MANAGED);
    assertThat(forLimitScope("AGENT_ACCOUNT")).isEqualTo(AI_LIMIT_MANAGED);
    assertThat(forLimitScope(null)).isEqualTo(AI_LIMIT_MANAGED);
  }

  /** AI 실행 환경 디스크 알림은 관리자 전용 줄이고 of() 가 그 줄을 돌려준다(WP-2361). */
  @Test
  void agentNodeDisk_isAdminOnlyAndMapsToItself() {
    assertThat(AGENT_NODE_DISK.adminOnly()).isTrue();
    assertThat(NotificationSettingItem.of(NotificationType.AGENT_NODE_DISK))
        .isEqualTo(AGENT_NODE_DISK);
  }

  /** 관리자 전용 줄은 AI 계정·공통 비서 한도 하나뿐이다 — 칸·기본값은 위 기본값 표가 확인한다. */
  @Test
  void adminOnly_onlyManagedAiLimit() {
    for (NotificationSettingItem item : NotificationSettingItem.values()) {
      assertThat(item.adminOnly())
          .as(item.name())
          .isEqualTo(item == AI_LIMIT_MANAGED || item == AGENT_NODE_DISK);
    }
  }

  /** 한도 알림 종류 자체는 범위를 몰라 of() 로는 줄을 못 고른다 — forLimitScope 를 써야 한다. */
  @Test
  void of_aiAssistantLimitWait_stillThrows() {
    assertThatThrownBy(() -> NotificationSettingItem.of(NotificationType.AI_ASSISTANT_LIMIT_WAIT))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
