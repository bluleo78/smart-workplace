package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_LABEL;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.dto.UserSummary;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.IssueDomainEvents.IssueAssignedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCreatedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.outbound.IssueLabelsAddedEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.issue.service.OpenScenario;
import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.dto.UpdateWorkflowRequest;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import com.workplace.issue.workflow.service.WorkflowTriggerExecutorConfig;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.WorkflowYamlAssignmentSeedConfig;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.MediaType;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2182 이슈 생성·라벨 추가·상태 변경 트리거 — 커밋 뒤(AFTER_COMMIT) 새 트랜잭션에서 켜진 게시 정의를 시작하는지, 거르기·시작 단계가 맞지 않거나 이미
 * 실행 중·닫힌 이슈면 건너뛰는지, 시작이 실패해도 이슈 쪽 변경은 남는지 본다.
 *
 * <p>왜 클래스에 {@code @Transactional} 이 없나: 리스너가 커밋 뒤에만 돌아서 테스트 트랜잭션 안에서는 불리지 않는다. 요청이 스스로 커밋하고, 커밋
 * 콜백이 일을 트리거 전용 실행기에 넘긴다 — 요청이 돌아온 뒤 {@link AsyncPools#awaitIdle} 로 그 실행기가 비기를 기다린 다음 DB 를 본다(「실행
 * 없음」도 고정 대기 없이 확인된다). 만든 행은 {@link #cleanup} 이 직접 지운다({@link WorkflowAutoStartRollbackTest} 와 같은
 * 방식).
 *
 * <p>{@link ApplicationEvents} 는 요청 스레드의 이벤트를 기록하고, 트리거 워커 스레드가 낸 이벤트도 기록될 수 있다(스레드를 가리지 않는다고 본다).
 * 그래서 누가 시작했는지는 스레드가 아니라 노드 진입의 「이미 알림 받은 사람」으로 가린다 — 담당 지정 동기 시작만 새로 더한 담당을 싣는다.
 */
@RecordApplicationEvents
@ExtendWith(OutputCaptureExtension.class)
class WorkflowTriggerTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  @Autowired WorkflowDefinitionService definitionService;
  @Autowired IssueTypeService issueTypeService;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectIssueSequenceRepository sequenceRepository;
  @Autowired ProjectService projectService;
  @Autowired ApplicationEventPublisher publisher;
  @Autowired ApplicationEvents events;

  @Autowired
  @Qualifier(WorkflowTriggerExecutorConfig.EXECUTOR)
  Executor triggerExecutor;

  private OpenScenario.Result s;
  // OPEN 프로젝트가 필요한 시험만 만든다(정리 대상).
  private OpenScenario.Result open;
  private Long agentId;
  private long aiLabel;
  private long otherLabel;
  private long bugType;

  /** 커밋된 TEAM 프로젝트(owner·member)와 라벨 AI·기타. 정의는 시험마다 따로 켠다. */
  @BeforeEach
  void seed() {
    s =
        callInTenant(
            1L,
            () ->
                OpenScenario.createTeam(
                    baseDsl, issueTypeService, issueRepository, sequenceRepository, 1L));
    callInTenant(
        1L,
        () -> {
          for (long id : List.of(s.ownerId(), s.memberId(), s.reporterId())) {
            withMembership(id);
            grantUserRole(id);
          }
          aiLabel = label("AI");
          otherLabel = label("기타");
          bugType =
              baseDsl
                  .select(ISSUE_TYPE_DEF.ID)
                  .from(ISSUE_TYPE_DEF)
                  .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(s.project().id()))
                  .and(ISSUE_TYPE_DEF.NAME.eq("BUG"))
                  .fetchSingle()
                  .value1();
          return null;
        });
  }

  /** 이 시험이 만든 행만 치운다. */
  @AfterEach
  void cleanup() {
    // 실행기에 남은 트리거 일이 행을 잡고 있으면 정리와 엇갈린다 — 먼저 비운다.
    AsyncPools.awaitIdle(triggerExecutor);
    cleanupScenario(open, null);
    cleanupScenario(s, agentId);
  }

  /** 시나리오 하나가 만든 행(실행·이슈·정의·프로젝트·사용자)을 지운다. */
  private void cleanupScenario(OpenScenario.Result s, Long agentId) {
    if (s == null) {
      return;
    }
    cleanupInTenant(
        1L,
        () -> {
          List<Long> issues =
              baseDsl
                  .select(ISSUE.ID)
                  .from(ISSUE)
                  .where(ISSUE.PROJECT_ID.eq(s.project().id()))
                  .fetch(ISSUE.ID);
          baseDsl.deleteFrom(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.in(issues)).execute();
          baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(s.project().id())).execute();
          baseDsl.deleteFrom(WORKFLOW).where(WORKFLOW.PROJECT_ID.eq(s.project().id())).execute();
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(s.project().id())).execute();
          List<Long> users =
              new ArrayList<>(List.of(s.ownerId(), s.memberId(), s.reporterId(), s.strangerId()));
          if (agentId != null) {
            users.add(agentId);
          }
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
        });
  }

  // ───────────────────────── 이슈 생성 ─────────────────────────

  @Test
  @DisplayName("이슈 생성 · 버그 — 버그 유형 이슈를 만들면 커밋 뒤 실행이 시작된다")
  void issueCreated_bugType_starts() {
    enable(def("- { on: issueCreated, type: 버그 }", typeStart()));

    long issue = createIssue(bugType, List.of(), List.of());

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("이슈 생성 · 버그 — 다른 유형 이슈는 시작 단계가 맞아도 실행이 없다")
  void issueCreated_otherType_noRun() {
    enable(def("- { on: issueCreated, type: 버그 }", typeStart()));

    long issue = createIssue(null, List.of(), List.of());

    assertThat(runCount(issue)).isZero();
  }

  @Test
  @DisplayName("이슈 생성 · AI — 만들 때 붙인 라벨로 거른다(붙인 이슈만 시작)")
  void issueCreated_labelFilter_usesLabelsAtCreate() {
    enable(def("- { on: issueCreated, label: ai }", typeStart()));

    long withLabel = createIssue(null, List.of(aiLabel), List.of());
    long without = createIssue(null, List.of(otherLabel), List.of());

    assertThat(runCount(withLabel)).isEqualTo(1);
    assertThat(runCount(without)).isZero();
  }

  @Test
  @DisplayName("담당 지정과 이슈 생성 트리거가 둘 다 맞아도 실행은 하나다(담당 지정 동기 시작이 이긴다)")
  void createWithAssignee_singleRun() {
    String yaml =
        """
        schema: genia/workflow@1
        name: 둘 다
        roles:
          worker: { members: ["%s"] }
        triggers:
          - { on: assigned }
          - { on: issueCreated }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: worker }, to: work }
          - { when: { issueType: TASK }, to: work }
        """
            .formatted(username(s.memberId()));
    enable(yaml);

    long issue = createIssue(null, List.of(), List.of(s.memberId()));

    assertThat(runCount(issue)).isEqualTo(1);
    // 담당 지정이 이겼다 — 담당 지정 동기 시작은 새로 더한 담당을 「이미 알림 받은 사람」으로 노드 진입에 싣는다(생성의 배정 알림이 이미 갔다).
    // 이슈 생성 트리거 시작은 그 집합을 비워 둔다 — 그래서 member 가 실려 있으면 담당 지정이 시작한 것이다.
    List<WorkflowNodeEntered> entered =
        events.stream(WorkflowNodeEntered.class).filter(e -> e.issueId() == issue).toList();
    assertThat(entered).hasSize(1);
    assertThat(entered.getFirst().nodeKey()).isEqualTo("work");
    assertThat(entered.getFirst().alreadyNotifiedIds()).containsExactly(s.memberId());
    // WP-2182 코드 리뷰 수정 — 담당 지정이 같은 트랜잭션에서 시작했으니(실행이 이미 있음) 생성 사건은 미룬 깨우기를 싣지 않는다.
    assertThat(events.stream(IssueCreatedEvent.class).filter(e -> e.issueId() == issue))
        .singleElement()
        .satisfies(e -> assertThat(e.wakeDeferred()).isFalse());
  }

  @Test
  @DisplayName("이슈 생성 트리거만 있는 정의 — AI 를 담당으로 넣어 만들면 실행은 하나이고, 생성 때 깨우지 않으며 노드 진입이 깨운다")
  void createWithAgentAssignee_issueCreatedOnly_wakesOnceByNodeEntry() {
    agentId =
        callInTenant(
            1L,
            () -> {
              Long id = createAgentUserWithMembership("trigger-ext-ai");
              baseDsl
                  .update(USER)
                  .set(USER.AGENT_RUNTIME, "EXTERNAL")
                  .where(USER.ID.eq(id))
                  .execute();
              projectService.addMember(
                  s.ownerId(), s.projectKey(), new AddMemberRequest(id, "MEMBER"));
              return id;
            });
    // 담당 지정 트리거가 없어 담당 지정(동기)으로는 시작하지 않는다 — 커밋 뒤 이슈 생성 트리거가 시작해 agent_task(bot) 에 들어간다.
    String yaml =
        """
        schema: genia/workflow@1
        name: 생성만
        roles:
          bot: { members: ["%s"] }
        triggers:
          - { on: issueCreated }
        nodes:
          start: { type: start }
          work: { type: agent_task, role: bot, instructions: 작업, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: work }
        """
            .formatted(username(agentId));
    enable(yaml);
    events.clear();

    long issue = createIssue(null, List.of(), List.of(agentId));

    assertThat(runCount(issue)).isEqualTo(1);
    // 생성 때의 담당 변경 이벤트는 나가되(ASSIGNED 알림) 깨우기는 꺼져 있다 — 시작은 요청 스레드가 아니라 워커가 했다.
    List<IssueAssignedEvent> assigned =
        events.stream(IssueAssignedEvent.class).filter(e -> e.issueId() == issue).toList();
    assertThat(assigned).hasSize(1);
    assertThat(assigned.getFirst().wakeAgent()).isFalse();
    // 노드 진입은 이슈 생성 트리거 시작이 냈다 — 담당 지정 시작이 아니므로 「이미 알림 받은 사람」이 비어 있다(워커 스레드라 기록되지 않았을 수도
    // 있다).
    assertThat(events.stream(WorkflowNodeEntered.class).filter(e -> e.issueId() == issue))
        .allSatisfy(e -> assertThat(e.alreadyNotifiedIds()).isEmpty());
    // AI 작업은 노드 진입이 연 하나뿐이다(생성 경로가 따로 연 「시작 전」 행이 없다).
    assertThat(agentWorkStates(issue, agentId)).containsExactly("SUBMITTED");
  }

  @Test
  @DisplayName("이슈 생성 트리거 시작이 실패하면 생성 때 미룬 AI 깨우기를 돌려준다 — 실행은 없고 AI 는 시작 전 작업과 깨우기를 받는다")
  void issueCreatedStartFails_wakesDeferredAgent(CapturedOutput output) {
    agentId =
        callInTenant(
            1L,
            () -> {
              Long id = createAgentUserWithMembership("trigger-fail-ai");
              baseDsl
                  .update(USER)
                  .set(USER.AGENT_RUNTIME, "EXTERNAL")
                  .where(USER.ID.eq(id))
                  .execute();
              projectService.addMember(
                  s.ownerId(), s.projectKey(), new AddMemberRequest(id, "MEMBER"));
              return id;
            });
    // 시작 단계(담당 역할 bot)는 맞아 생성 경로가 깨우기를 미루지만, worker 가 둘이고 AI 는 worker 가 아니라 work 노드 담당을 정할 수 없어 시작이
    // 실패한다. (유형·라벨 줄은 빈 담당으로 시작하므로 담당 역할 줄로 실패를 만든다 — WP-2186)
    String yaml =
        """
        schema: genia/workflow@1
        name: 실패 깨우기
        roles:
          bot: { members: ["%s", "%s"] }
          worker: { members: ["%s", "%s"] }
        triggers:
          - { on: issueCreated }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: bot }, to: work }
        """
            .formatted(
                username(agentId),
                username(s.ownerId()),
                username(s.ownerId()),
                username(s.memberId()));
    enable(yaml);
    events.clear();

    long issue = createIssue(null, List.of(), List.of(agentId));

    assertThat(runCount(issue)).isZero();
    assertThat(output.getAll()).contains("워크플로우 트리거 시작 실패");
    // 생성 때는 깨우기를 미뤘다(시작 전 행 없음·깨우기 꺼짐) — 그 뒤 실패를 보고 돌려줬다.
    assertThat(
            events.stream(IssueAssignedEvent.class)
                .filter(e -> e.issueId() == issue && !e.added().isEmpty()))
        .singleElement()
        .satisfies(e -> assertThat(e.wakeAgent()).isFalse());
    assertThat(agentWorkStates(issue, agentId)).containsExactly("SUBMITTED");
    assertThat(output.getAll()).contains("미룬 AI 깨우기 1 명");
  }

  @Test
  @DisplayName(
      "생성 때 깨우기를 미뤘는데 커밋 뒤 그 정의가 꺼져 실행을 만들지 못하면, 고르기를 다시 보지 않고 미룬 깨우기를 돌려준다(WP-2182 리뷰 후속)")
  void wakeDeferred_definitionDisabledBeforeWorker_stillWakes(CapturedOutput output) {
    agentId = externalAgentOnSeedIssue("trigger-defer-ai");
    long def = enable(def("- { on: issueCreated }", typeStart()));
    // 생성 경로는 이 정의를 보고 깨우기를 미뤘다 — 그 뒤(워커가 돌기 전) 정의를 껐다.
    callInTenant(
        1L,
        () -> definitionService.update(def, new UpdateWorkflowRequest(false, null), s.ownerId()));

    publishCreated(true);

    assertThat(runCount(s.issueId())).isZero();
    assertThat(agentWorkStates(s.issueId(), agentId)).containsExactly("SUBMITTED");
    assertThat(output.getAll()).contains("미룬 AI 깨우기 1 명");
  }

  @Test
  @DisplayName("깨우기를 미루지 않은 생성 사건은 실행이 없어도 깨우기를 다시 보내지 않는다(WP-2182 리뷰 후속 — 대조)")
  void notDeferred_noRun_doesNotWakeAgain() {
    agentId = externalAgentOnSeedIssue("trigger-nodefer-ai");

    publishCreated(false);

    assertThat(runCount(s.issueId())).isZero();
    assertThat(agentWorkStates(s.issueId(), agentId)).isEmpty();
  }

  @Test
  @DisplayName(
      "생성 뒤 라벨 추가가 시작한 실행이 미룬 깨우기 전에 끝났으면 다시 깨우지 않는다 — 활성 실행만 보면 두 번 깨운다(WP-2182 코드 리뷰 수정)")
  void wakeDeferred_runStartedAndEndedSinceCreate_doesNotWakeAgain(CapturedOutput output) {
    Instant createdAt = Instant.now().minusSeconds(5);
    long issue = createIssue(null, List.of(), List.of());
    agentId = externalAgentMember("trigger-ended-ai");
    assignDirectly(issue, agentId);
    // 생성 뒤 다른 사건(라벨 추가)이 실행을 만들었다 — 그 노드 진입이 이미 깨웠다고 본다.
    enable(def("- { on: labelAdded, label: AI }", typeStart()));
    putLabels(issue, List.of(aiLabel), s.ownerId());
    assertThat(runCount(issue)).isEqualTo(1);
    // 그 실행이 미룬 깨우기가 돌기 전에 끝났다(취소) — 이제 활성 실행은 없다.
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(WORKFLOW_RUN)
                .set(WORKFLOW_RUN.STATUS, "CANCELED")
                .set(WORKFLOW_RUN.ENDED_AT, OffsetDateTime.now())
                .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
                .execute());

    // 늦게 도착한 생성 사건(깨우기를 미뤘음) — 이슈 생성 트리거 정의가 없어 실행을 만들지 못한다.
    publishCreated(issue, true, createdAt);

    assertThat(agentWorkStates(issue, agentId)).isEmpty();
    assertThat(output.getAll()).doesNotContain("미룬 AI 깨우기");
  }

  @Test
  @DisplayName("실제 생성 경로 — 이슈 생성 트리거를 보고 미룬 깨우기를 사건에 싣고, 워커 전에 정의를 끄면 깨우기가 돌아온다(WP-2182 코드 리뷰 수정)")
  void createPath_deferredByIssueCreatedTrigger_definitionDisabledBeforeWorker_wakes(
      CapturedOutput output) throws InterruptedException {
    agentId = externalAgentMember("trigger-path-ai");
    String yaml =
        """
        schema: genia/workflow@1
        name: 생성 경로
        roles:
          bot: { members: ["%s"] }
        triggers:
          - { on: issueCreated }
        nodes:
          start: { type: start }
          work: { type: agent_task, role: bot, instructions: 작업, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: work }
        """
            .formatted(username(agentId));
    long def = enable(yaml);
    events.clear();

    long issue;
    Runnable resume = pauseTriggerExecutor();
    try {
      issue = createIssueWithoutAwait(List.of(agentId));
      // 커밋은 끝났고 트리거 일은 큐에서 기다린다 — 그 사이 정의를 끈다.
      callInTenant(
          1L,
          () -> definitionService.update(def, new UpdateWorkflowRequest(false, null), s.ownerId()));
    } finally {
      resume.run();
    }
    AsyncPools.awaitIdle(triggerExecutor);

    // 생성 경로(IssueService.finishCreate)는 이슈 생성 트리거를 보고 깨우기를 미뤘고 그 판정을 사건에 실었다.
    assertThat(events.stream(IssueCreatedEvent.class).filter(e -> e.issueId() == issue))
        .singleElement()
        .satisfies(e -> assertThat(e.wakeDeferred()).isTrue());
    assertThat(runCount(issue)).isZero();
    assertThat(agentWorkStates(issue, agentId)).containsExactly("SUBMITTED");
    assertThat(output.getAll()).contains("미룬 AI 깨우기 1 명");
  }

  // ───────────────────────── 라벨 추가 ─────────────────────────

  @Test
  @DisplayName("라벨 추가 · AI — 라벨을 붙이면 시작된다(이름은 대소문자 무시)")
  void labelAdded_matchingLabel_starts() {
    enable(def("- { on: labelAdded, label: ai }", typeStart()));
    long issue = createIssue(null, List.of(), List.of());
    assertThat(runCount(issue)).isZero();

    putLabels(issue, List.of(aiLabel), s.ownerId());

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("라벨 추가 · AI — 다른 라벨을 붙이면 실행이 없다")
  void labelAdded_otherLabel_noRun() {
    enable(def("- { on: labelAdded, label: AI }", typeStart()));
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(otherLabel), s.ownerId());

    assertThat(runCount(issue)).isZero();
  }

  // ───────────────────────── 라벨 ID 로 맞추기(WP-2225) ─────────────────────────

  /** 라벨 Queue 로 시작하는 줄 — 트리거·시작 줄 모두 라벨 이름으로 쓴 정의가 게시 때 ID 로 이어진다. */
  private static String queueStart() {
    return "- { when: { issueLabel: Queue }, to: work }";
  }

  /** 라벨 이름을 바꾼다. */
  private void renameLabel(long id, String name) {
    callInTenant(
        1L,
        () -> {
          baseDsl.update(LABEL).set(LABEL.NAME, name).where(LABEL.ID.eq(id)).execute();
          return null;
        });
  }

  @Test
  @DisplayName("라벨 추가 · 게시한 라벨의 이름이 바뀌어도 그 라벨을 붙이면 시작된다")
  void labelAdded_renamedPublishedLabel_starts() {
    long queue = label("Queue");
    enable(def("- { on: labelAdded, label: Queue }", queueStart()));
    renameLabel(queue, "Moved");
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(queue), s.ownerId());

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("라벨 추가 · 원래 라벨 이름을 바꾸고 같은 이름으로 새로 만든 라벨은 시작하지 않는다")
  void labelAdded_recreatedSameName_noRun() {
    long queue = label("Queue");
    // 시작 줄이 라벨을 보면 그 줄만으로 거절돼 트리거 판정을 가릴 수 있어, 라벨을 안 보는 시작 줄로 트리거 자체를 검증한다(WP-2225).
    enable(def("- { on: labelAdded, label: Queue }", typeStart()));
    renameLabel(queue, "Moved");
    long recreated = label("Queue");
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(recreated), s.ownerId());

    assertThat(runCount(issue)).isZero();
  }

  @Test
  @DisplayName("라벨 추가 · 라벨 ID 없는 옛 게시본은 이름으로 맞춘다")
  void labelAdded_legacyPublishedWithoutLabelId_matchesByName() {
    long queue = label("Queue");
    enable(def("- { on: labelAdded, label: Queue }", queueStart()));
    // 옛 게시본 흉내 — 게시본 모델 JSON 의 트리거에서 labelId 키를 지운다.
    callInTenant(
        1L,
        () -> {
          baseDsl.execute(
              "update workflow_version set model = jsonb_set(model, '{triggers}',"
                  + " (select jsonb_agg(e - 'labelId') from jsonb_array_elements(model->'triggers') e))"
                  + " where workflow_id in (select id from workflow where project_id = ?)",
              s.project().id());
          return null;
        });
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(queue), s.ownerId());

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("라벨 추가 · 라벨 둘을 한 번에 붙이고 하나만 트리거 라벨이면 시작된다")
  void labelAdded_multipleLabels_oneMatches_starts() {
    long queue = label("Queue");
    enable(def("- { on: labelAdded, label: Queue }", queueStart()));
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(otherLabel, queue), s.ownerId());

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("이슈 생성 · 라벨 거르기 — 게시한 라벨의 이름이 바뀌어도 그 라벨을 달아 만들면 시작된다")
  void issueCreated_labelFilter_renamedLabel_starts() {
    long queue = label("Queue");
    enable(def("- { on: issueCreated, label: Queue }", queueStart()));
    renameLabel(queue, "Moved");

    long issue = createIssue(null, List.of(queue), List.of());

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("실행 중에 라벨을 떼었다 다시 붙여도 새 실행이 생기지 않는다")
  void activeRun_skipsTrigger() {
    enable(def("- { on: labelAdded, label: AI }", typeStart()));
    long issue = createIssue(null, List.of(), List.of());
    putLabels(issue, List.of(aiLabel), s.ownerId());

    putLabels(issue, List.of(), s.ownerId());
    putLabels(issue, List.of(aiLabel), s.ownerId());

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("트리거는 맞지만 시작 단계가 맞지 않으면 조용히 실행이 없다(라벨은 붙는다)")
  void startStepNoMatch_silentlyNoRun() {
    enable(def("- { on: labelAdded, label: AI }", "- { when: { issueType: 버그 }, to: work }"));
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(aiLabel), s.ownerId());

    assertThat(runCount(issue)).isZero();
    assertThat(labels(issue)).containsExactly(aiLabel);
  }

  @Test
  @DisplayName("시작이 배정 규칙으로 실패해도 이슈 생성·라벨은 커밋된 채 남는다")
  void startFailure_doesNotRollbackIssueChange(CapturedOutput output) {
    // 담당 역할 줄의 매치한 사람(owner)이 work 노드 역할(worker 둘) 밖이라 담당을 정할 수 없어(ASSIGNEE_REQUIRED) 시작이 실패한다.
    // (유형·라벨 줄은 이제 빈 담당으로 시작하므로 담당 역할 줄로 실패를 만든다 — WP-2186)
    String yaml =
        """
        schema: genia/workflow@1
        name: 실패
        roles:
          boss: { members: ["%s", "%s"] }
          worker: { members: ["%s", "%s"] }
        triggers:
          - { on: issueCreated }
          - { on: labelAdded, label: AI }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: boss }, to: work }
        """
            .formatted(
                username(s.ownerId()),
                username(s.memberId()),
                username(s.memberId()),
                username(s.reporterId()));
    // worker 에 든 reporter 는 프로젝트 구성원이어야 게시할 수 있다.
    callInTenant(
        1L,
        () ->
            projectService.addMember(
                s.ownerId(), s.projectKey(), new AddMemberRequest(s.reporterId(), "MEMBER")));
    enable(yaml);

    long issue = createIssue(null, List.of(), List.of(s.ownerId()));
    putLabels(issue, List.of(aiLabel), s.ownerId());

    assertThat(issueExists(issue)).isTrue();
    assertThat(labels(issue)).containsExactly(aiLabel);
    assertThat(runCount(issue)).isZero();
    // 대조 — 트리거가 실제로 시작을 시도했다가 실패했다(아예 돌지 않아 0 인 것이 아니다). 이슈 생성·라벨 추가 둘 다.
    assertThat(output.getAll())
        .contains("워크플로우 트리거 시작 실패")
        .contains("트리거 issueCreated")
        .contains("트리거 labelAdded");
  }

  @Test
  @DisplayName("라벨 추가 · 라벨 줄 — 역할 구성원이 둘이고 담당이 없어도 빈 담당으로 시작한다")
  void labelAdded_manyMembersNoAssignee_startsWithEmptyNode() {
    String yaml =
        """
        schema: genia/workflow@1
        name: 빈 담당
        roles:
          worker: { members: ["%s", "%s"] }
        triggers:
          - { on: labelAdded, label: AI }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { issueLabel: AI }, to: work }
        """
            .formatted(username(s.ownerId()), username(s.memberId()));
    enable(yaml);
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(aiLabel), s.ownerId());

    assertThat(runCount(issue)).isEqualTo(1);
    Long[] nodeAssignees =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(NODE_RUN.ASSIGNEE_IDS)
                    .from(NODE_RUN)
                    .join(WORKFLOW_RUN)
                    .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
                    .and(NODE_RUN.NODE_KEY.eq("work"))
                    .fetchSingle()
                    .value1());
    assertThat(nodeAssignees).isEmpty();
    assertThat(
            callInTenant(
                1L, () -> baseDsl.fetchCount(ISSUE_ASSIGNEE, ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))))
        .isZero();
  }

  @Test
  @DisplayName("꺼진 정의·게시되지 않은 정의의 트리거는 무시한다")
  void disabledOrUnpublished_ignored() {
    // 게시했지만 끈 정의
    callInTenant(
        1L,
        () -> {
          long id =
              definitionService
                  .create(
                      s.project().id(),
                      new CreateWorkflowRequest(
                          "꺼짐 " + UUID.randomUUID(),
                          def("- { on: labelAdded, label: AI }", typeStart())),
                      s.ownerId())
                  .id();
          definitionService.publish(id, null, false, s.ownerId());
          // 게시만 한 초안(게시 안 함)
          definitionService.create(
              s.project().id(),
              new CreateWorkflowRequest(
                  "초안 " + UUID.randomUUID(), def("- { on: labelAdded, label: AI }", typeStart())),
              s.ownerId());
          return null;
        });
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(aiLabel), s.ownerId());

    assertThat(runCount(issue)).isZero();
  }

  @Test
  @DisplayName("AI 구성원이 라벨을 붙여도 라벨 추가 트리거로 시작된다")
  void agentActor_alsoTriggers() {
    agentId =
        callInTenant(
            1L,
            () -> {
              Long id = createAgentUserWithMembership("trigger-ai");
              projectService.addMember(
                  s.ownerId(), s.projectKey(), new AddMemberRequest(id, "MEMBER"));
              return id;
            });
    enable(def("- { on: labelAdded, label: AI }", typeStart()));
    long issue = createIssue(null, List.of(), List.of());

    putLabels(issue, List.of(aiLabel), agentId);

    assertThat(runCount(issue)).isEqualTo(1);
  }

  // ───────────────────────── 상태 변경 ─────────────────────────

  @Test
  @DisplayName("상태 변경 · 진행 중 — 그 상태로 바꾸면 시작된다")
  void statusChanged_matchingStatus_starts() {
    enable(def("- { on: statusChanged, status: 진행 중 }", typeStart()));
    long issue = createIssue(null, List.of(), List.of());

    patchStatus(issue, "진행 중");

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("상태 변경 · 완료 — 닫힌 이슈는 트리거가 맞아도 시작하지 않는다")
  void closedIssue_ignored() {
    enable(def("- { on: statusChanged, status: 완료 }", typeStart()));
    long issue = createIssue(null, List.of(), List.of());

    patchStatus(issue, "완료");

    assertThat(runCount(issue)).isZero();
  }

  @Test
  @DisplayName("연동이 낸 상태 변경(actorLabel 있음)은 상태 변경 트리거를 시작하지 않고, 사람 판(null)은 시작한다")
  void statusChanged_withActorLabel_skipped() {
    enable(def("- { on: statusChanged, status: 진행 중 }", typeStart()));
    long labeled = createIssue(null, List.of(), List.of());
    long plain = createIssue(null, List.of(), List.of());

    for (var pair : List.of(Map.entry(labeled, "GitHub 연동"), Map.entry(plain, ""))) {
      long issue = pair.getKey();
      String label = pair.getValue().isEmpty() ? null : pair.getValue();
      callInTenant(
          1L,
          () -> {
            publisher.publishEvent(
                new IssueStatusChangedEvent(
                    issue,
                    s.projectKey(),
                    s.projectKey() + "-" + number(issue),
                    "트리거 이슈",
                    null,
                    List.of(),
                    "TODO",
                    "IN_PROGRESS",
                    "할 일",
                    "진행 중",
                    Instant.now(),
                    label));
            return null;
          });
    }
    AsyncPools.awaitIdle(triggerExecutor);

    assertThat(runCount(labeled)).isZero();
    assertThat(runCount(plain)).isEqualTo(1);
  }

  // ───────────────────────── 경합·권한 ─────────────────────────

  @Test
  @DisplayName("같은 이슈의 라벨 추가·상태 변경이 잇달아 와 동시에 돌아도 실행은 하나다")
  void twoEvents_backToBack_singleRun() {
    String yaml =
        def(
            "- { on: labelAdded, label: AI }\n  - { on: statusChanged, status: 진행 중 }",
            typeStart());
    enable(yaml);
    long issue = createIssue(null, List.of(), List.of());

    // 한 트랜잭션에서 두 사건을 낸다 — 커밋 뒤 두 일이 실행기의 두 스레드에서 함께 돈다.
    callInTenant(
        1L,
        () -> {
          publisher.publishEvent(
              new IssueLabelsAddedEvent(
                  issue, s.project().id(), Map.of(aiLabel, "AI"), s.ownerId()));
          publisher.publishEvent(
              new IssueStatusChangedEvent(
                  issue,
                  s.projectKey(),
                  s.projectKey() + "-" + number(issue),
                  "트리거 이슈",
                  null,
                  List.of(),
                  "TODO",
                  "IN_PROGRESS",
                  "할 일",
                  "진행 중",
                  Instant.now()));
          return null;
        });
    AsyncPools.awaitIdle(triggerExecutor);

    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("트리거 시작은 시스템 시작 — OPEN 프로젝트 비구성원 보고자가 만든 이슈도 이슈 생성 트리거로 시작된다")
  void issueCreated_nonMemberReporterInOpenProject_starts() {
    open =
        callInTenant(
            1L,
            () -> {
              var r =
                  OpenScenario.create(
                      baseDsl, issueTypeService, issueRepository, sequenceRepository, 1L);
              for (long id : List.of(r.ownerId(), r.memberId(), r.reporterId())) {
                withMembership(id);
                grantUserRole(id);
              }
              return r;
            });
    enable(open, def(open, "- { on: issueCreated }", typeStart()));
    // 시드 이슈는 비구성원 reporter 가 만든 것 — 그 사람이 낸 생성 사건을 그대로 흉내 낸다(REST 생성은 구성원만 된다).
    UserSummary reporter =
        new UserSummary(open.reporterId(), username(open.reporterId()), "r", "HUMAN");
    callInTenant(
        1L,
        () -> {
          publisher.publishEvent(
              new IssueCreatedEvent(
                  open.issueId(),
                  open.projectKey(),
                  open.projectKey() + "-" + open.issueNumber(),
                  "접수 문의",
                  "TODO",
                  "MID",
                  reporter,
                  List.of(),
                  Instant.now(),
                  false));
          return null;
        });
    AsyncPools.awaitIdle(triggerExecutor);

    assertThat(runCount(open.issueId())).isEqualTo(1);
    long startedBy =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(WORKFLOW_RUN.STARTED_BY)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(open.issueId()))
                    .fetchSingle()
                    .value1());
    assertThat(startedBy).isEqualTo(open.reporterId());
  }

  // ───────────────────────── 도우미 ─────────────────────────

  /** 외부 실행 AI 구성원을 만들어 시드 이슈의 담당으로 넣는다(생성 경로를 거치지 않아 「시작 전」 작업·깨우기는 없다). */
  private Long externalAgentOnSeedIssue(String name) {
    Long id = externalAgentMember(name);
    assignDirectly(s.issueId(), id);
    return id;
  }

  /** 외부 실행(EXTERNAL) AI 사용자를 만들어 프로젝트 구성원으로 넣는다. */
  private Long externalAgentMember(String name) {
    return callInTenant(
        1L,
        () -> {
          Long id = createAgentUserWithMembership(name);
          baseDsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
          projectService.addMember(s.ownerId(), s.projectKey(), new AddMemberRequest(id, "MEMBER"));
          return id;
        });
  }

  /** 담당 행만 직접 넣는다 — 담당 변경 사건·「시작 전」 작업·깨우기 없이. */
  private void assignDirectly(long issue, long userId) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(ISSUE_ASSIGNEE)
                .set(ISSUE_ASSIGNEE.ISSUE_ID, issue)
                .set(ISSUE_ASSIGNEE.USER_ID, userId)
                .set(ISSUE_ASSIGNEE.ASSIGNED_BY, s.ownerId())
                .execute());
  }

  /** 시드 이슈의 생성 사건을 낸다 — 담당은 agentId, 깨우기를 미뤘는지는 인자로. 커밋 뒤 트리거 워커가 끝날 때까지 기다린다. */
  private void publishCreated(boolean wakeDeferred) {
    publishCreated(s.issueId(), wakeDeferred, Instant.now());
  }

  /** {@link #publishCreated(boolean)} 를 주어진 이슈·생성 시각으로. */
  private void publishCreated(long issue, boolean wakeDeferred, Instant occurredAt) {
    UserSummary owner = new UserSummary(s.ownerId(), username(s.ownerId()), "o", "HUMAN");
    UserSummary agent = new UserSummary(agentId, username(agentId), "a", "AGENT");
    callInTenant(
        1L,
        () -> {
          publisher.publishEvent(
              new IssueCreatedEvent(
                  issue,
                  s.projectKey(),
                  s.projectKey() + "-" + number(issue),
                  "트리거 이슈",
                  "TODO",
                  "MID",
                  owner,
                  List.of(agent),
                  occurredAt,
                  wakeDeferred));
          return null;
        });
    AsyncPools.awaitIdle(triggerExecutor);
  }

  /** 유형이 버그이거나 TASK 면 work 로 가는 시작 단계. */
  private static String typeStart() {
    return "- { when: { issueType: 버그 }, to: work }\n  - { when: { issueType: TASK }, to: work }";
  }

  /** member 한 명이 worker 인 정의 YAML — 트리거 줄과 시작 단계 줄을 받는다. */
  private String def(String triggerLine, String startLines) {
    return def(s, triggerLine, startLines);
  }

  /** {@link #def(String, String)} 를 주어진 시나리오의 member 로. */
  private String def(OpenScenario.Result s, String triggerLine, String startLines) {
    return """
        schema: genia/workflow@1
        name: 트리거
        roles:
          worker: { members: ["%s"] }
        triggers:
          %s
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          %s
        """
        .formatted(username(s.memberId()), triggerLine, startLines);
  }

  /** 정의를 만들어 게시하고 켠다. */
  private long enable(String yaml) {
    return enable(s, yaml);
  }

  /** {@link #enable(String)} 를 주어진 시나리오의 프로젝트에. */
  private long enable(OpenScenario.Result s, String yaml) {
    long wf = enableUnseeded(s, yaml);
    // 정의의 members 를 담당 지정표로 옮긴다(시험용 다리, WP-2230).
    WorkflowYamlAssignmentSeedConfig.seed(baseDsl, wf, yaml);
    return wf;
  }

  private long enableUnseeded(OpenScenario.Result s, String yaml) {
    return callInTenant(
        1L,
        () -> {
          long id =
              definitionService
                  .create(
                      s.project().id(),
                      new CreateWorkflowRequest("트리거 " + UUID.randomUUID(), yaml),
                      s.ownerId())
                  .id();
          definitionService.publish(id, null, false, s.ownerId());
          definitionService.update(id, new UpdateWorkflowRequest(true, null), s.ownerId());
          return id;
        });
  }

  private long label(String name) {
    return baseDsl
        .insertInto(LABEL)
        .set(LABEL.PROJECT_ID, s.project().id())
        .set(LABEL.NAME, name)
        .set(LABEL.COLOR_TOKEN, "blue")
        .returning(LABEL.ID)
        .fetchOne()
        .getId();
  }

  /** owner 가 REST 로 이슈를 만든다 — typeId 가 null 이면 TASK. */
  private long createIssue(Long typeId, List<Long> labelIds, List<Long> assigneeIds) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", "트리거 이슈");
    if (typeId != null) {
      body.put("typeId", typeId);
    }
    body.put("labelIds", labelIds);
    body.put("assigneeIds", assigneeIds);
    JsonNode created =
        send(post(API + "/projects/" + s.projectKey() + "/issues"), body, s.ownerId());
    return created.get("id").asLong();
  }

  /** owner 가 REST 로 TASK 이슈를 만들되 트리거 실행기를 기다리지 않는다(실행기를 멈춰 둔 시험용). */
  private long createIssueWithoutAwait(List<Long> assigneeIds) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", "트리거 이슈");
    body.put("labelIds", List.of());
    body.put("assigneeIds", assigneeIds);
    JsonNode created =
        send(post(API + "/projects/" + s.projectKey() + "/issues"), body, s.ownerId(), false);
    return created.get("id").asLong();
  }

  /**
   * 트리거 실행기의 일꾼을 모두 붙잡아 둔다 — 돌려받은 것을 부르면 놓아준다. 그동안 넘어온 트리거 일은 큐에서 기다리므로 「커밋 뒤, 워커 전」에 할 일(정의 끄기)을
   * 끼워 넣을 수 있다. 지금 살아 있는 일꾼 수(코어 이상)만큼 막는 일을 넣고 모두 시작할 때까지 기다린다.
   */
  private Runnable pauseTriggerExecutor() throws InterruptedException {
    ThreadPoolTaskExecutor pool = (ThreadPoolTaskExecutor) triggerExecutor;
    int workers = Math.max(pool.getCorePoolSize(), pool.getPoolSize());
    CountDownLatch started = new CountDownLatch(workers);
    CountDownLatch release = new CountDownLatch(1);
    for (int i = 0; i < workers; i++) {
      pool.execute(
          () -> {
            started.countDown();
            try {
              release.await(30, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
              Thread.currentThread().interrupt();
            }
          });
    }
    assertThat(started.await(10, TimeUnit.SECONDS)).as("트리거 일꾼을 모두 붙잡지 못함").isTrue();
    return release::countDown;
  }

  private void putLabels(long issue, List<Long> labelIds, long caller) {
    send(
        put(API + "/projects/" + s.projectKey() + "/issues/" + number(issue) + "/labels"),
        Map.of("labelIds", labelIds),
        caller);
  }

  private void patchStatus(long issue, String statusName) {
    send(
        patch(API + "/projects/" + s.projectKey() + "/issues/" + number(issue) + "/status"),
        Map.of("statusName", statusName),
        s.ownerId());
  }

  /** 요청을 보내고 2xx 인지 확인한다 — 리스너는 커밋 직후 이 요청 스레드에서 이미 돌았다. */
  private JsonNode send(MockHttpServletRequestBuilder req, Object body, long caller) {
    return send(req, body, caller, true);
  }

  /**
   * {@link #send(MockHttpServletRequestBuilder, Object, long)} — awaitWorker 가 거짓이면 트리거 실행기를 기다리지
   * 않는다(실행기를 멈춰 둔 시험이 워커 전에 할 일을 끼워 넣을 때).
   */
  private JsonNode send(
      MockHttpServletRequestBuilder req, Object body, long caller, boolean awaitWorker) {
    try {
      req.contentType(MediaType.APPLICATION_JSON)
          .content(om.writeValueAsString(body))
          .header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isBetween(200, 204);
      // 커밋 콜백이 넘긴 트리거 일이 끝날 때까지 — 그 뒤에 DB 를 본다.
      if (awaitWorker) {
        AsyncPools.awaitIdle(triggerExecutor);
      }
      return text.isBlank() ? null : om.readTree(text);
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.clear();
    }
  }

  private int number(long issue) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(ISSUE.NUMBER)
                .from(ISSUE)
                .where(ISSUE.ID.eq(issue))
                .fetchSingle()
                .value1());
  }

  private int runCount(long issue) {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.eq(issue)));
  }

  /** 이 이슈에서 그 사람의 AI 작업 상태들(활성·종료 모두). */
  private List<String> agentWorkStates(long issue, long worker) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(AGENT_WORK.STATE)
                .from(AGENT_WORK)
                .where(AGENT_WORK.ISSUE_ID.eq(issue))
                .and(AGENT_WORK.WORKER_ID.eq(worker))
                .fetch(AGENT_WORK.STATE));
  }

  private boolean issueExists(long issue) {
    return callInTenant(1L, () -> baseDsl.fetchExists(ISSUE, ISSUE.ID.eq(issue)));
  }

  private List<Long> labels(long issue) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(ISSUE_LABEL.LABEL_ID)
                .from(ISSUE_LABEL)
                .where(ISSUE_LABEL.ISSUE_ID.eq(issue))
                .fetch(ISSUE_LABEL.LABEL_ID));
  }

  private String username(long id) {
    return callInTenant(
        1L,
        () ->
            baseDsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(id)).fetchSingle().value1());
  }
}
