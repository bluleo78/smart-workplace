package com.workplace.home.service;

import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.RoundDeadline;
import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunKinds;
import com.workplace.auth.service.AssistantLimitGuard;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.config.SchedulerLockConfig;
import com.workplace.global.outbound.AgentOutageGuard;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.global.util.AppWebLinks;
import com.workplace.home.dto.PriorityItemRow;
import com.workplace.home.exception.PriorityAiException;
import com.workplace.home.outbound.AiAgentPriorityClient;
import com.workplace.home.outbound.PriorityAiConfig;
import com.workplace.home.outbound.dto.PriorityClassifyRequest;
import com.workplace.home.outbound.dto.PriorityClassifyResult;
import com.workplace.home.repository.PriorityItemRepository;
import com.workplace.home.repository.PriorityStateRepository;
import com.workplace.issue.dto.IssueDueWindow;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.mail.service.MailMessageService;
import com.workplace.mail.util.MailDeepLinks;
import com.workplace.messaging.service.MessagingSummaryService;
import com.workplace.notify.service.NotificationService;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 홈 대시보드 AI 우선순위 배치 — 15분마다 사용자별 후보(이슈 마감·멘션·메일 회신필요·메시징 확인필요)를 수집해 ai-agent 에 중요도·긴급도 분류를 요청하고 결과를
 * 저장한다.
 *
 * <p>MailSummaryScheduler 와 동일한 2단계 패턴: ① {@link TenantScopedRunner} 로 테넌트별 짧은 트랜잭션(GUC 주입)에서 대상
 * 사용자만 수집, ② 트랜잭션 밖에서 사용자별로 후보 수집(짧은 tx) → ai-agent HTTP(tx 밖) → 저장(짧은 tx). 사용자 단위 실패는 격리(로그만, 다음
 * 사용자 계속) — 이전 배치 결과는 실패 시 그대로 유지된다(저장을 아예 시도하지 않으므로). 단 ai-agent 불가(연결 실패·503)가 연속되면 {@link
 * AgentOutageGuard} 기준으로 그 회차를 멈춘다(WP-166) — 재기동 중인 agent 에 사용자 수만큼 실패를 쌓지 않는다.
 *
 * <p>시간 예산(WP-2111): 사용자마다 분류 호출(기본 120초, 덮어쓰기 가능)을 차례로 부르므로 사용자가 많으면 회차가 기본 잠금(30분)을 넘는다. 회차
 * 마감({@link RoundDeadline}, 잠금 − 2분)을 두고 사용자마다 호출 전에 「지금 + 분류 클라이언트 읽기 상한」이 마감을 넘으면 그 회차의 분류를 멈춘다 —
 * 남은 사용자는 끝난 항목 정리만 하고(AI 무관), 분류는 다음 회차(15분 뒤)가 멈춘 사용자부터 이어 한다(이전 점수 유지).
 */
@Slf4j
@Component
public class PriorityClassificationScheduler {

  /** 소스당 후보 상한 — ai-agent 요청 폭주 방지(배치 입력 상한, SynthesisLayer 표시 상한과는 별개). */
  private static final int SOURCE_LIMIT = 20;

  /** 잠금 최대 — @SchedulerLock 에 값을 따로 적지 않아 SchedulerLockConfig 기본값을 그대로 참조한다. */
  static final Duration LOCK_AT_MOST = Duration.parse(SchedulerLockConfig.DEFAULT_LOCK_AT_MOST_FOR);

  /**
   * 입력이 같아도 다시 분류하는 상한(WP-2234) — 배포로 프롬프트가 바뀌었거나 모델 응답이 흔들려 저품질 결과가 굳은 경우에서 회복하려고 둔다. 입력이 그대로인
   * 사용자는 하루 최대 4회만 부른다(15분 주기 96회 대신).
   */
  static final Duration RECLASSIFY_AFTER = Duration.ofHours(6);

  private record TenantUser(long tenantId, long userId) {}

  /**
   * 한 사용자의 후보 — truncatedSources 는 상한(SOURCE_LIMIT)에 닿아 잘렸을 수 있는 소스. 그 소스의 저장 행은 후보에 없어도 사라진 것이 아니라
   * 정리에서 뺀다(WP-1104 리뷰).
   */
  private record Candidates(
      List<PriorityCandidate> items,
      Set<String> truncatedSources,
      PriorityStateRepository.State lastState) {

    /** 정리 트랜잭션에서 함께 읽은 지문 행을 싣는다(WP-2234) — 지문 비교를 위해 트랜잭션을 따로 열지 않게. 없거나 지웠으면 null. */
    Candidates withLastState(PriorityStateRepository.State state) {
      return new Candidates(items, truncatedSources, state);
    }
  }

  /**
   * 다음 회차의 시작 위치(수집 순서 기준 인덱스) — 시간 예산에 걸려 분류를 멈춘 사용자 자리(WP-2111). 회차는 ShedLock 아래 한 스레드라 일반 필드로
   * 충분하고, 파드마다 따로 기억해도 무방하다(다른 파드는 자기 위치부터 돈다). 대상 수가 바뀌면 나머지 연산으로 근처에서 이어 간다.
   */
  private int resumeAt = 0;

  /** 「오늘」을 정하는 시계 — 테스트가 KST 이른 아침을 고정할 수 있게 바꿀 수 있다. */
  private Clock clock = Clock.systemUTC();

  private final TenantScopedRunner tenantRunner;
  private final UserRepository userRepo;
  private final IssueSearchService issueSearchService;
  private final NotificationService notificationService;
  private final MailMessageService mailMessageService;
  private final MessagingSummaryService messagingSummaryService;
  private final AiAgentPriorityClient aiClient;
  private final AssistantResolver assistantResolver;
  private final AssistantLimitGuard limitGuard;
  private final PriorityItemRepository repo;

  /** 사용자별 마지막 성공 분류의 입력 지문(WP-2234) — 입력이 그대로면 AI 를 다시 부르지 않는 판단 근거. */
  private final PriorityStateRepository stateRepo;

  private final TransactionTemplate txTemplate;

  /** AI 호출 실행 상한 표(WP-2111) — 분류 요청의 timeoutMs 를 비서 설정이 아닌 표에서 가져온다. */
  private final AiCallTimeouts timeouts;

  public PriorityClassificationScheduler(
      TenantScopedRunner tenantRunner,
      UserRepository userRepo,
      IssueSearchService issueSearchService,
      NotificationService notificationService,
      MailMessageService mailMessageService,
      MessagingSummaryService messagingSummaryService,
      AiAgentPriorityClient aiClient,
      AssistantResolver assistantResolver,
      AssistantLimitGuard limitGuard,
      PriorityItemRepository repo,
      PriorityStateRepository stateRepo,
      PlatformTransactionManager txManager,
      AiCallTimeouts timeouts) {
    this.timeouts = timeouts;
    this.tenantRunner = tenantRunner;
    this.userRepo = userRepo;
    this.issueSearchService = issueSearchService;
    this.notificationService = notificationService;
    this.mailMessageService = mailMessageService;
    this.messagingSummaryService = messagingSummaryService;
    this.aiClient = aiClient;
    this.assistantResolver = assistantResolver;
    this.limitGuard = limitGuard;
    this.repo = repo;
    this.stateRepo = stateRepo;
    this.txTemplate = new TransactionTemplate(txManager);
  }

  /** 테스트 전용 — 다음 회차 시작 위치를 처음으로 되돌린다(마감 테스트가 다른 테스트의 처리 순서에 새지 않게). */
  void resetResume() {
    this.resumeAt = 0;
  }

  /** 테스트 전용 — 「오늘」을 고정한다. */
  void useClock(Clock clock) {
    this.clock = clock;
  }

  /**
   * 15분 주기 — 활성 테넌트의 HUMAN 사용자마다 후보 수집→AI 분류→저장.
   *
   * <p>첫 실행은 기동 2분 뒤(WP-166): 배포 직후 api 가 ai-agent 보다 먼저 떠 곧바로 돌면 ai-agent 재기동 구간에 걸려 사용자 전원이 실패한다.
   */
  @Scheduled(initialDelay = 120_000, fixedRate = 900_000)
  @SchedulerLock(name = "PriorityClassificationScheduler.runOnce")
  public void runOnce() {
    // 회차 마감은 회차 시작(잠금 직후, 수집 전)에 잡는다 — 수집도 잠금 안에서 흐른다(WP-2111). 호출 하나의 최악은 분류 클라이언트의 실제 읽기
    // 상한(PriorityAiConfig#readTimeout)이다 — ai-agent 가 실행 상한을 지키지 않아도 HTTP 가 그만큼만 기다린다.
    RoundDeadline deadline = RoundDeadline.underLock(clock, LOCK_AT_MOST);
    Duration perCall = PriorityAiConfig.readTimeout(timeouts);
    // ① 수집: 테넌트별 짧은 트랜잭션(GUC 주입) 안에서 대상 사용자만 모은다.
    List<TenantUser> targets = new ArrayList<>();
    tenantRunner.forEachActiveTenant(
        tenantId -> {
          for (UserResponse u : userRepo.findByKind(tenantId, "HUMAN")) {
            if (u.isActive()) {
              targets.add(new TenantUser(tenantId, u.id()));
            }
          }
        });
    // 지난 회차가 시간 예산에 걸려 멈춘 자리부터 시작한다 — 마감이 매번 앞쪽 사용자만 분류하고 뒤쪽은 굶기지 않게(MailCategoryBackfillScheduler
    // 의 회전과 같은 목적). 마감에 걸리지 않은 회차는 처음부터(0) 돈다.
    int start = targets.isEmpty() ? 0 : Math.floorMod(resumeAt, targets.size());
    Collections.rotate(targets, -start);
    resumeAt = 0;
    // ② 실행: Runner 트랜잭션 밖. 사용자마다 TenantContext 주입 → 각 단계 내부 트랜잭션이 GUC 주입.
    AgentOutageGuard guard = new AgentOutageGuard();
    boolean outageLogged = false;
    boolean overBudget = false;
    for (int i = 0; i < targets.size(); i++) {
      TenantUser t = targets.get(i);
      // 이 사용자의 분류 호출이 최악으로 걸려도 마감 안에 끝나야 분류한다 — 아니면 남은 사용자는 분류 없이 끝난 항목만 정리하고(AI 와 무관, DB 만이라
      // 짧다), 분류는 다음 회차가 이 사용자부터 한다(잠금이 먼저 풀려 다른 파드와 겹치지 않게).
      if (!overBudget && !deadline.allows(perCall)) {
        overBudget = true;
        resumeAt = start + i;
        log.warn("우선순위 분류 회차 시간 예산 소진 — 남은 사용자 {}명은 정리만 하고 분류는 다음 회차에", targets.size() - i);
      }
      // ai-agent 재기동 중 등 — 남은 사용자에게 같은 실패를 쌓지 않는다. 분류는 다음 주기에 다시 하되, 끝난 항목 정리는 AI 와 무관하니
      // 남은 사용자도 계속한다(WP-1177 — 예전엔 회차를 통째로 멈춰 끝난 행이 남았다).
      boolean classify = !guard.tripped() && !overBudget;
      if (guard.tripped() && !outageLogged) {
        outageLogged = true;
        log.warn(
            "ai-agent 불가 {}회 연속 — 이번 회차 남은 사용자는 분류 없이 끝난 항목만 정리",
            AgentOutageGuard.MAX_CONSECUTIVE_UNAVAILABLE);
      }
      try {
        // 테넌트와 문장 제한을 함께 세워 실행(WP-2205) — 람다 안 return 은 이전 continue 와 같다.
        tenantRunner.runInSchedulerScope(
            t.tenantId(),
            () -> {
              // 수집·정리 실패는 ai-agent 와 무관하다 — 연속 불가 횟수를 건드리지 않고 다음 사용자로(WP-1177 리뷰).
              Candidates collected;
              try {
                collected = collectAndPrune(t.userId());
              } catch (RuntimeException e) {
                log.warn(
                    "우선순위 후보 수집·정리 실패 tenant={} user={} — 이전 결과 유지, 다음 사용자로 계속",
                    t.tenantId(),
                    t.userId(),
                    e);
                return;
              }
              if (collected == null || !classify) return;
              if (classifyAndStore(t.userId(), collected)) {
                guard.recordResponse(); // 비서가 없어 agent 를 부르지 않은 사용자는 판단 근거가 아니다
              }
            });
      } catch (RuntimeException e) {
        if (e instanceof PriorityAiException ai && ai.isTransient()) {
          // 읽기 타임아웃도 여기 들어오므로 첫 실패에서 멈추지는 않는다(연속 횟수로 판단). 스택은 남기지 않는다.
          guard.recordUnavailable();
          log.warn(
              "우선순위 분류 실패(ai-agent 불가) tenant={} user={}: {}",
              t.tenantId(),
              t.userId(),
              AgentOutageGuard.describe(e));
        } else {
          guard.recordResponse(); // 그 사용자만의 실패(잘못된 응답·4xx·DB 등) — 다음 사용자로 계속
          log.warn(
              "우선순위 분류 실패 tenant={} user={} — 이전 결과 유지, 다음 사용자로 계속", t.tenantId(), t.userId(), e);
        }
      }
    }
  }

  /**
   * 사용자 1명의 후보 수집(짧은 tx) → 끝난 항목 정리(짧은 tx). 분류(ai-agent)와 나눠, ai-agent 가 없거나 실패해도 정리는 늘
   * 돈다(WP-1177).
   *
   * @return 분류할 후보. 후보가 없으면(저장 행을 모두 비웠다) null
   */
  private Candidates collectAndPrune(long userId) {
    Candidates collected = collectCandidates(userId);
    if (collected.items().isEmpty()) {
      // 진짜 "후보 없음" 케이스만 전량 삭제(replaceForUser 빈 리스트) — AI 호출 자체를 안 했으니 모호함이 없다.
      // 짧은 트랜잭션으로 감싸 TenantAwareTransactionManager.doBegin() 이 RLS GUC(app.tenant_id) 를
      // 주입하도록 보장 — 트랜잭션 밖 호출은 GUC 미주입으로 tenant_id NULL → NOT NULL 위반(Critical, 리뷰 지적).
      // 지문도 함께 지운다(WP-2234) — 남겨 두면 같은 후보가 6시간 안에 다시 생겼을 때 빈 저장 행인 채로 분류를 건너뛴다.
      txTemplate.executeWithoutResult(
          status -> {
            repo.replaceForUser(userId, List.of());
            stateRepo.delete(userId);
          });
      return null;
    }
    // 끝난 항목 정리는 AI 결과와 무관하게 먼저 한다(WP-1177) — 비서가 없거나 ai-agent 호출이 실패·생략돼도 그사이 끝난 이슈·읽은 멘션·회신한
    // 메일·읽은 대화가 이전 점수로 남지 않게. 분류가 성공하면 classifyAndStore 의 replaceForUser 가 다시 맞춘다.
    return collected.withLastState(pruneToCandidates(userId, collected));
  }

  /**
   * 정리를 마친 후보를 ai-agent 로 분류(tx 밖)해 저장(짧은 tx, replaceForUser).
   *
   * @return ai-agent 를 실제로 불러 응답을 받았으면 true(비서가 없거나 입력이 그대로라 부르지 않았으면 false) — 호출부가 "연속 불가" 횟수를
   *     agent 응답 기준으로만 리셋하도록
   */
  private boolean classifyAndStore(long userId, Candidates collected) {
    List<PriorityCandidate> candidates = collected.items();
    // 사용자 단위 배치이므로 개인 비서 우선(없으면 공용 비서로 폴백) — resolveWorkspaceOrEmpty() 는 개인 비서를
    // 무시해 개인화가 깨지므로 부적합(브리핑 Step1 확인 결과, resolveOrEmpty(userId) 로 교체).
    // WP-2108: 한도 대기면 건너뛰고 기록 — 호출 없이 이번 회차를 건너뛴다.
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                assistantResolver.resolution(userId),
                AiRunKinds.HOME_PRIORITY_CLASSIFY,
                AiRunContext.auto("USER", String.valueOf(userId)))
            .orElse(null);
    if (spec == null) {
      log.debug("비서 없음 또는 한도 대기 — 우선순위 분류 생략 user={}", userId);
      return false;
    }
    PriorityClassifyRequest req =
        new PriorityClassifyRequest(
            candidates.stream()
                .map(
                    c ->
                        new PriorityClassifyRequest.CandidateLine(
                            c.sourceType(), c.sourceId(), c.title(), c.context()))
                .toList(),
            spec.agentUserId(),
            spec.model(),
            spec.maxTurns(),
            timeouts.timeoutMs(AiCall.HOME_PRIORITY_CLASSIFY));
    // WP-2234: 입력이 마지막 성공 분류와 같고 그 분류가 상한(6시간) 안이면 AI 를 부르지 않는다 — 저장된 점수는 그대로 유효하다.
    // false 를 돌려 outage 가드를 건드리지 않는다(agent 를 부르지 않았으니 가용 여부의 근거가 아니다). ai_run 에도 남기지 않는다(설계).
    String inputHash = PriorityInputFingerprint.of(candidates, req.model(), req.assistantAgentId());
    Instant now = clock.instant();
    PriorityStateRepository.State last = collected.lastState();
    if (last != null
        && last.inputHash().equals(inputHash)
        && Duration.between(last.classifiedAt(), now).compareTo(RECLASSIFY_AFTER) < 0) {
      log.debug("우선순위 분류 입력이 직전 성공과 같음 — AI 호출 생략 user={}", userId);
      return false;
    }
    // 실패 시 RuntimeException — 상위(runOnce)에서 격리. 한도로 실패하면 그 자격을 대기로 건다(WP-2108).
    PriorityClassifyResult result = limitGuard.call(spec, () -> aiClient.classify(req));

    // ai-agent 는 "후보 0건"과 "LLM 응답 파싱 실패"를 구분하지 않고 둘 다 HTTP 200 + results:[] 로 반환한다
    // (/issue/classify 와 동일한 기존 컨벤션, ai-agent 쪽에서 고치지 않음 — Task 4 리뷰에서 확인된 알려진 모호함).
    // candidates 가 비어있지 않은데 results 가 빈 리스트로 온 경우를 "AI 가 빈 결과를 냈다"로 오인해
    // replaceForUser 를 호출하면 파싱 실패 시 이전 배치의 정상 데이터를 전량 삭제해버리는 사고가 난다.
    // 그래서 이 경우는 저장을 건너뛰고(경고 로그만) 이전 배치 결과를 그대로 둔다 — 의도된 방어이며 누락이 아니다.
    if (result.results().isEmpty()) {
      log.warn(
          "우선순위 분류 응답이 비어있음(candidates={}) — AI 파싱 실패 가능성, 이전 점수 유지하고 저장 생략 user={}",
          candidates.size(),
          userId);
      return true;
    }

    // sourceId 는 이슈/알림/메일/대화 4개의 독립된 BIGSERIAL 시퀀스에서 온 원시 PK 라 단독 키로 쓰면 충돌한다
    // (예: 마감 지난 이슈#1과 안읽은 멘션#1이 둘 다 sourceId="1"). PriorityItemRepository.replaceForUser 가
    // 이미 쓰는 "sourceType:sourceId" 복합키 규약(프론트 SynthesisLayer.tsx 매처와도 동일)을 그대로 맞춘다.
    Map<String, PriorityCandidate> bySourceKey = new HashMap<>();
    for (PriorityCandidate c : candidates) {
      bySourceKey.put(PriorityItemRow.key(c.sourceType(), c.sourceId()), c);
    }

    List<PriorityItemRow> rows = new ArrayList<>();
    for (PriorityClassifyResult.ScoreLine s : result.results()) {
      PriorityCandidate c = bySourceKey.get(PriorityItemRow.key(s.sourceType(), s.sourceId()));
      if (c == null) continue; // AI 가 존재하지 않는 (sourceType,sourceId) 를 반환한 방어적 스킵
      rows.add(
          new PriorityItemRow(
              c.sourceType(),
              c.sourceId(),
              c.title(),
              c.deepLink(),
              s.importanceScore(),
              s.urgencyScore(),
              s.reason()));
    }
    // I1: candidates 와 result.results() 가 둘 다 비어있지 않았는데도 복합키가 전부 매칭 실패해 rows 가
    // 비는 방어적 엣지케이스 — 위 "result.results().isEmpty()" 가드와 동일한 이유로 빈 리스트 저장을 막는다.
    // 이 가드가 없으면 replaceForUser 가 빈 리스트로 전체 교체해 이전 정상 배치 결과를 지워버린다.
    if (rows.isEmpty()) {
      log.warn(
          "우선순위 분류 결과가 후보와 전혀 매칭되지 않음(candidates={}, results={}) — 이전 점수 유지하고 저장 생략 user={}",
          candidates.size(),
          result.results().size(),
          userId);
      return true;
    }
    // 짧은 트랜잭션으로 감싸 RLS GUC 주입 보장 (위 빈-후보 분기와 동일 이유). 지문은 점수를 실제로 저장한 이때만 남긴다(WP-2234) —
    // 빈 결과·매칭 없음·호출 실패는 위에서 끝나 지문이 남지 않으므로 다음 회차에 다시 시도한다. 두 쓰기를 한 트랜잭션에 묶어 점수 없이 지문만
    // 남는 일이 없게 한다. 시각은 호출 전에 잡은 now — 호출이 길어도 상한을 넘겨 잡지 않는다.
    // 모든 후보가 점수를 받았을 때만 지문을 남긴다(WP-2234 리뷰) — 일부만 채점된 부분 결과는 replaceForUser 가 빠진 후보의 행을 지우므로, 이때
    // 지문을 남기면 그 후보들이 6시간 동안 화면에서 사라진다. 부분 결과도 받은 점수는 저장하되 다음 회차에 다시 분류한다.
    // AI 가 같은 후보를 두 번 돌려주면 행 수만으로는 빠진 후보를 놓치므로 서로 다른 키 수로 센다.
    boolean complete =
        rows.stream().map(r -> PriorityItemRow.key(r.sourceType(), r.sourceId())).distinct().count()
            == candidates.size();
    txTemplate.executeWithoutResult(
        status -> {
          repo.replaceForUser(userId, rows);
          if (complete) {
            stateRepo.upsert(userId, inputHash, now);
          } else {
            stateRepo.delete(userId);
          }
        });
    return true;
  }

  /**
   * 분류 전에 이번 후보에 없는 저장 행을 지운다(WP-1104, WP-1177 — 새 점수를 저장하지 못하는 회차·비서 없음·ai-agent 실패에도) — 그사이 끝난
   * 이슈·읽은 멘션·회신한 메일이 이전 점수로 「긴급」에 계속 남지 않게. 후보에 남은 행은 이전 점수를 그대로 둔다(빈 응답이 파싱 실패일 수 있어 점수는 덮지 않는다).
   * 상한에 닿은 소스는 후보 밖에도 유효한 행이 있을 수 있어 지우지 않는다.
   *
   * @return 남은 지문 행(WP-2234). 없거나 이번 정리로 지웠으면 null
   */
  private PriorityStateRepository.State pruneToCandidates(long userId, Candidates collected) {
    List<String> keys =
        collected.items().stream()
            .map(c -> PriorityItemRow.key(c.sourceType(), c.sourceId()))
            .toList();
    // 정리로 행이 하나라도 지워지면 지문도 지운다(WP-2234 리뷰) — 이 회차가 분류·저장까지 가지 못하면(AI 실패·빈 결과·비서 없음·한도 대기·
    // outage·시간 예산) 지문은 지워진 행이 있던 때의 것으로 남는다. 그 뒤 같은 후보가 돌아오면 지문이 같아 건너뛰고, 지워진 행이 6시간 동안
    // 비게 된다. 분류가 성공하면 저장 지점이 새 지문을 남기므로 지워도 손해가 없다.
    // 남은 지문 행도 같은 트랜잭션에서 읽어 돌려준다 — 지문 비교에 트랜잭션을 하나 더 열지 않게(사용자마다 15분마다 도는 길).
    return txTemplate.execute(
        status -> {
          int deleted = repo.deleteExcept(userId, keys, collected.truncatedSources());
          if (deleted > 0) {
            stateRepo.delete(userId);
            return null;
          }
          return stateRepo.find(userId).orElse(null);
        });
  }

  /**
   * 4개 소스에서 후보 수집. SynthesisLayer.tsx 의 행 생성 필터와 동일 기준(마감 지남/오늘 이슈, 멘션 알림(notifTarget.ts
   * isMentionLike 미러) 안읽음, aiNeedsReply&&처리안됨 메일, attention 메시징 대화).
   */
  private Candidates collectCandidates(long userId) {
    List<PriorityCandidate> out = new ArrayList<>();
    Set<String> truncated = new HashSet<>();
    LocalDate todayDate = IssueDueWindow.today(clock);
    String today = todayDate.toString();

    // 이슈 마감(지남/오늘) — SynthesisLayer 의 dueFrom(1년 전)~오늘 규칙 미러.
    // 열린 범주(할 일·진행 중)만 받는다 — 프론트 isClosedDue(WP-675)처럼 끝난(완료·취소) 이슈는 마감이 지나도 후보가 아니다(WP-1099).
    // DB 단계에서 거르므로 후보 상한(SOURCE_LIMIT)도 열린 이슈만 차지한다. 사용자 정의 상태도 범주로 걸러진다.
    // 1년 넘게 지난 마감은 SynthesisLayer 에도 보이지 않는다 — 같은 창으로 받는다(WP-1104). 상한에 걸릴 때 마감이 오늘에 가까운 이슈가 남도록
    // 마감 순으로 받는다(WP-1177 — 예전엔 내 이슈 검색의 updated_at 순이라 오래 손대지 않은 임박 이슈가 빠졌다).
    List<IssueResponse> issues =
        issueSearchService.findDueAssigned(userId, todayDate, SOURCE_LIMIT);
    if (issues.size() >= SOURCE_LIMIT) truncated.add(PriorityItemRow.ISSUE_DUE);
    // 마감 창(1년 전~오늘)은 DB 가 이미 걸렀다 — 오늘인지만 가린다.
    for (IssueResponse i : issues) {
      out.add(
          new PriorityCandidate(
              userId,
              PriorityItemRow.ISSUE_DUE,
              String.valueOf(i.id()),
              i.title(),
              i.dueDate().toString().equals(today) ? "오늘 마감" : "마감 지남",
              AppWebLinks.issuePath(i.projectKey(), i.number())));
    }

    // 멘션(안읽은 코멘트 멘션·이슈 챗 멘션·AI 질문 알림) — 프론트 notifTarget.ts 의 isMentionLike() 와 동일 규칙
    // (코멘트 멘션은 WP-650·이슈 챗 알림은 WP-452 의 전용 유형). COMMENTED 는 멘션 없는 담당자·워처 공통 알림이라 넣지 않는다
    // — 예전 멘션 프록시로 남아 일반 댓글이 멘션 후보가 됐다(WP-1092). notifTarget() 라우팅 규칙도 그대로
    // 포팅(projectKey+issueNumber 딥링크,
    // 이슈 챗 알림은 ?chat=1 로 챗 드로워를 연다).
    var notifications = notificationService.listRecent(userId, SOURCE_LIMIT, 0);
    if (notifications.size() >= SOURCE_LIMIT) truncated.add("MENTION");
    for (var n : notifications) {
      boolean issueChat = "AI_QUESTION".equals(n.type()) || "ISSUE_CHAT_MENTION".equals(n.type());
      boolean commentMention = "ISSUE_COMMENT_MENTION".equals(n.type());
      if (!n.read() && (commentMention || issueChat)) {
        out.add(
            new PriorityCandidate(
                userId,
                "MENTION",
                String.valueOf(n.id()),
                // issueTitle 은 LEFT JOIN 이라 원본 이슈가 삭제된 경우 null 일 수 있다 — MAIL_NEEDS_REPLY
                // 분기와 동일한 폴백으로 user_priority_item.title NOT NULL 위반을 막는다.
                n.issueTitle() != null ? n.issueTitle() : "(제목 없음)",
                "AI_QUESTION".equals(n.type()) ? "AI 질문" : "멘션",
                AppWebLinks.issuePath(n.projectKey(), n.issueNumber())
                    + (issueChat ? "?chat=1" : "")));
      }
    }

    // 메일 회신필요 — 단일 술어(AI 판정 true + 안 읽음, WP-146). #485 에서 seen 을 술어에서 뺐다가 "읽으면 해제"로 되돌렸다.
    // recent 는 이미 안읽은 메일만이지만, 술어를 명시해 다른 소비처와 같은 기준임을 드러낸다.
    var mail = mailMessageService.summary(userId, SOURCE_LIMIT);
    if (mail.recent().size() >= SOURCE_LIMIT) truncated.add("MAIL_NEEDS_REPLY");
    for (var m : mail.recent()) {
      if (Boolean.TRUE.equals(m.aiNeedsReply()) && !m.seen()) {
        out.add(
            new PriorityCandidate(
                userId,
                "MAIL_NEEDS_REPLY",
                String.valueOf(m.id()),
                m.subject() != null ? m.subject() : "(제목 없음)",
                "회신 필요",
                MailDeepLinks.message(m.accountId(), m.id())));
      }
    }

    // 메시징 확인필요(멘션·회신대기·AI발굴·새 답글 중 하나).
    var messaging = messagingSummaryService.summary(userId, SOURCE_LIMIT);
    if (messaging.recent().size() >= SOURCE_LIMIT) truncated.add("MESSAGE_ATTENTION");
    for (var c : messaging.recent()) {
      boolean attention =
          c.mentioned() || c.needsReply() || c.aiReason() != null || c.newThreadReplyCount() > 0;
      if (attention) {
        out.add(
            new PriorityCandidate(
                userId,
                "MESSAGE_ATTENTION",
                String.valueOf(c.conversationId()),
                c.label(),
                "메시징 확인 필요",
                "DM".equals(c.kind())
                    ? "/chat/dms/" + c.conversationId()
                    : "/chat/channels/" + c.conversationId()));
      }
    }
    return new Candidates(out, truncated, null);
  }
}
