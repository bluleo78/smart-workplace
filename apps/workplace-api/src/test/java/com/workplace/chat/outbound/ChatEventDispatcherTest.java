package com.workplace.chat.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.chat.outbound.ChatDomainEvents.ChatMessageCreatedEvent;
import com.workplace.global.ai.SharedAiMemoryReader;
import com.workplace.global.ai.SharedMemories;
import com.workplace.global.ai.SharedMemoryLine;
import com.workplace.global.dto.UserSummary;
import com.workplace.global.outbound.AiAgentEventClient;
import com.workplace.global.outbound.AiAgentProperties;
import com.workplace.global.outbound.EventEnvelope;
import com.workplace.issue.outbound.dto.IssueRecurrenceSummary;
import com.workplace.user.service.ServerAgentResolver;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class ChatEventDispatcherTest {

  private AiAgentEventClient client;
  private AiAgentProperties props;
  private ServerAgentResolver resolver;
  private SharedAiMemoryReader sharedReader;
  private ChatEventDispatcher dispatcher;

  @BeforeEach
  void setUp() {
    client = Mockito.mock(AiAgentEventClient.class);
    props = Mockito.mock(AiAgentProperties.class);
    when(props.enabled()).thenReturn(true);
    resolver = Mockito.mock(ServerAgentResolver.class);
    sharedReader = Mockito.mock(SharedAiMemoryReader.class);
    // 기본: 멘션된 AGENT 는 내부(INTERNAL) 실행으로 취급 — 외부 케이스는 internalAgents(...) 로 따로 지정.
    internalAgents(AGENT.id());
    dispatcher = new ChatEventDispatcher(client, props, resolver, sharedReader);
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

  /**
   * WP-3067: 보기 전용 멤버(actorCanWriteContent=false)의 글은 AI 를 멘션해도 발사하지 않고, 쓰기 권한자의 같은 글은 발사한다(회귀).
   */
  @Test
  void 보기_전용_멤버의_글은_AI_를_깨우지_않는다() {
    var base = event(HUMAN, List.of(AGENT));
    dispatcher.onChatMessageCreated(withWriter(base, false));
    verify(client, never()).publish(any());

    dispatcher.onChatMessageCreated(withWriter(base, true));
    verify(client, times(1)).publish(any());
  }

  /** 멘션 없이 암묵 응답 AI 만 있는 글도 보기 전용 멤버면 깨우지 않는다. */
  @Test
  void 보기_전용_멤버의_글은_암묵_응답_AI_도_깨우지_않는다() {
    internalAgents(AGENT.id());
    when(resolver.pickActingAgentId(any(), any())).thenReturn(AGENT.id());
    var base = implicitEvent(HUMAN, null, AGENT.id());
    dispatcher.onChatMessageCreated(withWriter(base, false));
    verify(client, never()).publish(any());

    dispatcher.onChatMessageCreated(withWriter(base, true));
    verify(client, times(1)).publish(any());
  }

  private static ChatMessageCreatedEvent withWriter(ChatMessageCreatedEvent e, boolean writer) {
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
        writer);
  }

  /** WP-386: 이슈 채팅 이벤트에 조직 + 그 프로젝트 공용 메모리를 싣는다. */
  @Test
  void 공용_메모리를_payload_에_싣는다() {
    var shared = new SharedMemories(List.of(new SharedMemoryLine("조직", "답은 존댓말로")), 0);
    when(sharedReader.readForProjectAgent("WP", AGENT.id())).thenReturn(shared);
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT)));
    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client).publish(captor.capture());
    assertThat(captor.getValue().payload()).containsEntry("sharedMemories", shared.items());
    assertThat(captor.getValue().payload()).containsEntry("sharedMemoryMoreCount", 0);
  }

  private static final UserSummary HUMAN = new UserSummary(1L, "alice", "Alice", "HUMAN");
  private static final UserSummary AGENT = new UserSummary(99L, "ai-agent", "AI Agent", "AGENT");

  private ChatMessageCreatedEvent event(UserSummary actor, List<UserSummary> mentions) {
    return event(actor, mentions, null);
  }

  /** followUpAgentId(WP-1312) — 이 글로 반복 회차 이어 처리를 이미 받은 AI. 없으면 null. */
  private ChatMessageCreatedEvent event(
      UserSummary actor, List<UserSummary> mentions, Long followUpAgentId) {
    return event(actor, mentions, followUpAgentId, null);
  }

  /** recurrence(WP-1375) — 반복 업무 이슈면 그 요약. 없으면 null. */
  private ChatMessageCreatedEvent event(
      UserSummary actor,
      List<UserSummary> mentions,
      Long followUpAgentId,
      IssueRecurrenceSummary recurrence) {
    return event(actor, mentions, followUpAgentId, recurrence, null);
  }

  /** implicitAgentId(WP-1377) — 멘션 없이도 답할 실행 일정 담당 AI. 없으면 null. */
  private ChatMessageCreatedEvent implicitEvent(
      UserSummary actor, Long followUpAgentId, Long implicitAgentId) {
    return event(actor, List.of(), followUpAgentId, null, implicitAgentId);
  }

  private ChatMessageCreatedEvent event(
      UserSummary actor,
      List<UserSummary> mentions,
      Long followUpAgentId,
      IssueRecurrenceSummary recurrence,
      Long implicitAgentId) {
    return new ChatMessageCreatedEvent(
        1L,
        10L,
        100L,
        "WP",
        "WP-1",
        "로그인 버그",
        "IN_PROGRESS",
        "검토 중",
        "재현 절차: 로그인 시 500",
        actor,
        "@ai",
        mentions,
        List.of(),
        List.of(),
        false,
        ChatMessageOrigin.USER,
        Instant.now(),
        followUpAgentId,
        recurrence,
        implicitAgentId,
        null,
        List.of());
  }

  /**
   * WP-1375: 반복 업무 이슈의 이슈 챗 이벤트는 recurrence 요약을 {rrule, time, enabled, agentName, nextRunAt(UTC
   * ISO), ownerName(맡긴 사람)} 으로 싣는다. null 값(꺼진 반복의 다음 실행 없음 등)도 키는 남긴다. 반복이 없는 이슈는 키가 없다.
   */
  @Test
  void 반복_업무_이슈의_이슈챗_이벤트에_recurrence_요약이_실린다() {
    dispatcher.onChatMessageCreated(
        event(
            HUMAN,
            List.of(AGENT),
            null,
            new IssueRecurrenceSummary(
                "FREQ=DAILY", "08:00", true, "비서", Instant.parse("2026-11-05T23:00:00Z"), "홍길동")));
    dispatcher.onChatMessageCreated(
        event(
            HUMAN,
            List.of(AGENT),
            null,
            new IssueRecurrenceSummary(null, "09:30", false, null, null, null)));
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT)));

    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(3)).publish(captor.capture());
    var all = captor.getAllValues();
    assertThat(all.get(0).payload().get("recurrence"))
        .isEqualTo(
            java.util.Map.of(
                "rrule", "FREQ=DAILY",
                "time", "08:00",
                "enabled", true,
                "agentName", "비서",
                "nextRunAt", "2026-11-05T23:00:00Z",
                "ownerName", "홍길동"));
    @SuppressWarnings("unchecked")
    var off = (java.util.Map<String, Object>) all.get(1).payload().get("recurrence");
    assertThat(off)
        .containsEntry("rrule", null)
        .containsEntry("time", "09:30")
        .containsEntry("enabled", false)
        .containsEntry("agentName", null)
        .containsEntry("nextRunAt", null)
        .containsEntry("ownerName", null);
    assertThat(all.get(2).payload()).doesNotContainKey("recurrence");
  }

  // ---- WP-1377: 실행 일정 담당 AI 는 멘션 없는 글에도 답한다 ----

  /** pickActingAgentId 를 "주어진 id 만 서버 실행·활성" 으로 스텁한다. */
  private void internalAgentIds(Long... ids) {
    var internal = Set.of(ids);
    doAnswer(
            inv ->
                inv.<List<Long>>getArgument(0).stream()
                    .filter(internal::contains)
                    .findFirst()
                    .orElse(null))
        .when(resolver)
        .pickActingAgentId(any(), any());
  }

  @Test
  void 멘션_없는_글이라도_실행_일정_담당_AI가_있으면_그_AI로_보낸다() {
    internalAgentIds(AGENT.id());
    dispatcher.onChatMessageCreated(implicitEvent(HUMAN, null, AGENT.id()));
    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client).publish(captor.capture());
    assertThat(captor.getValue().type()).isEqualTo("chat.message.posted");
    assertThat(captor.getValue().payload()).containsEntry("actingAgentId", AGENT.id());
    assertThat((List<?>) captor.getValue().payload().get("mentions")).isEmpty();
  }

  @Test
  void 실행_일정_담당_AI가_지금_서버_실행이_아니면_보내지_않는다() {
    internalAgentIds();
    dispatcher.onChatMessageCreated(implicitEvent(HUMAN, null, AGENT.id()));
    verify(client, never()).publish(any());
  }

  @Test
  void 이어_처리로_깨운_AI는_일정_담당이어도_다시_보내지_않는다() {
    internalAgentIds(AGENT.id());
    dispatcher.onChatMessageCreated(implicitEvent(HUMAN, AGENT.id(), AGENT.id()));
    verify(client, never()).publish(any());
  }

  @Test
  void AI_글은_일정_담당이_실려도_보내지_않는다() {
    internalAgentIds(AGENT.id());
    dispatcher.onChatMessageCreated(implicitEvent(AGENT, null, AGENT.id()));
    verify(client, never()).publish(any());
  }

  /** WP-1375 × WP-1377: 멘션 없이 일정 담당 AI 로 깨운 글도 멘션 경로처럼 반복 요약을 싣는다 — 반복 업무 이슈가 이 경로의 주 대상이다. */
  @Test
  void 실행_일정_담당_AI로_깨운_글도_recurrence_요약을_싣는다() {
    internalAgentIds(AGENT.id());
    dispatcher.onChatMessageCreated(
        event(
            HUMAN,
            List.of(),
            null,
            new IssueRecurrenceSummary(
                "FREQ=DAILY", "08:00", true, "비서", Instant.parse("2026-11-05T23:00:00Z"), "홍길동"),
            AGENT.id()));
    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client).publish(captor.capture());
    assertThat(captor.getValue().payload()).containsEntry("actingAgentId", AGENT.id());
    @SuppressWarnings("unchecked")
    var rec = (java.util.Map<String, Object>) captor.getValue().payload().get("recurrence");
    assertThat(rec).containsEntry("rrule", "FREQ=DAILY").containsEntry("agentName", "비서");
  }

  /** WP-1312: 반복 회차 질문의 답이라 이어 처리로 이미 깨운 AI 는, 답 글이 그 AI 를 멘션해도 챗 응답으로 또 깨우지 않는다. */
  @Test
  void 이어_처리로_깨운_AI는_멘션돼도_챗_응답을_보내지_않는다() {
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT), AGENT.id()));
    verify(client, never()).publish(any());
  }

  /** WP-1312: 같은 글에 멘션된 다른 AI 는 그대로 챗 응답으로 깨운다. */
  @Test
  void 이어_처리와_다른_AI를_멘션하면_그_AI는_깨운다() {
    var other = new UserSummary(98L, "ai-other", "다른 AI", "AGENT");
    internalAgents(AGENT.id(), other.id());
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT, other), AGENT.id()));
    var captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client).publish(captor.capture());
    assertThat(captor.getValue().payload()).containsEntry("actingAgentId", other.id());
  }

  /** WP-638: 남(HUMAN id 1)의 것이 아닌 개인 비서(주인 id 7)를 멘션해도 주인의 키로 실행하지 않는다. */
  @Test
  void mentionOfOthersPersonalAssistant_doesNotPublish() {
    var othersAssistant = new UserSummary(77L, "__assistant_u7", "Work Loop Admin", "AGENT");
    internalAgents(othersAssistant.id());
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(othersAssistant)));
    verify(client, never()).publish(any());
  }

  /** WP-638: 내(HUMAN id 1) 개인 비서는 그대로 부를 수 있다. */
  @Test
  void mentionOfOwnPersonalAssistant_publishes() {
    var myAssistant = new UserSummary(78L, "__assistant_u1", "내 비서", "AGENT");
    internalAgents(myAssistant.id());
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(myAssistant)));
    verify(client, times(1)).publish(any());
  }

  @Test
  void humanWithAgentMention_publishes() {
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT)));
    ArgumentCaptor<EventEnvelope> captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    assertThat(captor.getValue().type()).isEqualTo("chat.message.posted");
  }

  /**
   * WP-386: 이슈 채팅 envelope 을 실제 Jackson 으로 직렬화한 와이어 모양을 잠근다(AiAgentEventClient 의 RestClient 가
   * envelope 을 그대로 JSON 으로 보낸다) — sharedMemories 는 {space, content} 객체 배열, sharedMemoryMoreCount 는
   * 숫자.
   */
  @Test
  void 공용_메모리는_와이어에서_space_content_배열과_숫자다() throws Exception {
    var shared = new SharedMemories(List.of(new SharedMemoryLine("조직", "답은 존댓말로")), 3);
    when(sharedReader.readForProjectAgent("WP", AGENT.id())).thenReturn(shared);
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT)));
    ArgumentCaptor<EventEnvelope> captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client).publish(captor.capture());

    JsonNode payload =
        JsonMapper.builderWithJackson2Defaults()
            .build()
            .readTree(
                JsonMapper.builderWithJackson2Defaults()
                    .build()
                    .writeValueAsString(captor.getValue()))
            .get("payload");

    assertThat(payload.get("sharedMemories").toString())
        .isEqualTo("[{\"space\":\"조직\",\"content\":\"답은 존댓말로\"}]");
    assertThat(payload.get("sharedMemoryMoreCount").isNumber()).isTrue();
    assertThat(payload.get("sharedMemoryMoreCount").asInt()).isEqualTo(3);
  }

  /** #368: payload 에 이슈 컨텍스트(title·status·body)가 동봉되어 AI 가 이슈를 인지할 수 있어야 한다. */
  @Test
  void publishedPayload_carriesIssueContext() {
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT)));
    ArgumentCaptor<EventEnvelope> captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    var payload = captor.getValue().payload();
    assertThat(payload.get("issueTitle")).isEqualTo("로그인 버그");
    assertThat(payload.get("issueStatus")).isEqualTo("IN_PROGRESS");
    // WP-869: 사용자 정의 상태 이름도 payload 키 issueStatusName 으로
    assertThat(payload.get("issueStatusName")).isEqualTo("검토 중");
    assertThat(payload.get("issueBody")).isEqualTo("재현 절차: 로그인 시 500");
  }

  @Test
  void humanNoMention_skipped() {
    dispatcher.onChatMessageCreated(event(HUMAN, List.of()));
    verify(client, never()).publish(any());
  }

  @Test
  void humanHumanMention_skipped() {
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(HUMAN)));
    verify(client, never()).publish(any());
  }

  @Test
  void agentWithAgentMention_selfLoopBlocked() {
    dispatcher.onChatMessageCreated(event(AGENT, List.of(AGENT)));
    verify(client, never()).publish(any());
  }

  @Test
  void disabled_skipped() {
    when(props.enabled()).thenReturn(false);
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(AGENT)));
    verify(client, never()).publish(any());
  }

  // ---- WP-371: 외부(EXTERNAL) 에이전트 멘션은 서버 이벤트 대상에서 제외 ----

  private static final UserSummary EXTERNAL_AGENT =
      new UserSummary(77L, "ext-bot", "External Bot", "AGENT");

  @Test
  void externalOnlyMention_skipped() {
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(EXTERNAL_AGENT)));
    verify(client, never()).publish(any());
  }

  @Test
  void mixedMention_publishesWithInternalActingAgentId() {
    dispatcher.onChatMessageCreated(event(HUMAN, List.of(EXTERNAL_AGENT, AGENT)));
    ArgumentCaptor<EventEnvelope> captor = ArgumentCaptor.forClass(EventEnvelope.class);
    verify(client, times(1)).publish(captor.capture());
    var payload = captor.getValue().payload();
    assertThat(payload.get("actingAgentId")).isEqualTo(AGENT.id());
    assertThat((List<?>) payload.get("mentions")).hasSize(2);
  }
}
