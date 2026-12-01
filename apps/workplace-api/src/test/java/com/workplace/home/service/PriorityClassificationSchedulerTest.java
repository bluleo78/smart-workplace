package com.workplace.home.service;

import static com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL;
import static com.workplace.jooq.Tables.AI_RUN;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.workplace.auth.repository.AssistantConfigRepository;
import com.workplace.auth.repository.WorkspaceAssistantRepository;
import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.auth.service.AssistantLimitWaitService;
import com.workplace.global.outbound.AgentOutageGuard;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.dto.PriorityItemRow;
import com.workplace.home.exception.PriorityAiException;
import com.workplace.home.outbound.AiAgentPriorityClient;
import com.workplace.home.outbound.dto.PriorityClassifyRequest;
import com.workplace.home.outbound.dto.PriorityClassifyResult;
import com.workplace.home.repository.PriorityItemRepository;
import com.workplace.issue.dto.IssueDueWindow;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

/**
 * PriorityClassificationScheduler 통합테스트 — RLS 격리(테넌트별 GUC 주입) + 사용자 단위 실패 격리를 검증한다. ai-agent HTTP 는
 * MockitoBean 으로 대체(실제 LLM 호출 없이 결정적 결과 주입).
 *
 * <p>비-@Transactional: 스케줄러 내부 트랜잭션(TenantScopedRunner·TransactionTemplate)이 분리 커밋해야 RLS GUC 가 올바르게
 * 주입된다 — MailSummarySchedulerTest 패턴 미러. 시드 데이터는 auto-commit(세션 GUC=1) → 스케줄러가 별도 커넥션에서 읽는다.
 */
@DisplayName("PriorityClassificationScheduler 통합")
class PriorityClassificationSchedulerTest extends IntegrationTestBase {

  @Autowired private PriorityClassificationScheduler scheduler;
  @Autowired private PriorityItemRepository repo;
  @Autowired private PriorityItemQueryService queryService;
  @Autowired private DSLContext dsl;
  @Autowired private ProjectService projectService;
  @Autowired private IssueRepository issueRepository;
  @Autowired private IssueAssigneeRepository issueAssigneeRepository;
  @Autowired private WorkspaceAssistantRepository workspaceAssistantRepo;
  @Autowired private AiAgentCredentialService credentialService;
  @Autowired private AssistantConfigRepository configRepo;
  @Autowired private AssistantLimitWaitService waitService;

  @MockitoBean private AiAgentPriorityClient aiClient;

  private final long tenantId = 1L;

  /** setUp 이 시드한 공용 비서 AGENT — 비서 설정(timeout_ms) 시드와 한도 대기 시험(그 자격)에 쓴다. */
  private long wsAgentId;

  private final List<Long> usersToDelete = new ArrayList<>();
  private final List<Long> projectsToDelete = new ArrayList<>();

  @BeforeEach
  void setUp() {
    // 공통 비서 + active 토큰 시드 — resolveOrEmpty(userId) 가 개인 비서 없을 때 공용으로 폴백하도록.
    long admin = TestFixtures.createHuman(dsl);
    wsAgentId = TestFixtures.createAgentWithToken(dsl, credentialService, admin);
    workspaceAssistantRepo.upsert(wsAgentId, admin);
    this.wsAgentId = wsAgentId;
    usersToDelete.add(admin);
    usersToDelete.add(wsAgentId);
  }

  @AfterEach
  void cleanup() {
    // 정리 중 하나가 실패해도 테넌트 문맥·시계는 되돌린다 — 같은 스레드의 다음 테스트로 새지 않게(WP-1177).
    try {
      cleanupData();
    } finally {
      TenantContext.clear();
      // 시계를 고정한 테스트가 다음 테스트로 새지 않게 되돌린다.
      scheduler.useClock(Clock.systemUTC());
      // 마감 테스트가 남긴 다음 회차 시작 위치가 다른 테스트의 이름순 처리 순서를 바꾸지 않게 되돌린다(WP-2111).
      scheduler.resetResume();
      queryService.useClock(Clock.systemUTC());
    }
  }

  private void cleanupData() {
    cleanupInTenant(tenantId, workspaceAssistantRepo::deleteAssistant);
    cleanupInTenant(
        tenantId,
        () -> {
          // 한도 대기 알림(WP-2108)이 만든 알림·건너뜀 기록 — 사용자 삭제(FK) 전에 지운다. 대기 행은 자격 삭제로 함께 지워진다.
          dsl.deleteFrom(NOTIFICATION)
              .where(
                  NOTIFICATION
                      .RECIPIENT_ID
                      .in(usersToDelete)
                      .or(NOTIFICATION.ACTOR_ID.in(usersToDelete)))
              .execute();
          dsl.deleteFrom(AI_RUN)
              .where(AI_RUN.KIND.eq("HOME_PRIORITY_CLASSIFY"))
              .and(AI_RUN.ERROR_REASON.eq("limit_wait"))
              .execute();
          for (long id : usersToDelete) {
            dsl.deleteFrom(AI_AGENT_CREDENTIAL)
                .where(AI_AGENT_CREDENTIAL.USER_ID.eq(id).or(AI_AGENT_CREDENTIAL.CREATED_BY.eq(id)))
                .execute();
          }
          for (long id : usersToDelete) {
            dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(id)).execute();
          }
          // project.owner_id FK 가 user 를 참조 — 이슈(assignee)·프로젝트를 user 보다 먼저 정리.
          for (long pid : projectsToDelete) {
            dsl.deleteFrom(ISSUE_ASSIGNEE)
                .where(
                    ISSUE_ASSIGNEE.ISSUE_ID.in(
                        dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(pid))))
                .execute();
            dsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(pid)).execute();
            dsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(pid)).execute();
          }
          // membership 은 app_tenant 에서 DELETE 가 revoke 되어 있다(V46 최소권한) — user 삭제 시
          // membership.user_id ON DELETE CASCADE 가 함께 정리하므로 별도 삭제 불필요.
          for (long id : usersToDelete) {
            dsl.deleteFrom(USER).where(USER.ID.eq(id)).execute();
          }
        });
  }

  /** 저장 행을 그대로 넣는다(테넌트 문맥 안에서). */
  private void storeRows(long userId, List<PriorityItemRow> rows) {
    callInTenant(
        tenantId,
        () -> {
          repo.replaceForUser(userId, rows);
          return null;
        });
  }

  /** 지금은 후보가 아닌(없는 이슈를 가리키는) 이슈 마감 행 — 정리되면 사라져야 한다. */
  private static PriorityItemRow staleIssueRow() {
    return new PriorityItemRow(
        PriorityItemRow.ISSUE_DUE, "987654321", "이미 끝난 이슈", "/x", 90, 90, "마감 지남");
  }

  /** 후보 있는 HUMAN 사용자 1명 생성 — 테넌트 멤버십 + 개인 프로젝트 + 오늘까지 마감인(지남) 이슈 하나(assignee=본인). */
  private long seedUserWithOverdueIssue(String namePrefix) {
    long userId = TestFixtures.createHuman(dsl);
    // findByKind 는 MEMBERSHIP 을 조인해 테넌트 스코프 — createHuman 은 멤버십을 만들지 않으므로 직접 부여.
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    // findByKind 는 USER.NAME 오름차순 정렬 — namePrefix 로 처리 순서를 결정적으로 고정한다.
    dsl.update(USER).set(USER.NAME, namePrefix + "-" + userId).where(USER.ID.eq(userId)).execute();
    String key = uniqueKey();
    ProjectResponse proj =
        projectService.create(userId, new CreateProjectRequest(key, namePrefix + " 프로젝트", "x"));
    var issue = insertOverdueIssue(proj.id(), 1, userId, namePrefix + " 마감 지난 이슈");
    usersToDelete.add(userId);
    projectsToDelete.add(proj.id());
    return issue.id();
  }

  /** 담당자=userId 인 마감 지난(KST 어제) 이슈 하나 — 할 일(TODO) 기본 상태. */
  private IssueRow insertOverdueIssue(long projectId, int number, long userId, String title) {
    return insertDueIssue(projectId, number, userId, title, kstToday().minusDays(1));
  }

  /** 담당자=userId 인 마감 due 이슈 하나 — 할 일(TODO) 기본 상태. */
  private IssueRow insertDueIssue(
      long projectId, int number, long userId, String title, LocalDate due) {
    var issue =
        IssueSeeds.insert(
            issueRepository, baseDsl, projectId, number, title, null, "MID", due, userId);
    issueAssigneeRepository.add(issue.id(), userId, userId);
    return issue;
  }

  /**
   * 제품 코드(IssueDueWindow)와 같은 Asia/Seoul 의 오늘 — JVM 기본 UTC 의 LocalDate.now() 는 KST 00~09시에 전날이다.
   */
  private static LocalDate kstToday() {
    return IssueDueWindow.today(Clock.systemUTC());
  }

  private String uniqueKey() {
    // 접두는 테스트 식별용 — namePrefix("aaa-first" 등)는 키 규칙에 안 맞아 쓰지 않는다.
    return uniqueProjectKey("PC");
  }

  @Test
  @DisplayName("사용자 한명의 ai호출 실패가 다른 사용자 처리를 막지 않는다 — 두번째 사용자 결과가 실제로 저장된다")
  void 사용자_한명의_ai호출_실패가_다른_사용자_처리를_막지_않는다() {
    // "aaa"/"zzz" 접두어로 USER.NAME 오름차순(findByKind 정렬 기준) 처리 순서를 고정 — aaa 가 먼저, zzz 가 나중에 처리된다.
    long firstIssueId = seedUserWithOverdueIssue("aaa-first");
    long secondIssueId = seedUserWithOverdueIssue("zzz-second");

    when(aiClient.classify(any()))
        .thenThrow(new RuntimeException("첫 사용자 실패"))
        .thenReturn(
            new PriorityClassifyResult(
                List.of(
                    new PriorityClassifyResult.ScoreLine(
                        "ISSUE_DUE", String.valueOf(secondIssueId), 77, 88, "테스트 근거"))));

    scheduler.runOnce();

    // 첫 사용자(예외)는 저장 자체를 시도하지 않으므로 이전 결과(없음) 그대로 — 빈 리스트여야 한다.
    var firstUserRows = repo.findForUser(userIdOfIssue(firstIssueId));
    assertThat(firstUserRows).isEmpty();

    // 두번째 사용자는 첫 사용자의 실패에도 불구하고 AI 응답이 실제로 DB 에 영속됐어야 한다 —
    // 실패 격리가 "예외 미전파" 뿐 아니라 "다음 사용자 정상 처리"까지 보장함을 증명.
    var secondUserRows = repo.findForUser(userIdOfIssue(secondIssueId));
    assertThat(secondUserRows).hasSize(1);
    var row = secondUserRows.get(0);
    assertThat(row.sourceType()).isEqualTo("ISSUE_DUE");
    assertThat(row.sourceId()).isEqualTo(String.valueOf(secondIssueId));
    assertThat(row.importanceScore()).isEqualTo(77);
    assertThat(row.urgencyScore()).isEqualTo(88);
    assertThat(row.reason()).isEqualTo("테스트 근거");
  }

  @Test
  @DisplayName("한도 503 이면 비서 자격을 대기로 표시하고 다음 회차는 ai-agent 를 부르지 않는다(WP-2108)")
  void 한도_503이면_대기를_표시하고_다음회차는_호출하지_않는다() {
    seedUserWithOverdueIssue("aaa-limit");
    String resets = java.time.Instant.now().plus(java.time.Duration.ofHours(2)).toString();
    String body = "{\"reason\":\"PROVIDER_LIMIT\",\"resetsAt\":\"" + resets + "\"}";
    var http =
        new HttpServerErrorException(
            HttpStatus.SERVICE_UNAVAILABLE,
            "",
            new HttpHeaders(),
            body.getBytes(java.nio.charset.StandardCharsets.UTF_8),
            java.nio.charset.StandardCharsets.UTF_8);
    when(aiClient.classify(any()))
        .thenThrow(new PriorityAiException("AI 우선순위 분류 요청에 실패했어요.", http));

    scheduler.runOnce();

    Long credId =
        callInTenant(
            tenantId, () -> credentialService.findServerUsableActive(wsAgentId).orElseThrow().id());
    assertThat(callInTenant(tenantId, () -> waitService.activeUntil(credId))).isPresent();

    // 다음 회차 — 대기 중이라 호출이 나가지 않고 건너뜀이 한 번 기록된다.
    clearInvocations(aiClient);
    scheduler.runOnce();
    verifyNoInteractions(aiClient);
    long skipped =
        callInTenant(
            tenantId,
            () ->
                (long)
                    dsl.fetchCount(
                        dsl.selectFrom(AI_RUN)
                            .where(AI_RUN.KIND.eq("HOME_PRIORITY_CLASSIFY"))
                            .and(AI_RUN.STATUS.eq("SKIPPED"))
                            .and(AI_RUN.ERROR_REASON.eq("limit_wait"))));
    assertThat(skipped).isEqualTo(1);
  }

  @Test
  @DisplayName("마감 지난 이슈 중 완료·취소된 것은 ISSUE_DUE 후보가 아니다 — 열린 이슈만 AI 분류에 넘긴다(WP-1099)")
  void 마감_지난_완료_취소_이슈는_후보에서_빠진다() {
    long openIssueId = seedUserWithOverdueIssue("aaa-closed");
    long userId = userIdOfIssue(openIssueId);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(openIssueId))
            .fetchOne(ISSUE.PROJECT_ID);
    // 같은 사용자 담당의 마감 지난 이슈 두 개를 더 만들어 완료·취소로 닫는다 — 운영의 「결함 탐색 #6」(완료) 같은 경우.
    long doneIssueId = seedClosedOverdueIssue(projectId, 2, userId, IssueStatuses.DONE);
    long canceledIssueId = seedClosedOverdueIssue(projectId, 3, userId, IssueStatuses.CANCELED);

    when(aiClient.classify(any())).thenReturn(new PriorityClassifyResult(List.of()));

    scheduler.runOnce();

    // 다른 테스트가 남긴 사용자도 함께 분류되므로, 모든 호출의 ISSUE_DUE 후보를 모아 이 사용자의 이슈만 본다.
    ArgumentCaptor<PriorityClassifyRequest> captor =
        ArgumentCaptor.forClass(PriorityClassifyRequest.class);
    verify(aiClient, atLeastOnce()).classify(captor.capture());
    List<String> issueDueIds =
        captor.getAllValues().stream()
            .flatMap(r -> r.items().stream())
            .filter(c -> c.sourceType().equals("ISSUE_DUE"))
            .map(PriorityClassifyRequest.CandidateLine::sourceId)
            .toList();
    assertThat(issueDueIds)
        .contains(String.valueOf(openIssueId))
        .doesNotContain(String.valueOf(doneIssueId), String.valueOf(canceledIssueId));
    // WP-2111: 분류 요청의 실행 상한은 비서 설정(60s)이 아니라 상한 표의 HOME_PRIORITY_CLASSIFY(180s)를 싣는다.
    assertThat(captor.getAllValues())
        .allSatisfy(r -> assertThat(r.timeoutMs()).isEqualTo(180_000L));
  }

  @Test
  @DisplayName("비서에 timeout_ms=5000 이 저장돼 있어도 분류 요청의 실행 상한은 표의 180_000 이다(WP-2111)")
  void 비서_timeout_ms_가_작아도_분류_요청_상한은_표의_값이다() {
    seedUserWithOverdueIssue("aaa-timeout-ms");
    // 옛 설정 값(5초)이 남아 있는 비서 — 값은 보존만 하고 실행 상한에는 쓰지 않는다.
    configRepo.upsert(wsAgentId, null, null, null, 5000);
    when(aiClient.classify(any())).thenReturn(new PriorityClassifyResult(List.of()));

    scheduler.runOnce();

    ArgumentCaptor<PriorityClassifyRequest> captor =
        ArgumentCaptor.forClass(PriorityClassifyRequest.class);
    verify(aiClient, atLeastOnce()).classify(captor.capture());
    assertThat(captor.getAllValues())
        .isNotEmpty()
        .allSatisfy(r -> assertThat(r.timeoutMs()).isEqualTo(180_000L));
  }

  @Test
  @DisplayName("멘션 없는 일반 댓글(COMMENTED) 알림은 MENTION 후보가 아니다 — 코멘트 멘션만 넘긴다(WP-1092)")
  void 일반_댓글_알림은_멘션_후보에서_빠진다() {
    long issueId = seedUserWithOverdueIssue("aaa-commented");
    long userId = userIdOfIssue(issueId);
    // 같은 이슈에 안 읽은 일반 댓글 알림(담당·구독 공통)과 코멘트 멘션 알림을 하나씩 둔다.
    long commentedId = insertNotification(userId, issueId, "COMMENTED");
    long mentionId = insertNotification(userId, issueId, "ISSUE_COMMENT_MENTION");

    when(aiClient.classify(any())).thenReturn(new PriorityClassifyResult(List.of()));

    scheduler.runOnce();

    // 다른 테스트가 남긴 사용자도 함께 분류되므로, 모든 호출의 MENTION 후보를 모아 본다(알림 id 는 전역 시퀀스라 겹치지 않는다).
    ArgumentCaptor<PriorityClassifyRequest> captor =
        ArgumentCaptor.forClass(PriorityClassifyRequest.class);
    verify(aiClient, atLeastOnce()).classify(captor.capture());
    List<String> mentionIds =
        captor.getAllValues().stream()
            .flatMap(r -> r.items().stream())
            .filter(c -> c.sourceType().equals("MENTION"))
            .map(PriorityClassifyRequest.CandidateLine::sourceId)
            .toList();
    assertThat(mentionIds)
        .contains(String.valueOf(mentionId))
        .doesNotContain(String.valueOf(commentedId));
  }

  /** 안 읽은 알림 한 건을 넣고 id 를 돌려준다. */
  private long insertNotification(long userId, long issueId, String type) {
    return dsl.insertInto(com.workplace.jooq.Tables.NOTIFICATION)
        .set(com.workplace.jooq.Tables.NOTIFICATION.RECIPIENT_ID, userId)
        .set(com.workplace.jooq.Tables.NOTIFICATION.TYPE, type)
        .set(com.workplace.jooq.Tables.NOTIFICATION.ISSUE_ID, issueId)
        .returning(com.workplace.jooq.Tables.NOTIFICATION.ID)
        .fetchOne()
        .getId();
  }

  /** 담당자=userId 인 마감 지난 이슈를 만들어 주어진 끝난 범주(DONE·CANCELED)로 닫는다. */
  private long seedClosedOverdueIssue(long projectId, int number, long userId, String status) {
    var issue = insertOverdueIssue(projectId, number, userId, status + " 마감 지난 이슈");
    IssueSeeds.updateAll(
        issueRepository,
        baseDsl,
        issue.id(),
        issue.title(),
        null,
        status,
        "MID",
        issue.dueDate(),
        null,
        null,
        Instant.now());
    return issue.id();
  }

  /**
   * WP-2111: 회차 마감에 걸리면 남은 사용자는 분류 없이 끝난 항목만 정리되고, 다음 회차는 분류를 멈춘 사용자부터 이어 한다(앞쪽 사용자만 매번 분류되지 않게).
   * 분류 호출마다 시계를 27분 밀어, 28분 예산에서 한 회차에 한 사용자만 분류되게 한다.
   */
  @Test
  @DisplayName("회차 마감 뒤 사용자는 정리만 되고, 다음 회차는 멈춘 사용자부터 분류한다(WP-2111)")
  void 회차_마감_뒤에는_정리만_하고_다음_회차는_멈춘_자리부터_분류한다() {
    for (int n = 0; n < 3; n++) {
      seedUserWithOverdueIssue("aaa-budget" + n);
    }
    // 이름순 마지막 사용자 — 첫 회차에는 마감 뒤라 분류되지 않지만 끝난 이슈 행은 지워져야 한다.
    long lastIssueId = seedUserWithOverdueIssue("aaa-budget9");
    long lastUser = userIdOfIssue(lastIssueId);
    storeRows(lastUser, List.of(staleIssueRow()));

    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    List<List<String>> classified = new ArrayList<>();
    when(aiClient.classify(any()))
        .thenAnswer(
            inv -> {
              PriorityClassifyRequest req = inv.getArgument(0);
              classified.add(
                  req.items().stream()
                      .filter(c -> c.sourceType().equals("ISSUE_DUE"))
                      .map(PriorityClassifyRequest.CandidateLine::sourceId)
                      .toList());
              // 남은 예산 1분 < 호출 최악(180 + 30초) — 이 회차의 다음 사용자부터는 분류하지 않는다.
              clock.advance(java.time.Duration.ofMinutes(27));
              return new PriorityClassifyResult(List.of());
            });

    scheduler.runOnce();

    assertThat(classified).hasSize(1);
    // 마감 뒤 사용자도 끝난 항목 정리는 돈다(AI 무관, WP-1177).
    assertThat(repo.findForUser(lastUser))
        .extracting(PriorityItemRow::sourceId)
        .doesNotContain(staleIssueRow().sourceId());

    scheduler.runOnce();

    // 두 번째 회차는 첫 회차에 분류하지 않은 사용자부터 — 같은 사용자를 다시 분류하지 않는다.
    assertThat(classified).hasSize(2);
    assertThat(classified.get(1)).doesNotContainAnyElementsOf(classified.get(0)).isNotEmpty();
  }

  /** 테스트가 앞으로 돌리는 시계(UTC) — 회차 마감을 결정적으로 넘긴다. */
  private static final class MovingClock extends Clock {
    private final java.util.concurrent.atomic.AtomicReference<Instant> now;

    MovingClock(Instant start) {
      this.now = new java.util.concurrent.atomic.AtomicReference<>(start);
    }

    void advance(java.time.Duration d) {
      now.updateAndGet(i -> i.plus(d));
    }

    @Override
    public ZoneId getZone() {
      return java.time.ZoneOffset.UTC;
    }

    @Override
    public Clock withZone(ZoneId zone) {
      // 그 순간의 시각을 요청한 시간대로 돌려준다 — 예전처럼 this(UTC)를 돌려주면 KST 「오늘」이 UTC 날짜가 되어, 시계를 몇 시간 밀 때
      // 「오늘 마감」↔「마감 지남」이 UTC 자정에서 바뀌어 지문 테스트(WP-2234)가 시각에 따라 흔들린다.
      return Clock.fixed(now.get(), zone);
    }

    @Override
    public Instant instant() {
      return now.get();
    }
  }

  @Test
  @DisplayName("ai-agent 연결 불가가 연속 3회면 이번 회차를 멈춘다 — 남은 사용자에게 호출을 쌓지 않는다(WP-166)")
  void ai_agent_불가가_연속되면_회차를_중단한다() {
    for (int n = 0; n < 4; n++) {
      seedUserWithOverdueIssue("aaa-down" + n);
    }
    // 재기동 중인 ai-agent — 클라이언트가 연결 실패(ResourceAccessException)를 감싸 던지는 형태
    when(aiClient.classify(any()))
        .thenThrow(
            new PriorityAiException(
                "AI 우선순위 분류 요청에 실패했어요.", new ResourceAccessException("Connection refused")));

    scheduler.runOnce();

    // 후보가 있는 사용자는 4명 이상이지만 연속 3회에서 멈춘다. 후보 없는 사용자(다른 테스트 잔여)는 agent 를 부르지 않아 횟수에 영향이 없다.
    verify(aiClient, times(AgentOutageGuard.MAX_CONSECUTIVE_UNAVAILABLE)).classify(any());
  }

  @Test
  @DisplayName("ai-agent 불가로 분류를 멈춘 뒤의 사용자도 끝난 항목은 정리된다(WP-1177)")
  void ai_agent_불가로_분류를_멈춰도_남은_사용자의_끝난_항목은_정리된다() {
    for (int n = 0; n < 3; n++) {
      seedUserWithOverdueIssue("aaa-out" + n);
    }
    // 네 번째(이름순 마지막) 사용자 — 분류는 건너뛰지만, 저장해 둔 끝난 이슈 행은 지워지고 지금 후보 행은 남아야 한다.
    long lastIssueId = seedUserWithOverdueIssue("aaa-out9");
    long lastUser = userIdOfIssue(lastIssueId);
    PriorityItemRow current =
        new PriorityItemRow(
            PriorityItemRow.ISSUE_DUE, String.valueOf(lastIssueId), "지금 후보", "/x", 60, 60, "마감 지남");
    storeRows(lastUser, List.of(staleIssueRow(), current));
    when(aiClient.classify(any()))
        .thenThrow(
            new PriorityAiException(
                "AI 우선순위 분류 요청에 실패했어요.", new ResourceAccessException("Connection refused")));

    scheduler.runOnce();

    verify(aiClient, times(AgentOutageGuard.MAX_CONSECUTIVE_UNAVAILABLE)).classify(any());
    assertThat(repo.findForUser(lastUser))
        .extracting(PriorityItemRow::sourceId)
        .containsExactly(String.valueOf(lastIssueId));
  }

  @Test
  @DisplayName("ai-agent 호출이 실패한 사용자도 끝난 항목은 정리되고 지금 후보의 이전 점수는 남는다(WP-1177)")
  void ai_호출이_실패해도_끝난_항목은_정리된다() {
    long issueId = seedUserWithOverdueIssue("aaa-fail");
    long userId = userIdOfIssue(issueId);
    storeRows(
        userId,
        List.of(
            staleIssueRow(),
            new PriorityItemRow(
                PriorityItemRow.ISSUE_DUE,
                String.valueOf(issueId),
                "지금 후보",
                "/x",
                60,
                60,
                "마감 지남")));
    // 사용자 한 명만의 실패(잘못된 응답 등) — 다음 사용자로 넘어가는 경로.
    when(aiClient.classify(any())).thenThrow(new IllegalStateException("잘못된 응답"));

    scheduler.runOnce();

    assertThat(repo.findForUser(userId))
        .singleElement()
        .satisfies(
            r -> {
              assertThat(r.sourceId()).isEqualTo(String.valueOf(issueId));
              assertThat(r.importanceScore()).isEqualTo(60);
            });
  }

  @Test
  @DisplayName("비서가 없어 분류하지 않는 사용자도 끝난 항목은 정리된다(WP-1177)")
  void 비서가_없어도_끝난_항목은_정리된다() {
    long issueId = seedUserWithOverdueIssue("aaa-noasst");
    long userId = userIdOfIssue(issueId);
    storeRows(userId, List.of(staleIssueRow()));
    // 공용 비서를 지워 개인·공용 비서가 모두 없게 한다.
    cleanupInTenant(tenantId, workspaceAssistantRepo::deleteAssistant);

    scheduler.runOnce();

    verify(aiClient, times(0)).classify(any());
    assertThat(repo.findForUser(userId)).isEmpty();
  }

  @Test
  @DisplayName("이슈 후보가 상한에 걸리면 마감이 오늘에 가까운 이슈부터 남는다 — 오래 손대지 않은 오늘 마감 이슈도 빠지지 않는다(WP-1177)")
  void 이슈_후보는_마감이_가까운_순으로_상한까지_고른다() {
    long firstId = seedUserWithOverdueIssue("aaa-order");
    long userId = userIdOfIssue(firstId);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(firstId))
            .fetchOne(ISSUE.PROJECT_ID);
    // 오늘 마감이지만 한 달 동안 손대지 않은 이슈 — updated_at 순이면 가장 뒤라 상한(20)에서 잘렸다.
    IssueRow dueToday = insertDueIssue(projectId, 2, userId, "오래된 오늘 마감", kstToday());
    baseDsl
        .update(ISSUE)
        .set(ISSUE.UPDATED_AT, java.time.OffsetDateTime.now().minusDays(30))
        .where(ISSUE.ID.eq(dueToday.id()))
        .execute();
    // 그보다 최근에 고친, 열흘 전 마감 이슈 20개.
    for (int n = 3; n <= 22; n++) {
      insertDueIssue(projectId, n, userId, "열흘 전 마감 " + n, kstToday().minusDays(10));
    }
    when(aiClient.classify(any())).thenReturn(new PriorityClassifyResult(List.of()));

    scheduler.runOnce();

    ArgumentCaptor<PriorityClassifyRequest> captor =
        ArgumentCaptor.forClass(PriorityClassifyRequest.class);
    verify(aiClient, atLeastOnce()).classify(captor.capture());
    List<String> issueCandidates =
        captor.getAllValues().stream()
            .flatMap(r -> r.items().stream())
            .filter(c -> PriorityItemRow.ISSUE_DUE.equals(c.sourceType()))
            .map(PriorityClassifyRequest.CandidateLine::sourceId)
            // 다른 사용자(다른 테스트 잔여)의 후보는 뺀다 — 이 프로젝트의 이슈만 본다.
            .filter(
                id ->
                    dsl.fetchExists(
                        dsl.selectOne()
                            .from(ISSUE)
                            .where(ISSUE.ID.eq(Long.parseLong(id)))
                            .and(ISSUE.PROJECT_ID.eq(projectId))))
            .toList();
    assertThat(issueCandidates)
        .contains(String.valueOf(dueToday.id()))
        // 오늘 마감(1) + 어제 마감(시드 1) + 열흘 전 마감 18 = 상한 20 — 열흘 전 마감 중 둘이 잘린다.
        .hasSize(20);
  }

  /** 시드한 issue 의 reporter(=담당자=시드 시 지정한 userId) 를 되짚어 찾는다. */
  private long userIdOfIssue(long issueId) {
    return dsl.select(com.workplace.jooq.Tables.ISSUE.REPORTER_ID)
        .from(com.workplace.jooq.Tables.ISSUE)
        .where(com.workplace.jooq.Tables.ISSUE.ID.eq(issueId))
        .fetchOne(com.workplace.jooq.Tables.ISSUE.REPORTER_ID);
  }

  // C1 회귀 테스트 — sourceId 는 이슈/알림 두 개의 독립된 BIGSERIAL 시퀀스에서 온 원시 PK 라 단독으로는
  // 충돌한다. 같은 숫자 id 를 가진 ISSUE_DUE 후보와 MENTION 후보를 동시에 만들어, (sourceType,sourceId)
  // 복합키로만 올바르게 구분·저장되는지 검증한다. sourceId 단독 키로 되돌리면 두 결과 중 하나가 다른 하나를
  // 덮어써 이 테스트가 실패한다(TDD: 수정 전 fail, 수정 후 pass 확인됨).
  @Test
  @DisplayName("같은 숫자 sourceId 를 가진 ISSUE_DUE·MENTION 후보가 (sourceType,sourceId) 복합키로 올바르게 구분·저장된다")
  void sourceId가_소스타입간_충돌해도_복합키로_올바르게_구분된다() {
    long userId = TestFixtures.createHuman(dsl);
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    dsl.update(USER).set(USER.NAME, "collision-" + userId).where(USER.ID.eq(userId)).execute();
    usersToDelete.add(userId);

    String key = uniqueKey();
    ProjectResponse proj =
        projectService.create(userId, new CreateProjectRequest(key, "충돌 테스트 프로젝트", "x"));
    projectsToDelete.add(proj.id());
    var issue =
        IssueSeeds.insert(
            issueRepository,
            baseDsl,
            proj.id(),
            1,
            "충돌 테스트 이슈",
            null,
            "MID",
            kstToday().minusDays(1),
            userId);
    issueAssigneeRepository.add(issue.id(), userId, userId);
    long issueId = issue.id();

    // MENTION 후보의 sourceId 가 ISSUE_DUE 후보(issueId)와 숫자로 정확히 같아지도록, notification.id 를
    // 명시적으로 issueId 값으로 insert(BIGSERIAL 이지만 명시적 값 지정은 시퀀스를 우회할 뿐 허용된다).
    dsl.insertInto(com.workplace.jooq.Tables.NOTIFICATION)
        .set(com.workplace.jooq.Tables.NOTIFICATION.ID, issueId)
        .set(com.workplace.jooq.Tables.NOTIFICATION.RECIPIENT_ID, userId)
        .set(com.workplace.jooq.Tables.NOTIFICATION.TYPE, "ISSUE_COMMENT_MENTION")
        .set(com.workplace.jooq.Tables.NOTIFICATION.ISSUE_ID, issueId)
        .execute();

    // AI 응답에 동일 sourceId 를 가진 두 소스타입 결과를 각각 다른 점수로 반환.
    when(aiClient.classify(any()))
        .thenReturn(
            new PriorityClassifyResult(
                List.of(
                    new PriorityClassifyResult.ScoreLine(
                        "ISSUE_DUE", String.valueOf(issueId), 90, 95, "마감 임박"),
                    new PriorityClassifyResult.ScoreLine(
                        "MENTION", String.valueOf(issueId), 20, 10, "낮은 우선순위 멘션"))));

    scheduler.runOnce();

    var rows = repo.findForUser(userId);
    assertThat(rows).hasSize(2);

    var issueRow =
        rows.stream().filter(r -> r.sourceType().equals("ISSUE_DUE")).findFirst().orElseThrow();
    assertThat(issueRow.sourceId()).isEqualTo(String.valueOf(issueId));
    assertThat(issueRow.importanceScore()).isEqualTo(90);
    assertThat(issueRow.urgencyScore()).isEqualTo(95);
    assertThat(issueRow.reason()).isEqualTo("마감 임박");

    var mentionRow =
        rows.stream().filter(r -> r.sourceType().equals("MENTION")).findFirst().orElseThrow();
    assertThat(mentionRow.sourceId()).isEqualTo(String.valueOf(issueId));
    assertThat(mentionRow.importanceScore()).isEqualTo(20);
    assertThat(mentionRow.urgencyScore()).isEqualTo(10);
    assertThat(mentionRow.reason()).isEqualTo("낮은 우선순위 멘션");
  }

  @Test
  @DisplayName("끝난·지워진·담당이 빠진·마감이 미뤄진 이슈는 읽을 때 빠지고, AI 가 빈 결과를 낸 회차에도 후보에서 빠진 행은 지워진다(WP-1104)")
  void 저장된_이슈_마감_행은_읽을_때_지금_상태로_거른다() {
    long openId = seedUserWithOverdueIssue("aaa-stale");
    long userId = userIdOfIssue(openId);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(openId))
            .fetchOne(ISSUE.PROJECT_ID);
    IssueRow done = insertOverdueIssue(projectId, 2, userId, "완료할 이슈");
    IssueRow deleted = insertOverdueIssue(projectId, 3, userId, "지울 이슈");
    IssueRow unassigned = insertOverdueIssue(projectId, 4, userId, "담당에서 빠질 이슈");
    IssueRow postponed = insertOverdueIssue(projectId, 5, userId, "마감을 미룰 이슈");

    // 1회차: AI 가 받은 ISSUE_DUE 후보 모두에 점수를 준다 → 다섯 이슈가 저장된다.
    when(aiClient.classify(any()))
        .thenAnswer(
            inv -> {
              PriorityClassifyRequest req = inv.getArgument(0);
              return new PriorityClassifyResult(
                  req.items().stream()
                      .map(
                          c ->
                              new PriorityClassifyResult.ScoreLine(
                                  c.sourceType(), c.sourceId(), 70, 80, "마감 지남"))
                      .toList());
            });
    scheduler.runOnce();
    assertThat(repo.findForUser(userId)).hasSize(5);

    // 배치 뒤 이슈가 바뀐다 — 완료, 삭제, 담당 해제, 마감을 내일로.
    IssueSeeds.updateAll(
        issueRepository,
        baseDsl,
        done.id(),
        done.title(),
        null,
        IssueStatuses.DONE,
        "MID",
        done.dueDate(),
        null,
        null,
        Instant.now());
    baseDsl
        .update(ISSUE)
        .set(ISSUE.DELETED_AT, java.time.OffsetDateTime.now())
        .where(ISSUE.ID.eq(deleted.id()))
        .execute();
    baseDsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.eq(unassigned.id())).execute();
    baseDsl
        .update(ISSUE)
        .set(ISSUE.DUE_DATE, kstToday().plusDays(1))
        .where(ISSUE.ID.eq(postponed.id()))
        .execute();

    // 다음 배치 전(또는 ai-agent 장애로 배치가 멈춘 동안) — 저장된 다섯 행이 그대로지만, 읽는 쪽은 지금 상태로 걸러 열린 이슈 하나만 보인다.
    assertThat(repo.findForUser(userId)).hasSize(5);
    assertThat(callInTenant(tenantId, () -> queryService.listForUser(userId)))
        .extracting(r -> r.sourceId())
        .containsExactly(String.valueOf(openId));

    // 2회차: AI 가 빈 결과를 낸다 → 새 점수는 저장하지 않지만, 이번 후보에 없는 네 행은 지우고 열린 이슈 행은 이전 점수로 남긴다.
    // doReturn — when(classify(any())) 는 스텁을 바꾸는 중에 앞 thenAnswer 를 null 인자로 불러 터진다.
    doReturn(new PriorityClassifyResult(List.of())).when(aiClient).classify(any());
    scheduler.runOnce();
    assertThat(repo.findForUser(userId))
        .singleElement()
        .satisfies(
            r -> {
              assertThat(r.sourceId()).isEqualTo(String.valueOf(openId));
              assertThat(r.importanceScore()).isEqualTo(70);
            });
  }

  @Test
  @DisplayName("KST 이른 아침(UTC 로는 전날)에도 오늘 마감 이슈가 후보·읽기에 남는다(WP-1104 리뷰)")
  void KST_이른_아침에도_오늘_마감_이슈가_남는다() {
    // 2026-10-30 08:30 KST = 2026-10-29 23:30 UTC — JVM 기본(UTC) 날짜로는 아직 29일이다.
    Clock earlyKst = Clock.fixed(Instant.parse("2026-10-29T23:30:00Z"), ZoneId.of("UTC"));
    scheduler.useClock(earlyKst);
    queryService.useClock(earlyKst);
    long anyId = seedUserWithOverdueIssue("aaa-early");
    long userId = userIdOfIssue(anyId);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(anyId))
            .fetchOne(ISSUE.PROJECT_ID);
    IssueRow dueToday =
        insertDueIssue(projectId, 2, userId, "KST 오늘 마감", LocalDate.of(2026, 10, 30));

    // 배치 후보에 「오늘 마감」으로 들어간다.
    when(aiClient.classify(any())).thenReturn(new PriorityClassifyResult(List.of()));
    scheduler.runOnce();
    ArgumentCaptor<PriorityClassifyRequest> captor =
        ArgumentCaptor.forClass(PriorityClassifyRequest.class);
    verify(aiClient, atLeastOnce()).classify(captor.capture());
    assertThat(captor.getAllValues())
        .flatExtracting(PriorityClassifyRequest::items)
        .filteredOn(c -> c.sourceId().equals(String.valueOf(dueToday.id())))
        .singleElement()
        .satisfies(c -> assertThat(c.context()).isEqualTo("오늘 마감"));

    // 저장된 행도 읽을 때 빠지지 않는다.
    storeRows(
        userId,
        List.of(
            new PriorityItemRow(
                PriorityItemRow.ISSUE_DUE,
                String.valueOf(dueToday.id()),
                "KST 오늘 마감",
                "/x",
                50,
                50,
                "오늘")));
    assertThat(callInTenant(tenantId, () -> queryService.listForUser(userId)))
        .extracting(r -> r.sourceId())
        .containsExactly(String.valueOf(dueToday.id()));
  }

  @Test
  @DisplayName("후보가 상한(소스당 20건)에 닿은 소스는 AI 빈 결과 회차에 후보 밖 저장 행을 지우지 않는다(WP-1104 리뷰)")
  void 상한에_닿은_소스는_정리하지_않는다() {
    long firstId = seedUserWithOverdueIssue("aaa-limit");
    long userId = userIdOfIssue(firstId);
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(firstId))
            .fetchOne(ISSUE.PROJECT_ID);
    List<Long> ids = new ArrayList<>(List.of(firstId));
    // 모두 21개 — 후보는 20개로 잘리므로 하나는 이번 후보 밖이다(그래도 여전히 마감 지난 내 이슈).
    for (int n = 2; n <= 21; n++) {
      ids.add(insertOverdueIssue(projectId, n, userId, "마감 지난 이슈 " + n).id());
    }
    storeRows(
        userId,
        ids.stream()
            .map(
                id ->
                    new PriorityItemRow(
                        PriorityItemRow.ISSUE_DUE,
                        String.valueOf(id),
                        "이슈 " + id,
                        "/x",
                        50,
                        50,
                        "마감 지남"))
            .toList());

    when(aiClient.classify(any())).thenReturn(new PriorityClassifyResult(List.of()));
    scheduler.runOnce();
    assertThat(repo.findForUser(userId)).hasSize(21);
  }

  // ---- WP-2234: 후보가 그대로면 AI 를 다시 부르지 않는다 ----
  // 다른 테스트가 남긴 사용자도 같은 회차에 분류되므로, 호출 수는 늘 「이 테스트 이슈를 담은 요청」만 센다.

  /** 이 이슈의 마감 후보인지 — 호출 검증·부분 응답·요청 캡처가 같은 기준을 쓴다. */
  private static boolean isIssue(PriorityClassifyRequest.CandidateLine c, long issueId) {
    return PriorityItemRow.ISSUE_DUE.equals(c.sourceType())
        && c.sourceId().equals(String.valueOf(issueId));
  }

  /** 받은 후보 모두에 같은 점수를 주는 AI 응답 — 분류가 실제로 저장되게(지문이 남는 경로). */
  private static Answer<PriorityClassifyResult> scoreAll(int score) {
    return scoreWhere(c -> true, score);
  }

  /** 받은 후보 중 조건에 맞는 것에만 같은 점수를 주는 AI 응답. */
  private static Answer<PriorityClassifyResult> scoreWhere(
      Predicate<PriorityClassifyRequest.CandidateLine> which, int score) {
    return inv -> {
      PriorityClassifyRequest req = inv.getArgument(0);
      return new PriorityClassifyResult(
          req.items().stream()
              .filter(which)
              .map(
                  c ->
                      new PriorityClassifyResult.ScoreLine(
                          c.sourceType(), c.sourceId(), score, score, "근거 " + score))
              .toList());
    };
  }

  /** 이 이슈를 후보로 담은 분류 요청이 정확히 n 번 나갔는지 본다. */
  private void verifyClassifiedWith(long issueId, int n) {
    verify(aiClient, times(n))
        .classify(argThat(r -> r != null && r.items().stream().anyMatch(c -> isIssue(c, issueId))));
  }

  /** 이 사용자 대상의 HOME_PRIORITY_CLASSIFY 건너뜀 기록 수 — 지문으로 건너뛴 회차는 기록을 남기지 않는다(설계 「ai_run」). */
  private long skippedRunsFor(long userId) {
    return callInTenant(
        tenantId,
        () ->
            (long)
                dsl.fetchCount(
                    dsl.selectFrom(AI_RUN)
                        .where(AI_RUN.KIND.eq("HOME_PRIORITY_CLASSIFY"))
                        .and(AI_RUN.STATUS.eq("SKIPPED"))
                        .and(AI_RUN.TARGET_ID.eq(String.valueOf(userId)))));
  }

  @Test
  @DisplayName("후보가 그대로면 다음 회차에 AI 를 부르지 않고 이전 점수를 유지한다(WP-2234)")
  void 후보가_그대로면_다음_회차에_AI_를_부르지_않고_점수를_유지한다() {
    long issueId = seedUserWithOverdueIssue("aaa-same");
    long userId = userIdOfIssue(issueId);
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    // 다음 회차(15분 뒤) — 불렸다면 10점으로 덮였을 것이다.
    clock.advance(Duration.ofMinutes(15));
    doAnswer(scoreAll(10)).when(aiClient).classify(any());
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 1);
    assertThat(repo.findForUser(userId))
        .singleElement()
        .satisfies(r -> assertThat(r.importanceScore()).isEqualTo(70));
    assertThat(skippedRunsFor(userId)).isZero();
  }

  @Test
  @DisplayName("후보가 추가되면 다시 분류한다(WP-2234)")
  void 후보가_추가되면_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-add");
    long userId = userIdOfIssue(issueId);
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    insertOverdueIssue(projectOf(issueId), 2, userId, "새로 생긴 마감 지난 이슈");
    clock.advance(Duration.ofMinutes(15));
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
  }

  @Test
  @DisplayName("후보가 삭제되면 남은 후보로 다시 분류한다(WP-2234)")
  void 후보가_삭제되면_남은_후보로_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-remove");
    long userId = userIdOfIssue(issueId);
    IssueRow other = insertOverdueIssue(projectOf(issueId), 2, userId, "곧 담당에서 빠질 이슈");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    baseDsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.eq(other.id())).execute();
    clock.advance(Duration.ofMinutes(15));
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
    // 두 번째 요청에는 빠진 이슈가 없다 — 남은 후보로 분류했다.
    verifyClassifiedWith(other.id(), 1);
  }

  @Test
  @DisplayName("후보 제목이 바뀌면 다시 분류한다(WP-2234)")
  void 후보_제목이_바뀌면_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-title");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    baseDsl.update(ISSUE).set(ISSUE.TITLE, "바뀐 제목").where(ISSUE.ID.eq(issueId)).execute();
    clock.advance(Duration.ofMinutes(15));
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
  }

  @Test
  @DisplayName("6시간이 지나면 같은 후보여도 다시 분류한다(WP-2234)")
  void 여섯시간이_지나면_같은_후보여도_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-6h");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    // 마감 지난 이슈는 날짜가 바뀌어도 「마감 지남」 그대로라 입력(지문)은 같다 — 상한 시간만으로 다시 분류된다.
    clock.advance(Duration.ofHours(6).plusMinutes(1));
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
  }

  @Test
  @DisplayName("직전 분류 뒤 5시간 59분이면 같은 후보는 건너뛴다(WP-2234)")
  void 다섯시간_59분이면_건너뛴다() {
    long issueId = seedUserWithOverdueIssue("aaa-5h59");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    clock.advance(Duration.ofHours(5).plusMinutes(59));
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 1);
  }

  @Test
  @DisplayName("KST 자정을 넘겨 「오늘 마감」이 「마감 지남」이 되면 다시 분류한다(WP-2234)")
  void 날짜가_바뀌어_오늘_마감이_마감_지남이_되면_다시_분류한다() {
    // 2026-10-30 23:50 KST = 2026-10-30 14:50 UTC — 20분 뒤면 KST 31일.
    // 회차마다 고정 시계를 둔다 — 자정 앞뒤 두 시각을 그대로 드러내려고(MovingClock 도 KST 날짜를 맞게 계산한다).
    scheduler.useClock(Clock.fixed(Instant.parse("2026-10-30T14:50:00Z"), ZoneId.of("UTC")));
    long anyId = seedUserWithOverdueIssue("aaa-midnight");
    long userId = userIdOfIssue(anyId);
    IssueRow dueToday =
        insertDueIssue(projectOf(anyId), 2, userId, "KST 30일 마감", LocalDate.of(2026, 10, 30));
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    scheduler.useClock(Clock.fixed(Instant.parse("2026-10-30T15:10:00Z"), ZoneId.of("UTC")));
    scheduler.runOnce();

    ArgumentCaptor<PriorityClassifyRequest> captor =
        ArgumentCaptor.forClass(PriorityClassifyRequest.class);
    verify(aiClient, atLeastOnce()).classify(captor.capture());
    // 이 이슈를 담은 요청이 두 번 — 첫 번째는 「오늘 마감」, 두 번째는 「마감 지남」.
    assertThat(captor.getAllValues())
        .flatExtracting(PriorityClassifyRequest::items)
        .filteredOn(c -> isIssue(c, dueToday.id()))
        .extracting(PriorityClassifyRequest.CandidateLine::context)
        .containsExactly("오늘 마감", "마감 지남");
  }

  @Test
  @DisplayName("AI 호출이 실패한 뒤에는 같은 후보여도 다음 회차에 다시 부른다(WP-2234)")
  void AI_실패_뒤에는_다음_회차에_다시_부른다() {
    long issueId = seedUserWithOverdueIssue("aaa-fail-retry");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doThrow(new IllegalStateException("잘못된 응답")).when(aiClient).classify(any());
    scheduler.runOnce();

    clock.advance(Duration.ofMinutes(15));
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
  }

  @Test
  @DisplayName("AI 가 빈 결과를 낸 뒤에는 같은 후보여도 다음 회차에 다시 부른다(WP-2234)")
  void 빈_결과_뒤에는_다음_회차에_다시_부른다() {
    long issueId = seedUserWithOverdueIssue("aaa-empty-retry");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doReturn(new PriorityClassifyResult(List.of())).when(aiClient).classify(any());
    scheduler.runOnce();

    clock.advance(Duration.ofMinutes(15));
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
  }

  @Test
  @DisplayName("후보가 0건이 되면 지문을 지워, 같은 후보가 다시 생기면 6시간 안이어도 분류한다(WP-2234)")
  void 후보가_0건이_되면_지문을_지우고_같은_후보가_돌아오면_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-zero");
    long userId = userIdOfIssue(issueId);
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    // 담당에서 빠져 후보 0건 — 저장 행을 비우고 지문도 지운다.
    baseDsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issueId)).execute();
    clock.advance(Duration.ofMinutes(15));
    scheduler.runOnce();
    assertThat(repo.findForUser(userId)).isEmpty();

    // 같은 후보가 그대로 돌아온다 — 지문이 남아 있었다면 건너뛰어 빈 화면이 6시간 이어졌을 것이다.
    issueAssigneeRepository.add(issueId, userId, userId);
    clock.advance(Duration.ofMinutes(15));
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
    assertThat(repo.findForUser(userId)).hasSize(1);
  }

  /** 받은 후보 중 이 이슈에만 점수를 주는 AI 응답 — 일부 후보만 채점한 부분 결과. */
  private static Answer<PriorityClassifyResult> scoreOnly(long issueId, int score) {
    return scoreWhere(c -> isIssue(c, issueId), score);
  }

  @Test
  @DisplayName("분류 없이 정리로 행이 지워진 회차 뒤에는 같은 후보가 돌아와도 다시 분류한다(WP-2234 리뷰)")
  void 정리로_행이_지워지면_같은_후보가_돌아와도_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-prune-hash");
    long userId = userIdOfIssue(issueId);
    IssueRow other = insertOverdueIssue(projectOf(issueId), 2, userId, "잠시 담당에서 빠질 이슈");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    // 1회차: {A,X} 분류·저장 — 지문 H 가 남는다.
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    // 2회차: X 가 빠져 정리로 X 행이 지워지지만 AI 는 실패 — 새 점수도 새 지문도 저장되지 않는다.
    baseDsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.eq(other.id())).execute();
    clock.advance(Duration.ofMinutes(15));
    doThrow(new IllegalStateException("잘못된 응답")).when(aiClient).classify(any());
    scheduler.runOnce();

    // 3회차: {A,X} 그대로 돌아온다 — 입력은 H 와 같지만 X 행이 없으니 건너뛰면 안 된다.
    issueAssigneeRepository.add(other.id(), userId, userId);
    clock.advance(Duration.ofMinutes(15));
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();

    verifyClassifiedWith(other.id(), 2);
    assertThat(repo.findForUser(userId))
        .extracting(PriorityItemRow::sourceId)
        .containsExactlyInAnyOrder(String.valueOf(issueId), String.valueOf(other.id()));
  }

  @Test
  @DisplayName("AI 가 일부 후보만 채점한 부분 결과 뒤에는 같은 후보여도 다음 회차에 다시 분류한다(WP-2234 리뷰)")
  void 부분_결과_뒤에는_같은_후보여도_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-partial");
    long userId = userIdOfIssue(issueId);
    IssueRow other = insertOverdueIssue(projectOf(issueId), 2, userId, "채점이 빠질 이슈");
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreOnly(issueId, 70)).when(aiClient).classify(any());
    scheduler.runOnce();

    clock.advance(Duration.ofMinutes(15));
    doAnswer(scoreAll(80)).when(aiClient).classify(any());
    scheduler.runOnce();

    verifyClassifiedWith(other.id(), 2);
    assertThat(repo.findForUser(userId)).hasSize(2);
  }

  @Test
  @DisplayName("후보의 딥링크가 바뀌면(이슈 번호·프로젝트 이동) 다시 분류해 저장 링크를 새로 맞춘다(WP-2234 리뷰)")
  void 딥링크가_바뀌면_다시_분류한다() {
    long issueId = seedUserWithOverdueIssue("aaa-link");
    long userId = userIdOfIssue(issueId);
    MovingClock clock = new MovingClock(Instant.now());
    scheduler.useClock(clock);
    doAnswer(scoreAll(70)).when(aiClient).classify(any());
    scheduler.runOnce();
    String before = repo.findForUser(userId).get(0).deepLink();

    // 제목·마감은 그대로, 링크만 바뀐다(번호 변경 — 다른 프로젝트로 옮긴 것과 같은 효과).
    baseDsl.update(ISSUE).set(ISSUE.NUMBER, 99).where(ISSUE.ID.eq(issueId)).execute();
    clock.advance(Duration.ofMinutes(15));
    scheduler.runOnce();

    verifyClassifiedWith(issueId, 2);
    assertThat(repo.findForUser(userId))
        .singleElement()
        .satisfies(r -> assertThat(r.deepLink()).isNotEqualTo(before).endsWith("/99"));
  }

  /** 이슈가 속한 프로젝트 id. */
  private long projectOf(long issueId) {
    return dsl.select(ISSUE.PROJECT_ID)
        .from(ISSUE)
        .where(ISSUE.ID.eq(issueId))
        .fetchOne(ISSUE.PROJECT_ID);
  }
}
