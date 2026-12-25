package com.workplace.support;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;

import com.workplace.agentaccount.genialogin.GeniaLoginClient;
import com.workplace.agentruntime.service.AgentNodeDiskClock;
import com.workplace.airun.repository.AiRunRepository;
import com.workplace.calendar.service.CalendarSyncService;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileActivityRepository;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveQuotaRepository;
import com.workplace.file.storage.FileStore;
import com.workplace.global.ai.AiMemoryReader;
import com.workplace.global.ai.SharedAiMemoryReader;
import com.workplace.global.tenant.SchedulerStatementTimeout;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.repository.HomeMessageRepository;
import com.workplace.home.repository.SharedAiMemoryRepository;
import com.workplace.home.service.AiMemoryClock;
import com.workplace.home.service.SharedAiMemoryChangeLog;
import com.workplace.issue.outbound.ImplicitChatAgents;
import com.workplace.issue.outbound.RecurringQuestionAnswers;
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.service.WorkflowModelLoader;
import com.workplace.label.repository.LabelRepository;
import com.workplace.mail.outbound.MailChangeNotifier;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.repository.MailPeopleRepository;
import com.workplace.mail.repository.PersonalContextRepository;
import com.workplace.mail.service.ImapConnector;
import com.workplace.mail.service.MailAttachmentBlobStore;
import com.workplace.mail.service.MailAttachmentService;
import com.workplace.mail.service.MailBodyFetcher;
import com.workplace.mail.service.MailCategoryBackfillService;
import com.workplace.mail.service.MailReanalysisService;
import com.workplace.mail.service.MailSentAttachmentRecorder;
import com.workplace.mail.service.MailSyncService;
import com.workplace.mail.service.NeedsReplyFinalizer;
import com.workplace.mail.service.SenderRelationResolver;
import com.workplace.mail.service.UserMailProfileBuilder;
import com.workplace.mail.service.folder.ImapFolderLister;
import com.workplace.messaging.service.MessagePushRecipientResolver;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectAccessGuard;
import com.workplace.user.repository.UserRepository;
import com.workplace.user.service.AiPreferenceService;
import com.workplace.wiki.repository.WikiBodyHistoryRepository;
import com.workplace.wiki.service.WikiHtmlLockClock;
import com.workplace.wiki.service.WikiShareClock;
import java.time.OffsetDateTime;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.assertj.core.api.SoftAssertions;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.transaction.AfterTransaction;
import org.springframework.test.context.transaction.BeforeTransaction;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
// MockMvc 를 모든 통합 테스트 컨텍스트에 공통으로 둔다(WP-115). 서브클래스마다 붙이면 MockMvc 유무만 다른 구성이
// 별도 Spring 컨텍스트로 캐시돼 같은 앱이 여러 번 기동한다. 서브클래스에서 다시 선언하지 않는다.
@AutoConfigureMockMvc
// 링크 미리보기 가져오기를 고정 응답으로 바꾼다(WP-874) — URL 든 메시지를 커밋하는 테스트가 인터넷으로 나가지 않게. 모든 서브클래스가 같은
// 구성이라 컨텍스트 캐시 키도 같다.
// 가짜 임베딩(FakeTextEmbedderConfig)도 모두에게 둔다(WP-1028) — 필요한 클래스만 @Import 하면 그 유무로 컨텍스트가 갈린다.
// 워크플로우 YAML members → 담당 지정표 시험용 다리(WP-2230)도 모두에게 둔다 — 같은 이유로 컨텍스트가 갈리지 않게.
@Import({
  FixtureHttpFetcherConfig.class,
  FakeTextEmbedderConfig.class,
  WorkflowYamlAssignmentSeedConfig.class
})
// 테스트가 실패 주입·호출 확인에 쓰는 spy 를 모든 통합 테스트에 한 벌로 둔다(WP-1028). spy 는 따로 스텁하지 않으면 실제 빈과 똑같이
// 움직이고 테스트마다 초기화되므로, 클래스마다 spy 대상이 달라 Spring 컨텍스트가 갈리던 것을 없앤다. 쓰는 테스트는 @Autowired 로 받는다.
// 공통 목(ExternalClientMockedTestBase)과 겹치는 타입과 이름으로 고르는 실행기 spy 는 클래스에 남긴다.
@MockitoSpyBean(
    types = {
      // WP-2361: 노드 디스크 알림 되풀이 판정(24시간·1시간)의 「지금」을 옮긴다.
      AgentNodeDiskClock.class,
      AgentWorkRepository.class,
      AiMemoryClock.class,
      AiMemoryReader.class,
      AiPreferenceService.class,
      // WP-1827: AI 처리 기록 저장 실패 주입(기록 실패가 호출자에게 번지지 않는지).
      AiRunRepository.class,
      CalendarSyncService.class,
      DriveChangeNotifier.class,
      DriveFileActivityRepository.class,
      DriveFileRepository.class,
      // WP-1619: 폴더 resolve 의 「넣기·다시 찾기」 엇갈림(재시도) 주입.
      DriveFolderRepository.class,
      DriveQuotaRepository.class,
      EmailAccountRepository.class,
      EmailMessageRepository.class,
      FileStore.class,
      // WP-1461: Gen:iA 로그인 서버 응답 스텁(바깥 서버로 나가지 않게).
      GeniaLoginClient.class,
      HomeMessageRepository.class,
      // WP-1377: 멘션 없이 답할 AI 판정 실패 주입(글 저장·스레드 조회 격리 확인).
      ImplicitChatAgents.class,
      ImapConnector.class,
      ImapFolderLister.class,
      // WP-1617: 이슈 마감 배지의 「오늘」 고정.
      IssueClock.class,
      IssueRepository.class,
      LabelRepository.class,
      MailAttachmentBlobStore.class,
      MailAttachmentService.class,
      MailBodyFetcher.class,
      MailCategoryBackfillService.class,
      MailChangeNotifier.class,
      MailPeopleRepository.class,
      MailReanalysisService.class,
      MailSentAttachmentRecorder.class,
      MailSyncService.class,
      MessagePushRecipientResolver.class,
      NeedsReplyFinalizer.class,
      PersonalContextRepository.class,
      ProjectAccessGuard.class,
      ProjectRepository.class,
      // WP-2093: 사람 챗 글이 워크플로우 답으로 소비되면 반복 질문 답 판정을 부르지 않는지 확인.
      RecurringQuestionAnswers.class,
      SenderRelationResolver.class,
      SharedAiMemoryChangeLog.class,
      SharedAiMemoryReader.class,
      SharedAiMemoryRepository.class,
      UserMailProfileBuilder.class,
      UserRepository.class,
      WikiBodyHistoryRepository.class,
      WikiShareClock.class,
      WikiHtmlLockClock.class,
      // WP-2093: 챗 답 이동 끝에서 실패 주입(세이브포인트가 이동을 되돌리고 사람 글은 남기는지).
      WorkflowRunRepository.class,
      // WP-2185: 일정 후보 판정에서 한 정의의 모델 읽기 실패 주입(다른 정의 일정은 계속 도는지).
      WorkflowModelLoader.class
    })
public abstract class IntegrationTestBase {

  /**
   * 싱글턴 컨테이너의 host:port 를 datasource·flyway URL 양쪽에 주입한다. 자격증명(app_tenant/app)·풀·
   * connection-init-sql·validate-on-migrate 는 application-test.yml 그대로 — URL 만 컨테이너로
   * 갈아끼운다. @ServiceConnection 을 쓰지 않는 이유는 {@link PostgresTestContainer} 참조(RLS 이중 롤).
   */
  @DynamicPropertySource
  static void datasourceProps(DynamicPropertyRegistry registry) {
    var container = PostgresTestContainer.INSTANCE;
    registry.add("spring.datasource.url", container::getJdbcUrl);
    registry.add("spring.flyway.url", container::getJdbcUrl);
  }

  @Autowired protected DSLContext baseDsl;
  @Autowired protected PlatformTransactionManager txManager;

  /**
   * 모든 트랜잭션 통합 테스트의 RLS GUC(app.tenant_id) 를 순서 무관하게 보장한다.
   *
   * <p>배경(#512): GUC 는 {@link com.workplace.global.tenant.TenantAwareTransactionManager#doBegin} 이
   * <b>트랜잭션 시작 시점</b>의 {@link TenantContext} 값으로만 주입한다. 그런데 JUnit5+Spring 에서 테스트 트랜잭션은
   * {@code @BeforeEach} 보다 먼저 시작하므로, 각 테스트가 {@code @BeforeEach} 에서 {@code TenantContext.set(1L)} 해도
   * doBegin 입장에선 이미 늦다. 그 결과 doBegin 은 <i>직전 테스트가 남긴</i> TenantContext 에 의존하게 되어, 앞 테스트가
   * {@code @AfterEach} 에서 clear 했으면 이 테스트의 seed insert 가 GUC 없이 RLS 정책에 걸려 실패한다 — 실행 순서에 따라 대량
   * flaky.
   *
   * <p>{@code @BeforeTransaction} 은 트랜잭션 시작 <b>이전</b>에 실행되므로, 여기서 기본 테넌트(1) 를 심으면 doBegin 이 항상 유효한
   * 테넌트를 보고 GUC 를 주입한다 → 순서 의존 제거. 개별 테스트의 {@code @BeforeEach} TenantContext.set(1L) 은 이제 중복이나
   * 무해하다.
   */
  @BeforeTransaction
  void ensureTenantBeforeTransaction() {
    Long tenantId = defaultTenantId();
    if (tenantId != null) {
      TenantContext.set(tenantId);
    } else {
      // 테넌트 해석 자체를 밑바닥부터 검증하는 테스트(예: JwtAuthenticationFilter 기반 격리 테스트)는
      // null 을 돌려주어 기본 테넌트 주입을 opt-out 한다 — 이 경우 앰비언트 누수만 제거한다.
      TenantContext.clear();
    }
  }

  /**
   * 트랜잭션 시작 전 주입할 기본 테넌트. 기본값 1L(대부분의 RLS 통합 테스트가 테넌트 1 을 사용). 테넌트를 스스로 관리하며 "테넌트 없음(null)" 상태를
   * 단언하는 테스트는 이 메서드를 {@code null} 로 오버라이드해 opt-out 한다.
   */
  protected Long defaultTenantId() {
    return 1L;
  }

  /**
   * DB 시계 기준 현재 시각({@code current_timestamp}). 앱이 DB {@code now()} 로 찍거나 비교하는 시각(리마인더 due·리스·asOf
   * 등)은 테스트도 이 값으로 넣고 비교한다 — JVM 시계를 쓰면 Docker VM 시계가 부하에서 호스트와 어긋날 때 판정이
   * 뒤집힌다(WP-434). @Transactional 테스트 안에서는 트랜잭션 시작 시각으로 고정된다.
   */
  protected OffsetDateTime dbNow() {
    return baseDsl.select(DSL.currentOffsetDateTime()).fetchOne(0, OffsetDateTime.class);
  }

  /**
   * 테스트 트랜잭션 안에서 요청의 active 테넌트(TenantContext)와 RLS GUC(app.tenant_id, 트랜잭션-로컬)를 함께 전환한다. 트랜잭션 도중
   * TenantContext 만 바꾸면 GUC 는 doBegin 시점 값에 머물러 role/user_role 등 RLS 표가 따라오지 않는다 — 여러 워크스페이스를 오가는
   * 테스트용.
   */
  protected void useTenant(long tenantId) {
    TenantContext.set(tenantId);
    baseDsl.execute("SELECT set_config('app.tenant_id', '" + tenantId + "', true)");
  }

  /**
   * 매 테스트 끝에 스레드 범위 값(TenantContext·스케줄러 문장 제한)을 비운다(WP-2205). {@code @AfterTransaction} 은 트랜잭션
   * 테스트에만 돌아, 비-트랜잭션 테스트가 남긴 TenantContext 가 같은 스레드의 다음 테스트로 새면 「끝나면 이전 값으로 복원」하는 러너가 그 값을 되살려 놓는다.
   * 하위 클래스의 {@code @AfterEach} 정리가 먼저 돈 뒤에 실행된다.
   */
  @AfterEach
  void clearThreadScopesAfterEach() {
    TenantContext.clear();
    SchedulerStatementTimeout.clear();
  }

  /** 테스트 트랜잭션 종료 후 TenantContext(ThreadLocal) 정리 — 스레드 재사용 시 누수 방지. */
  @AfterTransaction
  void clearTenantAfterTransaction() {
    TenantContext.clear();
  }

  /**
   * 비-{@code @Transactional}(autocommit) 통합 테스트의 세션 GUC(app.tenant_id) 오염을 매 테스트 시작 시 자가치유한다(#512).
   *
   * <p>배경: 일부 비-tx 테스트는 스케줄러/프로덕션 커넥션을 재현하려고 {@code set_config('app.tenant_id', X, false)}(SESSION)
   * 로 풀 커넥션의 세션 GUC 를 바꾼다. 특히 {@code ''}(빈 문자열)을 심고 복원하지 않으면(예: DriveQuotaViewRlsRegressionTest 의
   * fail-closed 재현), 그 커넥션이 풀로 반납되어 <b>다음 비-tx 테스트</b>가 재사용할 때 {@code NULLIF('', '')::bigint =
   * NULL} 이 되어 시드 INSERT 는 RLS {@code WITH CHECK}(tenant_id=NULL → false) 로 거부되고, autocommit 정리
   * DELETE 는 RLS {@code USING} 으로 자기 행을 못 봐 삭제 실패(고아 누적)한다 — 실행 순서에 따라 flaky.
   *
   * <p>여기서 매 테스트 전에 세션 GUC 를 기본값(1) 로 되돌린다. 비-tx 테스트는 autocommit 이라 이 SET 이 즉시 커밋되어 이어지는 시드/정리가 쓸
   * <i>같은 스레드의 커넥션</i>에 적용된다(단일 스레드 실행 → HikariCP thread-local 재할당). {@code @Transactional} 테스트는 이
   * SET 이 테스트 트랜잭션에 묶여 롤백되지만, 그들은 {@code doBegin} 이 트랜잭션-로컬 GUC 를 주입하므로 애초에 세션 GUC 에 의존하지 않는다.
   */
  @BeforeEach
  void resetSessionTenantGuc() {
    baseDsl.execute("SELECT set_config('app.tenant_id', '1', false)");
  }

  /**
   * 비-@Transactional(커밋) 통합 테스트의 RLS-안전 정리 헬퍼. 정리 삭제를 지정 테넌트의 GUC(app.tenant_id)가 주입된 트랜잭션 안에서 실행한다
   * — 트랜잭션 밖 raw 삭제는 풀 커넥션의 잔여 GUC 에 따라 RLS 가 자기 행을 가려 삭제되지 않는(누수) 비결정 버그를 유발하기 때문이다(#512).
   * TenantContext 는 호출 직후 복원(clear)해 ThreadLocal 누수를 막는다.
   */
  protected void cleanupInTenant(long tenantId, Runnable deletes) {
    Long prev = TenantContext.get();
    TenantContext.set(tenantId);
    try {
      runWithDeadlockRetry(
          () -> new TransactionTemplate(txManager).executeWithoutResult(status -> deletes.run()));
    } finally {
      if (prev == null) TenantContext.clear();
      else TenantContext.set(prev);
    }
  }

  /**
   * 지정 테넌트의 트랜잭션에서 {@code body} 를 실행하고 그 값을 돌려준다 — 비-@Transactional(커밋) 테스트가 서비스·저장소를 부를 때 쓴다. 실행
   * 스레드에 TenantContext 를 세워 트랜잭션 시작 시 GUC 가 주입되게 하고, 끝나면 이전 값으로 되돌린다({@link #cleanupInTenant} 와 같은
   * 방식, 데드락 재시도는 없음). 하위 클래스의 private {@code inTenant(Supplier)} 와 시그니처가 겹치지 않게 이름을 따로 둔다.
   */
  protected <T> T callInTenant(long tenantId, Supplier<T> body) {
    Long prev = TenantContext.get();
    TenantContext.set(tenantId);
    try {
      return new TransactionTemplate(txManager).execute(status -> body.get());
    } finally {
      if (prev == null) TenantContext.clear();
      else TenantContext.set(prev);
    }
  }

  /**
   * 워크스페이스 없는 행(운영자 열람용 감사 행 등)을 보거나 지운다 — 테스트 DB 는 커넥션마다 GUC 를 워크스페이스 1 로 고정해
   * 두어(connection-init-sql), 트랜잭션 안에서 GUC 를 비워야 그 행이 보인다(RLS: tenant_id IS NOT DISTINCT FROM GUC).
   */
  protected <T> T inGlobal(Supplier<T> body) {
    return new TransactionTemplate(txManager)
        .execute(
            status -> {
              baseDsl.execute("select set_config('app.tenant_id', '', true)");
              return body.get();
            });
  }

  /**
   * 정리 트랜잭션을 데드락 시 재시도한다(#741).
   *
   * <p>배경: Testcontainers 전환 후 테스트가 프로세스 병렬로 돌면서, 서로 다른 테스트의 정리 트랜잭션이 {@code "user"} 행을 엇갈린 순서로 삭제해
   * 데드락이 났다(CalendarEventExternalWriteTest 간헐 실패). FK(event_attendee 등) 참조 검사가 부모/자식 행 잠금을 함께 잡기
   * 때문에 삭제 대상 행이 달라도 순환 대기가 생긴다.
   *
   * <p>정리는 <b>멱등</b>(이미 지워진 행은 0건 삭제)하므로 재시도가 안전하다. 삭제 순서를 전역으로 통일하는 방식은 테스트마다 대상 테이블이 달라 현실적이지 않아,
   * 패배자(victim) 측만 다시 시도하는 쪽을 택했다. 데드락이 아닌 예외는 그대로 던져 실제 결함을 가리지 않는다.
   */
  private void runWithDeadlockRetry(Runnable tx) {
    int attempts = 0;
    while (true) {
      try {
        tx.run();
        return;
      } catch (org.springframework.dao.DeadlockLoserDataAccessException
          | org.springframework.dao.CannotAcquireLockException e) {
        if (++attempts >= 3) throw e;
        try {
          // 짧은 백오프 — 상대 트랜잭션이 끝날 시간을 준다.
          Thread.sleep(50L * attempts);
        } catch (InterruptedException ie) {
          Thread.currentThread().interrupt();
          throw e;
        }
      }
    }
  }

  /**
   * AGENT 유저 시드 (kind='AGENT', password=NULL — 로그인 불가). USER 행 + USER_ROLE("USER") 를 함께 넣어 권한 분기 통합
   * 테스트에서 공통으로 사용한다. 여러 테스트 클래스가 동일 helper 를 쓰도록 base 로 단일화 (Unit 4).
   */
  protected Long createAgentUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .set(USER.KIND, "AGENT")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    grantUserRole(id);
    return id;
  }

  /** 시스템 USER 역할을 준다 — 실제 사용자처럼 issue:write·label:manage 등 기본 권한이 필요한 테스트가 쓴다. */
  protected void grantUserRole(Long userId) {
    Long roleId = baseDsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    baseDsl
        .insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  /**
   * {@link #createAgentUser} + 테넌트#1 ACTIVE 멤버십. project/wiki/drive 공간의 addMember 대상으로 쓰이는 AGENT 는
   * MembershipGuard(#713) 검증을 통과해야 하므로, 실제 프로비저닝 흐름(PersonalAssistantService 등)이 신규 AGENT 에 멤버십을 함께
   * 부여하는 것과 동일하게 맞춘 opt-in 헬퍼다. 기존 {@link #createAgentUser} 는 멤버십을 요구하지 않는 기존 호출부의 동작을 바꾸지 않기 위해
   * 그대로 둔다.
   */
  protected Long createAgentUserWithMembership(String prefix) {
    return withMembership(createAgentUser(prefix));
  }

  /**
   * 사용자에게 테넌트#1 ACTIVE 멤버십을 준다 — 참석자 초대처럼 "같은 워크스페이스 구성원"만 허용하는 쓰기(#852)의 대상을 시드할 때 쓴다. user 삭제 시
   * membership 은 FK CASCADE 로 함께 지워지므로 별도 회수가 필요 없다. 시드 식에 그대로 감쌀 수 있게 id 를 돌려준다.
   */
  protected long withMembership(long userId) {
    baseDsl
        .insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .onConflictDoNothing()
        .execute();
    return userId;
  }

  /**
   * 고정 슬러그로 fixture 테넌트를 find-or-create 한다(커밋) — app_tenant 는 tenant DELETE 불가(V46)라 고정 슬러그로 행 누적을
   * 막는다. 이미 트랜잭션 안이면 거기에 합류하고(REQUIRED), 아니면 짧은 트랜잭션을 연다.
   */
  protected long ensureFixtureTenant(String slug) {
    return new TransactionTemplate(txManager)
        .execute(
            status -> {
              Long existing =
                  baseDsl
                      .select(TENANT.ID)
                      .from(TENANT)
                      .where(TENANT.SLUG.eq(slug))
                      .fetchOne(TENANT.ID);
              if (existing != null) {
                return existing;
              }
              return baseDsl
                  .insertInto(TENANT)
                  .set(TENANT.SLUG, slug)
                  .set(TENANT.NAME, "Test Fixture " + slug)
                  .set(TENANT.STATUS, "ACTIVE")
                  .returning(TENANT.ID)
                  .fetchOne()
                  .getId();
            });
  }

  /** 테넌트#1 롤백 트랜잭션 안에서 시나리오를 실행하고 soft 단언을 모아 검증한다(시드가 다른 테스트에 남지 않는다). */
  protected void inRollbackTx(Consumer<SoftAssertions> scenario) {
    TenantContext.set(1L);
    try {
      new TransactionTemplate(txManager)
          .executeWithoutResult(
              status -> {
                SoftAssertions soft = new SoftAssertions();
                scenario.accept(soft);
                status.setRollbackOnly();
                soft.assertAll();
              });
    } finally {
      TenantContext.clear();
    }
  }
}
