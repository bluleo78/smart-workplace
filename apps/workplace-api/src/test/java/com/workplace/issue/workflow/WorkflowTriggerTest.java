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
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executor;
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
              new IssueLabelsAddedEvent(issue, s.project().id(), List.of("AI"), s.ownerId()));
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
                  Instant.now()));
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
    try {
      req.contentType(MediaType.APPLICATION_JSON)
          .content(om.writeValueAsString(body))
          .header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isBetween(200, 204);
      // 커밋 콜백이 넘긴 트리거 일이 끝날 때까지 — 그 뒤에 DB 를 본다.
      AsyncPools.awaitIdle(triggerExecutor);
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
