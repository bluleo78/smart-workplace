package com.workplace.home.service;

import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunScope;
import com.workplace.auth.service.AssistantLimitGuard;
import com.workplace.auth.service.AssistantLimitWaitService;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.auth.service.PersonalAssistantService;
import com.workplace.global.ai.SharedAiMemoryReader;
import com.workplace.global.ai.SharedMemories;
import com.workplace.global.exception.StreamingGenerationRejectedException;
import com.workplace.global.outbound.AiAgentProperties;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.realtime.StreamingGenerationRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.help.service.HelpGapRecorder;
import com.workplace.home.dto.AiScreenContext;
import com.workplace.home.dto.HomeChatActiveResponse;
import com.workplace.home.dto.HomeChatRequest;
import com.workplace.home.dto.HomeChatStartedResponse;
import com.workplace.home.exception.HomeChatConcurrencyLimitException;
import com.workplace.home.exception.HomeChatSessionBusyException;
import com.workplace.home.exception.HomeChatUnavailableException;
import com.workplace.home.outbound.AiAgentChatClient;
import com.workplace.home.outbound.ChatMessages.ChatAttachment;
import com.workplace.home.outbound.ChatMessages.ChatRequest;
import com.workplace.home.outbound.ChatMessages.CurrentSpace;
import com.workplace.user.service.AiPreferenceService;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.task.AsyncTaskExecutor;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 홈 채팅 오케스트레이션 (B2, #593 편입): 세션 ensure → 맥락 스냅샷(누적 요약 + 원문, WP-232) 구성 → 비서 해석 → USER 영속 →
 * ai-agent SSE 구독 → 통합 /events 채널(home.chat.*)로 fanOut → done 시 ASSISTANT 영속. WP-190: 슬롯
 * 예약(409/429) 뒤 동기 단계를 수행하고, 종결은 HomeChatTurn 이 영속→반납→이벤트 순으로 처리한다.
 *
 * <p>권한·비서 해석은 스트림 시작 전 동기 실행 — 실패하면 GlobalExceptionHandler 가 일반 4xx 로 매핑한다(깨진 스트림 X). ASSISTANT
 * 영속은 펌프 스레드(aiChatStreamExecutor)에서 수행되므로 TenantContextTaskDecorator 가 GUC 를 전파한다.
 */
@Slf4j
@Service
public class HomeChatService {

  /** 생성 타임아웃 기본(하한) — CLI cold-start(최대 ~60s) + 실행 예산 여유. 실제 값은 AI_CHAT 상한에 맞춰 생성자에서 정한다. */
  private static final Duration TIMEOUT = Duration.ofSeconds(300);

  /**
   * compose 전용 턴 한도 하한. maxTurns 는 질문 1건 처리 중 라우터가 도구·위임을 반복하는 횟수 상한인데, 공유 기본값
   * 8(AssistantDefaults.MAX_TURNS)로는 "어제~오늘 완료된 이슈를 에픽 중심으로" 같은 조회도 끝나기 전에 끊겨 "오류로 중단됨"이 됐다(운영 실측).
   * 무한 루프 방지용 안전장치로만 두도록 넉넉히 50 으로 올린다 — 실제 실행 시간은 AI_CHAT 상한(기본 180s)이 묶는다.
   *
   * <p>공유 기본값을 올리지 않는 이유는 timeout 과 같다(다른 단발 AI 경로에 영향을 주지 않기 위해 compose 에만 하한 적용).
   */
  private static final int COMPOSE_MIN_MAX_TURNS = 50;

  /**
   * 런타임 도구 접두(Claude: mcp__workplace__update_issue, opencode: workplace_update_issue →
   * update_issue). 도구 이름 판별 전에 벗겨낸다 — 공유 stripMcpPrefix(mcp-tools-shared)와 같은 규칙.
   */
  private static final Pattern MCP_PREFIX = Pattern.compile("^(?:mcp__[^_]+__|workplace_)");

  /**
   * WP-55: 메모리 도구 이름(접두 제외) — 공유 isMemoryTool 과 같은 집합. WP-386 공용 요청 도구(remember_shared_memory)도 결과
   * 줄로 보이고 도구 단계에 넣지 않는다.
   */
  private static final Set<String> MEMORY_TOOLS =
      Set.of("remember_memory", "update_memory", "forget_memory", "remember_shared_memory");

  /** WP-158: 위젯 도구 이름 → 위젯 타입(show_issue_list → issue_list). 웹 widgetTypeFromToolName 과 같은 규칙. */
  private static final Pattern SHOW_TOOL = Pattern.compile("show_([a-z_]+)$");

  /** WP-232: 동기 요약 중 진행 라벨(home.chat.progress). */
  static final String COMPACTING_LABEL = "이전 대화를 정리하는 중";

  /**
   * WP-2175: 개인 비서 Gen:iA 로그인이 만료돼 홈 비서 호출에 실패했을 때 안내하는 문구 — 설정 화면의 「다시 로그인」으로 이어지게 한다. 테스트가 이 값을
   * 고정해 갈림을 검증한다.
   */
  static final String LOGIN_EXPIRED_MESSAGE = "Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.";

  private final HomeSessionService sessionService;
  private final HomeProposalService proposalService;
  private final HomeContextSummaryService contextService;

  /** WP-234: 첨부 검증·연결·세션 첨부 목록. */
  private final HomeAttachmentService attachmentService;

  private final AiAgentChatClient chatClient;
  private final AiAgentProperties aiAgentProperties;
  private final ObjectMapper objectMapper;
  private final AssistantResolver assistantResolver;

  /**
   * 펌프 실행기. 테스트가 {@link #useExecutorForTest} 로 실행 중에 바꾸고, 펌프 제출 스레드가 바뀐 값을 곧바로 보도록 volatile 로 둔다.
   */
  private volatile AsyncTaskExecutor executor;

  private final StreamingGenerationRegistry registry;
  private final SseRegistry sseRegistry;
  private final HomeChatProperties chatProperties;

  /** WP-139: 답 완료 뒤 후속 질문 생성·저장·발행(전용 실행기). */
  private final HomeFollowupService followupService;

  /** WP-55: 매 턴 메모리 조회(꺼짐·실패 처리 포함). */
  private final AiMemoryService memoryService;

  /** WP-386: 화면 공간을 서버가 다시 확인(요청 스레드). */
  private final SharedMemorySpaces sharedSpaces;

  /** WP-386: 조직 + 지금 공간 공용 메모리 읽기(매 턴, 메모리 스위치와 무관). */
  private final SharedAiMemoryReader sharedReader;

  /** WP-1512: 답이 매뉴얼 공백 표식으로 끝나면 질문을 지표로 남긴다(비동기, 실패해도 채팅에 영향 없음). */
  private final HelpGapRecorder helpGapRecorder;

  /**
   * AI 호출 실행 상한 표(WP-2111). compose 는 Global Chat 라우터가 여러 도메인 전문가에 순차 위임하고 sync_mail(IMAP) 같은 느린
   * 도구를 거쳐 공유 기본값 60s 를 종종 초과하므로(#456) 표의 AI_CHAT 값(기본 180s)을 싣는다. 비서별 assistant_config.timeout_ms
   * 는 실행 상한에 쓰지 않는다.
   */
  private final AiCallTimeouts timeouts;

  /**
   * 생성 레지스트리 턴 상한 — HTTP 요청 타임아웃과 같은 값(max(300s, AI_CHAT+여유))이라 AI_CHAT 을 덮어써도 레지스트리가 먼저 끊지 않는다.
   */
  private final Duration generationTimeout;

  /** WP-2108: 채팅 중 사용 한도 실패면 그 비서 자격을 대기로 건다. */
  private final AssistantLimitGuard limitGuard;

  /** WP-2175: 홈 비서 실패가 개인 비서 Gen:iA 로그인 만료 때문인지 판정 — 자격 행의 평문 로그인 메타만 읽는다(복호화 없음). */
  private final PersonalAssistantService personalAssistantService;

  /** WP-3175: 웹 검색 사용 여부(관리자 허용 AND 개인 스위치) — 매 턴 읽는다. */
  private final AiPreferenceService aiPreferences;

  public HomeChatService(
      HomeSessionService sessionService,
      HomeProposalService proposalService,
      HomeContextSummaryService contextService,
      HomeAttachmentService attachmentService,
      AiAgentChatClient chatClient,
      AiAgentProperties aiAgentProperties,
      ObjectMapper objectMapper,
      AssistantResolver assistantResolver,
      @Qualifier("aiChatStreamExecutor") AsyncTaskExecutor executor,
      StreamingGenerationRegistry registry,
      SseRegistry sseRegistry,
      HomeChatProperties chatProperties,
      HomeFollowupService followupService,
      AiMemoryService memoryService,
      SharedMemorySpaces sharedSpaces,
      SharedAiMemoryReader sharedReader,
      HelpGapRecorder helpGapRecorder,
      AiCallTimeouts timeouts,
      AssistantLimitGuard limitGuard,
      PersonalAssistantService personalAssistantService,
      AiPreferenceService aiPreferences) {
    this.timeouts = timeouts;
    this.generationTimeout = AiAgentChatClient.requestTimeout(timeouts);
    this.sessionService = sessionService;
    this.proposalService = proposalService;
    this.contextService = contextService;
    this.attachmentService = attachmentService;
    this.chatClient = chatClient;
    this.aiAgentProperties = aiAgentProperties;
    this.objectMapper = objectMapper;
    this.assistantResolver = assistantResolver;
    this.executor = executor;
    this.registry = registry;
    this.sseRegistry = sseRegistry;
    this.chatProperties = chatProperties;
    this.followupService = followupService;
    this.memoryService = memoryService;
    this.sharedSpaces = sharedSpaces;
    this.sharedReader = sharedReader;
    this.helpGapRecorder = helpGapRecorder;
    this.limitGuard = limitGuard;
    this.personalAssistantService = personalAssistantService;
    this.aiPreferences = aiPreferences;
  }

  /** 화면 컨텍스트의 도움말 절 id — 어느 단계든 null 이면 null. */
  private static String helpSectionId(AiScreenContext c) {
    if (c == null || c.help() == null || c.help().section() == null) {
      return null;
    }
    return c.help().section().id();
  }

  /** 홈 채팅 레지스트리 scope 접두 — 대화(sessionId) 단위로 동시 생성을 추적한다(WP-190). */
  static final String SCOPE = "home";

  /**
   * 한 턴 생성 상한의 기본값(하한, 300초). 실제 레지스트리 상한은 생성자의 generationTimeout 이지만, AI_CHAT 덮어쓰기 최대가
   * 4분(240+30=270초)이라 항상 이 하한과 같다 — 그래서 테스트가 펌프 대기 상한을 이 값에서 파생해도 어긋나지 않는다.
   */
  public static Duration turnTimeout() {
    return TIMEOUT;
  }

  /** 테스트 전용 — 펌프 실행기를 바꾸고 이전 것을 돌려준다(테스트가 끝에 되돌린다). */
  public AsyncTaskExecutor useExecutorForTest(AsyncTaskExecutor e) {
    AsyncTaskExecutor prev = this.executor;
    this.executor = e;
    return prev;
  }

  /**
   * 현재 워크스페이스(요청 스레드의 active-tenant)의 홈 채팅 scope. 사용자 상한·생성 중 목록은 워크스페이스별이다 — scope 를 테넌트로 나누지 않으면
   * 여러 워크스페이스에 속한 사용자가 상한을 공유하고, 다른 워크스페이스의 생성 중 대화가 GET /ai/chat/active 에 섞인다. 테넌트 미해결(null)이면
   * "home:-" 로 따로 묶는다.
   */
  static String scope() {
    Long tenantId = TenantContext.get();
    return SCOPE + ":" + (tenantId == null ? "-" : tenantId);
  }

  /** 질문만 보내는 간단 호출 — 화면 컨텍스트·첨부·생성 id·앱·공간 없이 9-인자 본체에 TYPED 로 위임한다. */
  public HomeChatStartedResponse startChat(long callerId, UUID sessionId, String query) {
    return startChat(
        callerId, sessionId, query, null, List.of(), null, null, null, HomeQueryOrigin.TYPED);
  }

  /**
   * 실행 슬롯 예약 → 비서 해석·세션 ensure·맥락 스냅샷·USER 영속(동기) → 펌프 제출. 실패는 4xx/5xx 로 그대로 던진다.
   *
   * <p>WP-190: 예약은 <b>무엇도 저장하기 전에</b> 한다 — 같은 대화 생성 중이면 409, 사용자 상한이면 429 이고 그때는 질문도 세션도 남지 않는다. 새
   * 대화는 id 를 미리 만들어 예약 키로 쓴다. 예약 뒤 어떤 실패든 슬롯을 돌려준다(새는 슬롯은 사용자 상한을 영구히 깎는다).
   *
   * @param callerId 요청 사용자 ID
   * @param sessionId null 이면 새 세션 생성
   * @param query 자연어 명령
   * @param screenContext 현재 화면 컨텍스트(WP-54, nullable) — 저장하지 않고 이번 요청에만 ai-agent 로 전달
   * @param fileIds 선업로드한 첨부 id(WP-234, null·빈 목록 허용) — USER 메시지와 같은 트랜잭션에서 연결·승격된다
   * @param correlationId 웹이 정한 생성 id(WP-267, nullable) — 없으면 서버가 발급한다. 진행 중인 생성과 겹치면 409
   * @param app 지금 화면 앱(WP-379, nullable) — 공통 + 그 앱 메모리를 고른다. 모르는 값은 앱 없음
   * @param space 화면 공간(WP-386, nullable) — 클라이언트 값이라 서버가 다시 확인한 것만 쓴다
   * @param origin 요청 출처(WP-3249, null 이면 TYPED) — USER 행에 남기고 ai-agent 로 넘긴다
   * @return correlationId(이벤트 필터·취소) + sessionId(새 대화면 만든 id)
   */
  public HomeChatStartedResponse startChat(
      long callerId,
      UUID sessionId,
      String query,
      AiScreenContext screenContext,
      List<Long> fileIds,
      UUID correlationId,
      String app,
      HomeChatRequest.Space space,
      HomeQueryOrigin origin) {
    // 1) enabled 확인 — 비활성이면 시작 전 예외로 단락.
    if (!aiAgentProperties.enabled()) {
      throw new HomeChatUnavailableException("AI 채팅 기능이 현재 비활성화되어 있습니다.");
    }

    // WP-234: 공백뿐인 본문은 ""로 정규화(저장·ai-agent 전달 공통 — ai-agent 는 빈 문자열만 기본 문구로 바꾼다).
    String text = query == null || query.isBlank() ? "" : query;

    // 1-1) WP-234: 첨부 입력 사전 검증 — 예약·세션 생성 전에 걸러 잘못된 요청이 슬롯을 잡거나 빈 새 세션을 남기지 않게 한다.
    // 파일 존재·소유 판정은 새 세션일 때만(기존 세션은 USER 영속 단계의 잠금 경로가 같은 400 으로 거절). 아무것도 저장하지 않는다.
    attachmentService.precheck(callerId, text, fileIds, sessionId == null);

    // 2) 슬롯 예약(WP-190) — 새 대화면 예약 키로 쓸 id 를 먼저 만든다. 거절(409/429)되면 질문·세션·첨부 연결 무엇도 남지 않는다.
    UUID sid = sessionId != null ? sessionId : UUID.randomUUID();
    int limit = chatProperties.maxConcurrentPerUser();
    StreamingGenerationRegistry.Reservation reservation;
    try {
      reservation =
          registry.reserve(
              callerId,
              new StreamingGenerationRegistry.GenerationTag(scope(), sid.toString()),
              limit,
              correlationId == null ? null : correlationId.toString());
    } catch (StreamingGenerationRejectedException e) {
      throw e.reason() == StreamingGenerationRejectedException.Reason.BUSY
          ? new HomeChatSessionBusyException()
          : new HomeChatConcurrencyLimitException(limit);
    }
    // 예약 뒤 launch 까지의 모든 동기 구간 — 어떤 예외든 슬롯을 돌려주고 그대로 다시 던진다(launch 거절 포함, 반납은 멱등).
    // Error(StackOverflowError·OOM 등)까지 잡는다 — 놓치면 슬롯이 프로세스 수명 내내 새어 그 사용자의 상한이 영구히 줄어든다.
    try {
      return startReserved(
          callerId,
          sid,
          sessionId == null,
          text,
          fileIds,
          screenContext,
          AiMemoryScope.appOrNull(app),
          space,
          origin == null ? HomeQueryOrigin.TYPED : origin,
          reservation);
    } catch (Throwable e) {
      reservation.release();
      throw e;
    }
  }

  /** 예약 이후의 동기 구간 + 펌프 제출. 호출자(startChat)가 예외 시 예약을 반납한다. */
  private HomeChatStartedResponse startReserved(
      long callerId,
      UUID sid,
      boolean newSession,
      String text,
      List<Long> fileIds,
      AiScreenContext screenContext,
      String memoryApp,
      HomeChatRequest.Space space,
      HomeQueryOrigin origin,
      StreamingGenerationRegistry.Reservation reservation) {
    // 3) 비서 해석 — 세션 생성보다 먼저(미설정이면 503 이고 빈 세션을 남기지 않는다).
    AssistantSpec spec = assistantResolver.resolve(callerId);

    // WP-386 6.1: 화면 공간은 서버가 다시 확인한 것만 쓴다(위조·권한 없음은 null).
    SharedSpace verifiedSpace =
        space == null
            ? null
            : sharedSpaces
                .verifyForMessage(callerId, space.type(), space.key(), space.id())
                .orElse(null);

    // 4) 세션 ensure — 새 대화면 예약한 id 로 만든다.
    if (newSession) sessionService.create(callerId, sid);

    // 5) 현재 query 적재 전, 세션 맥락 스냅샷(누적 요약 + 경계 이후 원문)을 확보(WP-232). 예산 초과 시 압축은 pump 에서.
    HomeContextSummaryService.ContextSnapshot snapshot = contextService.load(callerId, sid);

    // 6) USER 메시지 영속 + 첨부 연결(WP-234) — 한 트랜잭션(세션 잠금·상한·승격·추출 요청 포함). 예약 뒤라 거절된 요청은 여기 오지 않는다.
    long userMessageId = attachmentService.appendUserMessage(callerId, sid, text, fileIds, origin);

    // WP-386: 배경 추출이 발화를 공간별로 묶는 근거 — 확인된 공간만 사용자 메시지에 남긴다.
    // 이미 USER 메시지가 커밋된 뒤라 실패해도 채팅을 막지 않는다(답 없는 질문을 남기지 않게) — 공간 기록은 부가 기능이다.
    if (verifiedSpace != null) {
      try {
        sessionService.recordMessageSpace(callerId, sid, userMessageId, verifiedSpace.spaceKey());
      } catch (RuntimeException e) {
        log.warn("화면 공간 기록 실패 — 기록 없이 진행: {}", e.getClass().getSimpleName());
      }
    }

    // 6-1) WP-234: 세션 전체 첨부(요약 경계 이전 포함)를 매 턴 DB 에서 만든다 — 앞부분이 요약으로 바뀌어도 AI 가 파일을 안다.
    List<ChatAttachment> attachments = attachmentService.listForChat(callerId, sid, userMessageId);

    // 7) 이전 턴의 미처리 확인카드 만료(#843) — 웹은 새 질문 시 카드를 비우므로, 복원 시 되살아나지 않게 서버도 맞춘다.
    // 새 세션이면 만료할 카드가 없다.
    if (!newSession) {
      proposalService.expirePending(callerId, sid);
    }

    // #719: 요청 스레드의 active-tenant 를 미리 캡처해 pump 에서 ChatRequest 에 싣는다.
    Long tenantId = TenantContext.get();
    // 턴 1회의 이벤트 봉투(correlationId·sessionId)·누적(steps·blocks)·종결(정확히 한 번)을 맡는다.
    HomeChatTurn turn =
        new HomeChatTurn(callerId, sid, reservation, sessionService, sseRegistry, objectMapper);

    // 주체는 요청 스레드에서 잡아 넘긴다 — executor 스레드에는 SecurityContext 가 없어 AUTO 로 떨어지기 때문이다(WP-1829 리뷰 반영).
    AiRunContext actor = AiRunContext.actorFromSecurity(callerId);

    registry.launch(
        reservation,
        executor,
        generationTimeout,
        () ->
            AiRunScope.run(
                actor,
                () ->
                    pump(
                        turn,
                        reservation,
                        callerId,
                        sid,
                        text,
                        screenContext,
                        attachments,
                        snapshot,
                        spec,
                        tenantId,
                        memoryApp,
                        verifiedSpace,
                        origin)),
        // R4: 큐(core 4·queue 16) 대기 중 취소·타임아웃되면 태스크는 돌지 않는다 — 누적 텍스트가 없으니 저장 없이 cancelled 만 나가
        // 웹이 "생성 중" 에 갇히지 않는다.
        turn::cancel);
    return new HomeChatStartedResponse(reservation.correlationId(), sid);
  }

  /**
   * 펌프(전용 executor 스레드) — 맥락 예산 맞춤 → ai-agent 스트림 → 콜백별 이벤트·누적 → 종결. 종결은 HomeChatTurn 이 정확히 한 번
   * 처리한다(영속 → 반납 → 이벤트).
   *
   * @param memoryApp 지금 화면 앱(검증됨, null = 공통만)
   * @param space 서버가 확인한 화면 공간(WP-386, 없으면 null)
   */
  private void pump(
      HomeChatTurn turn,
      StreamingGenerationRegistry.Reservation reservation,
      long callerId,
      UUID sid,
      String query,
      AiScreenContext screenContext,
      List<ChatAttachment> attachments,
      HomeContextSummaryService.ContextSnapshot snapshot,
      AssistantSpec spec,
      Long tenantId,
      String memoryApp,
      SharedSpace space,
      HomeQueryOrigin origin) {
    try {
      // WP-55: 메모리는 매 턴 읽는다(턴 중 저장·수정은 다음 턴부터 반영). 예산 맞춤 전에 읽어야 블록 몫을 뺄 수 있다.
      AiMemoryService.ChatMemories memories =
          memoriesOrUnavailable(
              () -> memoryService.loadForChat(callerId, memoryApp, query), callerId);
      // WP-386 5.1: 조직 + 지금 공간 공용 메모리 — 메모리 꺼짐과 무관하게 싣는다(실패하면 빈 묶음). 권한은 매 턴 다시 본다.
      SharedMemories shared =
          space == null
              ? sharedReader.readForUser(callerId, null, null)
              : sharedReader.readForUser(callerId, space.type().name(), space.id());
      // WP-232: 예산 초과 시 이 턴에서 동기 요약(진행 라벨 표시) — 요청 스레드를 막지 않도록 pump 에서 수행.
      HomeContextSummaryService.ContextSnapshot ctx =
          contextService.fitToBudget(
              callerId,
              sid,
              snapshot,
              spec,
              AiMemoryService.estimateBlockTokens(memories)
                  + SharedAiMemoryEntryReader.estimateTokens(shared),
              () -> turn.emit("home.chat.progress", Map.of("label", COMPACTING_LABEL)));
      // userId: 요청 사용자 ID — ai-agent 의 MCP 도구가 assistantAgentId 아닌 실제 요청자 컨텍스트로
      // 드라이브·캘린더 등 사용자 귀속 리소스를 조회·수정하게 한다(refs #376).
      // tenantId: 요청 스레드에서 캡처한 active-tenant(JwtAuthenticationFilter 가 설정) — ai-agent 가
      // workplace-api 대리 호출 시 X-On-Behalf-Of-Tenant 로 되돌려 보내야, 요청자가 다중/무 멤버십일 때
      // AgentTenantResolver 가 fail-closed(테넌트 미해결→RLS GUC 미주입→권한 전부 거부) 되지 않는다(#719).
      // WP-3238: 웹 검색 = 관리자 허용 AND 개인 스위치(매 턴 읽어 중간 변경이 다음 턴부터 반영).
      boolean webSearch = webSearchOrDisabled(callerId);
      // WP-3238: 켜졌을 때만 세션에 저장된(가드가 확인한) 웹 주소를 WebFetch 시드로 싣는다 — AI 답 글에서 뽑지 않는다.
      List<String> webFetchSeedUrls = webSearch ? webFetchSeedUrlsOrNone(callerId, sid) : null;
      ChatRequest req =
          new ChatRequest(
              query,
              ctx.toContext(),
              spec.agentUserId(),
              callerId,
              tenantId,
              spec.model(),
              spec.thinkingDepth(),
              // compose 는 다중 조회·위임으로 기본 8턴을 넘기기 쉬워 하한(50)을 적용.
              Math.max(spec.maxTurns(), COMPOSE_MIN_MAX_TURNS),
              // #456·WP-2111: compose 는 다중 도메인 위임으로 느리므로 비서별 timeout_ms 가 아니라 상한 표의 AI_CHAT 값만 싣는다.
              timeouts.timeoutMs(AiCall.AI_CHAT),
              // WP-54: 화면 컨텍스트 1:1 전달(USER 메시지 영속에는 포함하지 않는다).
              screenContext,
              ctx.summary(),
              // WP-234: 첨부 읽기 도구 세션 바인딩 + 세션 첨부 목록.
              sid.toString(),
              attachments,
              // WP-55·WP-379·WP-380: 공통 + 지금 앱 메모리 + 사용 여부(꺼짐·조회 실패면 빈 목록 + false) + 지금 화면 앱 + 서버
              // 오늘(기한 계산 근거 — 메모리를 고른 그 날짜, 꺼짐이면 null). WP-383: 이번 메시지로 관련 메모리를 고른다(질의 임베딩 최대
              // 1.5초).
              memories.items(),
              memories.enabled(),
              memoryApp,
              memories.today(),
              // WP-383: 블록에 넣지 않은 유효 메모리 수 — "더 있음" 줄.
              memories.moreCount(),
              // WP-386: 공용 메모리 + 지금 공간(서버가 확인한 것만).
              shared.items(),
              shared.moreCount(),
              space == null ? null : new CurrentSpace(space.type().name(), space.label()),
              // WP-3175: 웹 검색 사용 여부(위에서 한 번 읽은 값).
              webSearch,
              webFetchSeedUrls,
              // WP-3249: 요청 출처 — 늘 이름으로 보낸다(ai-agent 는 TYPED 가 아니면 query 주소를 시드로 쓰지 않는다).
              origin.name());
      chatClient.composeStream(
          req,
          // delta: 블록 순서 기록 + 즉시 발행(done 본문은 ai-agent 가 준 fullText, 부분 저장은 누적 텍스트).
          delta -> {
            turn.blocks.onDelta(delta);
            turn.emit("home.chat.delta", Map.of("text", delta));
          },
          // done: 영속 → 반납 → home.chat.done → WP-232 비동기 요약 예약 + WP-139 후속 질문 예약(둘 다 예외 없음, 응답 지연
          // 없음).
          new AiAgentChatClient.DoneHandler() {
            // 3인자 경로(webUrls 없음)는 4인자로 모은다 — 저장은 한 곳에서.
            @Override
            public void accept(String fullText, JsonNode widgets, String source) {
              accept(fullText, widgets, source, null);
            }

            // WP-3238: 가드가 확인한 웹 주소를 ASSISTANT 메시지 web_urls 에 함께 저장한다.
            @Override
            public void accept(String fullText, JsonNode widgets, String source, JsonNode webUrls) {
              turn.complete(
                  fullText,
                  widgets,
                  webUrls,
                  messageId -> {
                    contextService.scheduleIfNeeded(callerId, sid);
                    followupService.scheduleIfEligible(
                        turn.envelope(),
                        new HomeFollowupService.FollowupInput(
                            messageId,
                            query,
                            fullText,
                            source,
                            turn.proposed(),
                            screenContext,
                            spec.agentUserId(),
                            spec.suggestionModel()));
                    // WP-1512: 서버가 답 전문을 이미 쥐고 있으니 매뉴얼 공백 표식을 직접 보고 기록한다.
                    // 기록기는 비동기이고 어떤 실패도 던지지 않아 채팅 완료·저장에 영향이 없다.
                    // 답이 저장되지 않았으면(messageId == null — 생성 중 대화 삭제 등) 남지 않은 답을 세지 않는다.
                    if (messageId != null) {
                      helpGapRecorder.recordIfGap(query, fullText, helpSectionId(screenContext));
                    }
                  });
            }
          },
          // error(진짜 오류만 — 취소는 아래 마감·catch 로 별도 처리): 누적분 FAILED 저장 → 반납 → home.chat.error.
          // 사용 한도 실패면 그 자격을 대기로 걸고 한도 문구로 끝낸다(WP-2108). 만료된 개인 비서 Gen:iA 로그인이면 로그인 만료 문구(WP-2175).
          err -> onChatError(turn, spec, tenantId, callerId, err),
          // progress: 위임 라벨 누적 + 발행.
          label -> {
            turn.blocks.onStep(turn.steps.size());
            turn.steps.add(Map.of("kind", "delegation", "label", label));
            turn.emit("home.chat.progress", Map.of("label", label));
          },
          // pending_action: 제안을 먼저 영속(#843)해 id 를 붙인 뒤 발행 — 봉투의 sessionId 로 새 대화도 done 전에 세션을 안다.
          // WP-139: 확인 카드가 나온 턴은 후속 질문 대상이 아니다.
          node -> {
            turn.markProposed();
            turn.emit(
                "home.chat.pending_action",
                Map.of("actions", proposalService.record(callerId, sid, node)));
          },
          toolNode -> onTool(turn, toolNode));
      // R8: composeStream 은 인터럽트로 줄 루프를 빠져나오면 콜백 없이 조용히 return 한다 — 종결 없이 끝났으면 여기서 마감.
      if (!turn.isFinished()) {
        if (Thread.currentThread().isInterrupted() || reservation.cancelReason() != null) {
          turn.cancel();
        } else {
          turn.fail("AI 응답이 완료되지 않았습니다. 잠시 후 다시 시도해주세요.");
        }
      }
    } catch (Exception e) {
      // composeStream·fitToBudget(동기 요약) 은 인터럽트로 인한 예외만 여기까지 던진다(그 외 오류는
      // onError 콜백·요약 폴백에서 이미 처리) — WikiAiService/DriveOverviewService 와 동일 패턴.
      // 인터럽트 플래그·취소 사유도 본다 — fitToBudget 은 isUserCancel(플래그 포함)로 취소를 판별해 cause 체인에 인터럽트가
      // 없는 예외를 그대로 던질 수 있다. 체인만 보면 취소된 턴이 cancelled 대신 오류 메시지로 끝난다(WP-232).
      boolean cancelled =
          HomeInterruptions.isInterruption(e)
              || Thread.currentThread().isInterrupted()
              || reservation.cancelReason() != null;
      if (cancelled) {
        turn.cancel();
      } else {
        // 메시지 없는 예외도 있어 Map.of 의 null NPE 를 막는다.
        turn.fail(Objects.requireNonNullElse(e.getMessage(), "채팅 처리 중 오류가 발생했습니다"));
      }
    }
  }

  /**
   * 채팅 오류 종결(WP-2108·WP-2175). 갈림 순서는 한도 → 개인 비서 Gen:iA 로그인 만료 → 기존 일반 문구다.
   *
   * <p>사용 한도 실패면 그 비서 자격을 대기로 걸고 한도 문구(「사용 한도에 걸렸습니다(○시 이후 …)」)로 끝낸다 — 언제 다시 해야 하는지가 가장 급해 만료 안내로
   * 바뀌면 안 된다. 한도가 아니면 <b>이 턴이 바로 그 만료 자격으로 돈 것</b>({@code spec.credentialId} 와 판정 근거 자격의 일치)이고
   * caller 의 개인 비서 Gen:iA 로그인 만료일 때만(출처 genia·만료 시각이 지난 상태) 「로그인 만료」 문구로 안내한다 — 공용 비서 등 다른 비서로 호출해
   * 실패한 턴은 로그인 만료가 아니므로 기존 일반 문구를 유지한다. 만료가 아닌 인증 실패(OpenAI 호환 키 오류 등)도 잘못된 지시가 되어 같은 문구를 쓴다. 만료 판정
   * 자체가 실패해도 삼켜 기존 일반 문구로 떨어진다 — 실패 경로가 사용자에게 내부 메시지를 넘기지 않기 위해서다(한도 {@code markLimit} 와 같은 방어). 펌프
   * 스레드에 테넌트가 없으면 요청 스레드에서 잡아 둔 tenantId 로 잠깐 씌워 표시한다. 그 밖의 오류는 문구 그대로.
   */
  private void onChatError(
      HomeChatTurn turn,
      AssistantSpec spec,
      Long tenantId,
      long callerId,
      AiAgentChatClient.ChatError err) {
    if (!err.isLimit()) {
      // 한도가 아닐 때만 — 개인 비서 Gen:iA 로그인 만료(login_source='genia' 자격의 login_expires_at, 평문 칸)가
      // 확인될 때만 「로그인 만료」 문구로 갈린다. 만료가 아니면 여기서 걸러져 기존 일반 문구로 넘어간다(WP-2175).
      // WP-2175 리뷰: 실패한 턴이 만료된 그 자격으로 돈 것일 때만 — 턴이 쓴 자격(spec.credentialId)과 판정 근거
      // 자격이 같아야 한다. 공용 비서 등 다른 비서로 호출해 실패한 턴까지 로그인 만료로 안내하지 않는다.
      // 자격이 없는 호출(공용 비서 폴백 등)은 애초에 만료와 무관하니 판정 쿼리 2개를 아낀다.
      Long turnCredentialId = spec.credentialId();
      if (turnCredentialId == null) {
        turn.fail(err.message());
        return;
      }
      // 판정 실패는 삼킨다(WP-2175 리뷰) — 이 판정은 실패 처리 경로에서 불리하므로 어떤 예외도 사용자에게 내부 메시지를
      // 넘기지 않는다: empty(판정 불가)로 두고 기존 일반 문구로 떨어진다(한도 markLimit 와 같은 방어).
      Optional<PersonalAssistantService.GeniaLoginExpiry> loginExpiry;
      try {
        loginExpiry = personalAssistantService.geniaLoginExpiry(callerId, Instant.now());
      } catch (RuntimeException e) {
        log.warn("개인 비서 Gen:iA 로그인 만료 판정 실패(무시 — 기존 일반 문구로 진행): caller={}", callerId, e);
        loginExpiry = Optional.empty();
      }
      if (loginExpiry
          .filter(PersonalAssistantService.GeniaLoginExpiry::expired)
          .filter(e -> e.credentialId() == turnCredentialId)
          .isPresent()) {
        turn.fail(LOGIN_EXPIRED_MESSAGE);
        return;
      }
      turn.fail(err.message());
      return;
    }
    Optional<Instant> until =
        TenantContext.get() == null && tenantId != null
            ? TenantContext.callAs(tenantId, () -> limitGuard.markLimit(spec, err.resetsAt()))
            : limitGuard.markLimit(spec, err.resetsAt());
    // 대기를 못 걸었어도(테넌트·자격 모름) 일반 문구로 끝낸다 — 한도 시각을 모르는데 지어내지 않는다.
    turn.fail(
        until
            .map(u -> AssistantLimitWaitService.waitingMessage(u, Instant.now()))
            .orElse(err.message()));
  }

  /** tool 이벤트 — 표시 가능 도구는 영속 단계에 추가(숨김 도구는 발행만), show_* 는 위젯 블록, result 는 단계 상태 갱신. */
  private void onTool(HomeChatTurn turn, JsonNode toolNode) {
    String phase = toolNode.path("phase").asString("");
    boolean isError = toolNode.path("isError").asBoolean(false); // result 에만 실린다(없으면 false)
    int seq = toolNode.path("seq").asInt(0);
    // WP-3188: 결과의 webSources 는 WebSearch 결과에서만, 검증된 값만 쓴다 — 저장(단계)과 웹 발행(payload) 모두 같은 값.
    // 결과(phase=result)에는 toolName 이 없을 수 있어 아래에서 시작 단계(seq 일치)의 도구 이름으로 판정한다.
    List<Map<String, String>> webSources = List.of();
    if ("start".equals(phase)) {
      String toolName = toolNode.path("toolName").asString("");
      if (isDisplayableTool(toolName)) {
        Map<String, Object> step = new LinkedHashMap<>();
        step.put("kind", "tool");
        step.put("seq", seq);
        step.put("toolName", toolName);
        if (toolNode.has("args")) {
          step.put("args", objectMapper.convertValue(toolNode.get("args"), Map.class));
        }
        step.put("status", "running");
        turn.blocks.onStep(turn.steps.size());
        turn.steps.add(step);
      } else {
        Map<String, Object> widget = widgetOf(toolName, toolNode.path("args"));
        if (widget != null) turn.blocks.onWidget(widget);
      }
    } else {
      for (Map<String, Object> s : turn.steps) {
        if ("tool".equals(s.get("kind"))
            && Integer.valueOf(seq).equals(s.get("seq"))
            && "running".equals(s.get("status"))) {
          s.put("status", isError ? "error" : "done");
          // WP-3188: 성공한 WebSearch 결과의 웹 출처만 검증해 단계에 싣는다(오류 결과·다른 도구는 싣지 않는다).
          if (!isError && isWebSearchTool(String.valueOf(s.get("toolName")))) {
            webSources = WebSources.sanitize(toolNode.get("webSources"));
            if (!webSources.isEmpty()) s.put("webSources", webSources);
          }
          break;
        }
      }
    }
    // WP-55: 메모리 도구 성공 결과(result) → 결과 줄 블록(되돌리기 근거). ai-agent 가 이미 거르지만 API 도 다시 거른다.
    // start 단계, 오류 결과, 메모리가 아닌 도구, 모양이 틀린 memory 는 블록을 만들지 않는다.
    ChatBlockRecorder.Block memory =
        !"start".equals(phase) && !isError && isMemoryTool(toolNode.path("toolName").asString(""))
            ? ChatBlockRecorder.memoryBlockOf(toolNode.get("memory"))
            : null;
    @SuppressWarnings("unchecked")
    Map<String, Object> toolPayload = objectMapper.convertValue(toolNode, Map.class);
    // 거른 memory 는 재발행하지 않는다 — 웹 라이브 순번이 영속 순번과 어긋나지 않게(판정 4).
    if (memory != null) turn.blocks.onMemory(memory);
    else toolPayload.remove("memory");
    // WP-3188: 원본 webSources 는 지우고 검증된 값이 있을 때만 다시 싣는다(비면 키 없음).
    toolPayload.remove("webSources");
    if (!webSources.isEmpty()) toolPayload.put("webSources", webSources);
    turn.emit("home.chat.tool", toolPayload);
  }

  /**
   * WP-3238: WebFetch 시드 주소 읽기 실패는 채팅 턴을 실패시키지 않는다 — 시드 없이(null) 진행하고 WARN. 로그에는 세션 id·예외 종류만 남기고
   * 주소 내용은 남기지 않는다. 사용자 취소(인터럽트)는 webSearchOrDisabled 와 같이 되살려 그대로 던진다.
   */
  private List<String> webFetchSeedUrlsOrNone(long callerId, UUID sid) {
    try {
      return sessionService.webFetchSeedUrls(callerId, sid);
    } catch (RuntimeException e) {
      if (HomeInterruptions.isUserCancel(e)) {
        Thread.currentThread().interrupt();
        throw e;
      }
      log.warn(
          "홈 채팅 WebFetch 시드 조회 실패 — 시드 없이 진행: session={} {}", sid, e.getClass().getSimpleName());
      return null;
    }
  }

  /**
   * WP-3175: 웹 검색 사용 값 조회 실패는 채팅 턴을 실패시키지 않는다 — 꺼짐(false)으로 진행하고 WARN. 사용자 취소(인터럽트)는
   * memoriesOrUnavailable 과 같이 되살려 그대로 던진다.
   */
  private boolean webSearchOrDisabled(long callerId) {
    try {
      return aiPreferences.webSearchEnabled(callerId);
    } catch (RuntimeException e) {
      if (HomeInterruptions.isUserCancel(e)) {
        Thread.currentThread().interrupt();
        throw e;
      }
      log.warn("홈 채팅 웹 검색 설정 조회 실패 — 웹 검색 끄고 진행: user={} {}", callerId, e.getMessage());
      return false;
    }
  }

  /**
   * WP-55: 메모리 조회 실패는 채팅을 막지 않는다(스펙 §3 채팅 주입 5) — 꺼짐 + 빈 목록으로 진행하고 WARN. 꺼짐으로 보내는 이유는 판정 10. 단 사용자
   * 취소(■ → 펌프 인터럽트)는 조회 실패가 아니다 — 삼키면 취소된 턴이 compose 까지 이어지므로 인터럽트 플래그를 되살려 그대로 던진다(fitToBudget 과
   * 같은 판별, 펌프 catch 가 cancelled 로 마감한다).
   */
  static AiMemoryService.ChatMemories memoriesOrUnavailable(
      Supplier<AiMemoryService.ChatMemories> loader, long userId) {
    try {
      return loader.get();
    } catch (RuntimeException e) {
      if (HomeInterruptions.isUserCancel(e)) {
        Thread.currentThread().interrupt();
        throw e;
      }
      log.warn("홈 채팅 메모리 조회 실패 — 메모리 없이 진행: user={} {}", userId, e.getMessage());
      return AiMemoryService.ChatMemories.DISABLED;
    }
  }

  /** WP-190: 호출자의 생성 중 대화 + 상한(GET /ai/chat/active). */
  public HomeChatActiveResponse active(long callerId) {
    return new HomeChatActiveResponse(
        chatProperties.maxConcurrentPerUser(),
        registry.active(callerId, scope()).stream()
            .map(
                g ->
                    new HomeChatActiveResponse.Item(
                        UUID.fromString(g.key()), g.correlationId(), g.startedAt()))
            .toList());
  }

  /** 진행 중인 생성을 취소한다. 소유자 불일치/미존재면 레지스트리가 403/404 예외를 던진다. */
  public void cancelChat(String correlationId, long callerId) {
    registry.cancel(correlationId, callerId);
  }

  /** WP-3188: 웹 검색 도구인가 — Claude 내장 WebSearch, opencode websearch(접두 제외). */
  private boolean isWebSearchTool(String toolName) {
    String n = stripMcpPrefix(toolName);
    return "WebSearch".equals(n) || "websearch".equals(n);
  }

  /**
   * 도구 이름이 화면에 표시되는 도구인지 판별한다. 프론트 aiToolLabels.ts 의 isDisplayableTool 과 동일 정책.
   *
   * <p>영속 대상(tool_calls)은 표시 가능 도구만 포함한다. show_* / propose_* 는 위젯·확인 카드로 이미 표현되고, respond_chat /
   * submit_response 는 내부 응답 배관으로 사용자에게 의미 없는 반복 정보다. 메모리 도구(WP-55)도 결과 줄로 따로 보여 숨긴다.
   */
  private boolean isDisplayableTool(String toolName) {
    // WP-55: 메모리 도구는 결과 줄로 보이므로 도구 단계(영속 tool_calls)에 넣지 않는다 — 공유 isDisplayableTool 과 같은 규칙.
    if (isMemoryTool(toolName)) return false;
    String n = stripMcpPrefix(toolName);
    if (n.startsWith("show_") || n.startsWith("propose_")) return false;
    if (n.equals("respond_chat") || n.equals("submit_response")) return false;
    return true;
  }

  /**
   * WP-158: show_* 도구 시작 이벤트 → 웹 WidgetSpec 과 같은 {type, params, layout?}. show_* 가 아니면 null.
   *
   * <p>웹 useChatSession 이 라이브 위젯 블록을 만드는 규칙과 같다 — 복원 시 reconcileBlocks 가 done 위젯 목록과 (type+params)
   * 로 대조하므로 형태가 일치해야 한다.
   */
  private Map<String, Object> widgetOf(String toolName, JsonNode args) {
    Matcher m = SHOW_TOOL.matcher(stripMcpPrefix(toolName));
    if (!m.find()) return null;
    Map<String, Object> w = new LinkedHashMap<>();
    w.put("type", m.group(1));
    JsonNode params = args.path("params");
    w.put("params", params.isObject() ? objectMapper.convertValue(params, Map.class) : Map.of());
    if (args.path("layout").isObject()) {
      w.put("layout", objectMapper.convertValue(args.get("layout"), Map.class));
    }
    return w;
  }

  /** WP-55: 메모리 도구인가(런타임 접두 무시) — 접두를 벗긴 뒤 이름 집합으로 판별한다(공유 isMemoryTool 과 같은 구조). */
  static boolean isMemoryTool(String toolName) {
    return toolName != null && MEMORY_TOOLS.contains(stripMcpPrefix(toolName));
  }

  private static String stripMcpPrefix(String toolName) {
    return MCP_PREFIX.matcher(toolName).replaceFirst("");
  }
}
