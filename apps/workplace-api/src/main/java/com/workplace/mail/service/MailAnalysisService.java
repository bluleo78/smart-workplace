package com.workplace.mail.service;

import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunKinds;
import com.workplace.airun.context.AiRunScope;
import com.workplace.auth.service.AssistantLimitGuard;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.ai.AiMemoryLine;
import com.workplace.global.ai.AiMemoryReader;
import com.workplace.global.util.Texts;
import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.dto.UserMailProfile;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentResult;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalResult;
import com.workplace.mail.outbound.MailAiMessages.Me;
import com.workplace.mail.outbound.MailAiMessages.Recipient;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckMail;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckRequest;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckResult;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckTarget;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckRequest;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckResult;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckTarget;
import com.workplace.mail.outbound.MailAiMessages.TodoItem;
import com.workplace.mail.outbound.MailChangeNotifier;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.repository.EmailMessageRepository.AnalysisContext;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.service.MailTodoWatchGate.Check;
import com.workplace.mail.util.MailAddresses;
import com.workplace.mail.util.MailCategoryRules;
import com.workplace.mail.util.NeedsReplyRules;
import com.workplace.mail.util.NewContentExtractor;
import com.workplace.mail.util.SingleFlight;
import java.time.Duration;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.function.Function;
import java.util.stream.Stream;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.StringUtils;

/**
 * 메일 AI 분석(WP-149) — ③ 원본 분석(원본별 1회 · 공통 비서 · 분류+객관 요약)과 ④ 개인 분석(사본별 1회 · 개인→공통 비서)을 수행하고 ⑤ 최종
 * 회신필요를 갱신한다.
 *
 * <p>LLM 호출은 트랜잭션 밖에서 하고 컨텍스트 조회·결과 저장만 짧은 트랜잭션({@code txTemplate}, @Primary
 * TenantAwareTransactionManager 라 RLS GUC 주입)으로 감싼다(#232). 같은 원본·사본을 동시에 분석하지 않도록 {@link
 * SingleFlight} 로 묶는다. ④ 입력에는 "나" 프로필({@link UserMailProfileBuilder})과 보강 블록({@link
 * PersonalContextLoader})을 더한다(WP-150).
 */
@Slf4j
@Service
public class MailAnalysisService {

  /** 요약 생략 기준 — 새 본문이 이 길이 이하면 요약하지 않는다(짧은 메일은 본문이 곧 요약). */
  public static final int SUMMARY_MIN_CHARS = 400;

  /** 단발 호출이라 turn 1 고정. */
  private static final int MAX_TURNS = 1;

  /** WP-2391 받은 시각 표기 형식 — 「yyyy-MM-dd(요일) HH:mm」. */
  private static final DateTimeFormatter RECEIVED_AT_FORMAT =
      DateTimeFormatter.ofPattern("yyyy-MM-dd(E) HH:mm", Locale.KOREAN);

  /** 사용자가 사는 시간대(KST) — 받은 시각 표기·메일 할 일 백필 하루 상한의 날짜 기준(WP-2393). */
  static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

  /** WP-2391 한 메일에서 저장할 할 일 제안 최대 건수. */
  private static final int TODO_MAX = 5;

  /** WP-2391 할 일 제목 최대 길이. */
  private static final int TODO_TITLE_MAX = 120;

  /** WP-2391 할 일 근거 인용 최대 길이. */
  private static final int TODO_EVIDENCE_MAX = 300;

  /** WP-2391 스레드 키 최대 길이. */
  private static final int THREAD_KEY_MAX = 512;

  /**
   * WP-2391 할 일 제안을 뽑는 범위 — 받은 지 이만큼(일) 이내인 메일만. 기획 「뽑는 범위 최근 14일」: 오래된 메일에서 지금 의미 없는 제안이 쏟아지지 않게
   * 한다.
   */
  static final int TODO_RECENT_DAYS = 14;

  /**
   * WP-2393 보낸 메일 방향 값 — ai-agent 가 회신 대기 할 일만 돌려준다. ai-agent 의 mailDirection('SENT') 값과 반드시 같아야
   * 한다(한쪽만 바꾸면 방향이 무시된다).
   */
  static final String DIRECTION_SENT = "SENT";

  /** WP-2393 회신 대기 할 일 종류 — 보낸 메일에서 저장하는 유일한 종류. */
  static final String KIND_AWAITING_REPLY = "AWAITING_REPLY";

  /** WP-2391 할 일 제안의 허용 종류 — 내가 할 일·회신 대기. */
  static final Set<String> TODO_KINDS = Set.of("MY_TASK", KIND_AWAITING_REPLY);

  /** WP-2393 보낸 메일에서 남기는 종류 — 내가 보낸 메일에서 「내가 할 일」은 뽑지 않는다. */
  static final Set<String> SENT_TODO_KINDS = Set.of(KIND_AWAITING_REPLY);

  /**
   * 다른 스레드가 같은 메일을 분석 중일 때 기다리는 상한에 더하는 여유 — 리더의 최악(분석 호출 읽기 상한)에 이만큼 더 기다려, 기다리는 쪽이 리더보다 먼저 포기하지
   * 않게 한다(WP-2111 — 예전 고정 150초는 상한을 덮어쓰면 리더보다 짧아졌다).
   */
  static final Duration SINGLE_FLIGHT_EXTRA = Duration.ofSeconds(30);

  private final AiAgentMailClient mailClient;
  private final EmailMessageRepository messageRepo;
  private final EmailContentRepository contentRepo;
  private final MailTodoSuggestionRepository todoRepo;
  private final UserMailProfileBuilder profileBuilder;
  private final PersonalContextLoader contextLoader;
  private final AssistantResolver assistantResolver;
  private final AssistantLimitGuard limitGuard;
  private final NeedsReplyFinalizer finalizer;
  private final MailChangeNotifier notifier;
  private final AiMemoryReader memoryReader;
  private final TransactionTemplate txTemplate;

  /** AI 호출 실행 상한 표 — 분석 호출은 비서 설정이 아니라 이 표의 값을 싣는다(WP-2111). */
  private final AiCallTimeouts timeouts;

  /** 같은 메일 분석 단일 실행 — 대기 상한은 생성자에서 {@link #singleFlightWait} 로 정한다. */
  private final SingleFlight singleFlight;

  /** SingleFlight 대기 상한 — 본문·개인 분석 읽기 상한(실행 상한 최대 + 읽기 여유) + {@link #SINGLE_FLIGHT_EXTRA}. */
  static Duration singleFlightWait(AiCallTimeouts timeouts) {
    return timeouts
        .readTimeoutFor(AiCall.MAIL_ANALYZE_CONTENT, AiCall.MAIL_ANALYZE_PERSONAL)
        .plus(SINGLE_FLIGHT_EXTRA);
  }

  public MailAnalysisService(
      AiAgentMailClient mailClient,
      EmailMessageRepository messageRepo,
      EmailContentRepository contentRepo,
      MailTodoSuggestionRepository todoRepo,
      UserMailProfileBuilder profileBuilder,
      PersonalContextLoader contextLoader,
      AssistantResolver assistantResolver,
      AssistantLimitGuard limitGuard,
      NeedsReplyFinalizer finalizer,
      MailChangeNotifier notifier,
      AiMemoryReader memoryReader,
      PlatformTransactionManager txManager,
      AiCallTimeouts timeouts) {
    this.timeouts = timeouts;
    this.singleFlight = new SingleFlight(singleFlightWait(timeouts));
    this.memoryReader = memoryReader;
    this.mailClient = mailClient;
    this.messageRepo = messageRepo;
    this.contentRepo = contentRepo;
    this.todoRepo = todoRepo;
    this.profileBuilder = profileBuilder;
    this.contextLoader = contextLoader;
    this.assistantResolver = assistantResolver;
    this.limitGuard = limitGuard;
    this.finalizer = finalizer;
    this.notifier = notifier;
    this.txTemplate = new TransactionTemplate(txManager);
  }

  /** 분석 컨텍스트(소유 검증 포함). 없으면 null. RLS GUC 주입 짧은 트랜잭션. */
  public AnalysisContext readContext(long userId, long messageId) {
    return txTemplate.execute(
        status -> messageRepo.findAnalysisContextByIdAndUser(userId, messageId).orElse(null));
  }

  /**
   * ③ 원본 분석 — 공통 비서가 있고 content 가 아직 분석되지 않았으면 분류(항상)와 객관 요약(새 본문 > 400자이고 자동 발송이 아닐 때)을 받는다. 자동
   * 발송이면 본문 대신 미리보기를 보낸다. 저장 후 같은 content 의 분석된 사본들의 ⑤ 를 재계산한다.
   *
   * <p>빈 본문은 LLM 을 부르지 않고 시도로도 기록하지 않는다(아직 미적재일 수 있음). LLM·파싱 실패는 예외를 그대로 던진다 — 시도 기록이 남지 않아 다음 백필
   * 대상이 되고, 백그라운드 호출자가 삼킨다. 읽음 여부는 보지 않는다 — 선제 호출부(본문 적재 직후는 INBOX 전체, 백필 대상 술어는 안 읽은 메일)가 대상을 고르고,
   * 열람 시 요약 GET 은 읽은 메일에도 이 메서드를 쓴다.
   *
   * @return 이번 호출이 ai-agent 를 불러 응답을 받았으면 true(분석 대상 아님·비서 없음·빈 본문·다른 실행 대기면 false) — 배치가 "agent 연속
   *     불가" 횟수를 agent 응답 기준으로만 리셋하도록(WP-166)
   */
  public boolean analyzeContent(long userId, long messageId) {
    return analyzeContent(userId, messageId, Started.BACKGROUND);
  }

  /**
   * ③ 원본 분석 — 시작한 쪽({@code started})에 따라 AI 처리 기록의 주체·원본 시각이 달라진다. 공통 비서 조건·빈 본문 처리는 공개 메서드와 같다.
   *
   * @param started 처리를 시작한 쪽 — 열람 시 요약 GET 은 {@link Started#USER}, 백필·적재 후 분석은 {@link
   *     Started#BACKGROUND}
   */
  private boolean analyzeContent(long userId, long messageId, Started started) {
    AnalysisContext pre = readContext(userId, messageId);
    if (!contentAnalyzable(pre)) {
      return false;
    }
    // WP-2108: 공통 비서가 한도 대기면 건너뛰고 기록 — 호출 없이 건너뛴다.
    // 이때도 공통 비서는 「있으므로」 ④ 가 분류를 떠맡지 않는다(wantCategory 는 hasWorkspaceAssistant 로 본다).
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                assistantResolver.workspaceResolution(),
                AiRunKinds.MAIL_ANALYZE_CONTENT,
                runContext(pre, started))
            .orElse(null);
    if (spec == null) {
      return false; // 공통 비서 없음 또는 한도 대기 — ④ 가 분류를 보충한다(없을 때만)
    }
    boolean[] responded = {false}; // 다른 실행을 기다렸다면 이번 호출은 agent 를 부르지 않았다
    singleFlight.run(
        contentKey(pre.contentId()),
        () -> responded[0] = runContentAnalysis(userId, messageId, spec, started));
    return responded[0];
  }

  private boolean runContentAnalysis(
      long userId, long messageId, AssistantSpec spec, Started started) {
    AnalysisContext ctx = readContext(userId, messageId); // 다른 실행을 기다렸다면 그 결과를 반영
    if (!contentAnalyzable(ctx)) {
      return false;
    }
    String newBody = newBody(ctx);
    if (!StringUtils.hasText(newBody)) {
      return false;
    }
    boolean skipSummary = ctx.autoGenerated() || newBody.length() <= SUMMARY_MIN_CHARS;
    // 한도로 실패하면 그 자격을 대기로 건다(WP-2108) — 같은 예외가 그대로 올라간다.
    AnalyzeContentResult r =
        limitGuard.call(
            spec,
            () ->
                AiRunScope.call(
                    runContext(ctx, started),
                    () ->
                        mailClient.analyzeContent(
                            contentRequest(
                                ctx,
                                bodyInput(ctx, newBody),
                                true,
                                !skipSummary,
                                spec,
                                ctx.senderIsMember(),
                                timeouts))));
    // WP-1340·1342: 검증 뒤 결정적 보정(광고 표기·사내 발신)
    String category =
        MailCategoryRules.sharedCategory(r.category(), ctx.subject(), ctx.senderIsMember());
    String summary = skipSummary ? null : r.summary();
    txTemplate.executeWithoutResult(
        status -> {
          if (messageRepo.saveContentAnalysis(messageId, category, summary, skipSummary)) {
            finalizer.contentChanged(ctx.contentId());
          }
        });
    return true;
  }

  /**
   * 공통 티어 요약 생성(요약 GET·"AI 요약" 버튼). force=false: 미분석이면 ③ 전체 실행. force=true: 생략을 무시하고 새 본문으로 요약을 받아
   * 저장(자동 발송이어도 미리보기 대신 본문, 분류는 비어 있을 때만 함께 받아 채움).
   *
   * @return 시도 가능 여부(공통 비서 없음·미적재면 false)
   */
  public boolean generateContentSummary(long userId, long messageId, boolean force) {
    AnalysisContext ctx = readContext(userId, messageId);
    if (ctx == null || !ctx.fetched() || ctx.contentId() == null) {
      return false;
    }
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                assistantResolver.workspaceResolution(),
                AiRunKinds.MAIL_ANALYZE_CONTENT,
                runContext(ctx, Started.USER))
            .orElse(null);
    if (spec == null) {
      return false;
    }
    if (!force) {
      // 사람이 연 메일의 선제 분석 — 자동 분석과 같은 흐름이지만 시작한 쪽은 사람이므로 사용자 맥락으로 기록한다(WP-1829 리뷰 후속).
      analyzeContent(userId, messageId, Started.USER);
      return true;
    }
    runForced(contentKey(ctx.contentId()), () -> runForcedContentSummary(userId, messageId, spec));
    return true;
  }

  /**
   * 강제 생성용 단일 실행. 같은 키의 다른 실행(요약 GET 의 생략 처리 등)이 진행 중이면 {@code run} 은 기다리기만 하고 false 를 돌려주는데, 그대로
   * 끝내면 강제 요청이 아무 일도 하지 않아 요약 없이 EMPTY 가 된다. 그래서 한 번 더 시도한다 — 작업은 컨텍스트를 다시 읽어 요약이 이미 있으면 아무것도 하지
   * 않으므로 중복 LLM 호출은 없다. 두 번째도 기다리기만 했다면 그대로 끝낸다.
   */
  private void runForced(String key, Runnable work) {
    if (!singleFlight.run(key, work)) {
      singleFlight.run(key, work);
    }
  }

  private void runForcedContentSummary(long userId, long messageId, AssistantSpec spec) {
    AnalysisContext ctx = readContext(userId, messageId);
    if (ctx == null || StringUtils.hasText(ctx.contentSummary())) {
      return; // 기다리는 동안 다른 실행이 요약을 만듦
    }
    String newBody = newBody(ctx);
    if (!StringUtils.hasText(newBody)) {
      return;
    }
    // 강제 생성은 자동 발송이어도 미리보기 대신 새 본문으로 요약만 받는다. 단 ③ 이 안 돌아 분류가 비어 있으면 분류도 함께 받는다 —
    // 강제 생성이 ai_summarized_at 을 기록해 이후 ③ 이 다시 돌지 않으므로, 여기서 못 채우면 분류가 영구히 빈다(기존 분류는 불변).
    boolean wantCategory = ctx.contentCategory() == null;
    boolean member = wantCategory && ctx.senderIsMember(); // 분류를 받을 때만 신호를 싣는다
    AnalyzeContentResult r =
        limitGuard.call(
            spec,
            () ->
                AiRunScope.call(
                    runContext(
                        ctx,
                        Started.USER), // 사용자가 누른 강제 요약 — 주체는 SecurityContext 기본값, 원본 시각 비움(WP-1829)
                    () ->
                        mailClient.analyzeContent(
                            contentRequest(
                                ctx, newBody, wantCategory, true, spec, member, timeouts))));
    String category =
        wantCategory ? MailCategoryRules.sharedCategory(r.category(), ctx.subject(), member) : null;
    txTemplate.executeWithoutResult(
        status -> {
          messageRepo.saveForcedContentSummary(messageId, r.summary());
          if (category != null && messageRepo.fillContentCategoryIfEmpty(messageId, category)) {
            finalizer.contentChanged(ctx.contentId()); // 늦게 채운 분류를 ⑤ 에 반영·소유자 화면 무효화
          }
        });
  }

  /** 규칙만으로 회신 필요가 정해져 LLM 을 부르지 않을 때의 ④ 결과 — raw needsReply=false, 요약·분류·기억 반영 없음(WP-1812). */
  private static final AnalyzePersonalResult RULE_SKIPPED_RESULT =
      new AnalyzePersonalResult(false, null, false, null);

  /** WP-1829: 대상 라벨(제목) 최대 길이. */
  private static final int RUN_LABEL_MAX = 200;

  /** 처리를 시작한 쪽 — 기록 맥락이 달라진다(WP-1829 리뷰 후속). */
  private enum Started {
    /** 백필·동기화 같은 자동 분석 — 주체 AUTO, 원본 시각은 메일 수신 시각. */
    BACKGROUND,
    /** 사람이 시작한 처리(열람 시 요약 GET·강제 요약 버튼) — 주체는 SecurityContext 기본값, 원본 시각은 비움(WP-1829 할 일 3). */
    USER
  }

  /**
   * WP-1829: 처리 맥락 — 대상은 메일 사본(id·제목 200자 자름), 시작한 쪽에 따라 주체·원본 시각이 정해진다. 열람 시 요약 GET 처럼 사람이 시작한
   * 처리까지 자동 분석 맥락(AUTO+수신 시각)으로 기록하면 처리 이력이 사람이 한 일로 보이지 않는다(WP-1829 리뷰 후속). 헤더 조립은 호출 인터셉터가 맡고
   * 여기서는 값만 정한다.
   */
  private static AiRunContext runContext(AnalysisContext ctx, Started started) {
    boolean user = started == Started.USER;
    String subject = ctx.subject();
    String label =
        subject == null
            ? null
            : subject.length() > RUN_LABEL_MAX ? Texts.headUtf16(subject, RUN_LABEL_MAX) : subject;
    return new AiRunContext(
        "MAIL_MESSAGE",
        String.valueOf(ctx.messageId()),
        label,
        user ? null : "AUTO",
        null,
        user ? null : ctx.receivedAt());
  }

  /** ③ 대상: 적재·검증된 사본 + content 연결 + 미시도. */
  private static boolean contentAnalyzable(AnalysisContext ctx) {
    return ctx != null && ctx.fetched() && ctx.contentId() != null && !ctx.contentAttempted();
  }

  /**
   * WP-149 "본문 적재 직후" 분석(백그라운드 본문 보충이 커밋 후 호출, 호출부가 최근 20건으로 제한). 안 읽은 INBOX 메일: ③ 은 공통 비서 조건
   * 그대로(계정 AI 설정과 무관), ④ 는 계정 AI 사용 시(판단 13 — 회신필요는 안 읽은 메일에만 의미가 있다). 읽은 INBOX 메일: ③ 만, 그것도 계정
   * ai_enabled 일 때만 — WP-149 이전의 분류 범위와 같게 두어 AI 를 끈 계정의 읽은 메일에 LLM 비용을 쓰지 않는다. 비-INBOX 는 열람 시 요약
   * GET 이 온디맨드로 만든다. ③ 을 먼저 해 분류가 있으면 ④ 가 알림성 메일의 개인 요약을 생략할 수 있다. 각 단계 실패는 경고 로그로 삼키고 다음 단계를
   * 진행한다(다음 백필이 재시도).
   *
   * @param profiles 이 배치 동안 공유하는 "나" 프로필 캐시(WP-150)
   */
  public AfterLoadOutcome analyzeAfterLoad(
      long userId, long messageId, UserMailProfileCache profiles) {
    boolean unread;
    try {
      AnalysisContext ctx = readContext(userId, messageId);
      // 본문 보충 대상(listMissingBody)은 폴더를 가리지 않으므로 여기서 INBOX 만 남긴다(④ 의 읽음 제한은 아래)
      if (ctx == null || !"INBOX".equals(ctx.folderName())) {
        return AfterLoadOutcome.SKIPPED;
      }
      if (!EmailMessageRepository.isWithinNeedsReplyWindow(ctx.receivedAt())) {
        return AfterLoadOutcome.SKIPPED; // 회신필요 기간 밖 옛 메일은 선제 분석하지 않는다 — 열람 시 요약 GET 이 온디맨드로 처리
      }
      unread = !ctx.seen();
      if (!unread && !ctx.aiEnabled()) {
        // 읽은 메일은 AI 켠 계정만 — 꺼진 계정의 읽은 메일 비용 방지(열람 시 요약 GET 이 온디맨드로 처리)
        return AfterLoadOutcome.SKIPPED;
      }
    } catch (RuntimeException e) {
      log.warn("적재 후 분석 대상 조회 실패 (messageId={}): {}", messageId, e.toString());
      return AfterLoadOutcome.SKIPPED;
    }
    boolean responded = false;
    try {
      responded = analyzeContent(userId, messageId);
    } catch (RuntimeException e) {
      log.warn("원본 분석 건너뜀 (messageId={}): {}", messageId, e.toString());
      if (MailAnalysisBreaker.countsAsModelFailure(e)) {
        // 모델이 멈춘 상태면 ④ 도 같은 시간 초과를 또 기다릴 뿐이다 — 메일당 두 번 기다리지 않고 바로 실패로 돌려준다
        return AfterLoadOutcome.AI_FAILED;
      }
    }
    if (!unread) {
      // 읽은 메일의 ④(회신필요·개인 요약)는 열람 시 요약 GET 이 온디맨드로 만든다 — ③ 이 모델을 불렀을 때만 응답으로 센다
      return responded ? AfterLoadOutcome.RESPONDED : AfterLoadOutcome.SKIPPED;
    }
    boolean aiFailed = false;
    try {
      responded |= analyzePersonal(userId, messageId, profiles);
    } catch (RuntimeException e) {
      aiFailed = MailAnalysisBreaker.countsAsModelFailure(e);
      log.warn("개인 분석 건너뜀 (messageId={}): {}", messageId, e.toString());
    }
    return outcomeOf(responded, aiFailed);
  }

  /** {@link #analyzeAfterLoad} 의 결과 — 백필 회로 차단기(WP-1812)가 모델 상태를 판단하는 근거. */
  public enum AfterLoadOutcome {
    /** 대상이 아니거나 모델을 부르지 않았다 — 회로에 영향 없음. */
    SKIPPED,
    /** 모델이 응답했다. */
    RESPONDED,
    /** 모델을 불렀으나 응답을 못 받았다({@link MailAiException}) — 응답한 단계가 없을 때만. */
    AI_FAILED
  }

  /** 한 단계라도 응답했으면 모델은 살아 있다(RESPONDED), 아니고 모델 실패가 있었으면 AI_FAILED. */
  private static AfterLoadOutcome outcomeOf(boolean responded, boolean aiFailed) {
    if (responded) {
      return AfterLoadOutcome.RESPONDED;
    }
    return aiFailed ? AfterLoadOutcome.AI_FAILED : AfterLoadOutcome.SKIPPED;
  }

  /** 분석 배치 하나 동안 쓸 "나" 프로필 캐시 — 배치 호출부(백필 루프)가 패스마다 1개 만든다. */
  public UserMailProfileCache newProfileCache() {
    return profileBuilder.newCache();
  }

  /**
   * ④ 개인 분석 — 계정 AI 사용 + 비서(개인→공통) + 사본 미분석이면 회신필요 원판정(raw)을 받고, 개인 비서면 개인 요약도(생략 조건 제외), 공통 비서가 없고
   * 원본 분류가 비었으면 분류도 받는다. 분류와 무관한 규칙(blockedByRules)으로 회신 필요가 정해졌고 요약·분류·기억 반영도 필요 없으면 LLM 을 부르지 않고
   * raw=false 로 기록한다(WP-1812). 분류만 걸린 메일은 부른다. 그 밖에는 규칙에 걸려도 LLM 을 부른다(raw 는 ⑤ 재계산 입력) — 개인 요약만
   * 요청하지 않는다.
   *
   * <p>LLM·파싱 실패, needsReply 누락은 예외 — ai_analyzed_at 이 남지 않아 다음 백필 대상이 된다. 개인 요약만 형식이 틀리면
   * needsReply 는 저장하고 개인 요약은 미시도로 둔다(열람 시 요약만 다시 시도). 읽음 여부는 보지 않는다 — 선제 호출부가 안 읽은 메일만 고른다(판단 13).
   *
   * @param profiles 이 배치 동안 공유하는 "나" 프로필 캐시(WP-150)
   * @return 이번 호출이 ai-agent 를 불러 응답을 받았으면 true(분석 대상 아님·비서 없음·빈 본문·규칙으로 LLM 생략·다른 실행 대기면 false,
   *     WP-166)
   */
  public boolean analyzePersonal(long userId, long messageId, UserMailProfileCache profiles) {
    return analyzePersonal(userId, messageId, profiles, Started.BACKGROUND);
  }

  /**
   * ④ 개인 분석 — 시작한 쪽({@code started})에 따라 AI 처리 기록의 주체·원본 시각이 달라진다. 비서 조건·규칙 생략 처리는 공개 메서드와 같다.
   *
   * @param started 처리를 시작한 쪽 — 열람 시 요약 GET 은 {@link Started#USER}, 백필은 {@link Started#BACKGROUND}
   */
  private boolean analyzePersonal(
      long userId, long messageId, UserMailProfileCache profiles, Started started) {
    AnalysisContext pre = readContext(userId, messageId);
    if (!personalAnalyzable(pre)) {
      return false;
    }
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                assistantResolver.resolution(userId),
                AiRunKinds.MAIL_ANALYZE_PERSONAL,
                runContext(pre, started))
            .orElse(null);
    if (spec == null) {
      return false; // 비서 미설정 또는 한도 대기 — 분석 생략
    }
    boolean[] responded = {false}; // 다른 실행을 기다렸다면 이번 호출은 agent 를 부르지 않았다
    singleFlight.run(
        personalKey(messageId),
        () -> responded[0] = runPersonalAnalysis(userId, messageId, spec, profiles, started));
    return responded[0];
  }

  private boolean runPersonalAnalysis(
      long userId,
      long messageId,
      AssistantSpec spec,
      UserMailProfileCache profiles,
      Started started) {
    AnalysisContext ctx = readContext(userId, messageId);
    if (!personalAnalyzable(ctx)) {
      return false;
    }
    String newBody = newBody(ctx);
    if (!StringUtils.hasText(newBody)) {
      return false;
    }
    // "나" 프로필 — 주소는 ⑤ 규칙 입력이라 조회 실패 시 예외(미기록 → 다음 백필), 이름·직함·소속은 실패해도 빠질 뿐이다(빌더가 처리)
    UserMailProfile me = profiles.get(userId);
    NeedsReplyRules.Input rules = ruleInput(ctx, me.addressSet());
    // 개인 요약은 개인 비서일 때만(공통 비서로 만들면 객관 요약과 중복). 이미 시도·생략했으면 다시 요청하지 않는다.
    boolean personalAssistant = assistantResolver.hasPersonalAssistant(userId);
    boolean personalPending =
        personalAssistant && !ctx.personalAttempted() && !ctx.personalSummarySkipped();
    // WP-1341: 개인 비서면 메일 기억을 반영한 개인 분류도 같은 호출에서 받는다(LLM 호출 수는 그대로). 공용 비서는 메모리가 없다.
    // WP-1346: 메일 범위 기억이 하나라도 있을 때만 묻는다 — 기억이 없으면 개인 분류는 공용 분류와 같아 저장할 이유가 없다.
    // 메일 범위 기억만 순위 없이 읽는다(질의 임베딩 없음). 트랜잭션 밖에서 읽는다(AiMemoryReader — 새 읽기 트랜잭션).
    List<AiMemoryLine> memories = personalAssistant ? mailMemoriesOrNull(userId) : null;
    boolean skipPersonal = personalSummarySkip(ctx, newBody, rules);
    boolean wantPersonal = personalPending && !skipPersonal;
    // 분류는 ③(공통 비서)이 맡는다 — 공통 비서가 없고 원본 분류가 비었을 때만 보충
    boolean wantCategory =
        ctx.contentCategory() == null && !assistantResolver.hasWorkspaceAssistant();
    // WP-1812: 분류와 무관한 규칙(자기 발신·자동 발송·수신자 아님)으로 최종 회신 필요가 false 로 정해졌고 요약·분류·기억 반영도
    // 요청하지 않으면 LLM 이 줄 것이 없다(raw 는 ⑤ 에서 어차피 false 로 덮인다). 모델이 안 되는 때 백필이 이런 메일로 호출을 낭비하지 않도록
    // 부르지 않고 raw=false 로 기록한다. 분류 규칙은 생략 근거가 아니다 — 분류는 사용자가 나중에 바꿀 수 있어, 생략해 raw=false 로
    // 저장하면 업무로 바꿔도 회신 필요가 되지 못한다.
    boolean blocked = NeedsReplyRules.blockedByRules(rules);
    // WP-2391: 할 일 제안 대상 여부 — 요청에도, 응답 저장에도 같은 값을 쓴다.
    // WP-2393: 추출 전용 호출(백필)이 이미 뽑은 메일은 다시 요청하지 않는다(제안 한 벌).
    boolean includeTodos = todoEligible(ctx, rules) && !ctx.todoExtracted();
    boolean callAgent = wantPersonal || wantCategory || memories != null || !blocked;
    AnalyzePersonalResult r =
        callAgent
            ? limitGuard.call(
                spec,
                () ->
                    AiRunScope.call(
                        runContext(ctx, started),
                        () ->
                            mailClient.analyzePersonal(
                                personalRequest(
                                    ctx,
                                    bodyInput(ctx, newBody),
                                    me,
                                    rules,
                                    contextLoader.load(userId, ctx, me),
                                    true,
                                    wantPersonal,
                                    wantCategory,
                                    spec,
                                    memories,
                                    includeTodos,
                                    timeouts))))
            : RULE_SKIPPED_RESULT;
    // WP-2391: 같은 ④ 응답에 실려 온 할 일 제안 — 저장 트랜잭션 안에서 넣는다(분석 저장이 밀리면 제안도 넣지 않는다)
    List<MailTodoExtracted> todos = includeTodos ? toExtracted(r.todos()) : List.of();
    if (r.needsReply() == null) {
      throw new IllegalStateException("개인 분석 응답에 needsReply 가 없음 (messageId=" + messageId + ")");
    }
    boolean writePersonal = wantPersonal && r.personalSummaryValid();
    boolean markSkipped = personalPending && skipPersonal;
    // ④ 보충 분류는 공유 분류와 같은 보정(광고·사내 발신, WP-1340·1342)을 거친다
    String category =
        wantCategory
            ? MailCategoryRules.sharedCategory(r.category(), ctx.subject(), ctx.senderIsMember())
            : null;
    // 개인 비서 분류는 사본에 저장한다(메일 기억이 있어 요청했을 때만). 빈 결과면(보정으로도 못 정하면) 기존 값을 지우지 않는다.
    // 광고 규칙만 적용한다 — 사내 구성원→업무 규칙은 사용자가 학습시킨 기억(사내 주간 소식을 뉴스레터로 등)을 덮기 때문이다.
    String personalCategory =
        memories != null
            ? MailCategoryRules.personalCategory(r.personalCategory(), ctx.subject())
            : null;
    Boolean saved =
        txTemplate.execute(
            status -> {
              contentRepo.lockForAnalysis(ctx.contentId()); // ③ 저장과 직렬화 — 이후 읽는 분류가 최신
              if (!messageRepo.savePersonalAnalysis(
                  messageId, r.needsReply(), writePersonal, r.personalSummary(), markSkipped)) {
                return false; // 다른 실행이 먼저 기록
              }
              // WP-2393: 할 일을 요청했으면 추출 표시를 찍는다 — 조건부 UPDATE 라 추출 전용 호출과 겹쳐도 한쪽만 성공하고, 성공한 쪽만
              // 제안을 넣어 같은 메일의 제안이 두 벌 생기지 않는다.
              if (includeTodos && messageRepo.markTodoExtracted(messageId) && !todos.isEmpty()) {
                todoRepo.insertExtracted(userId, messageId, threadKey(ctx), todos);
              }
              // 직접 바꾼 분류(user_category)는 건드리지 않는다 — 유효 분류에서 늘 먼저라 저장해도 화면은 그대로다(Review Focus 2)
              if (personalCategory != null) {
                messageRepo.savePersonalCategory(messageId, personalCategory);
              }
              // 공유 원본 분류를 이번에 채웠다면 같은 원본의 다른 사본(이미 분석됨)도 ⑤ 를 다시 계산해야 한다.
              if (category != null && messageRepo.fillContentCategoryIfEmpty(messageId, category)) {
                finalizer.contentChanged(ctx.contentId()); // 이 사본도 포함(raw 저장됨)
              } else {
                finalizer.recompute(messageId);
              }
              return true;
            });
    if (!Boolean.TRUE.equals(saved)) {
      return callAgent; // agent 를 불렀다면 응답했다 — 저장만 다른 실행에 밀렸다
    }
    // 커밋 뒤 한 번 더 — ③ 저장(recomputeForContent)과 ④ 저장이 READ COMMITTED 로 겹치면 서로의 결과(분류·raw)를 못 보고 ⑤ 를
    // 계산할 수 있다.
    // 두 저장이 모두 커밋된 뒤 새 트랜잭션에서 다시 계산해 분류가 반영된 최종값으로 수렴시킨다(멱등·LLM 없음).
    // 수렴한 최종값을 저장하는 이 트랜잭션에서 소유자 화면을 무효화한다(WP-359) — 앞 트랜잭션에서 보내면 이 재계산이 값을 바꾼 뒤에도 알림은
    // 이미 나간 뒤다. mailChanged 는 AFTER_COMMIT 리스너라 트랜잭션 안에서 발행해야 한다.
    txTemplate.executeWithoutResult(
        status -> {
          finalizer.recompute(messageId);
          notifier.mailChanged(userId, ctx.accountId(), messageId, null);
        });
    return callAgent; // LLM 을 건너뛴 저장이면 false — 호출부(백필 회로)는 모델 응답으로 세지 않는다
  }

  /** WP-2393 {@link #extractTodosOnly} 의 결과 — 백필이 하루 상한을 세고(CALLED 만) 다음 회차 재시도 여부를 정하는 근거. */
  public enum TodoExtractOutcome {
    /** ai-agent 를 불러 응답받았다(상한 셈 대상). 추출 표시도 찍혔다(다른 실행이 먼저 찍었으면 제안만 넣지 않았다). */
    CALLED,
    /** 대상이 아니거나 이미 뽑은 메일이라 부르지 않고 추출 표시만 찍었다(또는 이미 찍혀 있었다). */
    MARKED_WITHOUT_CALL,
    /** 메일 쪽 사정(본문 미적재·계정 AI 꺼짐·메일 없음)으로 지금은 못 한다 — 찍지 않는다(나중에 가능해질 수 있다). 적재됐는데 본문이 빈 메일은 찍는다. */
    SKIPPED_NOT_READY,
    /** 사용자 쪽 사정(비서 없음·한도 대기)으로 지금은 못 한다 — 찍지 않는다. */
    SKIPPED_NO_ASSISTANT
  }

  /**
   * WP-2393 할 일만 뽑는 추출 전용 호출(백그라운드) — ④ 를 거치지 않는 보낸 메일·읽은 받은 메일에서 할 일 제안을 뽑는다. 회신필요·개인 요약·분류는 요청하지
   * 않고 ④ 결과 컬럼(ai_analyzed_at·ai_needs_reply_raw·요약·분류)도 바꾸지 않는다. 받은 메일은 ④ 와 같은 대상 판정({@link
   * #todoEligible}), 보낸 메일은 {@link #sentTodoEligible} 을 따르고 보낸 메일 응답은 회신 대기만 남긴다. 대상이 아니면 부르지 않고 추출
   * 표시만 찍어 백필이 다시 고르지 않게 한다. 비서 사양은 ④ 와 같게 개인→공통 순으로 해석한다.
   *
   * <p>LLM·파싱 실패는 예외를 그대로 던진다 — 표시가 남지 않아 다음 회차가 다시 시도한다.
   *
   * @param profiles 이 배치 동안 공유하는 "나" 프로필 캐시
   */
  public TodoExtractOutcome extractTodosOnly(
      long userId, long messageId, UserMailProfileCache profiles) {
    AnalysisContext pre = readContext(userId, messageId);
    if (!todoExtractReady(pre)) {
      return TodoExtractOutcome.SKIPPED_NOT_READY;
    }
    if (pre.todoExtracted()) {
      return TodoExtractOutcome.MARKED_WITHOUT_CALL; // 이미 뽑았다(④ 또는 앞 회차) — 다시 부르지 않는다
    }
    // 대상 판정을 비서 해석보다 먼저 — 대상 아닌 메일은 비서가 없거나 한도 대기여도 표시만 찍어 후보에서 뺀다(한도 대기 기록도 남기지 않는다)
    UserMailProfile me = profiles.get(userId);
    if (!todoExtractEligible(pre, me)) {
      txTemplate.executeWithoutResult(status -> messageRepo.markTodoExtracted(messageId));
      return TodoExtractOutcome.MARKED_WITHOUT_CALL;
    }
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                assistantResolver.resolution(userId),
                AiRunKinds.MAIL_ANALYZE_PERSONAL,
                runContext(pre, Started.BACKGROUND))
            .orElse(null);
    if (spec == null) {
      return TodoExtractOutcome.SKIPPED_NO_ASSISTANT; // 비서 미설정 또는 한도 대기 — 찍지 않고 다음 회차로
    }
    TodoExtractOutcome[] outcome = {null};
    // ④ 와 다른 키 — ④ 와 겹쳐도 추출 표시의 조건부 UPDATE 가 제안 중복을 막는다
    boolean ran =
        singleFlight.run(
            todoKey(messageId), () -> outcome[0] = runTodoExtraction(userId, messageId, spec, me));
    if (ran && outcome[0] != null) {
      return outcome[0];
    }
    // 다른 실행을 기다렸다 — 그 실행이 찍었으면 끝난 것, 아니면(실패 등) 다음 회차가 다시 시도한다
    AnalysisContext after = readContext(userId, messageId);
    return after != null && after.todoExtracted()
        ? TodoExtractOutcome.MARKED_WITHOUT_CALL
        : TodoExtractOutcome.SKIPPED_NOT_READY;
  }

  /** WP-2393 추출 전용 호출 본체 — 단일 실행 안에서 컨텍스트를 다시 읽어(기다린 사이 다른 실행 결과 반영) 부르고 한 트랜잭션에 저장한다. */
  private TodoExtractOutcome runTodoExtraction(
      long userId, long messageId, AssistantSpec spec, UserMailProfile me) {
    AnalysisContext ctx = readContext(userId, messageId);
    if (!todoExtractReady(ctx)) {
      return TodoExtractOutcome.SKIPPED_NOT_READY;
    }
    if (ctx.todoExtracted()) {
      return TodoExtractOutcome.MARKED_WITHOUT_CALL;
    }
    String newBody = newBody(ctx);
    if (!StringUtils.hasText(newBody)) {
      // 적재는 끝났는데 새 본문이 비었다 — 앞으로도 뽑을 것이 없다. 찍지 않으면 최신순 백필 후보 창(WP-2393)을 계속 차지하므로 찍고 끝낸다.
      txTemplate.executeWithoutResult(status -> messageRepo.markTodoExtracted(messageId));
      return TodoExtractOutcome.MARKED_WITHOUT_CALL;
    }
    NeedsReplyRules.Input rules = ruleInput(ctx, me.addressSet());
    boolean sent = ctx.sent();
    AnalyzePersonalResult r =
        limitGuard.call(
            spec,
            () ->
                AiRunScope.call(
                    runContext(ctx, Started.BACKGROUND),
                    () ->
                        mailClient.analyzePersonal(
                            personalRequest(
                                ctx,
                                bodyInput(ctx, newBody),
                                me,
                                rules,
                                contextLoader.load(userId, ctx, me),
                                false,
                                false,
                                false,
                                spec,
                                null,
                                true,
                                timeouts))));
    // 보낸 메일에서 「내가 할 일」은 뽑지 않는다 — ai-agent 가 거르지만 API 에서도 한 번 더 거른다. 종류를 먼저 거른 뒤 5건 상한을
    // 적용해야 모델이 MY_TASK 를 앞에 많이 내도 회신 대기가 버려지지 않는다(리뷰 후속)
    List<MailTodoExtracted> todos = toExtracted(r.todos(), sent ? SENT_TODO_KINDS : TODO_KINDS);
    txTemplate.executeWithoutResult(
        status -> {
          // 표시를 찍은 쪽만 제안을 넣는다 — ④·다른 인스턴스와 겹쳐도 제안은 한 벌
          if (messageRepo.markTodoExtracted(messageId) && !todos.isEmpty()) {
            todoRepo.insertExtracted(userId, messageId, threadKey(ctx), todos);
            // 제안이 생겼으니 소유자 화면을 무효화한다 — AFTER_COMMIT 리스너라 트랜잭션 안에서 발행해야 커밋 뒤 나간다
            notifier.mailChanged(userId, ctx.accountId(), messageId, null);
          }
        });
    return TodoExtractOutcome.CALLED;
  }

  /** WP-2394 답장 판정에 싣는 답장 본문 상한(자) — ai-agent 도 같은 길이로 자른다. */
  static final int REPLY_CHECK_BODY_MAX = 4000;

  /**
   * WP-2394 회신 대기 답장 판정 — 내가 기다리는 일(action·evidence)에 대해 도착한 답장 한 통(messageId)이 그 요청에
   * 답했는지(ANSWERED), 중간 답인지(INTERIM), 무관한지(UNRELATED) ai-agent 에 묻는다. 답장은 새로 쓴 부분(인용·서명 제거)의 앞
   * {@link #REPLY_CHECK_BODY_MAX}자만 싣는다. 비서 해석·한도 대기는 {@link #extractTodosOnly} 와 같다(개인→공통, 한도 대기면
   * 기록하고 건너뜀).
   *
   * <p>답장 사본을 지금 판정할 수 없으면(사본 없음·본문 미적재·content 없음·계정 AI 꺼짐 — {@link #extractTodosOnly} 의 준비 조건과
   * 같다) AI 를 부르지 않고 {@link ReplyCheckStatus#NOT_READY} 를 돌려준다. 계정 AI 를 끈 사용자의 메일 본문을 판정 모델에 보내지
   * 않으려는 것이다.
   *
   * @return 판정 결과 — CHECKED 면 result 가 있다. NOT_READY 는 그 답장만 이번에 못 한 것(호출자는 커서를 두고 다음 후보로),
   *     NO_ASSISTANT 는 비서가 없거나 한도 대기라 그 사용자의 남은 판정도 못 하는 것(호출자는 그 사용자의 회차를 끝낸다)
   * @throws RuntimeException LLM·파싱 실패(빈 응답 포함)는 그대로 던진다 — 호출자는 판정 커서를 옮기지 않아 다음 회차가 다시 시도한다
   */
  public Check<ReplyCheckResult> checkReply(
      long userId, long messageId, String action, String evidence) {
    return check(
        userId,
        messageId,
        AiRunKinds.MAIL_REPLY_CHECK,
        (ctx, spec) ->
            new ReplyCheckRequest(
                new ReplyCheckTarget(action, StringUtils.hasText(evidence) ? evidence : null),
                checkMail(ctx),
                spec.agentUserId(),
                spec.model(),
                MAX_TURNS,
                timeouts.timeoutMs(AiCall.MAIL_REPLY_CHECK)),
        mailClient::replyCheck,
        ReplyCheckResult::verdict,
        "답장 판정 응답이 비었습니다");
  }

  /**
   * WP-2395 내가 할 일 스레드 판정 — 내 할 일(action·evidence)이 스레드의 새 메일 한 통(messageId)으로 이미 끝났는지·취소됐는지
   * (CANCELED·DONE_BY_OTHER·NONE) ai-agent 에 묻는다. 준비 조건·비서 해석·한도 대기·본문 상한·빈 응답 예외는 {@link
   * #checkReply} 와 같다.
   *
   * @return 판정 결과 — CHECKED 면 result 가 있다. NOT_READY·NO_ASSISTANT 는 AI 를 부르지 않았다
   * @throws RuntimeException LLM·파싱 실패(빈 응답 포함)는 그대로 던진다
   */
  public Check<TaskCheckResult> checkTask(
      long userId, long messageId, String action, String evidence) {
    return check(
        userId,
        messageId,
        AiRunKinds.MAIL_TASK_CHECK,
        (ctx, spec) ->
            new TaskCheckRequest(
                new TaskCheckTarget(action, StringUtils.hasText(evidence) ? evidence : null),
                checkMail(ctx),
                spec.agentUserId(),
                spec.model(),
                MAX_TURNS,
                timeouts.timeoutMs(AiCall.MAIL_TASK_CHECK)),
        mailClient::taskCheck,
        TaskCheckResult::verdict,
        "할 일 판정 응답이 비었습니다");
  }

  /**
   * 판정 호출 공통 본문 — 준비 조건·비서를 보고(못 하면 AI 를 부르지 않는 Check), 요청을 만들어 한도 대기 보호 안에서 호출한다. 판정 값이 빈 응답은 예외로
   * 던져 호출자가 판정 커서를 옮기지 않게 한다.
   *
   * @param buildReq 맥락·비서로 ai-agent 요청을 만든다
   * @param send ai-agent 호출
   * @param verdictOf 결과의 판정 값 — null 이면 빈 응답으로 본다
   * @param emptyMessage 빈 응답 예외 문구
   */
  private <Q, R> Check<R> check(
      long userId,
      long messageId,
      String kind,
      BiFunction<AnalysisContext, AssistantSpec, Q> buildReq,
      Function<Q, R> send,
      Function<R, String> verdictOf,
      String emptyMessage) {
    CheckPrep prep = prepareCheck(userId, messageId, kind);
    if (prep.status() != ReplyCheckStatus.CHECKED) {
      return new Check<>(prep.status(), null);
    }
    AnalysisContext ctx = prep.ctx();
    AssistantSpec spec = prep.spec();
    Q req = buildReq.apply(ctx, spec);
    R r =
        limitGuard.call(
            spec,
            () -> AiRunScope.call(runContext(ctx, Started.BACKGROUND), () -> send.apply(req)));
    if (r == null || verdictOf.apply(r) == null) {
      throw new MailAiException(emptyMessage, null);
    }
    return new Check<>(ReplyCheckStatus.CHECKED, r);
  }

  /** 판정 호출 준비 결과 — status 가 CHECKED 면 ctx·spec 이 있고, 아니면 부르지 않는다. */
  private record CheckPrep(ReplyCheckStatus status, AnalysisContext ctx, AssistantSpec spec) {}

  /**
   * 판정 호출 공통 준비 — 메일 맥락을 읽고 준비 조건(사본·본문·계정 AI)과 비서(개인→공통, 한도 대기면 기록하고 건너뜀)를 본다. 준비 조건을 비서 해석보다 먼저
   * 본다 — AI 를 끈 계정은 비서가 없거나 한도 대기여도 그 사용자 전체를 멈추지 않는다.
   */
  private CheckPrep prepareCheck(long userId, long messageId, String kind) {
    AnalysisContext ctx = readContext(userId, messageId);
    if (!todoExtractReady(ctx)) {
      return new CheckPrep(ReplyCheckStatus.NOT_READY, ctx, null);
    }
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                assistantResolver.resolution(userId), kind, runContext(ctx, Started.BACKGROUND))
            .orElse(null);
    if (spec == null) {
      // 비서 미설정 또는 한도 대기 — 커서를 옮기지 않고 다음 회차로
      return new CheckPrep(ReplyCheckStatus.NO_ASSISTANT, ctx, null);
    }
    return new CheckPrep(ReplyCheckStatus.CHECKED, ctx, spec);
  }

  /**
   * 판정에 싣는 메일 — 새로 쓴 본문 앞 {@link #REPLY_CHECK_BODY_MAX}자. ai-agent 는 발신 주소를 비울 수 없게 받아, 주소 없는 메일도
   * 판정이 늘 400 으로 막혀 같은 메일에서 멈추지 않게 자리표시를 넣는다.
   */
  private ReplyCheckMail checkMail(AnalysisContext ctx) {
    String body = nz(newBody(ctx));
    String from = StringUtils.hasText(ctx.fromAddress()) ? ctx.fromAddress() : "(알 수 없음)";
    return new ReplyCheckMail(
        ctx.fromName(),
        from,
        ctx.subject(),
        body.length() > REPLY_CHECK_BODY_MAX ? Texts.headUtf16(body, REPLY_CHECK_BODY_MAX) : body);
  }

  /** WP-2394 {@link #checkReply} 결과 종류. */
  public enum ReplyCheckStatus {
    /** ai-agent 가 판정했다(result 있음). */
    CHECKED,
    /** 답장 메일 쪽 사정(사본 없음·본문 미적재·계정 AI 꺼짐)으로 지금은 판정하지 않는다 — 부르지 않았다. */
    NOT_READY,
    /** 사용자 쪽 사정(비서 없음·한도 대기)으로 지금은 판정하지 못한다 — 부르지 않았다. */
    NO_ASSISTANT
  }

  /** WP-2393 본문 적재 직후 훅이 집는 보낸 메일의 범위(일) — 그보다 오래된 보낸 메일은 백필이 맡는다. */
  static final int SENT_LOAD_HOOK_DAYS = 2;

  /** WP-2393 보낸 메일이고 받은(보낸) 지 {@link #SENT_LOAD_HOOK_DAYS}일 이내인지 — 적재 직후 훅의 대상 판정. */
  static boolean isRecentSent(AnalysisContext ctx, OffsetDateTime now) {
    return ctx != null
        && ctx.sent()
        && ctx.receivedAt() != null
        && !ctx.receivedAt().isBefore(now.minusDays(SENT_LOAD_HOOK_DAYS));
  }

  /**
   * WP-2393 서버 보낸편지함 본문 적재 직후 호출 — 최근 보낸 메일만 {@link #extractTodosOnly} 로 넘긴다. 대상이 아니면 아무것도 하지
   * 않고(표시도 안 찍는다) null 을 돌려준다.
   */
  public TodoExtractOutcome extractSentAfterLoad(
      long userId, long messageId, UserMailProfileCache profiles) {
    if (!isRecentSent(readContext(userId, messageId), OffsetDateTime.now())) {
      return null;
    }
    return extractTodosOnly(userId, messageId, profiles);
  }

  /** WP-2393 추출 전용 호출을 지금 할 수 있는 메일인지 — 적재·검증된 사본 + content 연결 + 계정 AI 사용. */
  private static boolean todoExtractReady(AnalysisContext ctx) {
    return ctx != null && ctx.fetched() && ctx.contentId() != null && ctx.aiEnabled();
  }

  /**
   * WP-2393 추출 대상 판정 — 보낸 메일은 {@link #sentTodoEligible}·서버 사본 아님, 받은 메일은 ④ 와 같은 {@link
   * #todoEligible}.
   */
  private boolean todoExtractEligible(AnalysisContext ctx, UserMailProfile me) {
    if (ctx.sent()) {
      if (!sentTodoEligible(ctx, me.addressSet())) {
        return false;
      }
      // 앱이 보낸 메일의 서버 사본은 앱 발송 기록 쪽에서 뽑는다 — 같은 메일을 두 번 뽑지 않는다
      Boolean copy =
          txTemplate.execute(status -> messageRepo.isServerCopyOfAppSent(ctx.messageId()));
      return !Boolean.TRUE.equals(copy);
    }
    return todoEligible(ctx, ruleInput(ctx, me.addressSet()));
  }

  /**
   * WP-2393 보낸 메일의 회신 대기 추출 대상 — 보낸 지 {@link #TODO_RECENT_DAYS}일 이내이고, 받는 사람(To+CC+BCC)에 내 주소가 아닌
   * 사람이 있을 때만. 나에게만 보낸 메일(메모용)은 기다릴 회신이 없다. 보낸 메일은 내가 넣은 숨은 참조(BCC)도 저장돼 있으므로, 다른 받는 사람이 BCC 뿐인 메일도
   * 대상에 넣는다(리뷰 후속). 보낸 시각이 없으면 제외한다.
   */
  static boolean sentTodoEligible(AnalysisContext ctx, Set<String> myAddresses) {
    if (!withinTodoRecentDays(ctx)) {
      return false;
    }
    NeedsReplyRules.Input rules = ruleInput(ctx, myAddresses);
    return Stream.of(rules.to(), rules.cc(), MailAddresses.parseList(ctx.bccAddresses()))
        .flatMap(List::stream)
        .anyMatch(a -> !rules.myAddresses().contains(a));
  }

  /**
   * 개인 티어 요약 생성. force=false: 미분석 사본이면 ④ 전체(회신필요 포함), 분석된 사본이면 요약만(생략 조건이면 생략 표시만). force=true: 생략을
   * 무시하고 새 본문으로 요약만 받아 저장.
   *
   * @return 시도 가능 여부(AI 꺼짐·개인 비서 없음·미적재면 false)
   */
  public boolean generatePersonalSummary(long userId, long messageId, boolean force) {
    AnalysisContext ctx = readContext(userId, messageId);
    if (ctx == null || !ctx.fetched() || ctx.contentId() == null || !ctx.aiEnabled()) {
      return false;
    }
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                assistantResolver.personalResolution(userId),
                AiRunKinds.MAIL_ANALYZE_PERSONAL,
                runContext(ctx, Started.USER))
            .orElse(null);
    if (spec == null) {
      return false;
    }
    if (!force && !ctx.personalAnalyzed()) {
      // 사람이 연 메일의 선제 분석 — 시작한 쪽은 사람이므로 사용자 맥락으로 기록한다(WP-1829 리뷰 후속).
      analyzePersonal(userId, messageId, newProfileCache(), Started.USER);
      return true;
    }
    Runnable work = () -> runPersonalSummaryOnly(userId, messageId, spec, force);
    if (force) {
      runForced(personalKey(messageId), work);
    } else {
      singleFlight.run(personalKey(messageId), work);
    }
    return true;
  }

  private void runPersonalSummaryOnly(
      long userId, long messageId, AssistantSpec spec, boolean force) {
    AnalysisContext ctx = readContext(userId, messageId);
    if (ctx == null || StringUtils.hasText(ctx.personalSummary())) {
      return;
    }
    if (!force && (ctx.personalAttempted() || ctx.personalSummarySkipped())) {
      return; // 기다리는 동안 다른 실행이 끝냄
    }
    String newBody = newBody(ctx);
    if (!StringUtils.hasText(newBody)) {
      return;
    }
    UserMailProfile me = profileBuilder.build(userId); // 요약 GET·버튼 단건 경로라 배치 캐시 없이 읽는다
    NeedsReplyRules.Input rules = ruleInput(ctx, me.addressSet());
    if (!force && personalSummarySkip(ctx, newBody, rules)) {
      txTemplate.executeWithoutResult(status -> messageRepo.markPersonalSummarySkipped(messageId));
      return;
    }
    String body = force ? newBody : bodyInput(ctx, newBody);
    AnalyzePersonalResult r =
        limitGuard.call(
            spec,
            () ->
                AiRunScope.call(
                    runContext(
                        ctx, Started.USER), // 메일을 연 사람이 시작한 처리 — USER 기본값 + 원본 시각 비움(WP-1829 할 일 3)
                    () ->
                        mailClient.analyzePersonal(
                            personalRequest(
                                ctx,
                                body,
                                me,
                                rules,
                                contextLoader.load(userId, ctx, me),
                                false,
                                true,
                                false,
                                spec,
                                null,
                                false,
                                timeouts))));
    String summary = r.personalSummaryValid() ? r.personalSummary() : null;
    txTemplate.executeWithoutResult(status -> messageRepo.savePersonalSummary(messageId, summary));
  }

  /** ④ 대상: 적재·검증된 사본 + content 연결 + 계정 AI 사용 + 미분석. */
  private static boolean personalAnalyzable(AnalysisContext ctx) {
    return ctx != null
        && ctx.fetched()
        && ctx.contentId() != null
        && ctx.aiEnabled()
        && !ctx.personalAnalyzed();
  }

  /** ⑤ 규칙 입력 — 사본의 보낸 사람·수신자 + 원본의 자동 발송 + 유효 분류(WP-1341). */
  static NeedsReplyRules.Input ruleInput(AnalysisContext ctx, Set<String> me) {
    return NeedsReplyRules.Input.of(
        ctx.fromAddress(),
        me,
        ctx.toAddresses(),
        ctx.ccAddresses(),
        ctx.autoGenerated(),
        ctx.category()); // WP-1341: 유효 분류(내가 뉴스레터로 바꾼 메일은 회신필요 차단)
  }

  /** 개인 요약 생략: 새 본문 ≤ 400자 · 자동 발송 · 규칙에 걸림 · 유효 분류가 알림성. */
  static boolean personalSummarySkip(
      AnalysisContext ctx, String newBody, NeedsReplyRules.Input rules) {
    return newBody.length() <= SUMMARY_MIN_CHARS
        || ctx.autoGenerated()
        || NeedsReplyRules.blockedByRules(rules)
        || NeedsReplyRules.blockedByCategory(ctx.category());
  }

  /**
   * ④ 요청 조립 — "나" 프로필·받는 사람 위치·보강 블록(WP-150). extra 의 비어 있는 블록은 agent 가 뺀다.
   *
   * @param me "나" 프로필(주소는 rules 와 같은 집합)
   * @param extra 보낸 사람 관계·이전 메일·연결 이슈·첨부(없으면 {@link PersonalContext#EMPTY})
   * @param memories 메일 범위 기억(개인 비서이고 하나라도 있을 때만, 아니면 null) — 있으면 개인 비서 분류도 요청한다(WP-1341·1346)
   * @param timeouts 실행 상한 표 — 개인 분석은 MAIL_ANALYZE_PERSONAL 값을 싣는다(WP-2111)
   */
  static AnalyzePersonalRequest personalRequest(
      AnalysisContext ctx,
      String body,
      UserMailProfile me,
      NeedsReplyRules.Input rules,
      PersonalContext extra,
      boolean includeNeedsReply,
      boolean includePersonalSummary,
      boolean includeCategory,
      AssistantSpec spec,
      List<AiMemoryLine> memories,
      boolean includeTodos,
      AiCallTimeouts timeouts) {
    return new AnalyzePersonalRequest(
        nz(ctx.subject()),
        nz(ctx.fromAddress()),
        nz(ctx.fromName()),
        body,
        ctx.autoGenerated(),
        meWire(me),
        new Recipient(
            NeedsReplyRules.recipientRole(rules).name(), rules.to().size(), rules.cc().size()),
        extra.sender(),
        extra.thread(),
        extra.linkedIssue(),
        extra.attachments(),
        includeNeedsReply,
        includePersonalSummary,
        includeCategory,
        spec.agentUserId(),
        spec.model(),
        MAX_TURNS,
        timeouts.timeoutMs(AiCall.MAIL_ANALYZE_PERSONAL),
        memories != null ? Boolean.TRUE : null,
        memories,
        includeTodos ? Boolean.TRUE : null,
        includeTodos ? receivedAtWire(ctx) : null,
        // WP-2393 보낸 메일이면 방향 SENT(받은 메일은 null → JSON 에서 빠진다)
        ctx.sent() ? DIRECTION_SENT : null);
  }

  /**
   * WP-2391 받은 시각을 Asia/Seoul 「yyyy-MM-dd(요일) HH:mm」 로 — 모델이 「내일」 같은 표현을 날짜로 바꿀 기준. 시각이 없으면 null.
   */
  static String receivedAtWire(AnalysisContext ctx) {
    return ctx.receivedAt() == null
        ? null
        : RECEIVED_AT_FORMAT.format(ctx.receivedAt().atZoneSameInstant(SEOUL));
  }

  /**
   * WP-2391 할 일 제안을 요청할지 — 받은편지함(INBOX) 메일이고, 회신 필요 규칙에 막히지 않았고(자기 발신·자동 발송·받는 사람 아님), 받은 지 {@link
   * #TODO_RECENT_DAYS}일 이내일 때만. 열람 경로(백그라운드 아님)도 ④ 를 타므로 보낸편지함·오래된 메일에서 제안이 생기지 않게 여기서 막는다. 규칙에 막힌
   * 메일은 다른 요청이 없으면 호출 자체를 건너뛰므로(WP-1812), 호출될 때도 뽑지 않아야 비서 설정과 상관없이 결과가 같다. 받은 시각이 없으면 제외한다.
   */
  static boolean todoEligible(AnalysisContext ctx, NeedsReplyRules.Input rules) {
    if (!"INBOX".equals(ctx.folderName()) || NeedsReplyRules.blockedByRules(rules)) {
      return false;
    }
    return withinTodoRecentDays(ctx);
  }

  /**
   * WP-2393 받은(보낸) 지 {@link #TODO_RECENT_DAYS}일 이내인지 — 받은 메일({@link #todoEligible})·보낸 메일({@link
   * #sentTodoEligible}) 판정이 같은 기준을 쓰도록 한곳에 둔다. 시각이 없으면 범위 밖으로 본다.
   */
  private static boolean withinTodoRecentDays(AnalysisContext ctx) {
    OffsetDateTime at = ctx.receivedAt();
    return at != null && !at.isBefore(OffsetDateTime.now().minusDays(TODO_RECENT_DAYS));
  }

  /** WP-2391 스레드 키 — thread_id(상한 512 로 자름), 없으면 msg:<id>. */
  static String threadKey(AnalysisContext ctx) {
    String id = ctx.threadId();
    if (!StringUtils.hasText(id)) {
      return "msg:" + ctx.messageId();
    }
    return Texts.headCodePoints(id, THREAD_KEY_MAX);
  }

  /**
   * WP-2391 응답 todos → 저장 값. 종류가 허용 값이 아니거나 제목이 빈 항목은 버리고, 제목 120자·근거 300자로 자르며, 마감일은 YYYY-MM-DD 만
   * 받고(파싱 실패면 null) 최대 5건만 남긴다. null·빈 목록이면 빈 목록(제안 없음).
   */
  static List<MailTodoExtracted> toExtracted(List<TodoItem> items) {
    return toExtracted(items, TODO_KINDS);
  }

  /**
   * WP-2393 {@link #toExtracted(List)} 에 남길 종류를 정한 것 — 보낸 메일은 {@link #SENT_TODO_KINDS}(회신 대기만). 종류를
   * 거른 뒤에 5건 상한을 세므로, 버릴 종류가 앞에 많아도 남길 항목이 상한에 밀려 버려지지 않는다(리뷰 후속, ai-agent pickTodos 와 같은 규칙).
   */
  static List<MailTodoExtracted> toExtracted(List<TodoItem> items, Set<String> kinds) {
    List<MailTodoExtracted> out = new ArrayList<>();
    if (items == null) {
      return out;
    }
    for (TodoItem it : items) {
      if (out.size() >= TODO_MAX) {
        break;
      }
      if (it == null || !kinds.contains(it.kind()) || !StringUtils.hasText(it.action())) {
        continue;
      }
      String evidence = StringUtils.hasText(it.evidence()) ? it.evidence().trim() : null;
      out.add(
          new MailTodoExtracted(
              it.kind(),
              Texts.headCodePoints(it.action().trim(), TODO_TITLE_MAX),
              parseDueOrNull(it.dueDate()),
              evidence == null ? null : Texts.headCodePoints(evidence, TODO_EVIDENCE_MAX)));
    }
    return out;
  }

  /** 마감일 문자열(YYYY-MM-DD) → 날짜. null·형식 불량이면 null. */
  private static LocalDate parseDueOrNull(String s) {
    if (s == null) {
      return null;
    }
    try {
      return LocalDate.parse(s.trim());
    } catch (DateTimeParseException e) {
      return null;
    }
  }

  /** "나" 프로필 → 와이어 [나] 블록. */
  static Me meWire(UserMailProfile p) {
    return new Me(p.addresses(), p.name(), p.otherNames(), p.title(), p.groups());
  }

  /** 새로 쓴 부분(인용·서명 제거, 상한 적용) — ③·④·요약 상태 판정이 같은 값을 쓰도록 한 곳에서만 계산한다. */
  static String newBody(AnalysisContext ctx) {
    return NewContentExtractor.extract(ctx.bodyText(), ctx.bodyHtml(), ctx.snippet());
  }

  /**
   * ③ 요청 조립 — 선제 분석과 "AI 요약" 강제 생성(Task 7)이 함께 쓴다.
   *
   * @param senderIsMember 보낸 사람이 사내 구성원인지(WP-1342 — 분류 신호)
   */
  static AnalyzeContentRequest contentRequest(
      AnalysisContext ctx,
      String body,
      boolean includeCategory,
      boolean includeSummary,
      AssistantSpec spec,
      boolean senderIsMember,
      AiCallTimeouts timeouts) {
    return new AnalyzeContentRequest(
        nz(ctx.subject()),
        sender(ctx),
        body,
        ctx.autoGenerated(),
        includeCategory,
        includeSummary,
        spec.agentUserId(),
        spec.model(),
        MAX_TURNS,
        timeouts.timeoutMs(AiCall.MAIL_ANALYZE_CONTENT),
        senderIsMember);
  }

  /**
   * 개인 분류에 실을 메일 범위 기억(WP-1346) — 하나도 없으면 null(개인 분류를 묻지도 저장하지도 않는다). 공통 기억은 싣지 않는다 — 분류 교정 학습은 메일
   * 범위로만 남는다.
   */
  private List<AiMemoryLine> mailMemoriesOrNull(long userId) {
    List<AiMemoryLine> lines = memoryReader.readAppScope(userId, AiMemoryReader.MAIL);
    return lines.isEmpty() ? null : lines;
  }

  /** 자동 발송이면 미리보기(있을 때), 아니면 새 본문. */
  static String bodyInput(AnalysisContext ctx, String newBody) {
    return useSnippet(ctx.autoGenerated(), ctx.snippet()) ? ctx.snippet() : newBody;
  }

  /** 분류 일괄(WP-185) 등 컨텍스트 없이 원시 값만 가진 호출부용 — 자동 발송이면 미리보기, 아니면 새로 쓴 본문(같은 규칙 하나). */
  static String bodyFor(boolean autoGenerated, String snippet, String bodyText, String bodyHtml) {
    return useSnippet(autoGenerated, snippet)
        ? snippet
        : NewContentExtractor.extract(bodyText, bodyHtml, snippet);
  }

  /** 본문 입력으로 미리보기를 쓸지 — 자동 발송이고 미리보기가 있을 때. */
  private static boolean useSnippet(boolean autoGenerated, String snippet) {
    return autoGenerated && StringUtils.hasText(snippet);
  }

  /** "이름 <주소>" 또는 주소. */
  static String sender(AnalysisContext ctx) {
    return sender(ctx.fromName(), ctx.fromAddress());
  }

  /** "이름 <주소>" 또는 주소 — 원시 값 버전. */
  static String sender(String fromName, String fromAddress) {
    String addr = nz(fromAddress);
    return StringUtils.hasText(fromName) ? fromName + " <" + addr + ">" : addr;
  }

  static String contentKey(long contentId) {
    return "content:" + contentId;
  }

  static String personalKey(long messageId) {
    return "personal:" + messageId;
  }

  /** WP-2393 추출 전용 호출의 단일 실행 키 — ④({@link #personalKey})와 다르게 둔다. */
  static String todoKey(long messageId) {
    return "todo:" + messageId;
  }

  static String nz(String s) {
    return s == null ? "" : s;
  }
}
