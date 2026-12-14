package com.workplace.agentruntime.screen;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.agentruntime.realtime.RunnerSseRegistry;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;
import tools.jackson.databind.ObjectMapper;

/**
 * 브라우저 → runner 텍스트 프레임 허용 목록 단위 검증(WP-2826) — 칸 고르기 {@code pane} 은 그대로 runner 로 넘기고, 계약에 없는 종류는
 * runner 에 닿지 않게 버리는지 본다. DB 없이 메모리 저장소({@link InMemoryAgentScreenRoutes})와 가짜 소켓을 쓴다.
 */
class AgentScreenRelayBrowserFrameTest {

  private static final long TENANT = 1L;
  private static final long AGENT = 2L;

  private AgentScreenRelay relay;

  @BeforeEach
  void setUp() {
    relay =
        new AgentScreenRelay(
            mock(RunnerSseRegistry.class),
            new InMemoryAgentScreenRoutes(),
            new AgentScreenPod("127.0.0.1", 6060),
            new ObjectMapper());
    relay.setService(mock(AgentScreenService.class));
    relay.stopTimerForTest();
  }

  @AfterEach
  void tearDown() {
    relay.shutdown();
  }

  private static WebSocketSession socket() {
    WebSocketSession s = mock(WebSocketSession.class);
    when(s.isOpen()).thenReturn(true);
    when(s.getId()).thenReturn(UUID.randomUUID().toString());
    return s;
  }

  /** 가짜 소켓이 받은 텍스트 프레임들. */
  private static List<String> textsSentTo(WebSocketSession s) throws Exception {
    @SuppressWarnings("unchecked")
    ArgumentCaptor<WebSocketMessage<?>> captor = ArgumentCaptor.forClass(WebSocketMessage.class);
    verify(s, atLeast(0)).sendMessage(captor.capture());
    return captor.getAllValues().stream()
        .filter(TextMessage.class::isInstance)
        .map(m -> ((TextMessage) m).getPayload())
        .toList();
  }

  /** 브라우저·runner 소켓이 모두 붙은 화면을 만들고 runner 소켓을 돌려준다. */
  private WebSocketSession pairedRunner(UUID id) {
    assertThat(relay.reserve(id, TENANT, AGENT, 3L, 4L, Instant.now().plusSeconds(600), "hash"))
        .isTrue();
    WebSocketSession runner = socket();
    relay.attachBrowser(id, socket(), false);
    relay.attachRunner(id, runner, false);
    return runner;
  }

  /** 칸 고르기는 runner 로 같은 payload 그대로 넘어간다. */
  @Test
  void paneFrame_isForwardedToRunner() throws Exception {
    UUID id = UUID.randomUUID();
    WebSocketSession runner = pairedRunner(id);

    relay.fromBrowserText(id, new TextMessage("{\"type\":\"pane\",\"id\":\"%2\"}"));

    assertThat(textsSentTo(runner)).contains("{\"type\":\"pane\",\"id\":\"%2\"}");
  }

  /** 계약에 없는 종류는 runner 로 넘기지 않는다 — 터미널에 닿지 않게. */
  @Test
  void unknownFrame_isDropped() throws Exception {
    UUID id = UUID.randomUUID();
    WebSocketSession runner = pairedRunner(id);

    relay.fromBrowserText(id, new TextMessage("{\"type\":\"exec\",\"cmd\":\"x\"}"));

    assertThat(textsSentTo(runner)).noneMatch(t -> t.contains("\"exec\""));
    verify(runner, never()).sendMessage(any(TextMessage.class));
  }
}
