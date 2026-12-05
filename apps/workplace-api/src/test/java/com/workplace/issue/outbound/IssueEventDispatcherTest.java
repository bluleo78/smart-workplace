package com.workplace.issue.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.workplace.global.ai.SharedAiMemoryReader;
import com.workplace.global.ai.SharedMemories;
import com.workplace.global.ai.SharedMemoryLine;
import com.workplace.global.dto.UserSummary;
import com.workplace.global.outbound.AiAgentEventClient;
import com.workplace.global.outbound.AiAgentProperties;
import com.workplace.global.outbound.EventEnvelope;
import com.workplace.issue.outbound.IssueDomainEvents.IssueAssignedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCommentedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueRecurringRunEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.issue.outbound.WorkflowWakeContextReader.WakeContext;
import com.workplace.issue.service.IssueRecurrenceService;
import com.workplace.user.service.ServerAgentResolver;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

/** IssueEventDispatcher — 필터·envelope 빌드 검증. Spring 컨텍스트 없이 직접 호출. */
class IssueEventDispatcherTest {

  private static final UserSummary HUMAN_ACTOR = new UserSummary(1L, "alice", "Alice", "HUMAN");
  private static final UserSummary AGENT_ACTOR = new UserSummary(201L, "ai-bot", "AI Bot", "AGENT");
  private static final UserSummary AGENT_ASSIGNEE =
      new UserSummary(201L, "ai-bot", "AI Bot", "AGENT");
  private static final UserSummary HUMAN_ASSIGNEE = new UserSummary(2L, "bob", "Bob", "HUMAN");

  private AiAgentEventClient client;
  private ServerAgentResolver resolver;
  private SharedAiMemoryReader sharedReader;
  private WorkflowWakeContextReader wakeReader;
  private IssueEventDispatcher dispatcher;

  @BeforeEach
  void setUp() {
    client = Mockito.mock(AiAgentEventClient.class);
    resolver = Mockito.mock(ServerAgentResolver.class);
    sharedReader = Mockito.mock(SharedAiMemoryReader.class);
    wakeReader = Mockito.mock(WorkflowWakeContextReader.class);
    // 기본: 모든 AGENT 담당자를 내부(INTERNAL) 실행으로 취급 — 외부 케이스는 internalAgents(...) 로 따로 지정.
    internalAgents(AGENT_ASSIGNEE.id());
  }

  /**
   * resolver 를 "주어진 id 만 INTERNAL" 로 스텁한다 — 실제 규칙(후보 순서상 첫 INTERNAL AGENT)과 같은 모양. DB 규칙 자체는
   * ServerAgentResolverTest 가 검증한다.
   */
  private void internalAgents(Long... ids) {
    var internal = Set.of(ids);
    // doAnswer 형태로 스텁한다 — when(...) 재스텁은 이전 Answer 를 null 인자로 한 번 호출해 NPE 가 난다.
    doAnswer(
            inv ->
                inv.<List<UserSummary>>getArgument(0).stream()
                    .filter(u -> "AGENT".equals(u.kind()) && internal.contains(u.id()))
                    .map(UserSummary::id)
                    .findFirst()
                    .orElse(null))
        .when(resolver)
        .pickActingAgent(any(), any());
  }

  private IssueEventDispatcher build(boolean enabled) {
    var props = new AiAgentProperties("http://ai-agent", "tok", enabled);
    // 회차 발사는 실행기에 직접 제출한다(WP-1812) — 여기서는 호출 스레드에서 바로 돌려 payload 검증을 동기로 유지한다.
    @SuppressWarnings("unchecked")
    ObjectProvider<IssueRecurrenceService> recurrence = Mockito.mock(ObjectProvider.class);
    return new IssueEventDispatcher(
        client,
        props,
        resolver,
        sharedReader,
        Runnable::run,
        recurrence,
        Runnable::run,
        wakeReader);
  }

  /** WP-386: 이슈 이벤트에 조직 + 그 프로젝트 공용 메모리를 싣는다(대행 에이전트 권한으로 리더가 고른다). */
  @Test
  void 공용_메모리를_payload_에_싣는다() {
    dispatcher = build(true);
    var shared =
        new SharedMemories(List.of(new SharedMemoryLine("WP 프로젝트(WP)", "배포는 API 먼저 한다")), 1);
    when(sharedReader.readForProjectAgent("WP", AGENT_ASSIGNEE.id())).thenReturn(shared);
    dispatcher.onIssueAssigned(
        new IssueAssignedEvent(
            42L,
            "WP",
            "WP-42",
            "분석",
            HUMAN_ACTOR,
            List.of(AGENT_ASSIGNEE),
            List.of(AGENT_ASSIGNEE),
            List.of(),
            Instant.parse("2026-05-25T12:00:00Z")));
    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client).publish(captor.capture());
    assertThat(captor.getValue().payload()).containsEntry("sharedMemories", shared.items());
    assertThat(captor.getValue().payload()).containsEntry("sharedMemoryMoreCount", 1);
    // WP-1994: 일반 담당 지정 발사에는 워크플로우 표지를 싣지 않는다.
    assertThat(captor.getValue().payload()).doesNotContainKey("workflow");
  }

  /**
   * WP-1986: 워크플로우 노드 깨우기는 행위자가 AI 여도(AI → AI 넘김) 노드의 내부 AI 마다 그 AI 를 실행 주체로 고정해 issue.assigned 를
   * 보낸다 — 이슈 담당 중 첫 내부 AI(다른 AI)가 아니다. 외부 AI 는 알림으로 깨어나므로 보내지 않는다.
   */
  @Test
  void 워크플로우_깨우기는_AI_행위자여도_노드의_내부_AI_로_발사한다() {
    dispatcher = build(true);
    var nodeAgent = new UserSummary(301L, "node-bot", "Node Bot", "AGENT");
    var externalAgent = new UserSummary(302L, "ext-bot", "Ext Bot", "AGENT");
    var event =
        new WorkflowNodeWakeEvent(
            1L, 42L, 7L, "dev", List.of(301L, 302L), Set.of(), AGENT_ACTOR.id());
    when(wakeReader.read(event))
        .thenReturn(
            Optional.of(
                new WakeContext(
                    "WP",
                    "WP-42",
                    "분석",
                    AGENT_ACTOR,
                    // 이슈 담당의 첫 내부 AI 는 AGENT_ASSIGNEE(201) 지만 노드 AI(301)가 실행 주체여야 한다.
                    List.of(AGENT_ASSIGNEE, nodeAgent, externalAgent),
                    List.of(nodeAgent, externalAgent),
                    301L)));

    dispatcher.onWorkflowNodeWake(event);

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    assertThat(captor.getValue().type()).isEqualTo("issue.assigned");
    assertThat(captor.getValue().payload()).containsEntry("actingAgentId", 301L);
    assertThat(captor.getValue().payload()).containsEntry("issueKey", "WP-42");
    // WP-1994: 노드 표지 — ai-agent 가 노드 지시로 돌게 하는 선택 칸.
    assertThat(captor.getValue().payload())
        .containsEntry("workflow", java.util.Map.of("runId", 7L, "nodeKey", "dev"));
  }

  /**
   * WP-2185: 일정이 시작한 실행의 노드 깨우기는 행위자가 시스템이다 — actor 를 null 이 아니라 시스템 요약(id·username null, kind
   * SYSTEM, 이름 「시스템」)으로 실어 ai-agent 가 거절하지 않고 내부 AI 를 깨우게 한다.
   */
  @Test
  void 일정이_시작한_워크플로우_깨우기는_시스템_행위자로_발사한다() {
    dispatcher = build(true);
    var nodeAgent = new UserSummary(301L, "node-bot", "Node Bot", "AGENT");
    var event = new WorkflowNodeWakeEvent(1L, 42L, 7L, "dev", List.of(301L), Set.of(), null);
    when(wakeReader.read(event))
        .thenReturn(
            Optional.of(
                new WakeContext(
                    "WP",
                    "WP-42",
                    "주간 점검 #1",
                    UserSummary.system(),
                    List.of(),
                    List.of(nodeAgent),
                    301L)));

    dispatcher.onWorkflowNodeWake(event);

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    @SuppressWarnings("unchecked")
    var actor = (java.util.Map<String, Object>) captor.getValue().payload().get("actor");
    assertThat(actor)
        .containsEntry("kind", "SYSTEM")
        .containsEntry("name", "시스템")
        .containsEntry("id", null)
        .containsEntry("username", null);
    assertThat(captor.getValue().payload()).containsEntry("actingAgentId", 301L);
  }

  /** WP-1994: 노드의 내부 AI 가 둘이어도 하나(이벤트 순서의 첫 AI)만 깨운다 — 같은 노드 일의 중복 실행·비용 방지. */
  @Test
  void 워크플로우_깨우기는_내부_AI_가_둘이면_첫_하나만_발사한다() {
    dispatcher = build(true);
    var first = new UserSummary(301L, "node-bot", "Node Bot", "AGENT");
    var second = new UserSummary(303L, "node-bot2", "Node Bot2", "AGENT");
    var event =
        new WorkflowNodeWakeEvent(
            1L, 42L, 7L, "dev", List.of(301L, 303L), Set.of(), HUMAN_ACTOR.id());
    when(wakeReader.read(event))
        .thenReturn(
            Optional.of(
                new WakeContext(
                    "WP",
                    "WP-42",
                    "분석",
                    HUMAN_ACTOR,
                    List.of(first, second),
                    List.of(first, second),
                    301L)));

    dispatcher.onWorkflowNodeWake(event);

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    assertThat(captor.getValue().payload()).containsEntry("actingAgentId", 301L);
  }

  /** WP-1986: AI 연동이 꺼져 있으면 워크플로우 깨우기도 읽지도 보내지도 않는다. */
  @Test
  void 워크플로우_깨우기는_꺼져_있으면_발사하지_않는다() {
    dispatcher = build(false);
    dispatcher.onWorkflowNodeWake(
        new WorkflowNodeWakeEvent(1L, 42L, 7L, "dev", List.of(301L), Set.of(), 1L));
    verifyNoInteractions(client, wakeReader);
  }

  /** WP-989: 깨우지 않는 담당 변경(반복 저장이 비서를 담당에 넣음)은 issue.assigned 를 보내지 않는다. */
  @Test
  void 깨우지_않는_담당_변경은_발사하지_않는다() {
    dispatcher = build(true);
    dispatcher.onIssueAssigned(
        new IssueAssignedEvent(
            42L,
            "WP",
            "WP-42",
            "분석",
            HUMAN_ACTOR,
            List.of(AGENT_ASSIGNEE),
            List.of(AGENT_ASSIGNEE),
            List.of(),
            Instant.parse("2026-05-25T12:00:00Z"),
            false));
    verify(client, never()).publish(any());
  }

  /** WP-386: 리더가 비면 빈 목록(null 아님). */
  @Test
  void 공용_메모리가_없으면_빈_목록() {
    dispatcher = build(true);
    dispatcher.onIssueAssigned(
        new IssueAssignedEvent(
            42L,
            "WP",
            "WP-42",
            "분석",
            HUMAN_ACTOR,
            List.of(AGENT_ASSIGNEE),
            List.of(AGENT_ASSIGNEE),
            List.of(),
            Instant.parse("2026-05-25T12:00:00Z")));
    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client).publish(captor.capture());
    assertThat(captor.getValue().payload()).containsEntry("sharedMemories", List.of());
  }

  @Test
  void AGENT_assignee_없음_skip() {
    dispatcher = build(true);
    var event =
        new IssueAssignedEvent(
            1L,
            "WP",
            "WP-1",
            "t",
            HUMAN_ACTOR,
            List.of(HUMAN_ASSIGNEE),
            List.of(HUMAN_ASSIGNEE),
            List.of(),
            Instant.now());

    dispatcher.onIssueAssigned(event);

    verify(client, never()).publish(Mockito.any());
  }

  @Test
  void AGENT_assignee_있음_actor_HUMAN_발사() {
    dispatcher = build(true);
    var event =
        new IssueAssignedEvent(
            42L,
            "WP",
            "WP-42",
            "분석",
            HUMAN_ACTOR,
            List.of(AGENT_ASSIGNEE),
            List.of(AGENT_ASSIGNEE),
            List.of(),
            Instant.parse("2026-05-25T12:00:00Z"));

    dispatcher.onIssueAssigned(event);

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    var env = captor.getValue();
    assertThat(env.type()).isEqualTo("issue.assigned");
    assertThat(env.payload()).containsEntry("issueKey", "WP-42");
    assertThat(env.payload()).containsEntry("issueId", 42L);
    assertThat(env.payload()).containsEntry("issueTitle", "분석");
    assertThat(env.payload()).containsKeys("added", "removed");
  }

  @Test
  void actor_AGENT_self_loop_skip() {
    dispatcher = build(true);
    var event =
        new IssueCommentedEvent(
            1L,
            "WP",
            "WP-1",
            1,
            "t",
            AGENT_ACTOR,
            List.of(AGENT_ASSIGNEE),
            99L,
            "스스로 단 코멘트",
            Instant.now(),
            true);

    dispatcher.onIssueCommented(event);

    verify(client, never()).publish(Mockito.any());
  }

  @Test
  void enabled_false_skip() {
    dispatcher = build(false);
    var event =
        new IssueAssignedEvent(
            1L,
            "WP",
            "WP-1",
            "t",
            HUMAN_ACTOR,
            List.of(AGENT_ASSIGNEE),
            List.of(AGENT_ASSIGNEE),
            List.of(),
            Instant.now());

    dispatcher.onIssueAssigned(event);

    verify(client, never()).publish(Mockito.any());
  }

  /** WP-253: issue.created 는 발사하지 않는다(AI 실행 트리거는 issue.assigned 로 통일) — 나머지 3종 type 문자열 검증. */
  @Test
  void 발사_3종_type_문자열_정확() {
    dispatcher = build(true);
    var common = List.of(AGENT_ASSIGNEE);
    var now = Instant.now();

    dispatcher.onIssueAssigned(
        new IssueAssignedEvent(1L, "WP", "WP-1", "t", HUMAN_ACTOR, common, common, List.of(), now));
    dispatcher.onIssueCommented(
        new IssueCommentedEvent(
            1L, "WP", "WP-1", 1, "t", HUMAN_ACTOR, common, 9L, "hi", now, true));
    dispatcher.onIssueStatusChanged(
        new IssueStatusChangedEvent(
            1L, "WP", "WP-1", "t", HUMAN_ACTOR, common, "TODO", "IN_PROGRESS", "할 일", "진행 중", now));

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(3)).publish(captor.capture());
    assertThat(captor.getAllValues())
        .extracting(EventEnvelope::type)
        .containsExactly("issue.assigned", "issue.commented", "issue.status_changed");
  }

  /** WP-1495: 설정으로만 댓글을 단 비멤버(actorCanWriteContent=false)의 댓글은 AI 로 발사하지 않는다. */
  @Test
  void 비멤버_댓글은_AI_로_발사하지_않는다() {
    dispatcher = build(true);
    var as = List.of(AGENT_ASSIGNEE);

    dispatcher.onIssueCommented(
        new IssueCommentedEvent(
            1L, "WP", "WP-1", 1, "t", HUMAN_ACTOR, as, 9L, "해줘", Instant.now(), false));

    verify(client, never()).publish(Mockito.any());
  }

  /** WP-1985: 워크플로우 이동의 의견 댓글(wakeAgent=false)은 내부 AI 담당자가 있어도 issue.commented 를 보내지 않는다. */
  @Test
  void commented_wakeFalse_notDispatched() {
    dispatcher = build(true);
    var as = List.of(AGENT_ASSIGNEE);

    dispatcher.onIssueCommented(
        new IssueCommentedEvent(
            1L, "WP", "WP-1", 1, "t", HUMAN_ACTOR, as, 9L, "의견", Instant.now(), true, false));

    verify(client, never()).publish(Mockito.any());
  }

  /** 비활성·self-loop 은 대행 에이전트 조회(DB) 없이 거른다. */
  @Test
  void 비활성이나_self_loop_이면_resolver_를_부르지_않는다() {
    var as = List.of(AGENT_ASSIGNEE);
    var now = Instant.now();

    build(false)
        .onIssueAssigned(
            new IssueAssignedEvent(1L, "WP", "WP-1", "t", HUMAN_ACTOR, as, as, List.of(), now));
    build(true)
        .onIssueCommented(
            new IssueCommentedEvent(
                1L, "WP", "WP-1", 1, "t", AGENT_ACTOR, as, 9L, "hi", now, true));

    verifyNoInteractions(resolver);
    verify(client, never()).publish(Mockito.any());
  }

  // ---- WP-371: 외부(EXTERNAL) 에이전트는 서버 이벤트 대상에서 제외 ----

  private static final UserSummary EXTERNAL_AGENT =
      new UserSummary(301L, "ext-bot", "External Bot", "AGENT");

  /** EXTERNAL AGENT 만 담당자면 3종 이벤트 모두 ai-agent 로 보내지 않는다. */
  @Test
  void EXTERNAL_AGENT_만_담당이면_3종_모두_skip() {
    dispatcher = build(true);
    internalAgents(); // 내부 에이전트 없음
    var as = List.of(EXTERNAL_AGENT);
    var now = Instant.now();

    dispatcher.onIssueAssigned(
        new IssueAssignedEvent(1L, "WP", "WP-1", "t", HUMAN_ACTOR, as, as, List.of(), now));
    dispatcher.onIssueCommented(
        new IssueCommentedEvent(1L, "WP", "WP-1", 1, "t", HUMAN_ACTOR, as, 9L, "hi", now, true));
    dispatcher.onIssueStatusChanged(
        new IssueStatusChangedEvent(
            1L, "WP", "WP-1", "t", HUMAN_ACTOR, as, "TODO", "DONE", "할 일", "완료", now));

    verify(client, never()).publish(Mockito.any());
  }

  /** INTERNAL+EXTERNAL 혼합이면 발사하고 actingAgentId 는 첫 INTERNAL AGENT, assignees 는 전원 유지. */
  @Test
  void 혼합_담당이면_발사하고_actingAgentId_는_내부_에이전트() {
    dispatcher = build(true);
    var as = List.of(EXTERNAL_AGENT, AGENT_ASSIGNEE, HUMAN_ASSIGNEE);
    var event =
        new IssueCommentedEvent(
            1L, "WP", "WP-1", 1, "t", HUMAN_ACTOR, as, 9L, "hi", Instant.now(), true);

    dispatcher.onIssueCommented(event);

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    var payload = captor.getValue().payload();
    assertThat(payload).containsEntry("actingAgentId", AGENT_ASSIGNEE.id());
    assertThat((List<?>) payload.get("assignees")).hasSize(3);
  }

  /** WP-807: 같은 범주 안 이동(진행 중 → 검토 중)은 ai-agent 실행을 새로 시작하지 않도록 발사하지 않는다. */
  @Test
  void 같은범주_안_이동은_ai_agent로_발사하지_않는다() {
    dispatcher = build(true);
    var as = List.of(AGENT_ASSIGNEE, HUMAN_ASSIGNEE);

    dispatcher.onIssueStatusChanged(
        new IssueStatusChangedEvent(
            1L,
            "WP",
            "WP-1",
            "t",
            HUMAN_ACTOR,
            as,
            "IN_PROGRESS",
            "IN_PROGRESS",
            "진행 중",
            "검토 중",
            Instant.now()));

    verify(client, never()).publish(Mockito.any());
  }

  /** WP-2367: 연동(actorLabel 있음)이 낸 범주 전이는 ai-agent 로 보내지 않고, 같은 이벤트의 사람 판(null)은 보낸다. */
  @Test
  void 연동_행위자_라벨이_있으면_ai_agent로_발사하지_않는다() {
    dispatcher = build(true);
    var as = List.of(AGENT_ASSIGNEE, HUMAN_ASSIGNEE);
    var now = Instant.now();

    dispatcher.onIssueStatusChanged(
        new IssueStatusChangedEvent(
            1L,
            "WP",
            "WP-1",
            "t",
            HUMAN_ACTOR,
            as,
            "IN_PROGRESS",
            "DONE",
            "검토 중",
            "완료",
            now,
            "GitHub 연동"));
    verify(client, never()).publish(Mockito.any());

    dispatcher.onIssueStatusChanged(
        new IssueStatusChangedEvent(
            1L,
            "WP",
            "WP-1",
            "t",
            HUMAN_ACTOR,
            as,
            "IN_PROGRESS",
            "DONE",
            "검토 중",
            "완료",
            now,
            null));
    verify(client, times(1)).publish(Mockito.any());
  }

  /** WP-807: 범주가 바뀌면 범주와 함께 사람이 읽는 상태 이름을 payload 에 싣는다. */
  @Test
  void 범주가_바뀌면_statusName을_담아_발사한다() {
    dispatcher = build(true);
    var as = List.of(AGENT_ASSIGNEE, HUMAN_ASSIGNEE);

    dispatcher.onIssueStatusChanged(
        new IssueStatusChangedEvent(
            1L,
            "WP",
            "WP-1",
            "t",
            HUMAN_ACTOR,
            as,
            "IN_PROGRESS",
            "DONE",
            "검토 중",
            "배포됨",
            Instant.now()));

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    var payload = captor.getValue().payload();
    assertThat(payload)
        .containsEntry("previousStatus", "IN_PROGRESS")
        .containsEntry("newStatus", "DONE")
        .containsEntry("previousStatusName", "검토 중")
        .containsEntry("newStatusName", "배포됨");
  }

  /** WP-989: 반복 회차 — 반복에 등록된 비서를 대행 AI 로, 회차 id·시각(KST)·회차 번호·규칙·본문을 싣는다. 담당자 해석은 거치지 않는다. */
  @Test
  void 반복_회차는_등록된_비서로_발사한다() {
    dispatcher = build(true);
    com.workplace.global.tenant.TenantContext.set(5L);
    try {
      dispatcher.onIssueRecurringRun(recurringRun());
    } finally {
      com.workplace.global.tenant.TenantContext.clear();
    }

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    assertThat(captor.getValue().type()).isEqualTo("issue.recurring_run");
    var payload = captor.getValue().payload();
    assertThat(payload)
        .containsEntry("actingAgentId", 201L)
        .containsEntry("ownerUserId", 7L)
        .containsEntry("tenantId", 5L)
        .containsEntry("issueKey", "P1-3")
        .containsEntry("runId", "3-1790000000")
        .containsEntry("runAt", "2026-09-21T23:13:20+09:00")
        .containsEntry("round", 4)
        .containsEntry("issueBody", "오늘 할 일 정리")
        .containsEntry("recurrence", java.util.Map.of("rrule", "FREQ=DAILY", "time", "00:33"));
    verify(resolver, never()).pickActingAgent(any(), any());
  }

  /** 늘 거절하는 실행기(큐 가득) — WP-1812 거절 경로 시험용. */
  private static final Executor REJECTING =
      task -> {
        throw new RejectedExecutionException("큐 가득");
      };

  /** 회차 실행기·실패 기록 실행기를 골라 끼운 디스패처(WP-1812 리뷰 후속 시험용). */
  private IssueEventDispatcher dispatcherWith(
      Executor eventExecutor, IssueRecurrenceService recurrence, Executor failExecutor) {
    @SuppressWarnings("unchecked")
    ObjectProvider<IssueRecurrenceService> provider = Mockito.mock(ObjectProvider.class);
    when(provider.getObject()).thenReturn(recurrence);
    return new IssueEventDispatcher(
        client,
        new AiAgentProperties("http://ai-agent", "tok", true),
        resolver,
        sharedReader,
        eventExecutor,
        provider,
        failExecutor,
        wakeReader);
  }

  /**
   * WP-1812 리뷰 후속: 이벤트 실행기가 회차를 거절하면 실패 기록(REQUIRES_NEW — 새 커넥션)을 리스너 스레드(커밋 콜백 안)에서 부르지 않고 전용 실행기로
   * 넘긴다. 넘긴 작업이 돌기 전에는 실패 기록이 불리지 않고, 돌면 그 회차를 거절 사유로 실패시킨다.
   */
  @Test
  void 거절된_회차의_실패_기록은_커밋_콜백_밖_실행기로_넘긴다() {
    var recurrence = Mockito.mock(IssueRecurrenceService.class);
    var handedOff = new ArrayList<Runnable>();
    var run = recurringRun();

    dispatcherWith(REJECTING, recurrence, handedOff::add).onIssueRecurringRun(run);

    verifyNoInteractions(recurrence);
    assertThat(handedOff).hasSize(1);
    handedOff.get(0).run();
    verify(recurrence)
        .failDispatch(run.issueId(), run.runId(), IssueRecurrenceService.DISPATCH_REJECTED);
  }

  /** WP-1812 리뷰 후속: 실패 기록 실행기마저 거절해도 리스너는 예외를 던지지 않는다(결과 대기 시간 초과가 정리). */
  @Test
  void 실패_기록_실행기마저_거절해도_리스너는_던지지_않는다() {
    var recurrence = Mockito.mock(IssueRecurrenceService.class);

    dispatcherWith(REJECTING, recurrence, REJECTING).onIssueRecurringRun(recurringRun());

    verifyNoInteractions(recurrence);
  }

  /**
   * WP-1312: 질문에 대한 답으로 보내는 이어 처리 — 같은 이벤트에 질문·답을 싣고 회차 번호는 뺀다. 답한 사람은 actor(소유자)로 이름까지 싣는다. 정기
   * 회차에는 followUp 키가 없다.
   */
  @Test
  void 이어_처리는_질문과_답을_싣는다() {
    dispatcher = build(true);
    var base = recurringRun();
    var followUp =
        new IssueRecurringRunEvent(
            base.issueId(),
            base.projectKey(),
            base.issueKey(),
            base.title(),
            base.actor(),
            base.assignees(),
            base.actingAgentId(),
            base.ownerUserId(),
            "3-f55",
            base.runAt(),
            null,
            base.rrule(),
            base.time(),
            base.issueBody(),
            base.occurredAt(),
            new IssueRecurringRunEvent.FollowUp("초안을 채널에 올릴까요?", "올려 줘"),
            false,
            null,
            null);
    dispatcher.onIssueRecurringRun(base);
    dispatcher.onIssueRecurringRun(followUp);

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(2)).publish(captor.capture());
    assertThat(captor.getAllValues().get(0).payload())
        .doesNotContainKey("followUp")
        .containsEntry("round", 4);
    var payload = captor.getAllValues().get(1).payload();
    assertThat(payload)
        .containsEntry("runId", "3-f55")
        .containsEntry("actingAgentId", 201L)
        .doesNotContainKey("round");
    @SuppressWarnings("unchecked")
    var f = (java.util.Map<String, Object>) payload.get("followUp");
    assertThat(f).containsEntry("question", "초안을 채널에 올릴까요?").containsEntry("answer", "올려 줘");
    assertThat(f).doesNotContainKey("answerer");
    @SuppressWarnings("unchecked")
    var actor = (java.util.Map<String, Object>) payload.get("actor");
    assertThat(actor)
        .containsEntry("id", HUMAN_ACTOR.id())
        .containsEntry("username", HUMAN_ACTOR.username())
        .containsEntry("name", HUMAN_ACTOR.name());
  }

  /**
   * WP-1313: 「지금 실행」(테스트 실행)과 그 질문의 이어 처리는 issue.recurring_test_run 으로 나가 구 ai-agent 가
   * 거절한다(fail-closed). 테스트 질문의 이어 처리는 허락된 쓰기를 싣는다.
   */
  @Test
  void 테스트_실행은_따로의_종류로_나가고_허락된_쓰기를_싣는다() {
    dispatcher = build(true);
    var b = recurringRun();
    var testRun =
        new IssueRecurringRunEvent(
            b.issueId(),
            b.projectKey(),
            b.issueKey(),
            b.title(),
            b.actor(),
            b.assignees(),
            b.actingAgentId(),
            b.ownerUserId(),
            "3-t1790000000123",
            b.runAt(),
            null,
            b.rrule(),
            b.time(),
            b.issueBody(),
            b.occurredAt(),
            null,
            true,
            null,
            null);
    var testFollowUp =
        new IssueRecurringRunEvent(
            b.issueId(),
            b.projectKey(),
            b.issueKey(),
            b.title(),
            b.actor(),
            b.assignees(),
            b.actingAgentId(),
            b.ownerUserId(),
            "3-f77",
            b.runAt(),
            null,
            b.rrule(),
            b.time(),
            b.issueBody(),
            b.occurredAt(),
            new IssueRecurringRunEvent.FollowUp(
                "메일을 보낼까요?",
                "보내 줘",
                List.of(
                    new com.workplace.issue.dto.RecurringPausedAction(
                        "send_mail", java.util.Map.of("subject", "주간 보고")))),
            true,
            null,
            null);
    dispatcher.onIssueRecurringRun(b);
    dispatcher.onIssueRecurringRun(testRun);
    dispatcher.onIssueRecurringRun(testFollowUp);

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(3)).publish(captor.capture());
    var all = captor.getAllValues();
    assertThat(all.get(0).type()).isEqualTo("issue.recurring_run");
    assertThat(all.get(1).type()).isEqualTo("issue.recurring_test_run");
    assertThat(all.get(1).payload()).containsEntry("runId", "3-t1790000000123");
    assertThat(all.get(2).type()).isEqualTo("issue.recurring_test_run");
    @SuppressWarnings("unchecked")
    var f = (java.util.Map<String, Object>) all.get(2).payload().get("followUp");
    @SuppressWarnings("unchecked")
    var permitted = (List<java.util.Map<String, Object>>) f.get("permittedActions");
    assertThat(permitted).hasSize(1);
    assertThat(permitted.get(0)).containsEntry("tool", "send_mail");
    assertThat(permitted.get(0).get("args")).isEqualTo(java.util.Map.of("subject", "주간 보고"));
  }

  /**
   * WP-2293: 「직접 실행」 「지금 실행」 이벤트의 runByOwner 는 페이로드에 그대로 실린다(false 도 싣는다). 값이 없는 정기 회차·이어 처리에는 키를
   * 싣지 않는다 — ai-agent 의 optional 스키마는 null 을 받지 않는다.
   */
  @Test
  void runByOwner_는_값이_있을_때만_페이로드에_싣는다() {
    dispatcher = build(true);
    dispatcher.onIssueRecurringRun(withRunByOwner(recurringRun(), Boolean.FALSE));
    dispatcher.onIssueRecurringRun(withRunByOwner(recurringRun(), Boolean.TRUE));
    dispatcher.onIssueRecurringRun(withRunByOwner(recurringRun(), null));

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(3)).publish(captor.capture());
    var all = captor.getAllValues();
    assertThat(all.get(0).payload()).containsEntry("runByOwner", false);
    assertThat(all.get(1).payload()).containsEntry("runByOwner", true);
    assertThat(all.get(2).payload()).doesNotContainKey("runByOwner");
  }

  /** WP-989: ai-agent 연동이 꺼져 있으면 반복 회차도 발사하지 않는다. */
  @Test
  void 반복_회차도_비활성이면_발사하지_않는다() {
    dispatcher = build(false);
    dispatcher.onIssueRecurringRun(recurringRun());
    verifyNoInteractions(client);
  }

  private static IssueRecurringRunEvent recurringRun() {
    return new IssueRecurringRunEvent(
        3L,
        "P1",
        "P1-3",
        "매일 정리",
        HUMAN_ACTOR,
        List.of(AGENT_ASSIGNEE),
        201L,
        7L,
        "3-1790000000",
        Instant.ofEpochSecond(1790000000L),
        4,
        "FREQ=DAILY",
        "00:33",
        "오늘 할 일 정리",
        Instant.now(),
        null,
        false,
        null,
        null);
  }

  /** recurringRun() 에 runByOwner 만 바꿔 끼운 이벤트(WP-2293). */
  private static IssueRecurringRunEvent withRunByOwner(
      IssueRecurringRunEvent b, Boolean runByOwner) {
    return new IssueRecurringRunEvent(
        b.issueId(),
        b.projectKey(),
        b.issueKey(),
        b.title(),
        b.actor(),
        b.assignees(),
        b.actingAgentId(),
        b.ownerUserId(),
        b.runId(),
        b.runAt(),
        b.round(),
        b.rrule(),
        b.time(),
        b.issueBody(),
        b.occurredAt(),
        b.followUp(),
        b.test(),
        b.recentChat(),
        runByOwner);
  }

  /** recurringRun() 에 이슈 챗 맥락만 바꿔 끼운 이벤트(WP-1375). */
  private static IssueRecurringRunEvent withRecentChat(
      IssueRecurringRunEvent b, IssueRecurringRunEvent.RecentChat chat) {
    return new IssueRecurringRunEvent(
        b.issueId(),
        b.projectKey(),
        b.issueKey(),
        b.title(),
        b.actor(),
        b.assignees(),
        b.actingAgentId(),
        b.ownerUserId(),
        b.runId(),
        b.runAt(),
        b.round(),
        b.rrule(),
        b.time(),
        b.issueBody(),
        b.occurredAt(),
        b.followUp(),
        b.test(),
        chat,
        null);
  }

  /**
   * WP-1375: 회차 이벤트의 recentChat — 사람 글은 authorName·body·createdAt(ISO, UTC Z)·owner(맡긴 사람
   * 글인지)·isNew(지난 회차 이후 글인지)로, 담당 AI 의 마지막 글은 body·createdAt 으로 싣는다. 그 글이 없으면 lastResult 키를
   * 빼고(ai-agent 스키마는 null 을 받지 않는다), 맥락이 없으면 recentChat 키 자체를 뺀다.
   */
  @Test
  void 회차_이벤트에_recentChat_을_싣고_없으면_키를_뺀다() {
    dispatcher = build(true);
    var t1 = Instant.parse("2026-11-04T01:00:00Z");
    var t2 = Instant.parse("2026-11-04T02:30:00Z");
    var both =
        withRecentChat(
            recurringRun(),
            new IssueRecurringRunEvent.RecentChat(
                List.of(
                    new IssueRecurringRunEvent.ChatLine("홍길동", "메일은 보내지 마", t1, true, false),
                    new IssueRecurringRunEvent.ChatLine("김철수", "보내도 돼", t2, false, true)),
                new IssueRecurringRunEvent.ChatLine("비서", "어제 정리했습니다", t2, false, false)));
    var humanOnly =
        withRecentChat(
            recurringRun(),
            new IssueRecurringRunEvent.RecentChat(
                List.of(new IssueRecurringRunEvent.ChatLine("홍길동", "메일은 보내지 마", t1, true, true)),
                null));
    var lastOnly =
        withRecentChat(
            recurringRun(),
            new IssueRecurringRunEvent.RecentChat(
                List.of(),
                new IssueRecurringRunEvent.ChatLine("비서", "어제 정리했습니다", t2, false, false)));
    dispatcher.onIssueRecurringRun(both);
    dispatcher.onIssueRecurringRun(humanOnly);
    dispatcher.onIssueRecurringRun(lastOnly);
    dispatcher.onIssueRecurringRun(recurringRun());

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(4)).publish(captor.capture());
    var all = captor.getAllValues();
    assertThat(all.get(0).payload().get("recentChat"))
        .isEqualTo(
            java.util.Map.of(
                "humanMessages",
                List.of(
                    java.util.Map.of(
                        "authorName", "홍길동",
                        "body", "메일은 보내지 마",
                        "createdAt", "2026-11-04T01:00:00Z",
                        "owner", true,
                        "isNew", false),
                    java.util.Map.of(
                        "authorName", "김철수",
                        "body", "보내도 돼",
                        "createdAt", "2026-11-04T02:30:00Z",
                        "owner", false,
                        "isNew", true)),
                "lastResult",
                java.util.Map.of("body", "어제 정리했습니다", "createdAt", "2026-11-04T02:30:00Z")));
    @SuppressWarnings("unchecked")
    var human = (java.util.Map<String, Object>) all.get(1).payload().get("recentChat");
    assertThat(human).containsOnlyKeys("humanMessages");
    @SuppressWarnings("unchecked")
    var last = (java.util.Map<String, Object>) all.get(2).payload().get("recentChat");
    assertThat(last).containsEntry("humanMessages", List.of()).containsKey("lastResult");
    assertThat(all.get(3).payload()).doesNotContainKey("recentChat");
  }
}
