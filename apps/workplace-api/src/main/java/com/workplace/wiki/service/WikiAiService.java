package com.workplace.wiki.service;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunScope;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.ai.AiMemoryLine;
import com.workplace.global.ai.AiMemoryReader;
import com.workplace.global.ai.SharedAiMemoryReader;
import com.workplace.global.ai.SharedMemories;
import com.workplace.global.ai.SharedMemoryLine;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.realtime.StreamingGenerationRegistry;
import com.workplace.wiki.dto.WikiAiAction;
import com.workplace.wiki.dto.WikiAiRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.outbound.WikiAiAgentStreamClient;
import com.workplace.wiki.repository.WikiPageRepository;
import java.io.InterruptedIOException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.task.AsyncTaskExecutor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 인에디터 /ai 스트리밍(#593 편입). EDITOR 권한 확인 → 페이지 본문 컨텍스트 로드 → AssistantResolver 로 비서 해석 →
 * StreamingGenerationRegistry 로 전용 executor 스레드에 펌프를 제출하고, 결과를 SseRegistry.fanOut 으로 통합 /events
 * 채널(wiki.ai.delta/done/error)에 전달한다.
 *
 * <p>권한·비서 해석은 시작 요청 <b>동기</b> 처리 — 실패하면 GlobalExceptionHandler 가 일반 4xx 로 매핑한다(깨진 스트림 X).
 */
@Service
public class WikiAiService {

  private static final Logger log = LoggerFactory.getLogger(WikiAiService.class);

  private final WikiPageRepository pages;
  private final WikiPermissions perms;
  private final AssistantResolver assistantResolver;
  private final WikiAiAgentStreamClient agent;
  private final AsyncTaskExecutor executor;
  private final StreamingGenerationRegistry registry;

  /**
   * 페이지·권한·비서를 읽는 읽기 전용 트랜잭션(RLS GUC 주입용). 생성 슬롯 등록은 이 트랜잭션이 끝난 뒤에 한다 — 슬롯 저장소는 자기 트랜잭션으로 커넥션을 따로
   * 빌리므로, 안에서 부르면 요청 하나가 커넥션 둘을 쥐어 동시 요청이 풀 크기를 넘을 때 서로를 기다리며 막힌다(WP-1974 리뷰 후속).
   */
  private final TransactionTemplate readTx;

  private final SseRegistry sseRegistry;
  private final WikiPageService pageService;

  /** WP-381: 노트 AI 작성에 싣는 읽기 전용 메모리(공통 + 노트). */
  private final AiMemoryReader memoryReader;

  /** WP-386: 노트 AI 작성에 싣는 공용 메모리(조직 + 이 페이지 스페이스) 리더. 스페이스 권한은 리더가 다시 본다. */
  private final SharedAiMemoryReader sharedReader;

  /** AI 호출 종류별 실행 상한 표(WP-2111). */
  private final AiCallTimeouts timeouts;

  public WikiAiService(
      WikiPageRepository pages,
      WikiPermissions perms,
      AssistantResolver assistantResolver,
      WikiAiAgentStreamClient agent,
      @Qualifier("wikiAiStreamExecutor") AsyncTaskExecutor executor,
      PlatformTransactionManager txManager,
      StreamingGenerationRegistry registry,
      SseRegistry sseRegistry,
      WikiPageService pageService,
      AiMemoryReader memoryReader,
      SharedAiMemoryReader sharedReader,
      AiCallTimeouts timeouts) {
    this.pages = pages;
    this.perms = perms;
    this.assistantResolver = assistantResolver;
    this.agent = agent;
    this.executor = executor;
    this.registry = registry;
    this.readTx = new TransactionTemplate(txManager);
    this.readTx.setReadOnly(true);
    this.sseRegistry = sseRegistry;
    this.pageService = pageService;
    this.memoryReader = memoryReader;
    this.sharedReader = sharedReader;
    this.timeouts = timeouts;
  }

  /**
   * EDITOR 권한·컨텍스트·비서를 동기 해석한 뒤, 펌프를 레지스트리에 등록하고 correlationId 를 즉시 반환한다.
   *
   * <p>읽기 트랜잭션 필수(#654) — RLS 정책의 {@code app.tenant_id} GUC 는 트랜잭션 시작 시점(doBegin 훅)에 주입되므로, 트랜잭션 없이
   * {@link #pages}.findDetail() 을 부르면 GUC 미설정 커넥션으로 실행돼 RLS 가 모든 행을 비가시 처리 → 항상 404 가 된다. 다만 그
   * 트랜잭션은 1~3) 읽기에만 두고 4) 레지스트리 등록 전에 끝낸다 — 등록은 슬롯 저장소가 커넥션을 따로 빌려 쓰기 때문이다({@link #readTx}).
   */
  public String startCompose(long callerId, long pageId, WikiAiRequest req) {
    ComposeContext ctx =
        readTx.execute(
            status -> {
              // 1) 페이지 로드(존재 은닉 위해 NotFound).
              WikiPageDetail detail =
                  pages.findDetail(pageId).orElseThrow(() -> new WikiPageNotFoundException(pageId));
              // 2) EDITOR 권한 강제(VIEWER 거부). 멤버 아니면 NotFound, 역할 미달이면 Forbidden — 모두 시작 전 동기 throw.
              perms.requireRole(detail.spaceId(), callerId, "EDITOR");
              // WP-3210: 수정 잠금이면 비서 해석·생성 전에 거절한다(적용이 어차피 거절될 작성을 시작하지 않는다).
              if (detail.editLocked()) {
                throw new WikiPageEditLockedException(pageId);
              }
              // 3) 비서 해석(미설정이면 HomeAssistantNotConfiguredException → 일반 4xx).
              return new ComposeContext(detail, assistantResolver.resolve(callerId));
            });
    WikiPageDetail page = ctx.page();
    AssistantSpec spec = ctx.spec();

    // 4) 펌프를 레지스트리에 등록 — correlationId 는 클로저로 각 이벤트 payload 에 실린다.
    // 주체는 요청 스레드에서 잡아 넘긴다 — executor 스레드에는 SecurityContext 가 없어 AUTO 로 떨어지기 때문이다(WP-1829 리뷰 반영).
    AiRunContext actor = AiRunContext.actorFromSecurity(callerId);
    return registry.start(
        callerId,
        executor,
        // 생성 타임아웃 — 스트림 클라이언트 요청 타임아웃과 같은 값(상한 표 + 여유, 최소 120초).
        WikiAiAgentStreamClient.requestTimeout(timeouts),
        correlationId ->
            () ->
                AiRunScope.run(
                    actor,
                    () -> {
                      // WP-381: 공통 + 노트 메모리(읽기 전용, 실패해도 빈 목록 — 작성은 그대로). 트랜잭션이 없는 펌프 스레드(권한 확인 뒤)에서
                      // 읽는다 — 이유는 AiMemoryReader#readForEntry.
                      // WP-383: 지시문(draft 의 prompt)으로 관련 메모리를 고른다 — 없으면 고정 + 최신.
                      List<AiMemoryLine> memories =
                          memoryReader.readForEntry(
                              callerId,
                              AiMemoryReader.WIKI,
                              req.prompt() == null || req.prompt().isBlank() ? null : req.prompt());
                      // WP-386: 조직 + 이 페이지 스페이스 공용 메모리(팀 스페이스이고 구성원일 때만 — 리더가 권한을 다시 본다).
                      SharedMemories shared =
                          SharedMemories.orEmpty(
                              sharedReader.readForUser(callerId, "WIKI_SPACE", page.spaceId()));
                      AgentBody body =
                          new AgentBody(
                              req.action(),
                              page.title(),
                              // WP-1302: 노트 본문을 쓰지 않는 액션(fix_html — 블록 소스만 고친다)에는 큰 본문을 싣지 않는다.
                              page.body() == null || !req.action().usesPageBody()
                                  ? ""
                                  : page.body(),
                              req.selection(),
                              req.prompt(),
                              // WP-1302: 고른 요소가 없으면 필드를 뺀다(빈 목록도 null — zod optional 은 null 을
                              // 거절하고, 빈 배열은 뜻이 없다).
                              req.targets() == null || req.targets().isEmpty()
                                  ? null
                                  : req.targets(),
                              spec.agentUserId(),
                              spec.model(),
                              spec.thinkingDepth(),
                              spec.maxTurns(),
                              timeouts.timeoutMs(AiCall.WIKI_COMPOSE),
                              memories,
                              shared.items(),
                              shared.moreCount());
                      // #736: 델타가 한 번이라도 전달됐으면(부분 텍스트가 이미 에디터에 삽입·자동저장 예정) 정상
                      // 완료/취소/에러 어느 경로로 끝나든 attribution 을 기록한다 — "정상 종료만 기록"하면 취소·
                      // 타임아웃으로 끝난 스트림도 실제로는 AI 텍스트가 남는데 신호가 빠지는 false negative 가 생긴다.
                      AtomicBoolean delivered = new AtomicBoolean(false);
                      try {
                        agent.stream(
                            body,
                            text -> {
                              delivered.set(true);
                              sseRegistry.fanOut(
                                  Set.of(callerId),
                                  "wiki.ai.delta",
                                  Map.of("correlationId", correlationId, "text", text));
                            },
                            () -> {
                              if (delivered.get()) {
                                recordAiUsageSafely(pageId, req.action());
                              }
                              sseRegistry.fanOut(
                                  Set.of(callerId),
                                  "wiki.ai.done",
                                  Map.of("correlationId", correlationId));
                            });
                      } catch (Exception e) {
                        if (delivered.get()) {
                          recordAiUsageSafely(pageId, req.action());
                        }
                        // 취소(Future.cancel(true))가 펌프 스레드를 인터럽트할 때, 블로킹 중이던 JDK HttpClient 의
                        // ofLines() read 는 isInterrupted() 로 조용히 리턴하지 않고 InterruptedException 이 감싸인
                        // 예외(UncheckedIOException/InterruptedIOException 등)를 던진다 — catch 진입 시점엔 이미
                        // 인터럽트 플래그도 소비돼 있어 Thread.currentThread().isInterrupted() 로는 취소 여부를 판별할
                        // 수 없다. 원인 체인을 순회해 InterruptedException/InterruptedIOException 을 찾아 구분한다.
                        boolean cancelled = isInterruption(e);
                        Map<String, Object> payload =
                            cancelled
                                ? Map.of("correlationId", correlationId, "cancelled", true)
                                : Map.of("correlationId", correlationId, "message", e.getMessage());
                        sseRegistry.fanOut(Set.of(callerId), "wiki.ai.error", payload);
                      }
                    }));
  }

  /** 읽기 트랜잭션에서 해석한 페이지·비서 — 트랜잭션이 끝난 뒤 레지스트리 등록과 펌프에 넘긴다. */
  private record ComposeContext(WikiPageDetail page, AssistantSpec spec) {}

  /**
   * attribution 은 부가 신호일 뿐이라 실패해도 스트림 완료/에러 이벤트를 막지 않는다(§3 실패 격리) — 예외를 삼키고 경고 로그만 남긴다. {@code
   * pageService.recordAiUsage} 는 외부 빈(WikiPageService) 호출이라 {@code @Transactional} 프록시가 정상
   * 적용되고(자기호출 아님), 실행 스레드는 wikiAiStreamExecutor 의 TenantContextTaskDecorator 가 이미 tenant 를 복원해둔 상태라
   * RLS GUC 도 정상 주입된다.
   */
  private void recordAiUsageSafely(long pageId, WikiAiAction action) {
    try {
      pageService.recordAiUsage(pageId, action);
    } catch (Exception e) {
      log.warn("wiki AI attribution 기록 실패(pageId={}, action={})", pageId, action, e);
    }
  }

  /** 진행 중인 생성을 취소한다. 소유자 불일치/미존재면 레지스트리가 403/404 예외를 던진다. */
  public void cancelCompose(String correlationId, long callerId) {
    registry.cancel(correlationId, callerId);
  }

  /**
   * 예외 체인(cause chain)을 순회해 InterruptedException/InterruptedIOException 이 있는지 검사한다. 취소
   * (Future.cancel(true)) 로 인한 인터럽트가 JDK HttpClient 블로킹 read 를 통과할 때 여러 겹으로 감싸질 수 있어(예:
   * UncheckedIOException(IOException(InterruptedException))), 최상위 타입만 보면 취소를 놓친다.
   */
  private static boolean isInterruption(Throwable e) {
    for (Throwable cur = e; cur != null; cur = cur.getCause()) {
      if (cur instanceof InterruptedException || cur instanceof InterruptedIOException) {
        return true;
      }
    }
    return false;
  }

  /**
   * ai-agent /wiki/compose 요청 본문. 와이어 계약(zod) 과 1:1.
   *
   * <ul>
   *   <li>action 은 {@link WikiAiAction} 의 소문자 @JsonValue 로 직렬화된다.
   *   <li>selection/prompt 가 null 이면 필드를 생략한다 — zod {@code .optional()} 은 null 이 아닌 undefined 만 허용.
   * </ul>
   */
  @JsonInclude(JsonInclude.Include.NON_NULL)
  record AgentBody(
      WikiAiAction action,
      String pageTitle,
      String pageBody,
      String selection,
      String prompt,
      /** WP-1302 fix_html 고른 요소 설명 — null 이면 생략(블록 전체가 대상). */
      List<String> targets,
      long assistantAgentId,
      String model,
      String thinkingDepth,
      int maxTurns,
      int timeoutMs,
      /** WP-381: 공통 + 노트 메모리 — ai-agent 가 요청문 맨 앞 읽기 전용 블록으로 싣는다. null 이면 생략. */
      List<AiMemoryLine> memories,
      /** WP-386: 조직 + 이 스페이스 공용 메모리 줄 — ai-agent 가 「공용 메모리」 블록으로 싣는다. */
      List<SharedMemoryLine> sharedMemories,
      /** WP-386: 예산 때문에 싣지 못한 공용 메모리 개수. */
      int sharedMemoryMoreCount) {}
}
