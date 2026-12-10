package com.workplace.devlink.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.after;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;

import com.workplace.agentruntime.repository.AgentRepoCredentialRepository;
import com.workplace.devlink.FakeGitLab;
import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.devlink.service.DevLinkSyncService.SyncOutcome;
import com.workplace.global.outbound.AiAgentEventClient;
import com.workplace.global.outbound.EventEnvelope;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.outbound.IssueAiSummaryService;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.issue.service.IssueService;
import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.dto.UpdateWorkflowRequest;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import com.workplace.issue.workflow.service.WorkflowTriggerExecutorConfig;
import com.workplace.jooq.tables.records.NotificationRecord;
import com.workplace.notify.dto.NotificationActor;
import com.workplace.notify.dto.NotificationResponse;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.dto.UpdateNotificationSettingsRequest;
import com.workplace.notify.dto.UpdateNotificationSettingsRequest.CellChange;
import com.workplace.notify.service.NotificationService;
import com.workplace.notify.service.NotificationSettingService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.AsyncPools;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WorkflowYamlAssignmentSeedConfig;
import com.workplace.watcher.repository.IssueWatcherRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.stream.Collectors;
import org.jooq.DSLContext;
import org.jooq.Result;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;

/**
 * WP-2367 GitLab 연동의 상태 자동 변경이 사람이 바꾼 것과 같은 알림·화면 갱신·AI 요약을 내되, 연동이 낸 변경이 워크플로우 트리거와 ai-agent 로는
 * 번지지 않는지 본다.
 *
 * <p>왜 클래스에 {@code @Transactional} 이 없나: 알림·갱신·요약·트리거 리스너가 모두 커밋 뒤(AFTER_COMMIT)에만 돌아서 테스트 트랜잭션
 * 안에서는 불리지 않는다. 동기화가 스스로 커밋하게 두고, 생겨야 할 결과는 그 결과 자체를 기다리고, 생기지 않아야 할 결과는 결과 풀이 빈 뒤({@link
 * #assertStaysTrue}) 기간 동안 없음을 확인한다(WP-2672). 만든 행은 {@link #cleanup} 이 직접 지운다({@code
 * WorkflowTriggerTest} 와 같은 방식). 기존 단언(이력·멱등 등)은 {@link DevLinkAutoStatusTest} 가 본다.
 */
@RecordApplicationEvents
class DevLinkAutoStatusEventsTest extends ExternalClientMockedTestBase {

  private static final String TOKEN = "glpat-" + "B".repeat(30);
  private static final String API = "/api/v4/projects/team%2Frepo";
  private static final Instant NOW = Instant.parse("2026-12-04T03:00:00Z");
  private static final String LABEL = "GitLab 연동";

  /** 비동기 결과를 기다리는 상한 — 풀테스트에서 비동기 풀이 바빠도 결과가 생길 만큼(WP-2672). */
  private static final Duration WAIT = Duration.ofSeconds(10);

  /** 결과 풀이 빈 뒤에도 조건이 참으로 남아야 하는 기간({@link #assertStaysTrue}, WP-2672). */
  private static final Duration QUIET = Duration.ofSeconds(1);

  /**
   * 상태 변경 이벤트가 결과(알림·ai-agent 발사·AI 요약·트리거 실행)를 만드는 비동기 풀. 모두 AFTER_COMMIT 핸들러가 커밋한 스레드에서 바로 일을
   * 넣으므로, 커밋 뒤 이 풀들이 비면 그 결과는 이미 생겼다.
   */
  private static final List<String> EVENT_POOLS =
      List.of(
          "notifyEventExecutor",
          "aiAgentEventExecutor",
          "issueAiSummaryExecutor",
          WorkflowTriggerExecutorConfig.EXECUTOR,
          WorkflowTriggerExecutorConfig.FALLBACK_EXECUTOR);

  @Autowired DSLContext dsl;
  @Autowired ApplicationContext ctx;
  @Autowired ApplicationEvents events;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired AgentRepoCredentialRepository credentialRepository;
  @Autowired EncryptionService encryptionService;
  @Autowired DevLinkSyncService syncService;
  @Autowired DevLinkRepository devLinkRepository;
  @Autowired ProjectStatusRepository statusRepository;
  @Autowired NotificationService notificationService;
  @Autowired NotificationSettingService settingService;
  @Autowired WorkflowDefinitionService definitionService;
  @Autowired IssueWatcherRepository watcherRepository;
  @Autowired AiAgentEventClient aiAgentEventClient;
  @MockitoSpyBean IssueAiSummaryService summaryService;

  private FakeGitLab gitlab;
  private long owner;
  private long assignee;
  private long watcher;
  private long aiAssignee;
  private String key;
  private long projectId;
  private long issue1;
  private int number1;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    gitlab = new FakeGitLab();
    callInTenant(
        1L,
        () -> {
          owner = withMembership(TestFixtures.createHuman(baseDsl));
          TestFixtures.grantRole(baseDsl, owner, "USER");
          assignee = withMembership(TestFixtures.createHuman(baseDsl));
          TestFixtures.grantRole(baseDsl, assignee, "USER");
          watcher = withMembership(TestFixtures.createHuman(baseDsl));
          TestFixtures.grantRole(baseDsl, watcher, "USER");
          aiAssignee = createAgentUserWithMembership("gl-ev");
          key = uniqueProjectKey("AE");
          projectService.create(owner, new CreateProjectRequest(key, "연동 이벤트", "x"));
          projectService.addMember(owner, key, new AddMemberRequest(aiAssignee, "MEMBER"));
          projectService.addMember(owner, key, new AddMemberRequest(assignee, "MEMBER"));
          projectService.addMember(owner, key, new AddMemberRequest(watcher, "MEMBER"));
          // 상태 변경 알림은 사람 기본이 꺼져 있다 — 받겠다고 켠 사람에게만 간다.
          for (long u : List.of(assignee, watcher)) {
            settingService.update(
                u,
                new UpdateNotificationSettingsRequest(
                    null,
                    List.of(
                        new CellChange(
                            NotificationSettingItem.ISSUE_STATUS_CHANGED,
                            NotificationActor.HUMAN,
                            true))));
          }
          projectId =
              baseDsl
                  .select(PROJECT.ID)
                  .from(PROJECT)
                  .where(PROJECT.KEY.eq(key))
                  .fetchOne(PROJECT.ID);
          baseDsl
              .update(PROJECT)
              .set(PROJECT.REPOSITORY_URL, gitlab.baseUrl() + "/team/repo.git")
              .where(PROJECT.ID.eq(projectId))
              .execute();
          number1 = newIssue();
          issue1 = issueId(number1);
          credentialRepository.insert(
              aiAssignee, "GITLAB", "127.0.0.1", encryptionService.encrypt(TOKEN), owner);
          return null;
        });
    // 이슈 만들기·담당 지정이 낸 알림·이벤트는 비워 두고 시작한다 — 아래 단언은 연동 변경이 낸 것만 본다.
    // awaitAllIdleQuietly 는 3초 안에 비지 않는 풀을 넘기므로, 결과를 내는 풀은 더 길게(넘으면 넘어간다) 기다린 뒤 지운다(WP-2672).
    AsyncPools.awaitAllIdleQuietly(ctx);
    AsyncPools.awaitIdleTogetherQuietly(ctx, WAIT, EVENT_POOLS);
    clearInvocations(aiAgentEventClient);
    // 담당자(사람·AI)와 워처를 이벤트 없이 직접 시드한다.
    callInTenant(
        1L,
        () -> {
          for (long u : List.of(assignee, aiAssignee)) {
            baseDsl
                .insertInto(ISSUE_ASSIGNEE)
                .set(ISSUE_ASSIGNEE.ISSUE_ID, issue1)
                .set(ISSUE_ASSIGNEE.USER_ID, u)
                .execute();
          }
          watcherRepository.add(issue1, watcher);
          return null;
        });
    devLinkRepository.upsertSettings(projectId, null, true);
    // 연결 직후 첫 조회는 상태를 바꾸지 않는다(WP-2343) — 열린 MR 없는 기준 조회로 커서를 먼저 세운다.
    serve();
    assertThat(syncService.syncProject(projectId, NOW.minusSeconds(3600)))
        .isEqualTo(SyncOutcome.SYNCED);
    // 시드·기준 조회가 낸 이벤트·호출은 지우고 본 시험을 시작한다(위와 같이 결과 풀이 빈 뒤에 지운다).
    AsyncPools.awaitAllIdleQuietly(ctx);
    AsyncPools.awaitIdleTogetherQuietly(ctx, WAIT, EVENT_POOLS);
    events.clear();
    clearInvocations(aiAgentEventClient, summaryService);
  }

  /** 이 시험이 만든 행만 치운다 — 비동기 일이 행을 잡고 있으면 정리와 엇갈리므로 먼저 비운다. */
  @AfterEach
  void cleanup() {
    AsyncPools.awaitAllIdleQuietly(ctx);
    gitlab.close();
    cleanupInTenant(
        1L,
        () -> {
          List<Long> issues =
              baseDsl
                  .select(ISSUE.ID)
                  .from(ISSUE)
                  .where(ISSUE.PROJECT_ID.eq(projectId))
                  .fetch(ISSUE.ID);
          baseDsl.deleteFrom(NOTIFICATION).where(NOTIFICATION.ISSUE_ID.in(issues)).execute();
          baseDsl.deleteFrom(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.in(issues)).execute();
          baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).execute();
          baseDsl.deleteFrom(WORKFLOW).where(WORKFLOW.PROJECT_ID.eq(projectId)).execute();
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          List<Long> users = List.of(owner, assignee, watcher, aiAssignee);
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
        });
    TenantContext.clear();
  }

  /** issue1 의 STATUS_CHANGED 알림 행을 조회한다. */
  private Result<NotificationRecord> notificationRows() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .selectFrom(NOTIFICATION)
                .where(NOTIFICATION.ISSUE_ID.eq(issue1))
                .and(NOTIFICATION.TYPE.eq("STATUS_CHANGED"))
                .fetch());
  }

  /**
   * 열린 MR 로 할 일 이슈가 진행 중이 되면 — (a) 담당자·워처에게 STATUS_CHANGED 알림이 「GitLab 연동」 행위자로 생기고 (b) 이슈 갱신
   * 이벤트(OP_UPDATED)가 나가고 (c) AI 요약 재생성이 불리며 (d) 연동 변경은 워크플로우 트리거를 시작하지 않고 (e) 담당 AI 가 있어도 ai-agent
   * 로 보내지 않는다.
   */
  @Test
  void connector_start_notifies_refreshes_and_summarizes_but_skips_trigger_and_ai_agent() {
    long worker = assignee;
    enableStatusTrigger(worker);
    serve(mr(7, "opened"));

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);
    AsyncPools.awaitAllIdleQuietly(ctx);

    assertThat(category(issue1)).isEqualTo("IN_PROGRESS");
    // (a) 알림 — 담당자·워처 모두, 행위자는 「GitLab 연동」(사람 행위자 없음).
    // awaitAllIdleQuietly 는 풀이 3초 안에 비지 않으면 조용히 넘어간다(풀테스트에서 notify 풀이 바쁘면
    // 알림이 아직 없다, WP-2672). 그래서 생겨야 할 결과는 그 결과 자체를 기다린다.
    await()
        .atMost(WAIT)
        .untilAsserted(
            () -> {
              var rows = notificationRows();
              assertThat(rows.stream().map(r -> r.getRecipientId()).collect(Collectors.toSet()))
                  .isEqualTo(Set.of(assignee, watcher, aiAssignee));
              assertThat(rows)
                  .allSatisfy(
                      r -> {
                        assertThat(r.getActorId()).isNull();
                        assertThat(r.getActorLabel()).isEqualTo(LABEL);
                      });
            });
    NotificationResponse listed =
        callInTenant(1L, () -> notificationService.listRecent(assignee, 10, 0)).stream()
            .filter(n -> "STATUS_CHANGED".equals(n.type()))
            .findFirst()
            .orElseThrow();
    assertThat(listed.actorName()).isEqualTo(LABEL);
    // (b) 화면 갱신 이벤트.
    assertThat(
            events.stream(ResourceChangedEvent.class)
                .filter(e -> "issue".equals(e.resource()))
                .filter(e -> ResourceChangedEvent.OP_UPDATED.equals(e.op()))
                .filter(e -> e.ids().contains(issue1)))
        .isNotEmpty();
    // (c) AI 요약 재생성 — 상태 변경 이벤트가 요약 리스너에 닿았다.
    // 다른 비동기 풀도 풀테스트에서 바쁠 수 있어 위 조건 대기와 같은 10초까지 기다린다(WP-2672).
    verify(summaryService, timeout(WAIT.toMillis()))
        .onStatusChanged(any(IssueStatusChangedEvent.class));
    // (d) 트리거 실행 없음 · (e) 담당 AI 가 있어도 ai-agent 로 보내지 않는다.
    assertStaysTrue(() -> runCount(issue1) == 0);
    verify(aiAgentEventClient, never()).publish(any());

    // 같은 이슈를 사람이 진행 중으로 바꾸면 트리거가 시작한다 — 연동만 건너뛴다는 대조.
    setStatus(issue1, "TODO");
    callInTenant(
        1L,
        () ->
            issueService.update(
                owner,
                key,
                number1,
                new UpdateIssueRequest(
                    null,
                    null,
                    "IN_PROGRESS",
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null)));
    // 트리거 실행은 정확히 1건이어야 한다 — 연동이 늦게 만든 실행이 섞이면 2건이 된다(WP-2672).
    assertStaysTrue(() -> runCount(issue1) == 1);
    // (e) 양성 대조 — 같은 이슈의 사람 변경은 담당 AI 에게 ai-agent 로 발사된다(그래서 위의 never 가 헛통과가 아니다).
    // 이 이슈의 사람(owner) 변경 발사만 세어 정확히 1번인지 본다 — 트리거 실행이 낸 다른 발사는 대조 대상이 아니다.
    verify(aiAgentEventClient, after(QUIET.toMillis()).times(1))
        .publish(argThat(this::isOwnerStatusChange));
  }

  /** 이미 진행 중인 이슈는 열린 MR 이 와도 알림·갱신 이벤트가 없다. */
  @Test
  void already_in_progress_emits_nothing() {
    setStatus(issue1, "IN_PROGRESS");
    serve(mr(7, "opened"));

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);
    AsyncPools.awaitAllIdleQuietly(ctx);

    assertNothingEmitted();
  }

  /** 진행 중 범주 상태가 없는 프로젝트는 건너뛰며 알림·갱신 이벤트가 없다. */
  @Test
  void missing_in_progress_status_emits_nothing() {
    callInTenant(
        1L,
        () ->
            baseDsl
                .deleteFrom(PROJECT_STATUS)
                .where(PROJECT_STATUS.PROJECT_ID.eq(projectId))
                .and(PROJECT_STATUS.CATEGORY.eq("IN_PROGRESS"))
                .execute());
    serve(mr(7, "opened"));

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);
    AsyncPools.awaitAllIdleQuietly(ctx);

    assertThat(category(issue1)).isEqualTo("TODO");
    assertNothingEmitted();
  }

  /** 연동 변경이 알림·갱신 이벤트·ai-agent 발사를 내지 않았는지 본다. */
  private void assertNothingEmitted() {
    assertStaysTrue(
        () ->
            notificationRows().isEmpty()
                && events.stream(ResourceChangedEvent.class)
                    .filter(e -> "issue".equals(e.resource()))
                    .noneMatch(e -> e.ids().contains(issue1)));
    verify(aiAgentEventClient, never()).publish(any());
  }

  // ---- 도우미 ----

  /**
   * 결과 풀({@link #EVENT_POOLS})이 한꺼번에 빈 뒤(넘으면 실패) {@link #QUIET} 동안 조건이 참으로 남는지 본다(WP-2672). 「생기지
   * 않음」·「정확히 n건」을 바로 한 번만 보면 풀이 바쁠 때 결과가 아직 없어 헛통과한다.
   */
  private void assertStaysTrue(Callable<Boolean> condition) {
    AsyncPools.awaitIdleTogether(ctx, WAIT, EVENT_POOLS);
    await().during(QUIET).atMost(WAIT).until(condition);
  }

  /** ai-agent 발사가 issue1 의 상태 변경이고 행위자가 사람(owner)인지 — 사람 변경 대조가 다른 발사로 채워지지 않게 한다. */
  private boolean isOwnerStatusChange(EventEnvelope env) {
    if (!"issue.status_changed".equals(env.type())) return false;
    Map<String, Object> p = env.payload();
    return Long.valueOf(issue1).equals(p.get("issueId"))
        && p.get("actor") instanceof Map<?, ?> actor
        && Long.valueOf(owner).equals(actor.get("id"));
  }

  /** 「진행 중」으로 바뀔 때 시작하는 상태 변경 트리거 정의를 게시해 켠다. */
  private void enableStatusTrigger(long workerId) {
    String username =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(USER.USERNAME)
                    .from(USER)
                    .where(USER.ID.eq(workerId))
                    .fetchOne(USER.USERNAME));
    String yaml =
        """
        schema: genia/workflow@1
        name: 트리거
        roles:
          worker: { members: ["%s"] }
        triggers:
          - { on: statusChanged, status: 진행 중 }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: work }
        """
            .formatted(username);
    long wf =
        callInTenant(
            1L,
            () -> {
              long id =
                  definitionService
                      .create(
                          projectId,
                          new CreateWorkflowRequest("트리거 " + UUID.randomUUID(), yaml),
                          owner)
                      .id();
              definitionService.publish(id, null, false, owner);
              definitionService.update(id, new UpdateWorkflowRequest(true, null), owner);
              return id;
            });
    // 정의의 members 를 담당 지정표로 옮긴다(시험용 다리, WP-2230).
    WorkflowYamlAssignmentSeedConfig.seed(baseDsl, wf, yaml);
  }

  private int newIssue() {
    return issueService
        .create(
            owner, key, new CreateIssueRequest("연동 이슈", null, null, null, null, null, null, null))
        .number();
  }

  private String[] mr(long iid, String state) {
    String json =
        "\"iid\":"
            + iid
            + ",\"title\":\""
            + key
            + "-"
            + number1
            + " 기능\",\"state\":\""
            + state
            + "\",\"source_branch\":\"feat/x\",\"target_branch\":\"main\",\"web_url\":\"https://gl/mr/"
            + iid
            + "\",\"author\":{\"name\":\"개발자\"},\"created_at\":\"2026-12-01T00:00:00Z\""
            + ",\"updated_at\":\"2026-12-03T02:00:00Z\",\"merged_at\":null,\"closed_at\":null";
    return new String[] {String.valueOf(iid), "{" + json + "}"};
  }

  private void serve(String[]... mrs) {
    List<String> list = new java.util.ArrayList<>();
    for (String[] m : mrs) {
      list.add(m[1]);
      gitlab.json(API + "/merge_requests/" + m[0], m[1]);
    }
    gitlab.json(API + "/merge_requests", "[" + String.join(",", list) + "]");
    gitlab.json(API + "/repository/branches", "[]");
    gitlab.json(API + "/repository/commits", "[]");
  }

  /** 이슈를 그 범주의 기본 상태로 바꾼다(서비스를 거치지 않는 직접 갱신 — 사람이 바꾼 상황을 만든다). */
  private void setStatus(long issueId, String category) {
    callInTenant(
        1L,
        () -> {
          var status = statusRepository.findDefault(projectId, category).orElseThrow();
          return baseDsl
              .update(ISSUE)
              .set(ISSUE.STATUS, category)
              .set(ISSUE.STATUS_ID, status.id())
              .where(ISSUE.ID.eq(issueId))
              .execute();
        });
  }

  private long issueId(int number) {
    return baseDsl
        .select(ISSUE.ID)
        .from(ISSUE)
        .where(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.NUMBER.eq(number))
        .fetchOne(ISSUE.ID);
  }

  private String category(long issueId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(ISSUE.STATUS)
                .from(ISSUE)
                .where(ISSUE.ID.eq(issueId))
                .fetchOne(ISSUE.STATUS));
  }

  private int runCount(long issueId) {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.eq(issueId)));
  }
}
