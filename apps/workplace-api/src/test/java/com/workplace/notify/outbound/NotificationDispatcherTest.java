package com.workplace.notify.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.workplace.calendar.outbound.CalendarReminderEvents.CalendarReminderDueEvent;
import com.workplace.chat.outbound.ChatDomainEvents.ChatMessageCreatedEvent;
import com.workplace.chat.outbound.ChatMessageOrigin;
import com.workplace.global.dto.UserSummary;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.AgentWorkNoticeEvent;
import com.workplace.issue.outbound.AgentsResumedByChatReply;
import com.workplace.issue.outbound.IssueDomainEvents.IssueAssignedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCommentedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssuePriorityChangedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowAssigneesChanged;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowVisitLimitReached;
import com.workplace.notify.dto.NotificationType;
import com.workplace.notify.service.NotificationService;
import com.workplace.wiki.outbound.WikiShareNotifyEvents.WikiShareAccessApprovedEvent;
import com.workplace.wiki.outbound.WikiShareNotifyEvents.WikiShareAccessRequestedEvent;
import com.workplace.wiki.outbound.WikiShareNotifyEvents.WikiSharedWithPeopleEvent;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

/** NotificationDispatcher — 수신자 해석 검증. Spring 컨텍스트 없이 직접 호출. */
class NotificationDispatcherTest {

  private static final UserSummary HUMAN_ACTOR = new UserSummary(1L, "alice", "Alice", "HUMAN");
  private static final UserSummary AGENT_ACTOR = new UserSummary(9L, "ai", "AI", "AGENT");
  private static final UserSummary ASSIGNEE_A = new UserSummary(2L, "bob", "Bob", "HUMAN");
  private static final UserSummary ASSIGNEE_B = new UserSummary(3L, "carol", "Carol", "HUMAN");

  private NotificationService service;
  private NotificationDispatcher dispatcher;

  @BeforeEach
  void setUp() {
    service = Mockito.mock(NotificationService.class);
    dispatcher = new NotificationDispatcher(service);
  }

  @Test
  @SuppressWarnings("unchecked")
  void onIssueAssigned_usesAdded_typeAssigned_noComment() {
    var e =
        new IssueAssignedEvent(
            10L,
            "WP",
            "WP-10",
            "t",
            HUMAN_ACTOR,
            List.of(ASSIGNEE_A, ASSIGNEE_B),
            List.of(ASSIGNEE_A),
            List.of(),
            Instant.now());

    dispatcher.onIssueAssigned(e);

    var recipients = ArgumentCaptor.forClass(List.class);
    verify(service)
        .createAndFanOut(
            eq(NotificationType.ASSIGNED), recipients.capture(), eq(1L), eq(10L), eq(null));
    assertThat(recipients.getValue()).containsExactly(2L);
  }

  /**
   * commented: dispatcher 는 service.createCommentedAndFanOut 에 assignees·issueId 와 본문에서 뽑은 멘션 id 를
   * 넘긴다(WP-650). 워처 조회·사람 거르기는 서비스 트랜잭션 내에서 발생(RLS-safe). 여기서는 service 메서드 호출 인수만 검증.
   */
  @Test
  void onIssueCommented_delegatesToCreateCommentedAndFanOut_withMentions() {
    var e =
        new IssueCommentedEvent(
            11L,
            "WP",
            "WP-11",
            11,
            "t",
            HUMAN_ACTOR,
            List.of(ASSIGNEE_A),
            55L,
            "확인 부탁 <@7> <@8> 그리고 다시 <@7>",
            Instant.now(),
            true);

    dispatcher.onIssueCommented(e);

    verify(service)
        .createCommentedAndFanOut(
            eq(11L), eq(List.of(ASSIGNEE_A)), eq(List.of(7L, 8L)), eq(1L), eq(55L));
  }

  /**
   * status_changed: dispatcher 는 service.createWithWatchersAndFanOut 에 assignees 와 issueId, 새 상태
   * 이름(WP-869)을 넘긴다.
   */
  @Test
  void onIssueStatusChanged_delegatesToCreateWithWatchersAndFanOut_agentActorPreserved() {
    var e =
        new IssueStatusChangedEvent(
            12L,
            "WP",
            "WP-12",
            "t",
            AGENT_ACTOR,
            List.of(ASSIGNEE_A, ASSIGNEE_B),
            "TODO",
            "IN_PROGRESS",
            "할 일",
            "진행 중",
            Instant.now());

    dispatcher.onIssueStatusChanged(e);

    verify(service)
        .createWithWatchersAndFanOut(
            eq(NotificationType.STATUS_CHANGED),
            eq(12L),
            eq(List.of(ASSIGNEE_A, ASSIGNEE_B)),
            eq(9L),
            eq(null),
            // WP-869: 새 상태 이름을 알림에 넘긴다
            eq("진행 중"),
            // WP-2367: 사람 경로는 행위자 라벨이 없다
            eq(null));
  }

  /** WP-2367: 연동이 낸 상태 변경은 행위자 라벨을 알림 생성에 그대로 넘긴다. */
  @Test
  void onIssueStatusChanged_passesActorLabel() {
    var e =
        new IssueStatusChangedEvent(
            12L,
            "WP",
            "WP-12",
            "t",
            null,
            List.of(ASSIGNEE_A),
            "TODO",
            "IN_PROGRESS",
            "할 일",
            "진행 중",
            Instant.now(),
            "GitLab 연동");

    dispatcher.onIssueStatusChanged(e);

    verify(service)
        .createWithWatchersAndFanOut(
            eq(NotificationType.STATUS_CHANGED),
            eq(12L),
            eq(List.of(ASSIGNEE_A)),
            eq(null),
            eq(null),
            eq("진행 중"),
            eq("GitLab 연동"));
  }

  /**
   * priority_changed: 상태 변경과 대칭적으로 모든 우선순위 변경에 알림 발행(임계치 조건 없음, #613). dispatcher 는
   * service.createWithWatchersAndFanOut 에 assignees 와 issueId 를 넘긴다.
   */
  @Test
  void onIssuePriorityChanged_delegatesToCreateWithWatchersAndFanOut_agentActorPreserved() {
    var e =
        new IssuePriorityChangedEvent(
            15L,
            "WP",
            "WP-15",
            "t",
            AGENT_ACTOR,
            List.of(ASSIGNEE_A, ASSIGNEE_B),
            "MEDIUM",
            "HIGH",
            Instant.now());

    dispatcher.onIssuePriorityChanged(e);

    verify(service)
        .createWithWatchersAndFanOut(
            eq(NotificationType.PRIORITY_CHANGED),
            eq(15L),
            eq(List.of(ASSIGNEE_A, ASSIGNEE_B)),
            eq(9L),
            eq(null));
  }

  @Test
  void onCalendarReminderDue_createsReminderForOwner() {
    var e = new CalendarReminderDueEvent(77L, 5L, Instant.now());

    dispatcher.onCalendarReminderDue(e);

    verify(service).createReminderAndFanOut(5L, 77L);
  }

  @Test
  void onCalendarReminderDue_serviceThrows_isSwallowed() {
    Mockito.doThrow(new RuntimeException("boom"))
        .when(service)
        .createReminderAndFanOut(Mockito.anyLong(), Mockito.anyLong());

    // 예외가 전파되지 않아야 한다
    dispatcher.onCalendarReminderDue(new CalendarReminderDueEvent(1L, 1L, Instant.now()));
  }

  @Test
  void onIssueAssigned_nullActor_passesNullActorId() {
    var e =
        new IssueAssignedEvent(
            13L,
            "WP",
            "WP-13",
            "t",
            null,
            List.of(ASSIGNEE_A),
            List.of(ASSIGNEE_A),
            List.of(),
            Instant.now());

    dispatcher.onIssueAssigned(e);

    verify(service)
        .createAndFanOut(eq(NotificationType.ASSIGNED), any(), eq(null), eq(13L), eq(null));
  }

  @Test
  void serviceThrows_isSwallowed_noPropagation() {
    Mockito.doThrow(new RuntimeException("boom"))
        .when(service)
        .createAndFanOut(any(), any(), any(), Mockito.anyLong(), any());
    var e =
        new IssueAssignedEvent(
            14L,
            "WP",
            "WP-14",
            "t",
            HUMAN_ACTOR,
            List.of(ASSIGNEE_A),
            List.of(ASSIGNEE_A),
            List.of(),
            Instant.now());

    dispatcher.onIssueAssigned(e); // 예외가 전파되지 않아야 한다
    verify(service, never()).markAllRead(Mockito.anyLong());
  }

  // ── 이슈 챗 글 → 알림(WP-452) ──

  private static ChatMessageCreatedEvent chatEvent(
      UserSummary actor, List<UserSummary> mentions, ChatMessageOrigin origin) {
    return new ChatMessageCreatedEvent(
        1L,
        77L,
        20L,
        "WP",
        "WP-20",
        "t",
        "TODO",
        null,
        "b",
        actor,
        "body",
        mentions,
        List.of(),
        List.of(),
        origin == ChatMessageOrigin.REPORT_QUESTION,
        origin,
        Instant.now(),
        null,
        null,
        null,
        null,
        List.of());
  }

  /** AI 질문: 멘션된 사람·AI 를 중복 없이 AI_QUESTION 경로(관계자는 서비스 트랜잭션에서 조회)로 넘긴다 — 작성자 제외는 서비스(WP-720). */
  @Test
  void onChatMessageCreated_question_delegatesWithAllMentions() {
    dispatcher.onChatMessageCreated(
        chatEvent(
            AGENT_ACTOR,
            List.of(ASSIGNEE_A, AGENT_ACTOR, ASSIGNEE_A),
            ChatMessageOrigin.REPORT_QUESTION));

    verify(service).createAiQuestionAndFanOut(eq(20L), eq(List.of(2L, 9L)), eq(9L));
    verify(service, never()).createAndFanOut(any(), any(), any(), Mockito.anyLong(), any());
  }

  /** 화면 글(USER): 멘션된 사람·AI 에게 ISSUE_CHAT_MENTION — AI 도 사람과 같은 알림으로 깨어난다(WP-720, 작성자 제외는 서비스). */
  @Test
  void onChatMessageCreated_userPost_mentionsHumansAndAgents() {
    dispatcher.onChatMessageCreated(
        chatEvent(HUMAN_ACTOR, List.of(ASSIGNEE_B, AGENT_ACTOR), ChatMessageOrigin.USER));

    verify(service)
        .createAndFanOut(
            eq(NotificationType.ISSUE_CHAT_MENTION),
            eq(List.of(3L, 9L)),
            eq(1L),
            eq(20L),
            eq(null));
    verify(service, never()).createAiQuestionAndFanOut(Mockito.anyLong(), any(), any());
  }

  /** 화면 글에서 AI 만 멘션해도 그 AI 에게 ISSUE_CHAT_MENTION(WP-720). */
  @Test
  void onChatMessageCreated_userPost_agentOnlyMention_notifiesAgent() {
    dispatcher.onChatMessageCreated(
        chatEvent(HUMAN_ACTOR, List.of(AGENT_ACTOR), ChatMessageOrigin.USER));

    verify(service)
        .createAndFanOut(
            eq(NotificationType.ISSUE_CHAT_MENTION), eq(List.of(9L)), eq(1L), eq(20L), eq(null));
  }

  /** WP-3067: 보기 전용 멤버(actorCanWriteContent=false)의 글은 AI 멘션 알림을 빼고 사람 멘션 알림은 그대로 낸다. */
  @Test
  void onChatMessageCreated_viewerPost_dropsAgentMentionKeepsHuman() {
    dispatcher.onChatMessageCreated(
        viewerOnly(
            chatEvent(HUMAN_ACTOR, List.of(ASSIGNEE_B, AGENT_ACTOR), ChatMessageOrigin.USER)));

    verify(service)
        .createAndFanOut(
            eq(NotificationType.ISSUE_CHAT_MENTION), eq(List.of(3L)), eq(1L), eq(20L), eq(null));
  }

  /** WP-3067: 보기 전용 멤버가 AI 만 멘션하면 알림 자체가 없다. */
  @Test
  void onChatMessageCreated_viewerPost_agentOnlyMention_noNotification() {
    dispatcher.onChatMessageCreated(
        viewerOnly(chatEvent(HUMAN_ACTOR, List.of(AGENT_ACTOR), ChatMessageOrigin.USER)));

    verify(service, never()).createAndFanOut(any(), any(), any(), Mockito.anyLong(), any());
  }

  private static ChatMessageCreatedEvent viewerOnly(ChatMessageCreatedEvent e) {
    return new ChatMessageCreatedEvent(
        e.threadId(),
        e.messageId(),
        e.issueId(),
        e.projectKey(),
        e.issueKey(),
        e.issueTitle(),
        e.issueStatus(),
        e.issueStatusName(),
        e.issueBody(),
        e.actor(),
        e.body(),
        e.mentions(),
        e.attachments(),
        e.driveLinks(),
        e.question(),
        e.origin(),
        e.occurredAt(),
        e.followUpAgentId(),
        e.recurrence(),
        e.implicitAgentId(),
        e.options(),
        e.workflowWokenAgentIds(),
        false);
  }

  /** 사람의 챗 글로 답변 필요에서 되돌린 AI 에게 ISSUE_CHAT_MENTION — 작성자를 행위자로(WP-1067). */
  @Test
  void onAgentsResumedByChatReply_notifiesResumedAgents() {
    dispatcher.onAgentsResumedByChatReply(new AgentsResumedByChatReply(20L, 1L, List.of(9L)));

    verify(service)
        .createAndFanOut(
            eq(NotificationType.ISSUE_CHAT_MENTION), eq(List.of(9L)), eq(1L), eq(20L), eq(null));
  }

  /** AI 작업 보고 알림 이벤트는 상태·대리인 후보와 보고 글의 멘션을 함께 서비스로 넘긴다 — 사람당 1건 판정은 서비스 한 곳(WP-1009). */
  @Test
  void onAgentWorkNotice_forwardsStateCandidatesAndMentions() {
    dispatcher.onAgentWorkNotice(
        new AgentWorkNoticeEvent(
            20L, 9L, AgentWorkNoticeEvent.REVIEW, List.of(1L), List.of(2L, 3L)));

    verify(service)
        .createAgentWorkNoticeAndFanOut(
            eq(20L), eq(9L), eq(AgentWorkNoticeEvent.REVIEW), eq(List.of(1L)), eq(List.of(2L, 3L)));
  }

  /** AI 진행 보고(REPORT) 챗 글은 여기서 알리지 않는다 — 멘션은 보고 쪽 알림 이벤트가 상태 알림과 함께 만든다(WP-1009). */
  @Test
  void onChatMessageCreated_report_noNotificationEvenWithMentions() {
    dispatcher.onChatMessageCreated(
        chatEvent(AGENT_ACTOR, List.of(ASSIGNEE_A), ChatMessageOrigin.REPORT));

    Mockito.verifyNoInteractions(service);
  }

  /**
   * 노트 공유 알림(WP-579)은 커밋 뒤 비동기 스레드에서 이벤트에 실린 테넌트로 만든다 — 호출 스레드에 테넌트가 없어도(또는 다른 테넌트여도) 서비스는 이벤트의
   * 테넌트로 불리고, 끝나면 되돌린다. @Transactional 통합 테스트는 GUC 가 이미 고정이라 잘못된 runAs 를 못 잡으므로 서비스 호출 시점의
   * TenantContext 를 직접 본다.
   */
  @Test
  void wikiShareListeners_runUnderEventTenant() {
    java.util.List<Long> seen = new java.util.ArrayList<>();
    Mockito.doAnswer(
            inv -> {
              seen.add(TenantContext.get());
              return null;
            })
        .when(service)
        .createWikiShareNotificationAndFanOut(
            Mockito.anyLong(), any(), Mockito.anyLong(), Mockito.anyLong(), any());

    TenantContext.clear();
    dispatcher.onWikiSharedWithPeople(
        new WikiSharedWithPeopleEvent(7L, 10L, 1L, List.of(2L, 3L), null));
    dispatcher.onWikiShareAccessRequested(new WikiShareAccessRequestedEvent(8L, 10L, 2L, 1L));
    dispatcher.onWikiShareAccessApproved(new WikiShareAccessApprovedEvent(9L, 10L, 1L, 2L));

    assertThat(seen).containsExactly(7L, 7L, 8L, 9L);
    assertThat(TenantContext.get()).isNull();
  }

  /**
   * 워크플로우 되돌림 한도(WP-1985) — 이슈·행위자를 그대로 서비스에 넘기고, 커밋 뒤 비동기 스레드라 이벤트의 테넌트로 부른 뒤 되돌린다. 수신자(활성 사람
   * OWNER) 계산은 서비스 트랜잭션 안이라 WorkflowRunApiTest 가 실제 DB 로 본다.
   */
  @Test
  void onWorkflowVisitLimitReached_delegatesUnderEventTenant() {
    java.util.List<Long> seen = new java.util.ArrayList<>();
    Mockito.doAnswer(
            inv -> {
              seen.add(TenantContext.get());
              return null;
            })
        .when(service)
        .createWorkflowVisitLimitAndFanOut(Mockito.anyLong(), Mockito.anyLong());

    TenantContext.clear();
    dispatcher.onWorkflowVisitLimitReached(
        new WorkflowVisitLimitReached(7L, 30L, 40L, "review", 3, 5L));

    verify(service).createWorkflowVisitLimitAndFanOut(40L, 5L);
    assertThat(seen).containsExactly(7L);
    assertThat(TenantContext.get()).isNull();
  }

  /** WP-1986: 깨우기 알림은 후보·이미 알림 받은 사람·행위자를 그대로 서비스에 넘긴다(받는 사람 확정은 서비스가 한다). */
  @Test
  void onWorkflowNodeWake_passesCandidatesToService() {
    dispatcher.onWorkflowNodeWake(
        new WorkflowNodeWakeEvent(1L, 10L, 5L, "dev", List.of(21L, 22L), Set.of(21L), 1L));

    verify(service).createWorkflowWakeAndFanOut(10L, List.of(21L, 22L), Set.of(21L), 1L);
  }

  /** WP-2242: 노드 담당 바꾸기로 새로 들어온 사람에게 ASSIGNED 를 만들고, 서비스가 실패해도 예외를 밖으로 내지 않는다. */
  @Test
  void onWorkflowAssigneesChanged_createsAssignedAndSwallowsFailure() {
    dispatcher.onWorkflowAssigneesChanged(new WorkflowAssigneesChanged(1L, 10L, List.of(31L), 1L));
    verify(service).createWorkflowAssignedAndFanOut(10L, List.of(31L), 1L);

    org.mockito.Mockito.doThrow(new IllegalStateException("boom"))
        .when(service)
        .createWorkflowAssignedAndFanOut(11L, List.of(32L), 1L);
    org.junit.jupiter.api.Assertions.assertDoesNotThrow(
        () ->
            dispatcher.onWorkflowAssigneesChanged(
                new WorkflowAssigneesChanged(1L, 11L, List.of(32L), 1L)));
    // 던지는 갈래도 서비스까지는 불렸다 — 예외만 삼키고 호출 자체를 건너뛰지 않는다.
    verify(service).createWorkflowAssignedAndFanOut(11L, List.of(32L), 1L);
  }
}
