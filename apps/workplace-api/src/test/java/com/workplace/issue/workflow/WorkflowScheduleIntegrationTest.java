package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_SCHEDULE_OCCURRENCE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.issue.service.OpenScenario;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.dto.SaveWorkflowDraftRequest;
import com.workplace.issue.workflow.dto.UpdateWorkflowRequest;
import com.workplace.issue.workflow.dto.ValidateWorkflowRequest;
import com.workplace.issue.workflow.dto.WorkflowProblem;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import com.workplace.issue.workflow.service.WorkflowModelCache;
import com.workplace.issue.workflow.service.WorkflowModelLoader;
import com.workplace.issue.workflow.service.WorkflowRunService;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.dao.TransientDataAccessResourceException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 워크플로우 일정 트리거(WP-2185) — 실제 게시·시계·DB 경로에서 KST 회차 하나가 이슈 하나·실행 하나로 커밋되는지 본다.
 *
 * <p>폴러는 테넌트 컨텍스트만 세우고 회차마다 자기 트랜잭션을 연다(스케줄러와 같은 경로). 그래서 이 테스트는 {@code @Transactional} 없이 시드를
 * 커밋하고, 끝나면 만든 프로젝트를 회수한다. 일정 서비스·스케줄러는 이름으로 꺼내 부른다 — 빈이 없을 때도 컴파일되고 「폴러 없음」으로 실패하게.
 */
class WorkflowScheduleIntegrationTest extends IntegrationTestBase {

  /** UTC 월요일인 이 순간은 KST 화요일(2032-01-06) 00:05 다. */
  private static final Instant DUE = Instant.parse("2032-01-05T15:05:00Z");

  @Autowired ApplicationContext context;
  @Autowired IssueRepository issues;
  @Autowired IssueTypeService types;
  @Autowired ProjectIssueSequenceRepository numbers;
  @Autowired WorkflowDefinitionService definitions;
  @Autowired IssueClock issueClock;
  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  // 공통 spy(IntegrationTestBase) — 회차 처리 중 일시 오류를 한 번 주입한다.
  @Autowired ProjectRepository projectRepository;
  // 공통 spy(IntegrationTestBase) — 한 정의의 모델 읽기 실패를 주입한다.
  @Autowired WorkflowModelLoader modelLoader;

  @Autowired WorkflowRunService runService;

  private OpenScenario.Result s;
  private String worker;

  /** 팀 프로젝트(소유자·구성원)를 커밋하고 구성원 username 을 일정 담당·역할 구성원으로 쓴다. */
  @BeforeEach
  void seed() {
    s = callInTenant(1, () -> OpenScenario.createTeam(baseDsl, types, issues, numbers, 1));
    worker =
        callInTenant(
            1,
            () -> {
              withMembership(s.memberId());
              withMembership(s.ownerId());
              // 상세 GET 이 project:read 권한을 요구한다.
              com.workplace.support.TestFixtures.grantRole(baseDsl, s.ownerId(), "USER");
              return baseDsl
                  .select(USER.USERNAME)
                  .from(USER)
                  .where(USER.ID.eq(s.memberId()))
                  .fetchSingle()
                  .value1();
            });
  }

  /** 실행(버전 FK 가 CASCADE 가 아님) → 이슈 → 정의 → 프로젝트 → 사용자 순으로 회수한다. 회차 행은 프로젝트와 함께 지워진다. */
  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1,
        () -> {
          var issueIds =
              baseDsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(s.project().id()));
          baseDsl.deleteFrom(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.in(issueIds)).execute();
          baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(s.project().id())).execute();
          baseDsl.deleteFrom(WORKFLOW).where(WORKFLOW.PROJECT_ID.eq(s.project().id())).execute();
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(s.project().id())).execute();
          baseDsl
              .deleteFrom(USER)
              .where(USER.ID.in(s.memberId(), s.ownerId(), s.reporterId(), s.strangerId()))
              .execute();
        });
    TenantContext.clear();
  }

  @Test
  @DisplayName("회차 시각이면 게시 버전으로 시스템 이슈를 만들어 실행을 시작하고, 상세 응답이 시스템 작성자와 워크플로우 출처를 싣는다")
  void dueStartsPublishedVersionAndKeepsSystemSource() throws Exception {
    long id =
        workflow(
            yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ", assigneeUsername: " + q(worker)),
            true,
            true);
    // 게시하지 않은 초안은 시작 조건이 맞지 않게 바꿔 둔다 — 회차는 게시 버전만 써야 한다.
    callInTenant(
        1,
        () ->
            definitions.saveDraft(
                id,
                new SaveWorkflowDraftRequest(yaml("00:05", "태스크", "버그", "점검 #번호 (날짜)", ""), null),
                s.ownerId()));

    poll(DUE);

    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)");
    long issueId = scheduledIssueIds().get(0);
    callInTenant(
        1,
        () -> {
          var issue = baseDsl.selectFrom(ISSUE).where(ISSUE.ID.eq(issueId)).fetchSingle();
          assertThat(issue.getReporterId()).as("사람으로 가장하지 않는다").isNull();
          var run =
              baseDsl
                  .selectFrom(WORKFLOW_RUN)
                  .where(WORKFLOW_RUN.ISSUE_ID.eq(issueId))
                  .fetchSingle();
          assertThat(run.getCurrentNode()).isEqualTo("work");
          assertThat(run.getStartedBy()).as("시스템 시작").isNull();
          assertThat(
                  baseDsl
                      .select(ISSUE_ASSIGNEE.USER_ID)
                      .from(ISSUE_ASSIGNEE)
                      .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issueId))
                      .fetch(ISSUE_ASSIGNEE.USER_ID))
              .containsExactly(s.memberId());
          return null;
        });

    int number =
        callInTenant(
            1,
            () ->
                baseDsl
                    .select(ISSUE.NUMBER)
                    .from(ISSUE)
                    .where(ISSUE.ID.eq(issueId))
                    .fetchSingle()
                    .value1());
    JsonNode detail =
        getJson("/api/v1/projects/" + s.projectKey() + "/issues/" + number, s.ownerId());
    assertThat(detail.get("reporter").get("kind").asString()).isEqualTo("SYSTEM");
    assertThat(detail.get("reporter").get("name").asString()).isEqualTo("시스템");
    assertThat(detail.get("scheduleSource").get("workflowId").asLong()).isEqualTo(id);
    assertThat(detail.get("scheduleSource").get("workflowName").asString()).startsWith("주간 점검 ");
  }

  @Test
  @DisplayName("두 폴러가 겨루거나 재시작 뒤 같은 분에 다시 폴해도 회차 하나는 한 번만 커밋되고, 다음 주 회차는 번호가 이어진다")
  void competingAndRepeatedPollsCommitOnce() throws Exception {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    var start = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Callable<Void> task =
          () -> {
            start.await();
            poll(DUE);
            return null;
          };
      Future<Void> a = pool.submit(task);
      Future<Void> b = pool.submit(task);
      start.countDown();
      a.get(30, TimeUnit.SECONDS);
      b.get(30, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
    }
    poll(DUE.plusSeconds(59));
    poll(DUE.plus(7, ChronoUnit.DAYS));

    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)", "점검 #2 (2032-01-13)");
  }

  @Test
  @DisplayName("회차 분이 지났거나 요일이 다르면 지난 회차를 따라잡지 않는다")
  void missedOrDifferentWeekdaySkips() {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);

    poll(DUE.plusSeconds(60));
    poll(DUE.plus(1, ChronoUnit.DAYS));

    assertThat(titles()).isEmpty();
  }

  @Test
  @DisplayName("게시하지 않았거나 끈 정의, 시작 경로가 「시작하지 않음」인 정의는 이슈도 실행도 남기지 않는다")
  void disabledDraftAndNoStartSkip() {
    workflow(yaml("00:05", "태스크", "태스크", "초안 #번호", ""), false, false);
    workflow(yaml("00:05", "태스크", "태스크", "꺼짐 #번호", ""), true, false);
    workflow(yaml("00:05", "태스크", "버그", "시작 안 함 #번호", ""), true, true);

    poll(DUE);

    assertThat(titles()).isEmpty();
    // 시작하지 않은 회차는 까닭과 함께 SKIPPED 로 남는다(WP-2185).
    assertThat(occurrences()).containsExactly("SKIPPED|시작 조건이 맞지 않음");
    assertThat(
            callInTenant(
                1,
                () ->
                    baseDsl.fetchCount(
                        WORKFLOW_RUN,
                        WORKFLOW_RUN.ISSUE_ID.in(
                            baseDsl
                                .select(ISSUE.ID)
                                .from(ISSUE)
                                .where(ISSUE.PROJECT_ID.eq(s.project().id()))))))
        .isZero();
  }

  @Test
  @DisplayName("같은 날 시각을 옮겨 다시 게시하면 새 시각은 별도 회차라 한 번 더 만들고, 같은 분을 다시 폴해도 늘지 않는다")
  void movedTimeOnSameDayIsNewOccurrence() {
    long id = workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    poll(DUE);
    callInTenant(
        1,
        () -> {
          definitions.saveDraft(
              id,
              new SaveWorkflowDraftRequest(yaml("00:06", "태스크", "태스크", "점검 #번호 (날짜)", ""), null),
              s.ownerId());
          return definitions.publish(id, null, false, s.ownerId());
        });

    poll(DUE.plusSeconds(60));
    poll(DUE.plusSeconds(90));

    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)", "점검 #2 (2032-01-06)");
  }

  @Test
  @DisplayName("번호는 같은 제목 틀·상위 범위에서만 이어지고 다른 틀과 섞이지 않는다")
  void numberingIsScopedByTemplate() {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    workflow(yaml("00:05", "태스크", "태스크", "회고 #번호", ""), true, true);

    poll(DUE);
    poll(DUE.plus(7, ChronoUnit.DAYS));

    assertThat(titles())
        .containsExactlyInAnyOrder("점검 #1 (2032-01-06)", "회고 #1", "점검 #2 (2032-01-13)", "회고 #2");
  }

  @Test
  @DisplayName("번호는 같은 상위 밑 손으로 만든 같은 틀 제목의 가장 큰 번호 다음부터 이어진다")
  void numberingContinuesAfterExistingTitlesUnderSameParent() {
    retypeSeed("EPIC");
    manualIssue("점검 #5 (2026-12-01)", s.issueId(), false, false);
    manualIssue("점검 #3 (2026-11-01)", s.issueId(), false, false);
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", seedParent()), true, true);

    poll(DUE);

    assertThat(titles()).contains("점검 #6 (2032-01-06)").doesNotContain("점검 #1 (2032-01-06)");
  }

  @Test
  @DisplayName("다른 상위·다른 틀·틀 뒤에 글자가 붙은 제목은 번호에 세지 않는다")
  void numberingIgnoresOtherParentsOtherTemplatesAndSuffixedTitles() {
    retypeSeed("EPIC");
    long otherParent = manualIssue("다른 상위", null, false, false);
    manualIssue("점검 #9", otherParent, false, false);
    manualIssue("회고 #8 (2026-12-01)", s.issueId(), false, false);
    manualIssue("점검 #7 (2026-12-01) 재시도", s.issueId(), false, false);
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", seedParent()), true, true);

    poll(DUE);

    assertThat(titles()).contains("점검 #1 (2032-01-06)");
  }

  @Test
  @DisplayName("완료된 이슈의 번호도 센다")
  void numberingCountsDoneIssues() {
    retypeSeed("EPIC");
    manualIssue("점검 #4 (2026-12-01)", s.issueId(), true, false);
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", seedParent()), true, true);

    poll(DUE);

    // 완료를 빼면 1 이 되므로 5 는 완료 이슈를 센 결과다
    assertThat(titles()).contains("점검 #5 (2032-01-06)");
  }

  @Test
  @DisplayName("취소된 이슈의 번호도 센다")
  void numberingCountsCanceledIssues() {
    retypeSeed("EPIC");
    long canceled = manualIssue("점검 #8 (2026-12-02)", s.issueId(), false, false);
    callInTenant(1, () -> setStatusCategory(canceled, "CANCELED"));
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", seedParent()), true, true);

    poll(DUE);

    // 취소를 빼면 1 이 되므로 9 는 취소 이슈를 센 결과다
    assertThat(titles()).contains("점검 #9 (2032-01-06)");
  }

  @Test
  @DisplayName("휴지통 이슈의 번호도 센다")
  void numberingCountsDeletedIssues() {
    retypeSeed("EPIC");
    manualIssue("점검 #11 (2026-12-02)", s.issueId(), false, true);
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", seedParent()), true, true);

    poll(DUE);

    assertThat(titles()).contains("점검 #12 (2032-01-06)");
  }

  @Test
  @DisplayName("정규식 특수문자가 든 틀도 DB 정규식이 받아 번호를 이어 센다")
  void numberingWithRegexMetacharactersInTemplate() {
    retypeSeed("EPIC");
    manualIssue("점검 [#5]+ (2026-12-01)", s.issueId(), false, false);
    workflow(yaml("00:05", "태스크", "태스크", "점검 [#번호]+ (날짜)", seedParent()), true, true);

    poll(DUE);

    assertThat(titles()).contains("점검 [#6]+ (2032-01-06)");
  }

  @Test
  @DisplayName("상위가 없는 틀은 상위 없는 이슈의 번호만 센다")
  void numberingWithoutParentOnlyCountsParentlessIssues() {
    long parent = manualIssue("상위", null, false, false);
    manualIssue("점검 #2 (2026-12-01)", null, false, false);
    manualIssue("점검 #20 (2026-12-01)", parent, false, false);
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);

    poll(DUE);

    assertThat(titles()).contains("점검 #3 (2032-01-06)");
  }

  @Test
  @DisplayName("회차 기록 번호가 제목 번호보다 크면 회차 기록의 번호 다음이 쓰인다")
  void numberingPrefersLargerOccurrenceSeq() {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    poll(DUE);
    poll(DUE.plus(7, ChronoUnit.DAYS));
    // 두 번째 이슈의 제목을 틀과 무관하게 바꿔 제목 최대는 1, 회차 기록 최대는 2 가 되게 한다.
    callInTenant(
        1,
        () ->
            baseDsl
                .update(ISSUE)
                .set(ISSUE.TITLE, "손으로 바꾼 제목")
                .where(ISSUE.TITLE.eq("점검 #2 (2032-01-13)"))
                .execute());

    poll(DUE.plus(14, ChronoUnit.DAYS));

    assertThat(titles()).contains("점검 #3 (2032-01-20)");
  }

  @Test
  @DisplayName("아주 큰 번호의 제목은 오류 없이 무시한다")
  void hugeTitleNumberIsIgnored() {
    retypeSeed("EPIC");
    manualIssue("점검 #99999999999 (2026-12-01)", s.issueId(), false, false);
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", seedParent()), true, true);

    poll(DUE);

    assertThat(titles()).contains("점검 #1 (2032-01-06)");
  }

  /** 시드 이슈를 상위로 지정하는 틀 조각. */
  private String seedParent() {
    return ", parentIssueKey: '" + s.projectKey() + "-" + s.issueNumber() + "'";
  }

  /** 손으로 만든 것처럼 이슈 한 건을 넣는다 — 상위·완료·휴지통을 지정한다. 만든 이슈 id. */
  private long manualIssue(String title, Long parentId, boolean done, boolean deleted) {
    return callInTenant(
        1,
        () -> {
          int number = numbers.allocateNext(s.project().id());
          long id =
              IssueSeeds.insert(
                      issues,
                      baseDsl,
                      s.project().id(),
                      number,
                      title,
                      "본문",
                      "MID",
                      null,
                      s.ownerId())
                  .id();
          baseDsl
              .update(ISSUE)
              .set(ISSUE.PARENT_ISSUE_ID, parentId)
              .where(ISSUE.ID.eq(id))
              .execute();
          if (done) {
            setStatusCategory(id, "DONE");
          }
          if (deleted) {
            baseDsl
                .update(ISSUE)
                .set(ISSUE.DELETED_AT, OffsetDateTime.now())
                .where(ISSUE.ID.eq(id))
                .execute();
          }
          return id;
        });
  }

  @Test
  @DisplayName("한 정의의 모델을 읽다 SQL 오류로 실패해도 그 정의만 건너뛰고 같은 테넌트의 다른 정의 일정은 이슈를 만든다")
  void brokenDefinitionDoesNotBlockOtherSchedules() {
    long broken = workflow(yaml("00:05", "태스크", "태스크", "깨진 #번호", ""), true, true);
    workflow(yaml("00:05", "태스크", "태스크", "회고 #번호", ""), true, true);
    long brokenVersion =
        callInTenant(
            1,
            () ->
                baseDsl
                    .select(WORKFLOW.ACTIVE_VERSION_ID)
                    .from(WORKFLOW)
                    .where(WORKFLOW.ID.eq(broken))
                    .fetchSingle()
                    .value1());
    // 깨진 버전 행처럼 모델 읽기가 SQL 오류로 던지게 한다(공통 spy — 테스트마다 초기화된다). 실제 SQL 을 실패시켜 그 트랜잭션을 중단 상태로
    // 만든다 — 후보 판정이 한 트랜잭션이면 뒤 정의의 버전 읽기까지 「current transaction is aborted」로 막힌다.
    doAnswer(
            inv -> {
              baseDsl.execute("SELECT * FROM no_such_table_wp2185");
              return null;
            })
        .when(modelLoader)
        .get(brokenVersion);
    // 게시·켜기가 담아 둔 모델 캐시를 비워 다른 정의도 버전 행을 SQL 로 다시 읽게 한다 — 그래야 중단된 트랜잭션을 같이 쓰면 막히는지가 드러난다.
    context.getBean(WorkflowModelCache.class).clear();

    assertThat(dueAt(DUE)).hasSize(1);
    poll(DUE);

    assertThat(titles()).containsExactly("회고 #1");
  }

  @Test
  @DisplayName("스케줄러 poll() 이 테넌트를 돌며 지금 분의 회차를 처리한다")
  void schedulerPollRunsCurrentMinute() {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    doReturn(DUE.plusSeconds(30)).when(issueClock).now();

    assertThat(context.containsBean("workflowScheduleScheduler")).as("일정 스케줄러").isTrue();
    ReflectionTestUtils.invokeMethod(context.getBean("workflowScheduleScheduler"), "poll");

    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)");
  }

  @Test
  @DisplayName("만들 이슈의 유형·부모·담당이 프로젝트에 없으면 편집기가 필드별로 알린다")
  void rejectsMissingProjectReferences() {
    String invalid =
        yaml(
            "00:05",
            "없는 유형",
            "태스크",
            "점검 #번호",
            ", parentIssueKey: OTHER-987, assigneeUsername: missing-person");
    var problems =
        callInTenant(
            1,
            () ->
                definitions
                    .validate(
                        new ValidateWorkflowRequest(s.project().id(), invalid, null), s.ownerId())
                    .problems());

    assertThat(problems)
        .filteredOn(p -> WorkflowProblem.ERROR.equals(p.severity()))
        .extracting(WorkflowProblem::message)
        // 화면 용어(WP-2185 시안)와 같은 「만들 이슈」·「부모」·「담당」으로 알리고, 옛 「예약 이슈」·「상위 이슈」 말은 쓰지 않는다.
        .anyMatch(m -> m.startsWith("만들 이슈의 유형 "))
        .anyMatch(m -> m.equals("만들 이슈의 부모 OTHER-987 을(를) 이 프로젝트에서 찾을 수 없습니다."))
        .anyMatch(m -> m.startsWith("만들 이슈의 담당 "))
        .noneMatch(m -> m.contains("예약 이슈") || m.contains("상위 이슈"));
  }

  @Test
  @DisplayName(
      "스케줄러는 KST 0·15·30·45초 cron 으로 분마다 네 번 돌고, 잠금은 간격보다 짧으며, 폴 하나의 시각을 한 번만 읽어 분 끝에 깬 폴도 그 분의 회차를 처리한다")
  void schedulerTicksSeveralTimesPerMinuteAndReadsNowOnce() throws Exception {
    var poll =
        org.springframework.util.ClassUtils.getUserClass(
                context.getType("workflowScheduleScheduler"))
            .getMethod("poll");
    Scheduled scheduled = poll.getAnnotation(Scheduled.class);
    assertThat(scheduled.cron()).isEqualTo("0/15 * * * * *");
    assertThat(scheduled.zone()).isEqualTo("Asia/Seoul");
    assertThat(scheduled.fixedRate()).isEqualTo(-1L);
    // 회차 분(00:05) 안에 틱이 네 번 — 첫 틱은 분 경계이고 나머지 셋이 되돌아간 회차를 다시 시도한다.
    CronExpression cron = CronExpression.parse(scheduled.cron());
    LocalDateTime tick = LocalDateTime.of(2032, 1, 6, 0, 4, 59);
    List<LocalDateTime> ticks = new java.util.ArrayList<>();
    for (int i = 0; i < 5; i++) {
      tick = cron.next(tick);
      ticks.add(tick);
    }
    assertThat(ticks)
        .containsExactly(
            LocalDateTime.of(2032, 1, 6, 0, 5, 0),
            LocalDateTime.of(2032, 1, 6, 0, 5, 15),
            LocalDateTime.of(2032, 1, 6, 0, 5, 30),
            LocalDateTime.of(2032, 1, 6, 0, 5, 45),
            LocalDateTime.of(2032, 1, 6, 0, 6, 0));
    // 잠금 최대는 간격(15초)보다 짧아 죽은 파드가 다음 틱을 막지 않고, 잠금 최소는 최대를 넘지 않는다.
    SchedulerLock lock = poll.getAnnotation(SchedulerLock.class);
    assertThat(Duration.parse(lock.lockAtMostFor())).isLessThan(Duration.ofSeconds(15));
    assertThat(Duration.parse(lock.lockAtLeastFor()))
        .isPositive()
        .isLessThanOrEqualTo(Duration.parse(lock.lockAtMostFor()));

    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    // 첫 읽기만 그 분의 끝이고 다시 읽으면 다음 분이다 — 테넌트마다 시각을 다시 읽으면 회차를 놓친다.
    doReturn(DUE.plusSeconds(59)).doReturn(DUE.plusSeconds(61)).when(issueClock).now();

    schedulerPoll();

    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)");
  }

  @Test
  @DisplayName("회차 트랜잭션이 일시 오류로 되돌아가면 같은 분의 다음 스케줄러 틱이 그 회차를 처리하고, 그 뒤 틱은 다시 만들지 않는다")
  void schedulerRetriesRolledBackOccurrenceWithinSameMinute() {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    // 첫 회차 처리에서만 프로젝트 조회가 일시 오류로 실패한다(선점 뒤라 선점까지 되돌아간다).
    doThrow(new TransientDataAccessResourceException("일시 오류"))
        .doCallRealMethod()
        .when(projectRepository)
        .findById(s.project().id());
    doReturn(DUE)
        .doReturn(DUE.plusSeconds(15))
        .doReturn(DUE.plusSeconds(30))
        .when(issueClock)
        .now();

    schedulerPoll();
    assertNothingScheduled();

    schedulerPoll();
    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)");
    assertThat(occurrences()).containsExactly("CREATED|null");

    schedulerPoll();
    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)");
  }

  @Test
  @DisplayName("이 분의 회차를 처리한 뒤의 틱은 그 정의를 후보에서 빼 선점을 다시 시도하지 않고, 이슈도 하나만 남는다")
  void laterTickSkipsAlreadyHandledOccurrence() {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    assertThat(dueAt(DUE)).hasSize(1);

    poll(DUE);

    // 같은 분의 뒤 틱(:15·:30·:45)은 처리를 마친 회차를 후보로 읽지 않는다 — 유일 색인 충돌로 빈손이 되며 시퀀스만 쓰던 선점 시도가 없다.
    assertThat(dueAt(DUE.plusSeconds(15))).isEmpty();
    assertThat(dueAt(DUE.plusSeconds(45))).isEmpty();
    poll(DUE.plusSeconds(30));
    assertThat(titles()).containsExactly("점검 #1 (2032-01-06)");
    assertThat(occurrences()).containsExactly("CREATED|null");
    // 다음 주 같은 시각은 다른 회차라 다시 후보다.
    assertThat(dueAt(DUE.plus(7, ChronoUnit.DAYS))).hasSize(1);
  }

  @Test
  @DisplayName("회차마다 반드시 실패할 유형·상위·제목 조합은 게시 검사가 SCHEDULE_ 오류로 막는다")
  void rejectsTemplatesThatAlwaysFailAtRunTime() {
    String seedKey = ", parentIssueKey: '" + s.projectKey() + "-" + s.issueNumber() + "'";

    // 하위 태스크인데 상위 없음
    assertThat(scheduleErrors(yaml("00:05", "하위 태스크", "하위 태스크", "점검 #번호", "")))
        .containsExactly("SCHEDULE_ISSUE_PARENT_REQUIRED");
    assertThat(scheduleProblems(yaml("00:05", "하위 태스크", "하위 태스크", "점검 #번호", "")))
        .extracting(WorkflowProblem::message)
        .containsExactly("만들 이슈의 유형이 하위 태스크이면 부모를 정해야 합니다.");
    // 에픽인데 상위 있음
    assertThat(scheduleErrors(yaml("00:05", "에픽", "에픽", "점검 #번호", seedKey)))
        .containsExactly("SCHEDULE_ISSUE_PARENT_NOT_ALLOWED");
    // 일반 이슈의 상위가 에픽이 아님(시드 이슈는 태스크)
    assertThat(scheduleErrors(yaml("00:05", "태스크", "태스크", "점검 #번호", seedKey)))
        .containsExactly("SCHEDULE_ISSUE_PARENT_INVALID");
    // 맞는 조합 — 태스크 아래 하위 태스크
    assertThat(scheduleErrors(yaml("00:05", "하위 태스크", "하위 태스크", "점검 #번호", seedKey))).isEmpty();
    // 펼친 제목 길이 — 「#번호」는 6자리 여유(+4), 「(날짜)」는 +8. 196자 틀 + 4 = 200 은 통과, 197자부터 막는다.
    assertThat(scheduleErrors(yaml("00:05", "태스크", "태스크", "가".repeat(192) + " #번호", ""))).isEmpty();
    assertThat(scheduleErrors(yaml("00:05", "태스크", "태스크", "가".repeat(193) + " #번호", "")))
        .containsExactly("SCHEDULE_ISSUE_TITLE_TOO_LONG");
    assertThat(scheduleErrors(yaml("00:05", "태스크", "태스크", "가".repeat(188) + " (날짜)", "")))
        .containsExactly("SCHEDULE_ISSUE_TITLE_TOO_LONG");

    // 상위가 하위 태스크
    retypeSeed("SUBTASK");
    assertThat(scheduleErrors(yaml("00:05", "하위 태스크", "하위 태스크", "점검 #번호", seedKey)))
        .containsExactly("SCHEDULE_ISSUE_PARENT_INVALID");

    // 완료된 에픽 아래 새(할 일) 이슈
    retypeSeed("EPIC");
    assertThat(scheduleErrors(yaml("00:05", "태스크", "태스크", "점검 #번호", seedKey))).isEmpty();
    markSeedDone();
    List<WorkflowProblem> doneEpic =
        scheduleProblems(yaml("00:05", "태스크", "태스크", "점검 #번호", seedKey));
    assertThat(doneEpic)
        .extracting(WorkflowProblem::code)
        .containsExactly("SCHEDULE_ISSUE_PARENT_INVALID");
    assertThat(doneEpic.get(0).message()).contains("완료된 에픽");
  }

  @Test
  @DisplayName("개인 프로젝트에서 태스크가 아닌 만들 이슈 유형은 게시 검사가 막는다")
  void rejectsNonTaskTypeInPersonalProject() {
    callInTenant(
        1,
        () ->
            baseDsl
                .update(PROJECT)
                .set(PROJECT.TYPE, "PERSONAL")
                .where(PROJECT.ID.eq(s.project().id()))
                .execute());

    assertThat(scheduleErrors(yaml("00:05", "버그", "버그", "점검 #번호", "")))
        .containsExactly("SCHEDULE_ISSUE_TYPE_NOT_ALLOWED");
    assertThat(scheduleErrors(yaml("00:05", "태스크", "태스크", "점검 #번호", ""))).isEmpty();
  }

  @Test
  @DisplayName("게시 뒤 상위가 완료된 에픽이 되면 회차는 되돌아가지 않고 까닭과 함께 SKIPPED 로 남으며 같은 분에 다시 시도하지 않는다")
  void runTimeRuleViolationIsSkippedWithReason() {
    retypeSeed("EPIC");
    String seedKey = ", parentIssueKey: '" + s.projectKey() + "-" + s.issueNumber() + "'";
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호", seedKey), true, true);
    markSeedDone();

    poll(DUE);
    poll(DUE.plusSeconds(15));

    assertThat(titles()).isEmpty();
    assertThat(occurrences()).hasSize(1).allMatch(o -> o.startsWith("SKIPPED|이슈 생성 규칙 위반"));
    assertThat(occurrences().get(0)).contains("완료된 에픽");
  }

  @Test
  @DisplayName("첫 노드 역할에 구성원이 여럿인데 양식에 담당이 없어도 유형 시작 줄이면 회차는 빈 담당으로 이슈를 만들어 시작한다")
  void typeLineStartsWithEmptyAssigneeWhenRoleHasSeveralMembers() {
    // 역할 구성원이 둘이고 양식 담당이 없으면 예전에는 시작 담당 규칙이 ASSIGNEE_REQUIRED 를 내 회차를 SKIPPED 로 남겼다. WP-2186 부터
    // 유형·라벨
    // 시작 줄(매치한 사람이 없다)은 담당을 정하지 못해도 빈 담당으로 먼저 시작한다 — 일정 회차도 실행 시작과 같은 규칙을 따라 이슈를 만든다.
    String owner =
        callInTenant(
            1,
            () ->
                baseDsl
                    .select(USER.USERNAME)
                    .from(USER)
                    .where(USER.ID.eq(s.ownerId()))
                    .fetchSingle()
                    .value1());
    String twoMembers =
        yaml("00:05", "태스크", "태스크", "점검 #번호", "")
            .replace(
                "members: [\"" + worker + "\"]",
                "members: [\"" + worker + "\", \"" + owner + "\"]");
    assertThat(twoMembers).contains(owner);
    workflow(twoMembers, true, true);

    poll(DUE);
    poll(DUE.plusSeconds(15));

    assertThat(titles()).containsExactly("점검 #1");
    assertThat(occurrences()).containsExactly("CREATED|null");
  }

  @Test
  @DisplayName("지운(휴지통) 프로젝트의 켜진 정의는 후보에서 빠져 이슈도 SKIPPED 회차 행도 남기지 않는다")
  void deletedProjectIsNotPolled() {
    workflow(yaml("00:05", "태스크", "태스크", "점검 #번호", ""), true, true);
    // 프로젝트 삭제는 프로젝트 행에만 deleted_at 을 찍어 정의가 켜진 채 남는다 — 예전에는 회차마다 SKIPPED 행이 쌓였다.
    callInTenant(
        1,
        () ->
            baseDsl
                .update(PROJECT)
                .set(PROJECT.DELETED_AT, OffsetDateTime.now())
                .where(PROJECT.ID.eq(s.project().id()))
                .execute());

    assertThat(dueAt(DUE)).isEmpty();
    poll(DUE);

    assertNothingScheduled();
  }

  @Test
  @DisplayName("게시 뒤 상위 이슈가 휴지통으로 가면 회차는 까닭과 함께 SKIPPED 로 남는다")
  void deletedParentIsSkippedWithReason() {
    String seedKey = ", parentIssueKey: '" + s.projectKey() + "-" + s.issueNumber() + "'";
    workflow(yaml("00:05", "하위 태스크", "하위 태스크", "점검 #번호", seedKey), true, true);
    callInTenant(
        1,
        () ->
            baseDsl
                .update(ISSUE)
                .set(ISSUE.DELETED_AT, OffsetDateTime.now())
                .where(ISSUE.ID.eq(s.issueId()))
                .execute());

    poll(DUE);

    assertThat(titles()).isEmpty();
    assertThat(occurrences())
        .containsExactly("SKIPPED|상위 이슈 " + s.projectKey() + "-" + s.issueNumber() + " 를 찾을 수 없음");
  }

  @Test
  @DisplayName("후보를 읽은 뒤 정의가 다시 게시되면 옛 버전으로 실행하지 않고 이슈·실행·회차를 모두 되돌린다")
  void republishAfterDueRollsBack() {
    long id = workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    List<?> dues = dueAt(DUE);
    assertThat(dues).hasSize(1);
    callInTenant(
        1,
        () -> {
          definitions.saveDraft(
              id,
              new SaveWorkflowDraftRequest(yaml("00:05", "태스크", "태스크", "새 점검 #번호 (날짜)", ""), null),
              s.ownerId());
          return definitions.publish(id, null, false, s.ownerId());
        });

    assertThat(processDue(dues.get(0))).isFalse();

    assertNothingScheduled();
    // 되돌린 회차는 남지 않아 같은 분의 다음 틱(폴러는 15초마다 돈다)이 새 버전으로 처리한다.
    poll(DUE.plusSeconds(15));
    assertThat(titles()).containsExactly("새 점검 #1 (2032-01-06)");
  }

  @Test
  @DisplayName("후보를 읽은 뒤 정의가 꺼지면 실행하지 않고 이슈·실행·회차를 모두 되돌린다")
  void disableAfterDueRollsBack() {
    long id = workflow(yaml("00:05", "태스크", "태스크", "점검 #번호 (날짜)", ""), true, true);
    List<?> dues = dueAt(DUE);
    assertThat(dues).hasSize(1);
    callInTenant(
        1, () -> definitions.update(id, new UpdateWorkflowRequest(false, null), s.ownerId()));

    assertThat(processDue(dues.get(0))).isFalse();

    assertNothingScheduled();
  }

  // ───────────────────────── 이전 실행이 남아 있을 때(WP-3364) ─────────────────────────

  @ParameterizedTest
  @NullSource
  @ValueSource(strings = "allow")
  @DisplayName("overlap 이 없거나 allow 면 이전 실행이 남아 있어도 새 이슈를 만든다")
  void overlap_absentOrAllow_createsAnother(String overlap) {
    workflow(overlapYaml(overlap), true, true);

    poll(DUE);
    poll(week(1));

    assertThat(scheduledIssueIds()).hasSize(2);
    assertThat(scheduledIssueIds())
        .allSatisfy(id -> assertThat(runStatuses(id)).containsExactly("WAITING"));
  }

  @Test
  @DisplayName("skip 은 이슈를 만들지 않고 남은 실행의 이슈 키를 건너뛴 까닭으로 남긴다")
  void overlap_skip_leavesReason() {
    workflow(overlapYaml("skip"), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);

    poll(week(1));

    assertThat(scheduledIssueIds()).containsExactly(first);
    assertThat(occurrences())
        .containsExactly("CREATED|null", "SKIPPED|이전 실행이 남아 있음(" + key(first) + ")");
    assertThat(issueStatus(first)).isEqualTo("TODO");
    assertThat(runStatuses(first)).containsExactly("WAITING");
  }

  @Test
  @DisplayName("skip 은 남은 실행이 여럿이면 이슈 키를 모두 적는다")
  void overlap_skip_listsAllLeftovers() {
    long id = workflow(overlapYaml("allow"), true, true);
    poll(DUE);
    poll(week(1));
    republish(id, overlapYaml("skip"));

    poll(week(2));

    List<Long> made = scheduledIssueIds();
    assertThat(made).hasSize(2);
    assertThat(occurrences())
        .last()
        .isEqualTo("SKIPPED|이전 실행이 남아 있음(" + key(made.get(0)) + ", " + key(made.get(1)) + ")");
  }

  @Test
  @DisplayName("replace 는 이전 이슈·실행·AI 작업을 시스템 행위자로 취소하고 새 실행 하나를 시작한다")
  void overlap_replace_cancelsAndStartsOne() {
    workflow(overlapYaml("replace"), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    long agent = callInTenant(1, () -> withMembership(TestFixtures.createAgentNoToken(baseDsl)));
    try {
      callInTenant(
          1,
          () ->
              baseDsl
                  .insertInto(AGENT_WORK)
                  .set(AGENT_WORK.ISSUE_ID, first)
                  .set(AGENT_WORK.WORKER_ID, agent)
                  .set(AGENT_WORK.TOOL, "claude-code")
                  .set(AGENT_WORK.STATE, "WORKING")
                  .execute());

      poll(week(1));

      List<Long> made = scheduledIssueIds();
      assertThat(made).hasSize(2);
      assertThat(issueStatus(first)).isEqualTo("CANCELED");
      assertThat(runStatuses(first)).containsExactly("CANCELED");
      assertThat(runStatuses(made.get(1))).containsExactly("WAITING");
      assertThat(occurrences()).containsExactly("CREATED|null", "CREATED|null");
      callInTenant(
          1,
          () -> {
            assertThat(
                    baseDsl
                        .select(ISSUE.CLOSED_AT)
                        .from(ISSUE)
                        .where(ISSUE.ID.eq(first))
                        .fetchSingle()
                        .value1())
                .isNotNull();
            assertThat(
                    baseDsl
                        .select(AGENT_WORK.STATE)
                        .from(AGENT_WORK)
                        .where(AGENT_WORK.ISSUE_ID.eq(first))
                        .fetch(AGENT_WORK.STATE))
                .containsExactly("CANCELED");
            var history =
                baseDsl
                    .selectFrom(ISSUE_HISTORY)
                    .where(ISSUE_HISTORY.ISSUE_ID.eq(first))
                    .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
                    .fetchSingle();
            assertThat(history.getActorId()).isNull();
            assertThat(history.getActorLabel()).isEqualTo("시스템 · 다음 회차 시작");
            return null;
          });
    } finally {
      cleanupInTenant(
          1,
          () -> {
            baseDsl.deleteFrom(AGENT_WORK).where(AGENT_WORK.WORKER_ID.eq(agent)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.eq(agent)).execute();
          });
    }
  }

  @Test
  @DisplayName("replace 는 이미 닫힌 이슈의 남은 실행을 이슈 상태는 둔 채 취소한다")
  void overlap_replace_closedIssueKeepsStatus() {
    workflow(overlapYaml("replace"), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    // 닫힘 경로를 거치지 않고 상태만 바꿔 「이슈는 닫혔는데 실행은 활성」을 만든다.
    callInTenant(1, () -> setStatusCategory(first, "DONE"));

    poll(week(1));

    assertThat(issueStatus(first)).isEqualTo("DONE");
    assertThat(runStatuses(first)).containsExactly("CANCELED");
    assertThat(scheduledIssueIds()).hasSize(2);
  }

  @ParameterizedTest
  @ValueSource(strings = {"skip", "replace"})
  @DisplayName("남은 실행이 없으면 skip·replace 도 그대로 시작하고 앞 이슈를 건드리지 않는다")
  void overlap_noOpenRun_startsNormally(String overlap) {
    workflow(overlapYaml(overlap), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    setRunStatus(first, "COMPLETED");

    poll(week(1));

    assertThat(occurrences()).containsExactly("CREATED|null", "CREATED|null");
    assertThat(issueStatus(first)).isEqualTo("TODO");
    assertThat(runStatuses(first)).containsExactly("COMPLETED");
  }

  @ParameterizedTest
  @ValueSource(strings = {"skip", "replace"})
  @DisplayName("휴지통에 있는 이전 이슈의 실행은 남은 실행으로 보지 않는다")
  void overlap_ignoresTrashedIssue(String overlap) {
    workflow(overlapYaml(overlap), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    callInTenant(
        1,
        () ->
            baseDsl
                .update(ISSUE)
                .set(ISSUE.DELETED_AT, java.time.OffsetDateTime.now())
                .where(ISSUE.ID.eq(first))
                .execute());

    poll(week(1));

    assertThat(occurrences()).containsExactly("CREATED|null", "CREATED|null");
    assertThat(issueStatus(first)).isEqualTo("TODO");
    assertThat(runStatuses(first)).containsExactly("WAITING");
  }

  @ParameterizedTest
  @ValueSource(strings = {"RUNNING", "WAITING", "SUSPENDED"})
  @DisplayName("RUNNING·WAITING·SUSPENDED 모두 남은 실행으로 본다")
  void overlap_countsAllThreeActiveStatuses(String runStatus) {
    workflow(overlapYaml("skip"), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    setRunStatus(first, runStatus);

    poll(week(1));

    assertThat(scheduledIssueIds()).containsExactly(first);
    assertThat(occurrences()).last().isEqualTo("SKIPPED|이전 실행이 남아 있음(" + key(first) + ")");
  }

  @Test
  @DisplayName("사람이 시작한 실행과 다른 워크플로우의 실행은 건너뛰거나 취소하는 대상이 아니다")
  void overlap_ignoresManualAndOtherWorkflowRuns() {
    long id = workflow(manual(overlapYaml("skip")), true, true);
    long other = workflow(yaml("00:05", "태스크", "태스크", "다른 점검 #번호", ""), true, true);
    // (1) 일정이 만든 이슈의 실행을 끝내고 사람이 다시 시작한다. (2) 일정과 상관없는 이슈에서 사람이 시작한다.
    poll(DUE);
    long restarted = issueOfOccurrence(id);
    long otherIssue = issueOfOccurrence(other);
    setRunStatus(restarted, "CANCELED");
    retypeSeed("TASK");
    callInTenant(1, () -> runService.start(restarted, id, false, s.ownerId()));
    callInTenant(1, () -> runService.start(s.issueId(), id, false, s.ownerId()));

    poll(week(1));

    long second = issueOfOccurrence(id);
    assertThat(second).as("skip 이어도 건너뛰지 않는다").isNotEqualTo(restarted);
    // replace 로 다시 게시 — 일정이 만든 2주차 실행만 취소되고 사람·다른 워크플로우의 실행은 남는다.
    republish(id, manual(overlapYaml("replace")));

    poll(week(2));

    assertThat(issueStatus(second)).isEqualTo("CANCELED");
    for (long kept : List.of(restarted, s.issueId(), otherIssue)) {
      assertThat(runStatuses(kept)).contains("WAITING");
      assertThat(issueStatus(kept)).isEqualTo("TODO");
    }
  }

  @Test
  @DisplayName("사람이 다시 시작한 실행은 그 계정이 영구 삭제돼 시작한 사람이 비어도 취소하지 않는다")
  void overlap_replace_keepsRestartedRunOfDeletedUser() {
    long id = workflow(manual(overlapYaml("replace")), true, true);
    poll(DUE);
    long restarted = issueOfOccurrence(id);
    setRunStatus(restarted, "CANCELED");
    callInTenant(1, () -> runService.start(restarted, id, false, s.ownerId()));
    // 계정 영구 삭제의 결과(ON DELETE SET NULL)만 흉내 낸다.
    callInTenant(
        1,
        () ->
            baseDsl
                .update(WORKFLOW_RUN)
                .setNull(WORKFLOW_RUN.STARTED_BY)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(restarted))
                .execute());

    poll(week(1));

    assertThat(issueOfOccurrence(id)).isNotEqualTo(restarted);
    assertThat(issueStatus(restarted)).isEqualTo("TODO");
    assertThat(runStatuses(restarted)).containsExactly("CANCELED", "WAITING");
  }

  @Test
  @DisplayName("replace 회차의 새 시작이 거절되면 이전 실행 취소도 되돌아간다")
  void overlap_replace_rollsBackWhenStartFails() {
    long id = workflow(overlapYaml("replace"), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    List<?> dues = dueAt(week(1));
    assertThat(dues).hasSize(1);
    callInTenant(
        1, () -> definitions.update(id, new UpdateWorkflowRequest(false, null), s.ownerId()));

    assertThat(processDue(dues.get(0))).isFalse();

    assertThat(scheduledIssueIds()).containsExactly(first);
    assertThat(issueStatus(first)).isEqualTo("TODO");
    assertThat(runStatuses(first)).containsExactly("WAITING");
    assertThat(occurrences()).containsExactly("CREATED|null");
    assertThat(
            callInTenant(
                1,
                () ->
                    baseDsl.fetchCount(
                        ISSUE_HISTORY,
                        ISSUE_HISTORY
                            .ISSUE_ID
                            .eq(first)
                            .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED")))))
        .isZero();
  }

  @Test
  @DisplayName("다른 까닭으로 건너뛰는 회차는 이전 실행을 취소하지 않는다")
  void overlap_replace_keepsPreviousWhenSkippedForOtherReason() {
    workflow(
        overlapYaml("replace")
            .replace("type: '태스크' }", "type: '태스크', assigneeUsername: " + q(worker) + " }"),
        true,
        true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    callInTenant(
        1,
        () ->
            baseDsl
                .deleteFrom(PROJECT_MEMBER)
                .where(PROJECT_MEMBER.PROJECT_ID.eq(s.project().id()))
                .and(PROJECT_MEMBER.USER_ID.eq(s.memberId()))
                .execute());

    poll(week(1));

    assertThat(occurrences()).last().asString().startsWith("SKIPPED|담당자 ");
    assertThat(issueStatus(first)).isEqualTo("TODO");
    assertThat(runStatuses(first)).containsExactly("WAITING");
  }

  @Test
  @DisplayName("replace 는 만들 이슈의 상위가 남은 실행의 이슈면 취소하지 않고 까닭과 함께 건너뛴다")
  void overlap_replace_skipsWhenParentIsOpenRunIssue() {
    long id = workflow(overlapYaml("allow"), true, true);
    poll(DUE);
    poll(week(1));
    List<Long> made = scheduledIssueIds();
    long parent = made.get(1);
    republish(id, subtaskReplaceYaml(key(parent)));

    poll(week(2));

    assertThat(scheduledIssueIds()).isEqualTo(made);
    assertThat(occurrences())
        .last()
        .isEqualTo("SKIPPED|상위 이슈 " + key(parent) + " 가 취소할 이전 실행의 이슈임");
    // 상위가 아닌 남은 실행도 취소하지 않는다 — 건너뛰는 회차는 아무것도 바꾸지 않는다.
    assertThat(made)
        .allSatisfy(
            issueId -> {
              assertThat(issueStatus(issueId)).isEqualTo("TODO");
              assertThat(runStatuses(issueId)).containsExactly("WAITING");
            });
  }

  @Test
  @DisplayName("replace 는 상위가 남은 실행의 이슈가 아니면 남은 실행을 취소하고 그 상위 아래에 만든다")
  void overlap_replace_startsUnderUnrelatedParent() {
    long id = workflow(overlapYaml("allow"), true, true);
    poll(DUE);
    long first = scheduledIssueIds().get(0);
    republish(id, subtaskReplaceYaml(key(s.issueId())));

    poll(week(1));

    assertThat(issueStatus(first)).isEqualTo("CANCELED");
    assertThat(runStatuses(first)).containsExactly("CANCELED");
    assertThat(runStatuses(issueOfOccurrence(id))).containsExactly("WAITING");
    assertThat(issueStatus(s.issueId())).isNotEqualTo("CANCELED");
  }

  @Test
  @DisplayName("replace 는 옛 게시 버전의 것까지 남은 실행을 모두 취소하고, 같은 분의 다음 틱은 방금 만든 것을 건드리지 않는다")
  void overlap_replace_cancelsAllLeftoversAcrossVersions() {
    long id = workflow(overlapYaml("allow"), true, true);
    poll(DUE);
    poll(week(1));
    republish(id, overlapYaml("replace"));

    poll(week(2));
    poll(week(2).plusSeconds(15));

    List<Long> made = scheduledIssueIds();
    assertThat(made).hasSize(3);
    assertThat(runStatuses(made.get(0))).containsExactly("CANCELED");
    assertThat(runStatuses(made.get(1))).containsExactly("CANCELED");
    assertThat(runStatuses(made.get(2))).containsExactly("WAITING");
    assertThat(issueStatus(made.get(2))).isEqualTo("TODO");
  }

  // ───────────────────────── 도우미 ─────────────────────────

  /** 운영 스케줄러 경로 그대로 poll() 을 부른다(테넌트 순회·시각 한 번 읽기 포함). */
  private void schedulerPoll() {
    assertThat(context.containsBean("workflowScheduleScheduler")).as("일정 스케줄러").isTrue();
    ReflectionTestUtils.invokeMethod(context.getBean("workflowScheduleScheduler"), "poll");
  }

  /** 이 프로젝트의 회차 행을 「결과|건너뛴 까닭」 글로(만든 순). */
  private List<String> occurrences() {
    return callInTenant(
        1,
        () ->
            baseDsl
                .select(
                    WORKFLOW_SCHEDULE_OCCURRENCE.OUTCOME, WORKFLOW_SCHEDULE_OCCURRENCE.SKIP_REASON)
                .from(WORKFLOW_SCHEDULE_OCCURRENCE)
                .where(WORKFLOW_SCHEDULE_OCCURRENCE.PROJECT_ID.eq(s.project().id()))
                .orderBy(WORKFLOW_SCHEDULE_OCCURRENCE.ID)
                .fetch(r -> r.value1() + "|" + r.value2()));
  }

  /** 정의 검사 결과 중 게시를 막는 SCHEDULE_ 문제만. */
  private List<WorkflowProblem> scheduleProblems(String yaml) {
    return callInTenant(
            1,
            () ->
                definitions
                    .validate(
                        new ValidateWorkflowRequest(s.project().id(), yaml, null), s.ownerId())
                    .problems())
        .stream()
        .filter(p -> WorkflowProblem.ERROR.equals(p.severity()))
        .filter(p -> p.code().startsWith("SCHEDULE_"))
        .toList();
  }

  /** 게시를 막는 SCHEDULE_ 오류 코드만. */
  private List<String> scheduleErrors(String yaml) {
    return scheduleProblems(yaml).stream().map(WorkflowProblem::code).toList();
  }

  /** 시드 이슈의 유형을 이 프로젝트의 시스템 유형(저장 이름)으로 바꾼다. */
  private void retypeSeed(String storedName) {
    callInTenant(
        1,
        () ->
            baseDsl
                .update(ISSUE)
                .set(
                    ISSUE.TYPE_ID,
                    baseDsl
                        .select(ISSUE_TYPE_DEF.ID)
                        .from(ISSUE_TYPE_DEF)
                        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(s.project().id()))
                        .and(ISSUE_TYPE_DEF.NAME.eq(storedName)))
                .where(ISSUE.ID.eq(s.issueId()))
                .execute());
  }

  /** 시드 이슈를 완료(DONE) 범주 상태로 바꾼다. */
  private void markSeedDone() {
    callInTenant(1, () -> setStatusCategory(s.issueId(), "DONE"));
  }

  /** 이슈를 주어진 범주(DONE·CANCELED)의 첫 상태로 바꾼다 — 테넌트 안에서 부른다. 바뀐 행 수. */
  private int setStatusCategory(long issueId, String category) {
    return baseDsl
        .update(ISSUE)
        .set(ISSUE.STATUS, category)
        .set(
            ISSUE.STATUS_ID,
            baseDsl
                .select(PROJECT_STATUS.ID)
                .from(PROJECT_STATUS)
                .where(PROJECT_STATUS.PROJECT_ID.eq(s.project().id()))
                .and(PROJECT_STATUS.CATEGORY.eq(category))
                .orderBy(PROJECT_STATUS.POSITION)
                .limit(1))
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }

  /** 이슈·실행·회차 행이 하나도 없다. */
  private void assertNothingScheduled() {
    assertThat(titles()).isEmpty();
    callInTenant(
        1,
        () -> {
          var issueIds =
              baseDsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(s.project().id()));
          assertThat(baseDsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.in(issueIds))).isZero();
          assertThat(
                  baseDsl.fetchCount(
                      WORKFLOW_SCHEDULE_OCCURRENCE,
                      WORKFLOW_SCHEDULE_OCCURRENCE.PROJECT_ID.eq(s.project().id())))
              .isZero();
          return null;
        });
  }

  /** 테넌트 컨텍스트만 세우고 일정 서비스의 후보 조회만 부른다(회차 처리 전). */
  private List<?> dueAt(Instant now) {
    return inTenantNoTx(
        () ->
            ReflectionTestUtils.invokeMethod(
                context.getBean("workflowScheduleService"), "dueAt", now));
  }

  /** 테넌트 컨텍스트만 세우고 후보 회차 하나를 처리한다(회차의 KST 날짜·분은 후보에 실려 있다). */
  private boolean processDue(Object due) {
    Boolean made =
        inTenantNoTx(
            () ->
                ReflectionTestUtils.invokeMethod(
                    context.getBean("workflowScheduleService"), "processDue", due));
    return Boolean.TRUE.equals(made);
  }

  /** 스케줄러처럼 테넌트 1 컨텍스트만 세워(트랜잭션 없이) 부른다. */
  private <T> T inTenantNoTx(java.util.function.Supplier<T> call) {
    Long prev = TenantContext.get();
    TenantContext.set(1L);
    try {
      return call.get();
    } finally {
      if (prev == null) {
        TenantContext.clear();
      } else {
        TenantContext.set(prev);
      }
    }
  }

  /** 기본 점검 일정에 overlap 줄을 끼운 YAML — null 이면 줄 없음(WP-3364). */
  private String overlapYaml(String overlap) {
    return withOverlap(yaml("00:05", "태스크", "태스크", "점검 #번호", ""), overlap);
  }

  /** 주어진 상위 아래 하위 태스크를 만드는 replace 일정 YAML(WP-3364). */
  private String subtaskReplaceYaml(String parentKey) {
    String parent = ", parentIssueKey: " + q(parentKey);
    return withOverlap(yaml("00:05", "하위 태스크", "하위 태스크", "점검 #번호", parent), "replace");
  }

  /** 일정에 overlap 줄을 끼운다 — null 이면 그대로. */
  private static String withOverlap(String base, String overlap) {
    return overlap == null
        ? base
        : base.replaceAll("(?m)^( *)(daysOfWeek: .*)$", "$1$2\n$1overlap: " + overlap);
  }

  /** 사람이 직접 시작할 수 있게 수동 시작 트리거를 더한다. */
  private static String manual(String yaml) {
    return yaml.replace("triggers:\n", "triggers:\n  - on: manual\n");
  }

  /** 첫 회차로부터 n 주 뒤의 같은 시각. */
  private static Instant week(int n) {
    return DUE.plus(7L * n, ChronoUnit.DAYS);
  }

  /** 새 YAML 을 저장하고 다시 게시한다. */
  private void republish(long id, String yaml) {
    callInTenant(
        1,
        () -> {
          definitions.saveDraft(id, new SaveWorkflowDraftRequest(yaml, null), s.ownerId());
          return definitions.publish(id, null, false, s.ownerId());
        });
  }

  /** 이 정의의 가장 최근 회차가 만든 이슈. */
  private long issueOfOccurrence(long workflowId) {
    return callInTenant(
        1,
        () ->
            baseDsl
                .select(WORKFLOW_SCHEDULE_OCCURRENCE.ISSUE_ID)
                .from(WORKFLOW_SCHEDULE_OCCURRENCE)
                .where(WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_ID.eq(workflowId))
                .and(WORKFLOW_SCHEDULE_OCCURRENCE.ISSUE_ID.isNotNull())
                .orderBy(WORKFLOW_SCHEDULE_OCCURRENCE.ID.desc())
                .limit(1)
                .fetchSingle()
                .value1());
  }

  private String issueStatus(long issueId) {
    return callInTenant(
        1,
        () ->
            baseDsl
                .select(ISSUE.STATUS)
                .from(ISSUE)
                .where(ISSUE.ID.eq(issueId))
                .fetchSingle()
                .value1());
  }

  private String key(long issueId) {
    return s.projectKey()
        + "-"
        + callInTenant(
            1,
            () ->
                baseDsl
                    .select(ISSUE.NUMBER)
                    .from(ISSUE)
                    .where(ISSUE.ID.eq(issueId))
                    .fetchSingle()
                    .value1());
  }

  private List<String> runStatuses(long issueId) {
    return callInTenant(
        1,
        () ->
            baseDsl
                .select(WORKFLOW_RUN.STATUS)
                .from(WORKFLOW_RUN)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(issueId))
                .orderBy(WORKFLOW_RUN.ID)
                .fetch(WORKFLOW_RUN.STATUS));
  }

  private void setRunStatus(long issueId, String status) {
    callInTenant(
        1,
        () ->
            baseDsl
                .update(WORKFLOW_RUN)
                .set(WORKFLOW_RUN.STATUS, status)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(issueId))
                .execute());
  }

  /** 매주 화요일 일정 하나와 시작 단계 유형 조건 하나를 가진 정의 YAML. */
  private String yaml(String time, String type, String when, String title, String extra) {
    return """
        schema: genia/workflow@1
        roles:
          worker: { members: ["%s"] }
        triggers:
          - on: schedule
            schedule:
              frequency: weekly
              time: '%s'
              daysOfWeek: [TUESDAY]
              issueTemplate: { title: '%s', type: '%s'%s }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: '%s' }, to: work }
        """
        .formatted(worker, time, title, type, extra, when);
  }

  /** YAML 홑따옴표 글. */
  private static String q(String text) {
    return "'" + text + "'";
  }

  /** 정의를 만들고 필요하면 게시·켠다. */
  private long workflow(String yaml, boolean publish, boolean enable) {
    return callInTenant(
        1,
        () -> {
          long id =
              definitions
                  .create(
                      s.project().id(),
                      new CreateWorkflowRequest("주간 점검 " + System.nanoTime(), yaml),
                      s.ownerId())
                  .id();
          if (publish) {
            definitions.publish(id, null, false, s.ownerId());
          }
          if (enable) {
            definitions.update(id, new UpdateWorkflowRequest(true, null), s.ownerId());
          }
          return id;
        });
  }

  /** 스케줄러처럼 테넌트 컨텍스트만 세우고(트랜잭션 없이) 일정 서비스의 회차 처리를 부른다. */
  private void poll(Instant now) {
    assertThat(context.containsBean("workflowScheduleService")).as("일정 폴러").isTrue();
    Long prev = TenantContext.get();
    TenantContext.set(1L);
    try {
      ReflectionTestUtils.invokeMethod(context.getBean("workflowScheduleService"), "runDue", now);
    } finally {
      if (prev == null) {
        TenantContext.clear();
      } else {
        TenantContext.set(prev);
      }
    }
  }

  /** 시드 이슈를 뺀, 이 프로젝트의 이슈 제목(번호 순). */
  private List<String> titles() {
    return callInTenant(
        1,
        () ->
            baseDsl
                .select(ISSUE.TITLE)
                .from(ISSUE)
                .where(ISSUE.PROJECT_ID.eq(s.project().id()))
                .and(ISSUE.ID.ne(s.issueId()))
                .orderBy(ISSUE.NUMBER)
                .fetch(ISSUE.TITLE));
  }

  /** 시드 이슈를 뺀 이슈 id(번호 순). */
  private List<Long> scheduledIssueIds() {
    return callInTenant(
        1,
        () ->
            baseDsl
                .select(ISSUE.ID)
                .from(ISSUE)
                .where(ISSUE.PROJECT_ID.eq(s.project().id()))
                .and(ISSUE.ID.ne(s.issueId()))
                .orderBy(ISSUE.NUMBER)
                .fetch(ISSUE.ID));
  }

  /** 사용자 토큰으로 GET 해 200 JSON 을 읽는다. */
  private JsonNode getJson(String path, long caller) throws Exception {
    var response =
        mvc.perform(
                get(path)
                    .header(
                        "Authorization",
                        "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L)))
            .andReturn()
            .getResponse();
    String text = response.getContentAsString(StandardCharsets.UTF_8);
    assertThat(response.getStatus()).as("%s", text).isEqualTo(200);
    TenantContext.clear();
    return om.readTree(text);
  }
}
