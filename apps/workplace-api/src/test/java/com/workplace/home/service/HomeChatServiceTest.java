package com.workplace.home.service;

import static com.workplace.home.service.HomeChatPumpTestSupport.forUser;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.service.AssistantLimitWaitService;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.realtime.StreamingGenerationRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.dto.HomeMessageResponse;
import com.workplace.home.dto.HomeSessionSummary;
import com.workplace.home.outbound.AiAgentChatClient;
import com.workplace.home.outbound.AiAgentSuggestionClient;
import com.workplace.home.outbound.ChatMessages.ChatRequest;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.LimitWaitFixtures;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * HomeChatService 통합 테스트(#593 편입) — 통합 /events 채널(SseRegistry.fanOut) 로의
 * delta/done/tool/pending_action fanOut + done 시 ASSISTANT 영속을 검증한다.
 *
 * <p>AiAgentChatClient·SseRegistry 는 Mockito bean 으로 대체해 실제 ai-agent/SSE 커넥션 없이 테스트한다.
 * composeStream 은 비동기 펌프를 제출하지만 테스트는 펌프를 호출 스레드에서 돌려(inline) 래치 없이 단언한다(취소 테스트만
 * 비동기). @Transactional 을 쓰지 않는다 — 펌프 스레드의 ASSISTANT appendMessage 가 별도 tx 로 커밋되어야 하기 때문이다.
 *
 * <p>예전에는 기동 직후 도는 MailSummaryScheduler 가 다른 스레드에서 AssistantResolver 스텁을 건드려 flake 해서
 * TenantScopedRunner 를 목으로 막았다. 테스트 프로파일이 @Scheduled 를 끈 뒤(WP-80) 그 목은 필요 없어 뺐다(WP-1028).
 */
class HomeChatServiceTest extends ExternalClientMockedTestBase {

  @Autowired HomeChatService composeService;
  @Autowired HomeSessionService sessionService;
  @Autowired ObjectMapper objectMapper;
  @Autowired DSLContext dsl;
  @Autowired AiAgentChatClient chatClient;

  /** WP-139: 완료 턴마다 나가는 후속 질문 호출을 막는다 — 실제 ai-agent 가 없어 연결 거부 WARN 이 쌓이지 않게(기본 빈 목록). */
  @Autowired AiAgentSuggestionClient suggestionClient;

  @Autowired AssistantResolver assistantResolver;
  @Autowired SseRegistry sseRegistry;
  @Autowired StreamingGenerationRegistry registry;
  @Autowired AssistantLimitWaitService waitService;
  @Autowired AiAgentCredentialRepository credentialRepo;
  @Autowired PlatformTransactionManager txManager;

  private void stubAssistant() {
    when(assistantResolver.resolve(anyLong()))
        .thenReturn(new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8));
  }

  /** 펌프를 호출 스레드에서 돌리는 핸들(WP-1918) — 5초 래치 대기 없이 startChat 반환 시점에 펌프가 끝나 있게 한다. */
  private AutoCloseable inlinePump;

  @org.junit.jupiter.api.BeforeEach
  void openInlinePump() {
    inlinePump = HomeChatPumpTestSupport.inline(composeService);
  }

  private final java.util.List<Long> createdUserIds = new java.util.ArrayList<>();

  /**
   * #512 누수 차단: 비동기 펌프가 커밋한 home_session(메시지 CASCADE)은 user 삭제로 함께 회수된다. USER 는 RLS 비대상이라 트랜잭션 없이
   * 삭제 가능.
   */
  @org.junit.jupiter.api.AfterEach
  void cleanupUsers() throws Exception {
    inlinePump.close();
    if (!createdUserIds.isEmpty()) {
      dsl.deleteFrom(USER).where(USER.ID.in(createdUserIds)).execute();
      createdUserIds.clear();
    }
  }

  private long user(String n) {
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, n)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, n)
            .set(USER.EMAIL, n + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    createdUserIds.add(id);
    return id;
  }

  private JsonNode widgets(String json) throws Exception {
    return objectMapper.readTree(json);
  }

  /**
   * delta×2 + done 시퀀스를 시뮬레이션한다. composeClient.composeStream 을 가로채 onDelta 를 2회, onDone 을 1회 즉시
   * 호출한다. startChat 이 돌아온 뒤 세션 메시지를 조회해 USER/ASSISTANT 영속을 검증하고, delta/done fanOut 이 correlationId
   * 를 포함하는지 확인한다.
   */
  @Test
  void sessionId_null_이면_새_세션_생성하고_USER_ASSISTANT_영속() throws Exception {
    long uid = user("compose" + System.nanoTime());
    stubAssistant();

    // composeStream 은 void 반환 → doAnswer 사용. delta×2 + done 즉시 호출.
    doAnswer(
            inv -> {
              java.util.function.Consumer<String> onDelta = inv.getArgument(1);
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDelta.accept("내 ");
              onDelta.accept("할 일이에요");
              onDone.accept("내 할 일이에요", widgets("[{\"type\":\"my_tasks\",\"params\":{}}]"));
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    String correlationId = composeService.startChat(uid, null, "내 할 일").correlationId();
    assertThat(correlationId).isNotBlank();

    // 세션 목록 조회 후 메시지 검증.
    List<HomeSessionSummary> summaries = sessionService.list(uid, null, 10).items();
    assertThat(summaries).hasSize(1);
    UUID sid = summaries.get(0).id();

    List<HomeMessageResponse> msgs = sessionService.getMessages(uid, sid);
    assertThat(msgs).hasSize(2);
    assertThat(msgs.get(0).role()).isEqualTo("USER");
    assertThat(msgs.get(0).content()).isEqualTo("내 할 일");
    assertThat(msgs.get(1).role()).isEqualTo("ASSISTANT");
    assertThat(msgs.get(1).content()).isEqualTo("내 할 일이에요");
    assertThat(msgs.get(1).widgets().get(0).get("type").asString()).isEqualTo("my_tasks");

    // fanOut: delta×2 + done, 모두 correlationId 포함.
    @SuppressWarnings("unchecked")
    ArgumentCaptor<Map<String, Object>> payloadCaptor = ArgumentCaptor.forClass(Map.class);
    ArgumentCaptor<String> eventCaptor = ArgumentCaptor.forClass(String.class);
    verify(sseRegistry, org.mockito.Mockito.atLeast(3))
        .fanOut(eq(Set.of(uid)), eventCaptor.capture(), payloadCaptor.capture());
    assertThat(eventCaptor.getAllValues())
        .contains("home.chat.delta", "home.chat.delta", "home.chat.done");
    assertThat(payloadCaptor.getAllValues())
        .allSatisfy(p -> assertThat(p).containsEntry("correlationId", correlationId));
  }

  /**
   * 표시 가능 도구(update_issue)와 숨김 도구(respond_chat, show_issue_list)를 동시에 포함하는 스트림에서 tool_calls 가 표시 가능
   * 도구만 영속하는지 검증. 숨김 도구는 fanOut 만 되고 tool_calls 에 포함되지 않아야 한다.
   */
  @Test
  void 표시가능_도구만_tool_calls_에_영속되고_숨김_도구는_제외() throws Exception {
    long uid = user("toolfilter" + System.nanoTime());
    stubAssistant();

    doAnswer(
            inv -> {
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              java.util.function.Consumer<tools.jackson.databind.JsonNode> onTool =
                  inv.getArgument(6);

              // 숨김 도구: respond_chat (내부 응답 배관)
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"start\",\"seq\":1,\"toolName\":\"respond_chat\","
                          + "\"args\":{\"response\":\"안녕하세요\"}}"));
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"result\",\"seq\":1,\"toolName\":\"respond_chat\","
                          + "\"isError\":false}"));

              // 표시 가능 도구: update_issue
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"start\",\"seq\":2,\"toolName\":\"update_issue\","
                          + "\"args\":{\"issueKey\":\"EX-1\",\"status\":\"IN_PROGRESS\"}}"));
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"result\",\"seq\":2,\"toolName\":\"update_issue\","
                          + "\"isError\":false}"));

              // 숨김 도구: show_issue_list (위젯으로 표시됨)
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"start\",\"seq\":3,\"toolName\":\"show_issue_list\","
                          + "\"args\":{}}"));
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"result\",\"seq\":3,\"toolName\":\"show_issue_list\","
                          + "\"isError\":false}"));

              onDone.accept("상태를 변경했어요", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    composeService.startChat(uid, null, "EX-1 상태 변경해줘");

    List<HomeSessionSummary> summaries = sessionService.list(uid, null, 10).items();
    UUID sid = summaries.get(0).id();
    List<HomeMessageResponse> msgs = sessionService.getMessages(uid, sid);
    HomeMessageResponse assistant = msgs.get(1);

    // tool_calls 에 update_issue 만 포함, respond_chat / show_issue_list 는 제외.
    assertThat(assistant.toolCalls()).isNotNull();
    assertThat(assistant.toolCalls().isArray()).isTrue();
    assertThat(assistant.toolCalls()).hasSize(1);
    assertThat(assistant.toolCalls().get(0).get("toolName").asString()).isEqualTo("update_issue");
    assertThat(assistant.toolCalls().get(0).get("status").asString()).isEqualTo("done");

    // home.chat.tool fanOut 은 숨김 도구까지 6건 모두 전달되고, 각 payload 에 correlationId 가 병합돼야 한다.
    @SuppressWarnings("unchecked")
    ArgumentCaptor<Map<String, Object>> toolPayloadCaptor = ArgumentCaptor.forClass(Map.class);
    verify(sseRegistry, org.mockito.Mockito.times(6))
        .fanOut(eq(Set.of(uid)), eq("home.chat.tool"), toolPayloadCaptor.capture());
    assertThat(toolPayloadCaptor.getAllValues())
        .allSatisfy(p -> assertThat(p).containsKey("correlationId"));
    assertThat(toolPayloadCaptor.getAllValues().get(0)).containsEntry("toolName", "respond_chat");
  }

  /**
   * 숨김 도구만 있는 스트림(respond_chat 단독)은 tool_calls 가 null 로 영속되는지 검증. steps 리스트가 비어 있으면 serializeSteps
   * 가 null 을 반환한다.
   */
  @Test
  void 숨김_도구만_있으면_tool_calls_는_null_로_영속() throws Exception {
    long uid = user("toolnull" + System.nanoTime());
    stubAssistant();

    doAnswer(
            inv -> {
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              java.util.function.Consumer<tools.jackson.databind.JsonNode> onTool =
                  inv.getArgument(6);

              // 숨김 도구만
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"start\",\"seq\":1,\"toolName\":\"respond_chat\","
                          + "\"args\":{\"response\":\"안녕\"}}"));
              onTool.accept(
                  objectMapper.readTree(
                      "{\"phase\":\"result\",\"seq\":1,\"toolName\":\"respond_chat\","
                          + "\"isError\":false}"));

              onDone.accept("안녕하세요", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    composeService.startChat(uid, null, "안녕");

    List<HomeSessionSummary> summaries = sessionService.list(uid, null, 10).items();
    UUID sid = summaries.get(0).id();
    List<HomeMessageResponse> msgs = sessionService.getMessages(uid, sid);
    HomeMessageResponse assistant = msgs.get(1);

    // 숨김 도구만 → tool_calls null
    assertThat(assistant.toolCalls()).isNull();
  }

  // ── WP-158: 표시 블록 순서(content_blocks) 영속 ───────────────────────────────

  /** 스트림 시나리오 — composeStream 콜백(delta/progress/tool)을 받아 이벤트를 흘린 뒤 최종 fullText 를 돌려준다. */
  @FunctionalInterface
  private interface StreamScript {
    String run(Consumer<String> delta, Consumer<String> progress, ToolEmitter tool)
        throws Exception;
  }

  /** 도구 이벤트 발행 헬퍼 — phase/seq/toolName(+args JSON, null 이면 생략) 으로 tool 노드를 만든다. */
  @FunctionalInterface
  private interface ToolEmitter {
    void emit(String phase, int seq, String toolName, String argsJson) throws Exception;
  }

  /** 시나리오를 돌려 영속된 ASSISTANT 메시지를 돌려준다. */
  private HomeMessageResponse assistantAfter(StreamScript script) throws Exception {
    long uid = user("blocks" + System.nanoTime());
    stubAssistant();
    doAnswer(
            inv -> {
              Consumer<String> onDelta = inv.getArgument(1);
              BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              Consumer<String> onProgress = inv.getArgument(4);
              Consumer<JsonNode> onTool = inv.getArgument(6);
              ToolEmitter tool =
                  (phase, seq, name, args) -> {
                    ObjectNode node =
                        objectMapper
                            .createObjectNode()
                            .put("phase", phase)
                            .put("seq", seq)
                            .put("toolName", name);
                    if (args != null) node.set("args", objectMapper.readTree(args));
                    onTool.accept(node);
                  };
              onDone.accept(script.run(onDelta, onProgress, tool), null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());
    composeService.startChat(uid, null, "질문");
    UUID sid = sessionService.list(uid, null, 10).items().get(0).id();
    return sessionService.getMessages(uid, sid).get(1);
  }

  @Test
  void 도구와_텍스트가_번갈아_오면_도착순_블록으로_영속() throws Exception {
    HomeMessageResponse a =
        assistantAfter(
            (delta, progress, tool) -> {
              tool.emit("start", 1, "get_issue_detail", "{\"issueKey\":\"EX-1\"}");
              tool.emit("result", 1, "get_issue_detail", null);
              delta.accept("확인했어요. ");
              delta.accept("바꿀게요.");
              tool.emit("start", 2, "update_issue", "{\"issueKey\":\"EX-1\"}");
              tool.emit("start", 3, "respond_chat", "{}"); // 숨김 도구 — 블록을 만들지 않는다
              tool.emit("result", 2, "update_issue", null);
              delta.accept("변경했어요.");
              return "확인했어요. 바꿀게요.변경했어요.";
            });

    assertThat(a.contentBlocks())
        .isEqualTo(
            objectMapper.readTree(
                "[{\"kind\":\"tools\",\"stepStart\":0},{\"kind\":\"text\",\"textStart\":0},"
                    + "{\"kind\":\"tools\",\"stepStart\":1},{\"kind\":\"text\",\"textStart\":12}]"));
    assertThat(a.toolCalls()).hasSize(2);
  }

  @Test
  void show_도구는_위젯_블록으로_영속() throws Exception {
    HomeMessageResponse a =
        assistantAfter(
            (delta, progress, tool) -> {
              delta.accept("목록이에요");
              tool.emit(
                  "start",
                  1,
                  "mcp__workplace__show_issue_list",
                  "{\"params\":{\"assignee\":\"me\"},\"layout\":{\"w\":2}}");
              return "목록이에요";
            });

    assertThat(a.contentBlocks())
        .isEqualTo(
            objectMapper.readTree(
                "[{\"kind\":\"text\",\"textStart\":0},{\"kind\":\"widget\",\"widget\":"
                    + "{\"type\":\"issue_list\",\"params\":{\"assignee\":\"me\"},\"layout\":{\"w\":2}}}]"));
  }

  /**
   * 위임 답은 라우터 안내 문장 뒤에 delta 로 오지만 본문에는 위임 답만 저장된다 — 안내 문장 길이만큼 오프셋을 당기고, 안내 문장에만 해당하던 text 블록은
   * 버리며, 그 결과 붙은 tools 그룹은 하나로 합친다.
   */
  @Test
  void 위임_답이면_라우터_안내문장을_빼고_본문_기준으로_블록을_보정() throws Exception {
    HomeMessageResponse a =
        assistantAfter(
            (delta, progress, tool) -> {
              progress.accept("이슈 전문가에게 위임 중");
              delta.accept("확인해 볼게요. ");
              tool.emit("start", 1, "update_issue", "{\"issueKey\":\"EX-2\"}");
              delta.accept("상태를 바꿨어요.");
              return "상태를 바꿨어요.";
            });

    assertThat(a.content()).isEqualTo("상태를 바꿨어요.");
    assertThat(a.contentBlocks())
        .isEqualTo(
            objectMapper.readTree(
                "[{\"kind\":\"tools\",\"stepStart\":0},{\"kind\":\"text\",\"textStart\":0}]"));
    assertThat(a.toolCalls()).hasSize(2);
  }

  @Test
  void 본문이_스트리밍_텍스트와_어긋나면_블록은_null_로_영속() throws Exception {
    HomeMessageResponse a =
        assistantAfter(
            (delta, progress, tool) -> {
              tool.emit("start", 1, "update_issue", "{}");
              delta.accept("스트리밍 텍스트");
              return "전혀 다른 본문";
            });

    assertThat(a.contentBlocks()).isNull();
    assertThat(a.toolCalls()).hasSize(1);
  }

  /** 기존 세션의 최근 메시지를 recentContext 로 전달하는지 검증. */
  @Test
  void 기존_세션의_최근메시지를_recentContext_로_전달_현재query_제외() throws Exception {
    long uid = user("ctx" + System.nanoTime());
    var s = sessionService.create(uid);
    // 사전 대화 1턴 적재.
    sessionService.appendMessage(uid, s.id(), "USER", "내 담당 보여줘", null, null, null);
    sessionService.appendMessage(
        uid,
        s.id(),
        "ASSISTANT",
        "내 담당이에요",
        "[{\"type\":\"issue_list\",\"params\":{\"assignee\":\"me\"}}]",
        null,
        null);
    stubAssistant();

    doAnswer(
            inv -> {
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("HIGH 만 추렸어요", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    composeService.startChat(uid, s.id(), "그 중 HIGH 만");

    ArgumentCaptor<ChatRequest> captor = ArgumentCaptor.forClass(ChatRequest.class);
    verify(chatClient).composeStream(captor.capture(), any(), any(), any(), any(), any(), any());
    ChatRequest sent = captor.getValue();
    assertThat(sent.query()).isEqualTo("그 중 HIGH 만");
    // recentContext: 직전 2개(USER/ASSISTANT) 텍스트만, 현재 query 는 미포함.
    assertThat(sent.recentContext()).extracting("content").containsExactly("내 담당 보여줘", "내 담당이에요");
  }

  /**
   * #843 + WP-232: 확인카드 결과(ACTION_*) 행은 토큰 예산 안에서 대화와 함께 순서대로 실린다 — 메시지 개수 한도가 없어졌으므로 이전 대화도 밀려나지
   * 않는다.
   */
  @Test
  void 확인카드_결과행은_예산_안에서_대화와_함께_순서대로_실린다() throws Exception {
    long uid = user("ctxa" + System.nanoTime());
    var s = sessionService.create(uid);
    for (int i = 1; i <= 4; i++) {
      sessionService.appendMessage(uid, s.id(), "USER", "질문" + i, null, null, null);
      sessionService.appendMessage(uid, s.id(), "ASSISTANT", "답" + i, null, null, null);
    }
    for (int i = 1; i <= 3; i++) {
      sessionService.appendActionResult(uid, s.id(), "ACTION_DONE", "승인 완료: 카드" + i);
    }
    stubAssistant();
    doAnswer(
            inv -> {
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("네", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    composeService.startChat(uid, s.id(), "다음");

    ArgumentCaptor<ChatRequest> captor = ArgumentCaptor.forClass(ChatRequest.class);
    verify(chatClient).composeStream(captor.capture(), any(), any(), any(), any(), any(), any());
    // 기본 예산(128k) 안이라 대화 8개 + 결과 3줄 전부가 순서대로 실리고 요약은 없다.
    assertThat(captor.getValue().recentContext())
        .extracting("content")
        .containsExactly(
            "질문1",
            "답1",
            "질문2",
            "답2",
            "질문3",
            "답3",
            "질문4",
            "답4",
            "승인 완료: 카드1",
            "승인 완료: 카드2",
            "승인 완료: 카드3");
    assertThat(captor.getValue().contextSummary()).isNull();
  }

  /**
   * #456: compose 가 ai-agent 로 보내는 ChatRequest 의 timeoutMs 가 compose 하한(180s)으로 상향되는지 검증.
   *
   * <p>옛 비서 기본 timeoutMs 는 60s 였는데, Global Chat 은 다중 도메인 위임으로 60s 를 종종 초과한다. compose 경로는 하한을 적용해
   * ≥180s 를 전달해야 한다. 상수 비교가 아닌 실제 전송된 요청 본문을 캡처해 검증한다.
   */
  @Test
  void compose_요청_timeoutMs_를_180s_하한으로_상향한다() throws Exception {
    long uid = user("timeoutfloor" + System.nanoTime());
    // 기본 비서 사양(상한은 사양이 아니라 상한 표 AI_CHAT 이 정한다 — WP-2111).
    stubAssistant();

    doAnswer(
            inv -> {
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("처리했어요", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    composeService.startChat(uid, null, "오늘 일정 확인 + 메일도");

    // 전송된 ChatRequest 를 캡처해 timeoutMs 가 하한(180_000)으로 상향됐는지 검증.
    ArgumentCaptor<ChatRequest> reqCaptor = ArgumentCaptor.forClass(ChatRequest.class);
    verify(chatClient).composeStream(reqCaptor.capture(), any(), any(), any(), any(), any(), any());
    assertThat(reqCaptor.getValue().timeoutMs()).isEqualTo(180_000);
  }

  /**
   * compose 가 보내는 ChatRequest 의 maxTurns 가 compose 하한(50)으로 상향되는지 검증. 공유 기본값 8 로는 다중 조회 질문이 턴 한도에
   * 걸려 "오류로 중단됨"이 됐다(운영 실측). 실제 전송된 요청 본문을 캡처해 검증한다.
   */
  @Test
  void compose_요청_maxTurns_를_50_하한으로_상향한다() throws Exception {
    long uid = user("turnfloor" + System.nanoTime());
    // 기본 비서: maxTurns=8 (공유 기본값).
    stubAssistant();

    doAnswer(
            inv -> {
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("처리했어요", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    composeService.startChat(uid, null, "어제~오늘 완료된 이슈 에픽 중심으로");

    ArgumentCaptor<ChatRequest> reqCaptor = ArgumentCaptor.forClass(ChatRequest.class);
    verify(chatClient).composeStream(reqCaptor.capture(), any(), any(), any(), any(), any(), any());
    assertThat(reqCaptor.getValue().maxTurns()).isEqualTo(50);
  }

  /**
   * pending_action 콜백이 raw 배열이 아니라 { correlationId, actions } 봉투로 fanOut 되는지 검증(공통 payload 봉투 규약,
   * #593).
   */
  @Test
  void pending_action_은_correlationId_actions_봉투로_fanOut() throws Exception {
    long uid = user("pendingenv" + System.nanoTime());
    stubAssistant();

    JsonNode proposal =
        objectMapper.readTree(
            "[{\"actionType\":\"calendar.create_event\",\"summary\":\"내일 10시\",\"params\":{}}]");
    doAnswer(
            inv -> {
              java.util.function.Consumer<JsonNode> onPending = inv.getArgument(5);
              onPending.accept(proposal);
              java.util.function.BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("제안했어요", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    String correlationId = composeService.startChat(uid, null, "내일 10시 회의 잡아줘").correlationId();

    @SuppressWarnings("unchecked")
    ArgumentCaptor<Map<String, Object>> payloadCaptor = ArgumentCaptor.forClass(Map.class);
    verify(sseRegistry)
        .fanOut(eq(Set.of(uid)), eq("home.chat.pending_action"), payloadCaptor.capture());
    Map<String, Object> payload = payloadCaptor.getValue();
    assertThat(payload).containsEntry("correlationId", correlationId);
    assertThat(payload).containsKey("actions");
    @SuppressWarnings("unchecked")
    List<Object> actions = (List<Object>) payload.get("actions");
    assertThat(actions).hasSize(1);
  }

  /**
   * agent.composeStream 이 (인터럽트 아닌) 진짜 예외를 던지면 home.chat.error(message 포함, cancelled 없음)로 fanOut.
   */
  @Test
  void agent가_진짜예외를_던지면_home_chat_error_fanOut() throws Exception {
    long uid = user("agenterr" + System.nanoTime());
    stubAssistant();

    org.mockito.Mockito.doThrow(new RuntimeException("ai-agent 응답 실패"))
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    String correlationId = composeService.startChat(uid, null, "안녕").correlationId();

    @SuppressWarnings("unchecked")
    ArgumentCaptor<Map<String, Object>> payloadCaptor = ArgumentCaptor.forClass(Map.class);
    verify(sseRegistry).fanOut(eq(Set.of(uid)), eq("home.chat.error"), payloadCaptor.capture());
    assertThat(payloadCaptor.getValue())
        .containsEntry("correlationId", correlationId)
        .containsEntry("message", "ai-agent 응답 실패");
  }

  /**
   * WP-2108: 채팅 중 ai-agent 가 사용 한도로 실패하면 그 자격을 대기로 적고 home.chat.error 를 한도 문구로 끝낸다. (대기 중 다음 시작의
   * 503 은 AssistantLimitWaitHttpTest 가 실제 해석기로 검증한다.)
   */
  @Test
  void 채팅중_한도면_자격을_대기로_적고_한도문구로_끝낸다() throws Exception {
    LimitWaitFixtures fixtures = new LimitWaitFixtures(txManager, dsl, credentialRepo);
    try {
      var f = fixtures.create();
      long uid = user("limit" + System.nanoTime());
      doReturn(f.spec()).when(assistantResolver).resolve(anyLong());
      java.time.Instant resets = java.time.Instant.now().plus(java.time.Duration.ofHours(2));
      doAnswer(
              inv -> {
                Consumer<AiAgentChatClient.ChatError> onError = inv.getArgument(3);
                onError.accept(
                    new AiAgentChatClient.ChatError(
                        "AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.", "PROVIDER_LIMIT", resets.toString()));
                return null;
              })
          .when(chatClient)
          .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

      TenantContext.set(1L);
      composeService.startChat(uid, null, "안녕");

      @SuppressWarnings("unchecked")
      ArgumentCaptor<Map<String, Object>> payload = ArgumentCaptor.forClass(Map.class);
      verify(sseRegistry).fanOut(eq(Set.of(uid)), eq("home.chat.error"), payload.capture());
      java.time.Instant until = waitService.activeUntil(f.credentialId()).orElseThrow();
      // DB(timestamptz)는 µs 로 반올림해 저장하므로 나노초 꼬리에 따라 1µs 차이가 날 수 있다 — 1µs 안이면 같은 시각으로 본다.
      assertThat(until)
          .isCloseTo(
              resets,
              org.assertj.core.api.Assertions.within(1, java.time.temporal.ChronoUnit.MICROS));
      assertThat(payload.getValue().get("message"))
          .isEqualTo(AssistantLimitWaitService.waitingMessage(until, java.time.Instant.now()));
    } finally {
      TenantContext.clear();
      fixtures.cleanup();
    }
  }

  /**
   * 취소(cancelChat)로 펌프 스레드가 인터럽트될 때 — 실제 인터럽트 시 JDK HttpClient 블로킹 read 가 던지는 예외를 흉내 내 재현한다.
   * home.chat.cancelled{reason:user} 로만 fanOut 되고 home.chat.error 는 나가지 않는지 검증한다.
   */
  @Test
  void cancelChat_으로_인터럽트되면_home_chat_cancelled_fanOut() throws Exception {
    // 펌프가 스텁 안에서 붙잡혀 있어야 취소할 수 있다 — 이 테스트만 비동기 실행기로 되돌린다.
    inlinePump.close();
    long uid = user("cancel" + System.nanoTime());
    stubAssistant();

    CountDownLatch started = new CountDownLatch(1);
    doAnswer(
            inv -> {
              started.countDown();
              try {
                Thread.sleep(HomeChatPumpTestSupport.CANCEL_HOLD_LIMIT.toMillis());
              } catch (InterruptedException ie) {
                throw new java.io.UncheckedIOException(new java.io.IOException(ie));
              }
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    String correlationId = composeService.startChat(uid, null, "안녕").correlationId();
    HomeChatPumpTestSupport.awaitPump(started);

    composeService.cancelChat(correlationId, uid);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<Map<String, Object>> payloadCaptor = ArgumentCaptor.forClass(Map.class);
    verify(
            sseRegistry,
            org.mockito.Mockito.timeout(HomeChatPumpTestSupport.PUMP_WAIT_LIMIT.toMillis()))
        .fanOut(eq(Set.of(uid)), eq("home.chat.cancelled"), payloadCaptor.capture());
    assertThat(payloadCaptor.getValue())
        .containsEntry("correlationId", correlationId)
        .containsEntry("reason", "user");
    verify(sseRegistry, org.mockito.Mockito.never())
        .fanOut(eq(Set.of(uid)), eq("home.chat.error"), any());
  }

  /**
   * forUser(userId) 로 거른 스텁이 다른 사용자 호출을 가로채지 않는지 본다(WP-1918). A 용 스텁이 B 의 startChat 호출을 받지 않는 것을
   * 지킨다. A 스텁을 마지막에 등록하므로 거르기 없는 any() 였다면 B 호출을 가로채 실패한다.
   */
  @Test
  void userId_로_거른_스텁은_다른_사용자_호출을_가로채지_않는다() throws Exception {
    long a = user("lateA" + System.nanoTime());
    long b = user("lateB" + System.nanoTime());
    stubAssistant();
    AtomicInteger aCalls = new AtomicInteger();
    AtomicInteger bCalls = new AtomicInteger();
    // B 도 자기 스텁으로 즉시 끝낸다 — Mockito 기본 no-op 에 펌프 종료를 맡기지 않는다.
    doAnswer(
            inv -> {
              bCalls.incrementAndGet();
              BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("B 응답", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(b), any(), any(), any(), any(), any(), any());

    // A 스텁은 마지막에 등록한다 — Mockito 는 마지막에 맞는 스텁을 쓰므로, 거르기가 없으면 B 호출을 가로채 실패한다.
    doAnswer(
            inv -> {
              aCalls.incrementAndGet();
              BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("A 응답", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(a), any(), any(), any(), any(), any(), any());
    composeService.startChat(b, null, "B 질문");

    assertThat(aCalls.get()).isZero();
    assertThat(bCalls.get()).isEqualTo(1);
    assertThat(registry.active(b, HomeChatService.scope())).isEmpty();
  }

  /** cancelChat 은 존재하지 않는 correlationId 에 대해 레지스트리의 예외 정책을 그대로 따른다(위임 확인). */
  @Test
  void cancelChat_은_존재하지_않는_correlationId_면_예외() {
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> composeService.cancelChat("no-such-id", 1L))
        .isInstanceOf(RuntimeException.class);
  }
}
