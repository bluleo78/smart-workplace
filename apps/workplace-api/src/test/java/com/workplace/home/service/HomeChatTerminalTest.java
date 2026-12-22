package com.workplace.home.service;

import static com.workplace.home.service.HomeChatPumpTestSupport.forUser;
import static com.workplace.jooq.Tables.HOME_MESSAGE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.groups.Tuple.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.realtime.StreamingGenerationRegistry;
import com.workplace.home.dto.HomeChatStartedResponse;
import com.workplace.home.dto.HomeMessageResponse;
import com.workplace.home.outbound.AiAgentChatClient;
import com.workplace.home.outbound.AiAgentSuggestionClient;
import com.workplace.support.ExternalClientMockedTestBase;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BiConsumer;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-190 홈 채팅 턴 종결 — 모든 home.chat 이벤트의 sessionId 봉투, 취소(cancelled{reason})·오류 종결의 부분 답변 저장
 * (STOPPED·FAILED), "영속 → 반납 → 이벤트" 순서. @Transactional 을 쓰지 않는다(펌프 스레드 커밋 필요) — 만든 사용자는 @AfterEach
 * 에서 회수(#512).
 */
class HomeChatTerminalTest extends ExternalClientMockedTestBase {

  @Autowired HomeChatService chatService;
  @Autowired HomeSessionService sessionService;
  @Autowired StreamingGenerationRegistry registry;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper om;
  @Autowired AiAgentChatClient chatClient;

  /** WP-139: 완료 턴마다 나가는 후속 질문 호출을 막는다 — 실제 ai-agent 가 없어 연결 거부 WARN 이 쌓이지 않게(기본 빈 목록). */
  @Autowired AiAgentSuggestionClient suggestionClient;

  @Autowired AssistantResolver assistantResolver;
  @Autowired SseRegistry sseRegistry;

  private final List<Long> users = new ArrayList<>();

  /** fanOut 을 (이벤트, payload) 로 모은다. */
  private final List<Map.Entry<String, Map<String, Object>>> events = new CopyOnWriteArrayList<>();

  /** 펌프를 호출 스레드에서 돌리는 핸들(WP-1918) — 취소·재진입 시나리오 테스트만 직접 닫아 비동기로 되돌린다. */
  private AutoCloseable inlinePump;

  @BeforeEach
  void captureEvents() {
    inlinePump = HomeChatPumpTestSupport.inline(chatService);
    when(assistantResolver.resolve(anyLong()))
        .thenReturn(new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8));
    doAnswer(
            inv -> {
              @SuppressWarnings("unchecked")
              Map<String, Object> p = (Map<String, Object>) inv.getArgument(2);
              events.add(Map.entry(inv.getArgument(1), p));
              return null;
            })
        .when(sseRegistry)
        .fanOut(any(), any(), any());
  }

  /** 슬롯이 모두 빠질 때까지 기다린 뒤 사용자를 회수한다 — 다음 테스트가 aiChatStreamExecutor 대기열 뒤에 서지 않게. */
  @AfterEach
  void cleanup() throws Exception {
    inlinePump.close();
    for (long u : users) awaitTrue(() -> registry.active(u, HomeChatService.scope()).isEmpty());
    if (!users.isEmpty()) dsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
  }

  private static void awaitTrue(BooleanSupplier cond) throws InterruptedException {
    long deadline = System.currentTimeMillis() + HomeChatPumpTestSupport.PUMP_WAIT_LIMIT.toMillis();
    while (!cond.getAsBoolean()) {
      if (System.currentTimeMillis() > deadline) throw new AssertionError("timeout");
      Thread.sleep(20);
    }
  }

  private long user() {
    String n = "term" + System.nanoTime();
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, n)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, n)
            .set(USER.EMAIL, n + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    users.add(id);
    return id;
  }

  private List<Map<String, Object>> payloads(String event) {
    return events.stream().filter(e -> e.getKey().equals(event)).map(Map.Entry::getValue).toList();
  }

  @Test
  void 모든_home_chat_이벤트에_sessionId_가_실린다() throws Exception {
    long uid = user();
    doAnswer(
            inv -> {
              Consumer<String> onDelta = inv.getArgument(1);
              BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              Consumer<String> onProgress = inv.getArgument(4);
              Consumer<JsonNode> onTool = inv.getArgument(6);
              onProgress.accept("캘린더 확인 중");
              onTool.accept(
                  om.readTree("{\"phase\":\"start\",\"seq\":1,\"toolName\":\"list_events\"}"));
              onTool.accept(
                  om.readTree("{\"phase\":\"result\",\"seq\":1,\"toolName\":\"list_events\"}"));
              onDelta.accept("일정 3건");
              onDone.accept("일정 3건", null);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    HomeChatStartedResponse r = chatService.startChat(uid, null, "오늘 일정");
    assertThat(payloads("home.chat.done")).isNotEmpty();

    assertThat(events)
        .extracting(Map.Entry::getKey)
        .contains("home.chat.progress", "home.chat.tool", "home.chat.delta", "home.chat.done");
    assertThat(events)
        .allSatisfy(
            e ->
                assertThat(e.getValue())
                    .containsEntry("sessionId", r.sessionId().toString())
                    .containsEntry("correlationId", r.correlationId()));
  }

  @Test
  void 오류로_끝나면_누적분을_FAILED_로_저장하고_error_를_보낸다() throws Exception {
    long uid = user();
    doAnswer(
            inv -> {
              Consumer<String> onDelta = inv.getArgument(1);
              Consumer<AiAgentChatClient.ChatError> onError = inv.getArgument(3);
              onDelta.accept("반쯤 쓴 답");
              onError.accept(AiAgentChatClient.ChatError.plain("AI 구성 요청에 실패했어요."));
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    HomeChatStartedResponse r = chatService.startChat(uid, null, "보고서");
    assertThat(payloads("home.chat.error")).isNotEmpty();

    assertThat(payloads("home.chat.error").get(0)).containsEntry("message", "AI 구성 요청에 실패했어요.");
    List<HomeMessageResponse> messages = sessionService.getMessages(uid, r.sessionId());
    assertThat(messages)
        .extracting(
            HomeMessageResponse::role, HomeMessageResponse::content, HomeMessageResponse::status)
        .containsExactly(tuple("USER", "보고서", "COMPLETE"), tuple("ASSISTANT", "반쯤 쓴 답", "FAILED"));
    // WP-55 CR3: 저장한 부분 답변 id — 웹이 다시 열지 않아도 이 턴의 메모리 결과 줄 되돌리기를 켠다.
    assertThat(payloads("home.chat.error").get(0)).containsEntry("messageId", messages.get(1).id());
  }

  /** 인터럽트로 줄 루프를 빠져나온 composeStream 은 콜백 없이 조용히 return 한다(R8) — 그 경로도 취소로 마감해야 한다. */
  @Test
  void 사용자_취소의_조용한_return_경로도_STOPPED_저장과_cancelled_user() throws Exception {
    // 펌프가 스텁 안에서 붙잡혀 있어야 취소할 수 있다 — 비동기 실행기로 되돌린다.
    inlinePump.close();
    long uid = user();
    CountDownLatch started = new CountDownLatch(1);
    doAnswer(
            inv -> {
              Consumer<String> onDelta = inv.getArgument(1);
              onDelta.accept("멈출 답 ");
              started.countDown();
              try {
                Thread.sleep(HomeChatPumpTestSupport.CANCEL_HOLD_LIMIT.toMillis());
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt(); // 실제 클라이언트처럼 플래그만 세우고 정상 return
              }
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    HomeChatStartedResponse r = chatService.startChat(uid, null, "길게 써줘");
    HomeChatPumpTestSupport.awaitPump(started);
    chatService.cancelChat(r.correlationId(), uid);
    awaitTrue(() -> !payloads("home.chat.cancelled").isEmpty());

    assertThat(payloads("home.chat.cancelled").get(0))
        .containsEntry("reason", "user")
        .containsEntry("sessionId", r.sessionId().toString());
    // 취소는 cancelled 로만 알린다 — error 는 보내지 않는다.
    assertThat(payloads("home.chat.error")).isEmpty();
    List<HomeMessageResponse> messages = sessionService.getMessages(uid, r.sessionId());
    assertThat(messages)
        .extracting(HomeMessageResponse::content, HomeMessageResponse::status)
        .containsExactly(tuple("길게 써줘", "COMPLETE"), tuple("멈출 답 ", "STOPPED"));
    // WP-55 CR3: 취소 종결에도 저장한 부분 답변 id 를 싣는다.
    assertThat(payloads("home.chat.cancelled").get(0))
        .containsEntry("messageId", messages.get(1).id());
  }

  @Test
  void 첫_글자_전에_취소되면_어시스턴트_메시지를_남기지_않는다() throws Exception {
    // 펌프가 스텁 안에서 붙잡혀 있어야 취소할 수 있다 — 비동기 실행기로 되돌린다.
    inlinePump.close();
    long uid = user();
    CountDownLatch started = new CountDownLatch(1);
    doAnswer(
            inv -> {
              started.countDown();
              try {
                Thread.sleep(HomeChatPumpTestSupport.CANCEL_HOLD_LIMIT.toMillis());
              } catch (InterruptedException e) {
                throw new java.io.UncheckedIOException(new java.io.IOException(e)); // 예외 경로
              }
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    HomeChatStartedResponse r = chatService.startChat(uid, null, "안녕");
    HomeChatPumpTestSupport.awaitPump(started);
    chatService.cancelChat(r.correlationId(), uid);
    awaitTrue(() -> !payloads("home.chat.cancelled").isEmpty());

    assertThat(sessionService.getMessages(uid, r.sessionId()))
        .extracting(HomeMessageResponse::role)
        .containsExactly("USER");
    // WP-55 CR3: 저장하지 않은 턴은 messageId 키가 null 로 온다(Map.of 였다면 NPE 로 종결 이벤트가 사라졌다).
    assertThat(payloads("home.chat.cancelled").get(0))
        .containsKey("messageId")
        .containsEntry("messageId", null);
  }

  /** R3: done 을 내보낼 때는 이미 슬롯이 비어 있어야 한다 — done 핸들러 안에서 같은 대화로 곧바로 다시 물어 결정적으로 검증한다. */
  @Test
  void done_발행_시점엔_이미_슬롯이_비어_같은_대화로_곧바로_다시_물을_수_있다() throws Exception {
    // 펌프가 도는 동안(done 핸들러 안에서) 두 번째 startChat 을 부르는 시나리오라 비동기 실행기를 쓴다.
    inlinePump.close();
    long uid = user();
    UUID sid = sessionService.create(uid).id();
    AtomicReference<String> outcome = new AtomicReference<>();
    AtomicBoolean tried = new AtomicBoolean(false);
    doAnswer(
            inv -> {
              if ("home.chat.done".equals(inv.getArgument(1)) && tried.compareAndSet(false, true)) {
                try {
                  chatService.startChat(uid, sid, "곧바로 다음 질문");
                  outcome.set("ok");
                } catch (Exception e) {
                  outcome.set(e.getClass().getSimpleName());
                }
              }
              return null;
            })
        .when(sseRegistry)
        .fanOut(any(), any(), any());
    doAnswer(
            inv -> {
              BiConsumer<String, JsonNode> onDone = inv.getArgument(2);
              onDone.accept("답", null);
              return null;
            })
        .doAnswer(inv -> null) // 두 번째 턴은 콜백 없이 끝난다(오류로 마감)
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());

    chatService.startChat(uid, sid, "첫 질문");
    awaitTrue(() -> outcome.get() != null);
    assertThat(outcome.get()).isEqualTo("ok");
  }

  /**
   * done 을 webUrls 와 함께 주는 스텁 — 4인자 DoneHandler(WP-3238). webUrlsJson 이 null 이면 구 ai-agent(필드 없음).
   */
  private void stubDoneWithWebUrls(long uid, String reply, String webUrlsJson) throws Exception {
    doAnswer(
            inv -> {
              AiAgentChatClient.DoneHandler onDone = inv.getArgument(2);
              JsonNode urls = webUrlsJson == null ? null : om.readTree(webUrlsJson);
              onDone.accept(reply, null, null, urls);
              return null;
            })
        .when(chatClient)
        .composeStream(forUser(uid), any(), any(), any(), any(), any(), any());
  }

  /** 세션의 ASSISTANT 메시지 web_urls 원문(JSON 문자열, 없으면 null). */
  private String assistantWebUrls(long uid, UUID sessionId) {
    long id =
        sessionService.getMessages(uid, sessionId).stream()
            .filter(m -> "ASSISTANT".equals(m.role()))
            .findFirst()
            .orElseThrow()
            .id();
    var v =
        dsl.select(HOME_MESSAGE.WEB_URLS)
            .from(HOME_MESSAGE)
            .where(HOME_MESSAGE.ID.eq(id))
            .fetchOne(0);
    return v == null ? null : v.toString();
  }

  @Test
  void 완료된_답의_web_urls_에_받은_주소를_저장한다() throws Exception {
    long uid = user();
    stubDoneWithWebUrls(uid, "답", "[{\"url\":\"https://a.example/x\",\"kind\":\"search\"}]");

    HomeChatStartedResponse r = chatService.startChat(uid, null, "검색해줘");

    JsonNode saved = om.readTree(assistantWebUrls(uid, r.sessionId()));
    assertThat(saved.get(0).get("url").asString()).isEqualTo("https://a.example/x");
    assertThat(saved.get(0).get("kind").asString()).isEqualTo("search");
  }

  @Test
  void webUrls_가_없으면_web_urls_는_null_이고_답은_저장된다() throws Exception {
    long uid = user();
    stubDoneWithWebUrls(uid, "구 ai-agent 답", null);

    HomeChatStartedResponse r = chatService.startChat(uid, null, "질문");

    assertThat(assistantWebUrls(uid, r.sessionId())).isNull();
    assertThat(sessionService.getMessages(uid, r.sessionId()))
        .extracting(HomeMessageResponse::role, HomeMessageResponse::content)
        .contains(tuple("ASSISTANT", "구 ai-agent 답"));
  }

  @Test
  void webUrls_가_빈_배열이면_web_urls_는_null_이다() throws Exception {
    long uid = user();
    stubDoneWithWebUrls(uid, "답", "[]");

    HomeChatStartedResponse r = chatService.startChat(uid, null, "질문");

    assertThat(assistantWebUrls(uid, r.sessionId())).isNull();
  }
}
