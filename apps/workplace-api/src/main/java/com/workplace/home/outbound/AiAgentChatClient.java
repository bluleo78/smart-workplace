package com.workplace.home.outbound;

import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.context.AiRunHeader;
import com.workplace.airun.outbound.AiRunFailures;
import com.workplace.airun.service.AiRunRecorder;
import com.workplace.global.json.JsonMappers;
import com.workplace.global.outbound.AiAgentProperties;
import com.workplace.global.outbound.InternalHttp;
import com.workplace.global.outbound.ProviderLimitSignal;
import com.workplace.home.outbound.ChatMessages.ChatRequest;
import java.io.InterruptedIOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.stream.Stream;
import lombok.extern.slf4j.Slf4j;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.MissingNode;

/**
 * ai-agent {@code POST /ai/chat} SSE 를 JDK {@link HttpClient} 로 스트리밍 소비한다 (B2).
 *
 * <p>WikiAiAgentStreamClient 와 동일한 패턴을 사용한다. webflux/WebClient 미사용.
 *
 * <p>{@link HttpResponse.BodyHandlers#ofLines()} 는 {@code send()} 가 헤더 수신 즉시 반환하고 본문 {@code
 * Stream<String>} 을 lazy 하게 라인 단위로 흘려보낸다 → 토큰이 도착하는 즉시 콜백한다(버퍼링 없음).
 *
 * <ul>
 *   <li>인증: Authorization: Internal {token}
 *   <li>스트리밍 소비 메서드이므로 실패는 던지지 않고 모두 {@code onError} 콜백으로 흘린다(503 home_composer_not_configured·기타
 *       IO/4xx/5xx 동일). 호출자가 SSE error 이벤트로 변환한다.
 * </ul>
 */
@Slf4j
public class AiAgentChatClient {

  /**
   * done 콜백(WP-139) — fullText·widgets 에 답 출처(source, nullable: 구 ai-agent 는 보내지 않는다)를 더한다.
   * BiConsumer 를 확장해 2인자로 부르는 기존 호출부·테스트 목(inv.getArgument(2) 를 BiConsumer 로 쓰는 곳)이 그대로 동작한다(그때
   * source=null).
   */
  @FunctionalInterface
  public interface DoneHandler extends BiConsumer<String, JsonNode> {
    /** 완료 — source 는 subagent·limit_finalize·router_prose·widget·fallback 또는 null. */
    void accept(String fullText, JsonNode widgets, String source);

    /**
     * 완료 — webUrls 는 가드가 확인해 done 에 실어 보낸 웹 주소 배열 [{url, kind}] (WP-3238). 구 ai-agent 는 보내지 않으므로
     * 없거나 배열이 아니면 null. 기본 구현은 3인자로 위임해 기존 람다(3인자)가 그대로 동작한다 — 주소를 저장하려는 쪽만 이 메서드를 오버라이드한다.
     */
    default void accept(String fullText, JsonNode widgets, String source, JsonNode webUrls) {
      accept(fullText, widgets, source);
    }

    @Override
    default void accept(String fullText, JsonNode widgets) {
      accept(fullText, widgets, null);
    }
  }

  /** 요청 전체 타임아웃의 하한 — SseEmitter 타임아웃(300s)과 정렬. 표의 AI_CHAT 읽기 상한이 더 크면 그 값을 쓴다. */
  private static final Duration MIN_REQUEST_TIMEOUT = Duration.ofSeconds(300);

  /** 연결 타임아웃 — 에이전트가 떠 있지 않을 때 빠르게 실패. */
  private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(10);

  private final HttpClient http;

  /** 요청 전체 타임아웃 — max(300s, AI_CHAT 실행 상한 + 여유). 덮어쓴 상한이 잘리지 않게 한다(WP-2111). */
  private final Duration requestTimeout;

  private final AiAgentProperties props;

  /** 호출 전 실패(연결 거부·시간 초과·5xx)를 AI 처리 기록으로 남기는 기록기 (WP-1829). */
  private final AiRunRecorder aiRunRecorder;

  private static final ObjectMapper MAPPER = JsonMappers.JACKSON2;

  /** 프로덕션 생성자 — props 에서 baseUrl/internalToken 을 읽는다. */
  public AiAgentChatClient(
      AiAgentProperties props, AiRunRecorder aiRunRecorder, AiCallTimeouts timeouts) {
    this.props = props;
    this.requestTimeout = requestTimeout(timeouts);
    this.aiRunRecorder = aiRunRecorder;
    // HTTP/1.1 고정 — InternalHttp 참조
    this.http = InternalHttp.httpClientBuilder().connectTimeout(CONNECT_TIMEOUT).build();
  }

  /** 테스트용 — HttpClient 주입(로컬 HttpServer 스텁 대상). */
  AiAgentChatClient(AiAgentProperties props, HttpClient http, AiRunRecorder aiRunRecorder) {
    this.props = props;
    this.requestTimeout = requestTimeout(AiCallTimeouts.defaults());
    this.aiRunRecorder = aiRunRecorder;
    this.http = http;
  }

  /** 요청 전체 타임아웃 계산 — 하한 300s 와 AI_CHAT 읽기 상한 중 큰 값. */
  public static Duration requestTimeout(AiCallTimeouts timeouts) {
    return timeouts.readTimeoutAtLeast(MIN_REQUEST_TIMEOUT, AiCall.AI_CHAT);
  }

  /**
   * ai-agent SSE 를 소비한다.
   *
   * <ul>
   *   <li>{@code event: delta} 의 text 토큰 → {@code onDelta}
   *   <li>{@code event: done} 의 fullText/widgets → {@code onDone}
   *   <li>{@code event: error} 또는 비200 응답 → {@code onError} 콜백 후 정상 반환(호출자가 SSE error 전송)
   *   <li>{@code event: progress} 의 label 문자열 → {@code onProgress} (중간 이벤트, 루프 계속)
   *   <li>{@code event: pending_action} 의 raw JSON → {@code onPendingAction} (중간 이벤트, 루프 계속)
   *   <li>{@code event: tool} 의 raw JSON → {@code onTool} (도구 호출 라이브 이벤트, 루프 계속)
   * </ul>
   *
   * @param request 직렬화될 에이전트 요청 본문
   * @param onDelta delta 텍스트 토큰 콜백
   * @param onDone done 이벤트 콜백 — fullText, widgets(nullable), source(nullable, WP-139)
   * @param onError 오류 콜백 — 사용자에게 보일 문구와, 사용 한도 실패면 reason(PROVIDER_LIMIT)·resetsAt(WP-2108)
   * @param onProgress 위임 진행 라벨 콜백 (#333 M2)
   * @param onPendingAction 확인 카드 제안 객체 콜백, raw JsonNode (#333 M2)
   * @param onTool 도구 호출 이벤트 콜백, raw JsonNode({seq, phase, toolName, args?, isError?})
   */
  public void composeStream(
      ChatRequest request,
      Consumer<String> onDelta,
      DoneHandler onDone,
      Consumer<ChatError> onError,
      Consumer<String> onProgress,
      Consumer<JsonNode> onPendingAction,
      Consumer<JsonNode> onTool)
      throws Exception {
    try {
      // X-AI-Run: 호출마다 새 runId — ai-agent 기록과 API 의 실패 기록이 같은 runId 로 합쳐진다(전송·5xx 기록은 send 가 한다,
      // WP-1829).
      HttpResponse<Stream<String>> resp =
          AiRunFailures.send(
              http,
              aiRunRecorder,
              "/ai/chat",
              aiRun ->
                  HttpRequest.newBuilder()
                      .uri(URI.create(props.baseUrl() + "/ai/chat"))
                      .timeout(requestTimeout)
                      .header("Authorization", "Internal " + props.internalToken())
                      .header("Content-Type", "application/json")
                      .header("Accept", "text/event-stream")
                      .header(AiRunHeader.NAME, aiRun)
                      .POST(HttpRequest.BodyPublishers.ofString(MAPPER.writeValueAsString(request)))
                      .build());

      // 에러 본문을 SSE 로 오인 파싱하지 않도록 상태코드 먼저 검사.
      if (resp.statusCode() != 200) {
        // 503 home_composer_not_configured: 사용자에게 명확한 사유 메시지 제공.
        // 본문을 읽어야 하므로 라인 스트림을 한번만 소비한다.
        String body;
        try (Stream<String> lines = resp.body()) {
          body = lines.reduce("", (a, b) -> a + b);
        }
        if (resp.statusCode() == 503 && body.contains("home_composer_not_configured")) {
          log.error("ai-agent home composer 미설정: {}", body);
          // 스트리밍 소비 경로이므로 예외를 던지지 않고 onError 로 흘린다 — 호출자가 SSE error 로 변환한다.
          onError.accept(ChatError.plain(HOME_COMPOSER_NOT_CONFIGURED));
          return;
        }
        log.error("ai-agent chat 비정상 상태: {} body={}", resp.statusCode(), body);
        // WP-2108: 503 + reason=PROVIDER_LIMIT 이면 한도 실패로 표시한다 — 호출자가 그 비서 자격을 대기에 건다.
        onError.accept(
            resp.statusCode() == 503 ? limitOrPlain(body) : ChatError.plain(GENERIC_ERROR));
        return;
      }

      // try-with-resources 로 본문 스트림(=커넥션)을 반드시 닫는다.
      try (Stream<String> lines = resp.body()) {
        String event = "message";
        for (String line : (Iterable<String>) lines::iterator) {
          // 취소(Future.cancel(true)) 시 인터럽트로 빠르게 빠져나간다.
          if (Thread.currentThread().isInterrupted()) {
            break;
          }
          if (line.isEmpty()) {
            event = "message"; // 빈 줄 = 이벤트 경계
            continue;
          }
          if (line.startsWith("event:")) {
            event = line.substring("event:".length()).trim();
          } else if (line.startsWith("data:")) {
            String data = line.substring("data:".length()).trim();
            if ("progress".equals(event)) {
              // #333 M2: 위임 진행 라벨 — 중간 이벤트이므로 콜백 후 루프 계속(return X).
              String label = parseProgressLabel(data);
              if (label != null) {
                onProgress.accept(label);
              }
            } else if ("pending_action".equals(event)) {
              // #333 M2: 확인 카드용 제안 객체. 타입 계약은 confirm 엔드포인트가 소유하므로
              // 프록시는 raw JsonNode 로만 흘린다(widgets 와 동일 무계약 패스스루). 루프 계속.
              JsonNode node = parsePendingAction(data);
              if (node != null) {
                onPendingAction.accept(node);
              }
            } else if ("tool".equals(event)) {
              // 도구 호출 라이브 이벤트 — 상위로 패스스루(표시·누적용). 루프 계속.
              try {
                JsonNode node = MAPPER.readTree(data);
                if (node != null && onTool != null) {
                  onTool.accept(node);
                }
              } catch (Exception e) {
                // 파싱 실패는 무시(중간 이벤트이므로 스트림을 끊지 않음)
              }
            } else if ("delta".equals(event)) {
              String t = parseDeltaText(data);
              if (t != null) {
                onDelta.accept(t);
              }
            } else if ("done".equals(event)) {
              // done 이벤트: {fullText, widgets, source?, webUrls?} 를 한 번만 파싱해 콜백한다. source 는 WP-139
              // 에서 더한 필드라
              // 없으면 null 이다. 파싱에 실패하면 빈 노드로 보아 fullText 는 "", widgets·source 는 null 이 된다.
              JsonNode done = readTreeOrMissing(data);
              JsonNode fullText = done.path("fullText");
              JsonNode widgets = done.path("widgets");
              JsonNode source = done.path("source");
              // WP-3238: webUrls 는 배열일 때만 넘긴다 — 구 ai-agent(필드 없음)·이상한 모양(문자열·객체)은 null 로 다뤄 답 저장을
              // 막지 않는다.
              JsonNode webUrls = done.path("webUrls");
              onDone.accept(
                  fullText.isString() ? fullText.asString("") : "",
                  widgets.isMissingNode() || widgets.isNull() ? null : widgets,
                  source.isString() ? source.asString("") : null,
                  webUrls.isArray() ? webUrls : null);
              return;
            } else if ("error".equals(event)) {
              log.error("ai-agent home chat stream error: {}", data);
              // WP-2108: error 이벤트 data 의 reason=PROVIDER_LIMIT·resetsAt 를 함께 전한다.
              onError.accept(limitOrPlain(data));
              return;
            }
          }
        }
      }
      // 여기 도달 = done/error 이벤트 없이 본문 스트림이 끝난 경우. 두 트리거를 구분한다 (#347).
      // (1) 취소(SseEmitter 타임아웃·클라이언트 끊김 → Future.cancel(true) → 인터럽트로 루프 break):
      //     emitter 는 이미 정리됐으므로 콜백 없이 조용히 종료. onDone 을 부르면 닫힌 emitter 에
      //     쓰는 무의미한 동작일 뿐 아니라 빈 ASSISTANT 행을 세션에 영속시킨다.
      if (Thread.currentThread().isInterrupted()) {
        return;
      }
      // (2) 연결은 살아있는데 done 없이 EOF(에이전트 비정상 종료): ASSISTANT 영속 금지.
      //     onDone 을 부르지 않아 빈 행을 남기지 않고, onError 로 마감해 살아있는 emitter 가
      //     300s 타임아웃까지 매달리지 않게 한다.
      log.error("ai-agent home chat 스트림이 done 이벤트 없이 종료됨");
      onError.accept(ChatError.plain("AI 응답이 완료되지 않았습니다. 잠시 후 다시 시도해주세요."));

    } catch (Exception e) {
      // 취소(Future.cancel(true))로 인한 인터럽트는 onError 콜백으로 뭉뚱그리지 않고 그대로
      // 전파한다 — 호출자(HomeChatService)가 원인 체인을 검사해 cancelled 신호를 낼 수
      // 있어야 한다(WikiAiService/DriveOverviewService 와 동일 요구). 그 외 실제 오류(네트워크·
      // JSON 등)는 기존과 동일하게 onError 콜백으로 흡수한다.
      if (isInterruption(e)) {
        throw e;
      }
      log.error("ai-agent home chat 실패: {}", e.getMessage());
      onError.accept(ChatError.plain(GENERIC_ERROR));
    }
  }

  /**
   * 일반 실패 문구 — 한도 실패도 사용자에게는 이 문구가 기본이고, 한도 문구는 호출자가 대기 시각으로 만든다.
   *
   * <p>웹 chatTurns 의 USER_FACING_FAIL_REASONS 와 글자를 맞춘다(WP-2952) — 바꾸면 웹 화이트리스트도 함께 바꾼다.
   */
  private static final String GENERIC_ERROR = "AI 구성 요청에 실패했습니다. 잠시 후 다시 시도해주세요.";

  /**
   * 홈 컴포저 미설정(503 home_composer_not_configured) 안내 — 재시도가 아니라 관리자 문의가 안내다. 웹 chatTurns.ts
   * USER_FACING_FAIL_REASONS 가 이 글자를 그대로 맞춰 보므로 바꾸면 그쪽도 함께 바꾼다(WP-2952).
   */
  private static final String HOME_COMPOSER_NOT_CONFIGURED =
      "AI 홈 컴포저가 아직 설정되지 않았습니다. 관리자에게 문의해주세요.";

  /** 한도 실패를 알리는 reason 값(ai-agent 503·SSE error 공통). */
  private static final String REASON_LIMIT = ProviderLimitSignal.REASON;

  /**
   * 채팅 오류 — message 는 지금까지의 일반 문구, reason 은 한도 실패일 때만 {@code PROVIDER_LIMIT}, resetsAt 은 ai-agent 가
   * 읽은 풀리는 시각(ISO-8601, 모르면 null).
   */
  public record ChatError(String message, String reason, String resetsAt) {

    /** 한도가 아닌 일반 오류. */
    public static ChatError plain(String message) {
      return new ChatError(message, null, null);
    }

    /** 사용 한도 때문에 실패했는가. */
    public boolean isLimit() {
      return REASON_LIMIT.equals(reason);
    }
  }

  /** JSON 본문의 reason=PROVIDER_LIMIT 이면 한도 오류, 아니거나 JSON 이 아니면 일반 오류. */
  private ChatError limitOrPlain(String json) {
    JsonNode node = readTreeOrMissing(json);
    if (REASON_LIMIT.equals(node.path("reason").asString(""))) {
      JsonNode resets = node.path("resetsAt");
      return new ChatError(
          GENERIC_ERROR, REASON_LIMIT, resets.isString() ? resets.asString("") : null);
    }
    return ChatError.plain(GENERIC_ERROR);
  }

  /**
   * 예외 체인(cause chain)을 순회해 InterruptedException/InterruptedIOException 이 있는지 검사한다
   * (WikiAiService.isInterruption 과 동일 — 취소로 인한 인터럽트가 블로킹 read 를 통과할 때 여러 겹으로 감싸질 수 있어 최상위 타입만 보면
   * 놓친다).
   */
  private static boolean isInterruption(Throwable e) {
    for (Throwable cur = e; cur != null; cur = cur.getCause()) {
      if (cur instanceof InterruptedException || cur instanceof InterruptedIOException) {
        return true;
      }
    }
    return false;
  }

  /** {@code {"text":"..."}} 에서 text 추출. 형식이 다르면 null. */
  private String parseDeltaText(String data) {
    try {
      JsonNode node = MAPPER.readTree(data);
      JsonNode text = node.get("text");
      return (text != null && text.isString()) ? text.asString("") : null;
    } catch (Exception e) {
      return null; // 비JSON/파싱 실패는 무시
    }
  }

  /** JSON 파싱 — 비JSON·빈 값·파싱 실패는 MissingNode(어떤 필드를 path 로 물어도 비어 있다). */
  private JsonNode readTreeOrMissing(String data) {
    try {
      JsonNode node = MAPPER.readTree(data);
      return node != null ? node : MissingNode.getInstance();
    } catch (Exception e) {
      return MissingNode.getInstance();
    }
  }

  /** {@code {"label":"..."}} 에서 label 추출. 형식이 다르면 null. */
  private String parseProgressLabel(String data) {
    try {
      JsonNode node = MAPPER.readTree(data);
      JsonNode label = node.get("label");
      return (label != null && label.isString()) ? label.asString("") : null;
    } catch (Exception e) {
      return null;
    }
  }

  /**
   * #351: pending_action data 를 JsonNode 로 파싱. 단일 객체/배열 모두 허용.
   *
   * <ul>
   *   <li>배열: 비면 무시, 비지 않으면 ArrayNode 그대로 반환.
   *   <li>단일 객체(하위호환): actionType 필드가 있으면 길이 1 ArrayNode 로 래핑해 반환. 이후 프론트/실행기는 항상 배열 계약만 처리하면 된다.
   *   <li>파싱 실패 또는 알 수 없는 구조: null 반환.
   * </ul>
   */
  private JsonNode parsePendingAction(String data) {
    try {
      JsonNode node = MAPPER.readTree(data);
      if (node == null) return null;
      if (node.isArray()) {
        // 배열: 빈 배열은 무시. 원소 형태 검증은 프론트/실행기에 위임.
        return node.isEmpty() ? null : node;
      }
      // 하위호환: 단일 객체가 오면 길이 1 배열로 감싸 항상 배열 계약으로 중계.
      if (node.isObject() && node.has("actionType")) {
        return MAPPER.createArrayNode().add(node);
      }
      return null;
    } catch (Exception e) {
      return null;
    }
  }
}
