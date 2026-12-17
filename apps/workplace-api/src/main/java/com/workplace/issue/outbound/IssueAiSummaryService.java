package com.workplace.issue.outbound;

import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunKinds;
import com.workplace.auth.exception.AssistantLimitWaitingException;
import com.workplace.auth.service.AssistantLimitGuard;
import com.workplace.auth.service.AssistantResolution;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.outbound.AiAgentProperties;
import com.workplace.issue.dto.IssueCommentResponse;
import com.workplace.issue.dto.IssueHistoryEntryResponse;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.exception.IssueAiAssistantUnavailableException;
import com.workplace.issue.exception.IssueAiDisabledException;
import com.workplace.issue.exception.IssueAiException;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCommentedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCreatedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.outbound.dto.ChatExcerpt;
import com.workplace.issue.outbound.dto.IssueSummaryRequest;
import com.workplace.issue.outbound.dto.IssueSummaryResult;
import com.workplace.issue.repository.IssueAiSummaryRepository;
import com.workplace.issue.repository.IssueCommentRepository;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueRelationService;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Optional;
import java.util.function.BiFunction;
import java.util.function.Function;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 이슈 AI 현황 요약 서비스.
 *
 * <p><b>생성 경로:</b> 명시적 버튼({@link #generateOnDemand})이 유일한 생성 경로. 한 번 저장본이 생긴 이슈만 이벤트 리스너({@link
 * #regenerate})가 자동 갱신(opt-in).
 *
 * <p><b>agent 선택:</b> 프로젝트 유형 기반. PERSONAL → 프로젝트 소유자 개인 비서 우선(공용 폴백), TEAM → 테넌트 공용 비서. caller 신원
 * 기반이 아님(두 사용자가 같은 비서를 써야 하고, 자동 갱신 경로엔 caller 없음).
 *
 * <p><b>RLS/tx/GUC:</b>
 *
 * <ul>
 *   <li>{@code issueAiSummaryExecutor}(TenantContextTaskDecorator)가 워커 스레드로 테넌트를 전파 → 각 txTemplate
 *       이 GUC 주입.
 *   <li>HTTP(최대 90s)는 항상 트랜잭션 밖 — 커넥션 고갈 방지(#232).
 *   <li>self-invoked {@code @Transactional} 금지 — 프록시 우회 → GUC 미주입. 대신 TransactionTemplate 명시 사용.
 * </ul>
 */
@Slf4j
@Service
public class IssueAiSummaryService {

  /** 채팅 발췌 최대 행 수 — AI 컨텍스트 윈도우·비용 절감. */
  static final int CHAT_LIMIT = 50;

  /** 코멘트 전체 합계 예산(WP-885) — 최신 코멘트부터 채우고 넘기 전에 멈춘다(오래된 것이 먼저 빠짐). 생략 표식까지 센 실제 전송 글자 수 기준. */
  static final int COMMENTS_TOTAL_MAX_CHARS = 40_000;

  /**
   * 채팅 발췌 전체 합계 예산 — 최신 메시지부터 채우고 넘기 전에 멈춘다(오래된 것이 먼저 빠짐). 채팅 행 수는 {@link #CHAT_LIMIT} 로만 묶여 있어 긴
   * 메시지가 섞이면 코멘트 예산과 별개로 입력을 넘칠 수 있다. 변경 이력은 제목·상태명·날짜·소형 JSON 같은 짧은 구조화 이벤트라 예산을 두지 않는다.
   */
  static final int CHAT_TOTAL_MAX_CHARS = 20_000;

  private final IssueRepository issueRepo;
  private final IssueCommentRepository commentRepo;
  private final IssueHistoryRepository historyRepo;
  private final IssueAiSummaryRepository summaryRepo;
  private final AiAgentIssueClient client;
  private final TransactionTemplate txTemplate;
  private final AssistantResolver assistantResolver;
  private final AssistantLimitGuard limitGuard;
  private final ProjectRepository projectRepo;
  private final IssueChatExcerptReader chatReader;
  private final IssueRelationService relationService;
  private final AiAgentProperties aiAgentProperties;

  /** AI 호출 종류별 실행 상한 표(WP-2111). */
  private final AiCallTimeouts timeouts;

  /** AI 연동이 꺼져 있을 때 「요약 생성」 버튼에 보이는 문구(WP-1640). */
  static final String DISABLED_MESSAGE = "AI 연동이 꺼져 있어 요약을 만들 수 없습니다.";

  public IssueAiSummaryService(
      IssueRepository issueRepo,
      IssueCommentRepository commentRepo,
      IssueHistoryRepository historyRepo,
      IssueAiSummaryRepository summaryRepo,
      AiAgentIssueClient client,
      PlatformTransactionManager txManager,
      AssistantResolver assistantResolver,
      AssistantLimitGuard limitGuard,
      ProjectRepository projectRepo,
      IssueChatExcerptReader chatReader,
      IssueRelationService relationService,
      AiAgentProperties aiAgentProperties,
      AiCallTimeouts timeouts) {
    this.issueRepo = issueRepo;
    this.commentRepo = commentRepo;
    this.historyRepo = historyRepo;
    this.summaryRepo = summaryRepo;
    this.client = client;
    this.txTemplate = new TransactionTemplate(txManager);
    this.assistantResolver = assistantResolver;
    this.limitGuard = limitGuard;
    this.projectRepo = projectRepo;
    this.chatReader = chatReader;
    this.relationService = relationService;
    this.aiAgentProperties = aiAgentProperties;
    this.timeouts = timeouts;
  }

  /** 이슈 생성 이벤트 핸들러. AFTER_COMMIT — 커밋 후 별도 워커 스레드에서 opt-in 자동 갱신. */
  @Async("issueAiSummaryExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onCreated(IssueCreatedEvent e) {
    regenerate(e.issueId());
  }

  /** 코멘트 추가 이벤트 핸들러. AFTER_COMMIT — 커밋 후 별도 워커 스레드에서 opt-in 자동 갱신. */
  @Async("issueAiSummaryExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onCommented(IssueCommentedEvent e) {
    regenerate(e.issueId());
  }

  /** 상태 변경 이벤트 핸들러. AFTER_COMMIT — 커밋 후 별도 워커 스레드에서 opt-in 자동 갱신. */
  @Async("issueAiSummaryExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onStatusChanged(IssueStatusChangedEvent e) {
    regenerate(e.issueId());
  }

  /** 사용자 요청(버튼) 경로 — 생성 실패/agent 없음/빈 요약은 예외로 전파(컨트롤러 4xx/5xx). */
  public void generateOnDemand(long issueId) {
    // AI 연동이 꺼져 있으면 ai-agent 를 부르지 않고 409 로 알린다(WP-1640).
    if (!aiAgentProperties.enabled()) throw new IssueAiDisabledException(DISABLED_MESSAGE);
    generateInternal(issueId);
  }

  /**
   * 요약 1건 생성·저장의 공통 코어.
   *
   * <ol>
   *   <li>tx1: 이슈 메타·본문·코멘트·히스토리·프로젝트 row 수집 + 채팅 발췌(포트) — GUC 주입 필요
   *   <li>프로젝트 유형별 agent 해석 — 없으면 IssueAiAssistantUnavailableException
   *   <li>tx 밖: ai-agent HTTP(최대 90s)
   *   <li>빈 가드: 공백 요약이면 IssueAiException
   *   <li>tx2: upsert
   * </ol>
   *
   * <p>주의: projectRepo.findById 도 tx1 안에서 실행 — PROJECT 테이블은 RLS 보호이므로 트랜잭션(GUC 주입) 밖에서 읽으면
   * fail-closed 로 빈 결과를 반환한다.
   */
  private void generateInternal(long issueId) {
    // ── 단계 1: 트랜잭션 안에서 메타·코멘트·히스토리·프로젝트 수집 ─────────────────────
    // TenantAwareTransactionManager 가 GUC 를 주입해 RLS-보호 테이블에 접근 가능.
    // projectRepo.findById 도 이 트랜잭션 안에서 실행 — RLS fail-closed 방지.
    Gathered gathered =
        txTemplate.execute(
            status -> {
              Optional<IssueRow> meta = issueRepo.findById(issueId);
              if (meta.isEmpty()) return null;
              IssueRow issue = meta.get();
              List<IssueCommentResponse> comments = commentRepo.findByIssue(issueId);
              List<ChatExcerpt> chat = chatReader.recentForIssue(issueId, CHAT_LIMIT);
              // 프로젝트 row 도 GUC 필요 — 같은 트랜잭션에서 읽는다
              Optional<ProjectRow> project = projectRepo.findById(issue.projectId());
              // 요약은 그 이슈를 읽는 모든 사람이 보므로, 관계 이력의 다른 프로젝트 상대는 OPEN 만 남기고 가린다(WP-887 — 특정 조회자가 없다).
              List<IssueHistoryEntryResponse> history =
                  project
                      .map(
                          p ->
                              relationService.redactHistory(
                                  null, p, historyRepo.findByIssue(issueId)))
                      .orElse(List.of());
              return new Gathered(issue, comments, history, chat, project.orElse(null));
            });

    if (gathered == null || gathered.project() == null) {
      log.debug("이슈 또는 프로젝트 메타 없음 — 요약 생략 issueId={}", issueId);
      return;
    }

    // ── 단계 2: 프로젝트 유형별 비서 해석 ───────────────────────────────────────────
    // PERSONAL → 소유자 개인 비서 우선(공용 폴백), TEAM → 테넌트 공용 비서.
    // AssistantResolver 메서드들은 @Transactional(readOnly)으로 자체 GUC 주입.
    AssistantSpec spec = resolveAssistant(gathered.project(), issueId);

    // ── 단계 3: ai-agent HTTP 요청(트랜잭션 밖) ─────────────────────────────────────
    // 최대 90s — 커넥션 비점유.
    IssueSummaryRequest req = toRequest(gathered, spec);
    // 실패 시 IssueAiException 전파 — 한도로 실패하면 그 자격을 대기로 건다(WP-2108).
    IssueSummaryResult result = limitGuard.call(spec, () -> client.summarizeProgress(req));

    // ── 단계 4: 빈 가드 ──────────────────────────────────────────────────────────────
    if (result == null || result.summary() == null || result.summary().isBlank()) {
      throw new IssueAiException("AI가 빈 요약을 반환했습니다. 잠시 후 다시 시도해주세요.", null);
    }

    // ── 단계 5: 트랜잭션 안에서 upsert ──────────────────────────────────────────────
    String summary = result.summary();
    String nextAction = result.nextAction();
    txTemplate.executeWithoutResult(s -> summaryRepo.upsert(issueId, summary, nextAction));
    log.debug("이슈 요약 저장 완료 issueId={}", issueId);
  }

  /**
   * 자동 갱신 — opt-in(저장본 존재) 이슈만. 저장본 없으면 자동 생성하지 않는다.
   *
   * <p>agent 미설정/빈 요약/HTTP 실패는 조용히 skip — 기존 저장본 유지.
   *
   * <p>패키지 가시성 — 테스트에서 직접 호출(TenantContext 명시 설정 후).
   */
  void regenerate(long issueId) {
    // AI 연동이 꺼져 있으면 자동 갱신을 하지 않는다(WP-1640) — 저장본은 그대로 둔다.
    if (!aiAgentProperties.enabled()) return;
    // opt-in 게이트: 저장본 없는 이슈는 자동 갱신 대상이 아님.
    if (!hasStoredSummary(issueId)) {
      log.debug("저장본 없음(미-opt-in) — 자동 요약 생략 issueId={}", issueId);
      return;
    }
    try {
      generateInternal(issueId);
    } catch (IssueAiAssistantUnavailableException
        | AssistantLimitWaitingException
        | IssueAiException ex) {
      log.warn("이슈 요약 자동 갱신 실패 issueId={}: {}", issueId, ex.getMessage());
    }
  }

  /**
   * 저장본(opt-in) 존재 여부.
   *
   * <p>⚠️ 반드시 트랜잭션 안에서 조회한다 — issue_ai_summary 는 FORCE RLS 라, @Async 워커 스레드에서 tx 밖 bare read 하면
   * GUC(app.tenant_id) 미주입 → fail-closed 로 항상 empty 가 되어 자동 갱신이 영구 skip 된다. (테스트 프로파일은 세션 GUC 기본값이
   * 있어 마스킹되므로 프로덕션에서만 드러나는 함정.)
   *
   * <p>패키지 가시성 — RLS 가드 테스트에서 비-default 테넌트로 직접 호출.
   */
  boolean hasStoredSummary(long issueId) {
    return Boolean.TRUE.equals(txTemplate.execute(s -> summaryRepo.find(issueId).isPresent()));
  }

  /**
   * 프로젝트 유형별 비서 해석.
   *
   * <ul>
   *   <li>PERSONAL: 소유자 개인 비서 우선 → 공용 비서 폴백
   *   <li>TEAM: 테넌트 공용 비서
   * </ul>
   *
   * 토큰 보유 agent 없으면 {@link IssueAiAssistantUnavailableException}.
   */
  private AssistantSpec resolveAssistant(ProjectRow project, long issueId) {
    AssistantResolution resolution =
        assistantResolver.projectResolution(project.isPersonal(), project.ownerId());
    // 한도 대기 중이면 specOrSkip 이 SKIPPED(limit_wait)를 한 번 남긴다(WP-2108) — 비서가 없는 것과 달리 사용자에게는 한도 안내를
    // 던진다.
    var spec =
        limitGuard.specOrSkip(
            resolution,
            AiRunKinds.ISSUE_PROGRESS_SUMMARY,
            new AiRunContext("ISSUE", String.valueOf(issueId), null, null, null, null));
    if (spec.isPresent()) return spec.get();
    resolution.throwIfWaiting();
    throw new IssueAiAssistantUnavailableException();
  }

  /** {@link #selectNewestWithinBudget} 결과 — 시간 오름차순으로 보낼 줄과, 합계 예산 때문에 통째로 빠진 오래된 항목 수. */
  record Selected<L>(List<L> lines, int omittedCount) {}

  /**
   * 최신 항목부터 합계 예산({@code totalMax})까지만 담고 멈춘다(WP-885). 각 항목 본문은 {@code perItemMax} 로 자르며(생략 표식 포함),
   * 더 오래된 것은 건너뛰고 채우지 않는다 — 중간이 비는 대신 최근 맥락이 연속된다. 합계는 생략 표식까지 센 실제 전송 글자 수 기준이다(표식을 빼면 건수가 많을 때
   * 상한을 조금씩 넘는다). 입력은 시간 오름차순이며 출력도 오름차순(ai-agent 프롬프트가 시간순을 전제).
   */
  static <T, L> Selected<L> selectNewestWithinBudget(
      List<T> items,
      Function<T, String> body,
      int perItemMax,
      int totalMax,
      BiFunction<T, String, L> toLine) {
    ArrayDeque<L> picked = new ArrayDeque<>();
    int total = 0;
    for (int i = items.size() - 1; i >= 0; i--) {
      T item = items.get(i);
      String raw = body.apply(item);
      String text = raw == null ? "" : IssueAiInputText.truncate(raw, perItemMax);
      if (total + text.length() > totalMax) break;
      total += text.length();
      picked.addFirst(toLine.apply(item, text));
    }
    return new Selected<>(List.copyOf(picked), items.size() - picked.size());
  }

  /**
   * AI 요약에 보낼 코멘트를 고른다 — 건당 {@link IssueAiInputText#AI_ITEM_MAX_CHARS}, 합계 {@link
   * #COMMENTS_TOTAL_MAX_CHARS}.
   */
  static Selected<IssueSummaryRequest.CommentLine> selectComments(
      List<IssueCommentResponse> comments) {
    return selectNewestWithinBudget(
        comments,
        IssueCommentResponse::body,
        IssueAiInputText.AI_ITEM_MAX_CHARS,
        COMMENTS_TOTAL_MAX_CHARS,
        (c, body) ->
            new IssueSummaryRequest.CommentLine(
                c.authorName(), body, c.createdAt() != null ? c.createdAt().toString() : null));
  }

  /**
   * AI 요약에 보낼 채팅 발췌를 고른다 — 건당 {@link IssueAiInputText#AI_ITEM_MAX_CHARS}, 합계 {@link
   * #CHAT_TOTAL_MAX_CHARS}.
   */
  static Selected<IssueSummaryRequest.ChatLine> selectChat(List<ChatExcerpt> chat) {
    return selectNewestWithinBudget(
        chat,
        ChatExcerpt::body,
        IssueAiInputText.AI_ITEM_MAX_CHARS,
        CHAT_TOTAL_MAX_CHARS,
        (m, body) ->
            new IssueSummaryRequest.ChatLine(
                m.authorName(),
                m.authorKind(),
                body,
                m.createdAt() != null ? m.createdAt().toString() : null));
  }

  /** 수집 데이터를 ai-agent 요청 DTO 로 변환. spec·body·chat 포함. 본문·코멘트는 WP-885 입력 예산으로 자른다. */
  IssueSummaryRequest toRequest(Gathered g, AssistantSpec spec) {
    IssueRow meta = g.meta();
    Selected<IssueSummaryRequest.CommentLine> selected = selectComments(g.comments());
    List<IssueSummaryRequest.CommentLine> comments = selected.lines();
    List<IssueSummaryRequest.HistoryLine> history =
        g.history().stream()
            .map(
                h ->
                    new IssueSummaryRequest.HistoryLine(
                        h.actorName(),
                        h.eventType(),
                        h.fromValue(),
                        h.toValue(),
                        h.createdAt() != null ? h.createdAt().toString() : null))
            .toList();
    Selected<IssueSummaryRequest.ChatLine> selectedChat = selectChat(g.chat());
    return new IssueSummaryRequest(
        meta.title(),
        // 본문 없는 이슈는 null 대신 빈 문자열 — ai-agent zod(string)가 null 을 거부(400)하지 않도록.
        meta.body() != null
            ? IssueAiInputText.truncate(meta.body(), IssueAiInputText.AI_BODY_MAX_CHARS)
            : "",
        meta.status(),
        meta.statusName(),
        meta.priority(),
        meta.dueDate() != null ? meta.dueDate().toString() : null,
        comments,
        selected.omittedCount(),
        history,
        selectedChat.lines(),
        selectedChat.omittedCount(),
        spec.agentUserId(),
        spec.model(),
        spec.maxTurns(),
        timeouts.timeoutMs(AiCall.ISSUE_PROGRESS_SUMMARY));
  }

  /**
   * 수집 중간 결과 컨테이너. 1개 트랜잭션에서 읽은 메타·코멘트·히스토리·채팅·프로젝트를 트랜잭션 밖에서 참조하기 위해 record 로 묶음.
   *
   * <p>패키지 가시성 — 단위 테스트에서 구조 검증 시 사용 가능.
   */
  record Gathered(
      IssueRow meta,
      List<IssueCommentResponse> comments,
      List<IssueHistoryEntryResponse> history,
      List<ChatExcerpt> chat,
      ProjectRow project) {}
}
