package com.workplace.issue.service;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AGENT_WORK_EVENT;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doReturn;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.issue.dto.AgentWorkPatch;
import com.workplace.issue.dto.AgentWorkView;
import com.workplace.issue.exception.AgentWorkIssueClosedException;
import com.workplace.issue.outbound.AgentToolWriteEvent;
import com.workplace.issue.outbound.IssueHumanReplyPosted;
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.repository.AgentWorkRepository.AgentWorkRow;
import com.workplace.issue.repository.AgentWorkRepository.InsertOutcome;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.AgentRuntime;
import com.workplace.user.outbound.AgentRuntimeChanged;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;

/** AgentWorkService 통합 테스트(WP-377) — 보고 생성/갱신·급한 순 정렬과 무소식·사람 응답 복귀·일괄 종료. */
@Transactional
@RecordApplicationEvents
class AgentWorkServiceTest extends IntegrationTestBase {

  @Autowired AgentWorkService service;
  // 스파이 — 평소엔 실제 저장소로 위임하고, 충돌 직후 종료 경합 테스트에서만 insertOutcome 결과를 바꾼다.
  @Autowired AgentWorkRepository repo;
  @Autowired DSLContext dsl;
  @Autowired ApplicationEvents events;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectService projectService;
  @Autowired IssueAssigneeRepository assigneeRepository;

  long humanId;
  long agentId;
  long issueId;

  /** 사람·AI 구성원과 프로젝트의 이슈 1건을 만든다. */
  @BeforeEach
  void setUp() {
    humanId = TestFixtures.createHuman(dsl);
    agentId = TestFixtures.createAgentNoToken(dsl);
    String key = uniqueProjectKey("W");
    var project = projectService.create(humanId, new CreateProjectRequest(key, "PW-" + key, "x"));
    issueId =
        IssueSeeds.insert(
                issueRepository, baseDsl, project.id(), 1, "i1", null, "MID", null, humanId)
            .id();
  }

  /** 상태(와 도구)만 정해 진행 중 작업을 만들고 행만 돌려준다(충돌이면 기존 행) — note·진행률·단계·다음 실행 시각은 비운다. */
  private Optional<AgentWorkRow> insert(long issue, long worker, String tool, String state) {
    return repo.insertOutcome(issue, worker, tool, state, null, null, null, null, null)
        .map(InsertOutcome::row);
  }

  @Test
  void startOrUpdate_없으면_WORKING_생성_있으면_보낸필드만() {
    var v = service.startOrUpdate(issueId, humanId, "claude-code", AgentWorkPatch.empty());
    assertThat(v.state()).isEqualTo("WORKING");
    var v2 =
        service.startOrUpdate(
            issueId,
            humanId,
            "cursor",
            new AgentWorkPatch(null, "REVIEW", "PR 올림", false, 100, null, null));
    assertThat(v2.state()).isEqualTo("REVIEW");
    assertThat(v2.tool()).isEqualTo("cursor");
    assertThat(v2.note()).isEqualTo("PR 올림");
  }

  /** NEXT_RUN_AT 을 작업자 행에 직접 심는다(DB 시계 기준 과거 시각 재현용). */
  private void setNextRunAt(long workerId, OffsetDateTime at) {
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.NEXT_RUN_AT, at)
        .where(AGENT_WORK.WORKER_ID.eq(workerId))
        .execute();
  }

  /**
   * WP-450: 다음 회차 대기(SCHEDULED)는 예정 시각이 2시간 넘게 지났을 때만 overdue — 미래·최근·시각 없음은 아니고 stale 은 항상 아니다.
   */
  @Test
  void viewsByIssueIds_SCHEDULED_예정시각이_2시간_넘게_지나면_overdue() {
    service.startOrUpdate(
        issueId,
        humanId,
        "claude-code",
        AgentWorkPatch.empty()
            .withState("SCHEDULED")
            .withNextRunAt(Instant.now().plusSeconds(3600)));
    service.startOrUpdate(
        issueId, agentId, "claude-code", AgentWorkPatch.empty().withState("SCHEDULED"));

    // 미래 예정 + 시각 없음 — 둘 다 overdue 아님(시각 없음은 updated_at 이 오래돼도 아니다).
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.UPDATED_AT, OffsetDateTime.now().minusHours(5))
        .where(AGENT_WORK.WORKER_ID.eq(agentId))
        .execute();
    assertThat(service.viewsByIssueIds(List.of(issueId)).get(issueId))
        .extracting(AgentWorkView::overdue)
        .containsOnly(false);

    // 예정 시각이 1시간 전 — 아직 아님, 3시간 전 — overdue.
    setNextRunAt(humanId, OffsetDateTime.now().minusHours(1));
    assertThat(service.viewsByIssueIds(List.of(issueId)).get(issueId))
        .extracting(AgentWorkView::overdue)
        .containsOnly(false);
    setNextRunAt(humanId, OffsetDateTime.now().minusHours(3));
    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list)
        .filteredOn(AgentWorkView::overdue)
        .extracting(v -> v.worker().id())
        .containsExactly(humanId);
    assertThat(list).extracting(AgentWorkView::stale).containsOnly(false);
  }

  /** SUBMITTED 행의 updated_at 을 DB 시계 기준 {@code interval} 전으로 돌린다 — 2시간 경계를 JVM 시계 차이 없이 재현한다. */
  private void setUpdatedAtAgo(long workerId, String interval) {
    dsl.execute(
        "update agent_work set updated_at = now() - ?::interval where issue_id = ? and worker_id = ?",
        interval,
        issueId,
        workerId);
  }

  /**
   * WP-3006: 작업 예정(SUBMITTED)이 2시간 넘게 시작 보고 없이 머문 행만 unreported — 담당자로 지정만 되고 AI 가 일을 시작하지 못한 상태.
   * stale(작업 중 무소식)과는 다른 신호라 stale 은 계속 false 다.
   */
  @Test
  void viewsByIssueIds_작업예정_2시간넘으면_unreported_WP3006() {
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(agentId)).execute();
    insert(issueId, agentId, null, "SUBMITTED");

    setUpdatedAtAgo(agentId, "2 hours 1 minute");
    var over = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(over).hasSize(1);
    assertThat(over.get(0).unreported()).isTrue();
    assertThat(over.get(0).stale()).isFalse();

    setUpdatedAtAgo(agentId, "1 hour 59 minutes");
    var under = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(under.get(0).unreported()).isFalse();
  }

  /** WP-3006: 내부(INTERNAL) AI 의 작업 예정은 슬롯을 기다리는 게 정상이라 2시간이 넘어도 unreported 가 아니다. */
  @Test
  void viewsByIssueIds_내부AI_작업예정은_unreported_아님_WP3006() {
    // createAgentNoToken 의 기본 실행 방식은 INTERNAL.
    insert(issueId, agentId, null, "SUBMITTED");
    setUpdatedAtAgo(agentId, "2 hours 1 minute");

    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list).hasSize(1);
    assertThat(list.get(0).unreported()).isFalse();
  }

  /** WP-3006: 외부 AI 라도 「새 작업 받기」 를 끈(accept_new_work=false) AI 는 일부러 시작하지 않으므로 unreported 가 아니다. */
  @Test
  void viewsByIssueIds_받기꺼진_외부AI_작업예정은_unreported_아님_WP3006() {
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(agentId)).execute();
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, agentId)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, "RUN")
        .set(AGENT_RUNTIME_SETTING.PHASE, "RUNNING")
        .set(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK, false)
        .set(AGENT_RUNTIME_SETTING.CONFIG, JSONB.valueOf("{\"model\":\"opus\"}"))
        .execute();
    insert(issueId, agentId, null, "SUBMITTED");
    setUpdatedAtAgo(agentId, "2 hours 1 minute");

    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list.get(0).unreported()).isFalse();
  }

  /** WP-3006: 사람 작업자만 있는 이슈는 오프라인 조회 없이도 뷰가 나오고 workerOffline 은 false 다. */
  @Test
  void viewsByIssueIds_사람작업자만_workerOffline_false_WP3006() {
    insert(issueId, humanId, "claude-code", "WORKING");

    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list).hasSize(1);
    assertThat(list.get(0).workerOffline()).isFalse();
  }

  /** WP-3006: 작업 중(WORKING)은 오래 조용해도 unreported 가 아니다 — 그건 stale 의 몫이다. */
  @Test
  void viewsByIssueIds_작업중은_unreported_아님_WP3006() {
    insert(issueId, agentId, "claude-code", "WORKING");
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.UPDATED_AT, OffsetDateTime.now().minusHours(3))
        .where(AGENT_WORK.WORKER_ID.eq(agentId))
        .execute();

    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list.get(0).unreported()).isFalse();
    assertThat(list.get(0).stale()).isTrue();
  }

  /** WP-3006: 종료 작업(endedViewsByIds)은 updated_at 이 오래돼도 unreported 가 아니다. */
  @Test
  void endedViewsByIds_는_unreported_아님_WP3006() {
    var row = insert(issueId, agentId, null, "SUBMITTED").orElseThrow();
    setUpdatedAtAgo(agentId, "3 hours");
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, "CANCELED")
        .set(AGENT_WORK.ENDED_AT, OffsetDateTime.now().minusHours(1))
        .where(AGENT_WORK.ID.eq(row.id()))
        .execute();

    var ended = service.endedViewsByIds(List.of(row.id())).get(issueId);
    assertThat(ended).isNotNull();
    assertThat(ended.unreported()).isFalse();
  }

  /** WP-2689: 보고가 끊긴 기록은 순위가 높아도 살아 있는 기록 뒤 — 대표(첫 건)가 멈춘 작업에 가려지지 않는다. */
  @Test
  void viewsByIssueIds_끊긴_기록은_살아있는_기록_뒤로_WP2689() {
    service.startOrUpdate(issueId, humanId, "claude-code", AgentWorkPatch.empty());
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "SCHEDULED", "예정", false, null, null, null));
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.UPDATED_AT, OffsetDateTime.now().minusHours(3))
        .where(AGENT_WORK.WORKER_ID.eq(humanId))
        .execute();
    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list).extracting(AgentWorkView::state).containsExactly("SCHEDULED", "WORKING");
    assertThat(list.get(1).stale()).isTrue();

    // 끊긴 WORKING 하나뿐이면 그 기록이 대표다.
    dsl.deleteFrom(AGENT_WORK).where(AGENT_WORK.WORKER_ID.eq(agentId)).execute();
    var only = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(only).hasSize(1);
    assertThat(only.get(0).stale()).isTrue();
  }

  @Test
  void viewsByIssueIds_급한순_정렬과_무소식() {
    service.startOrUpdate(issueId, humanId, "claude-code", AgentWorkPatch.empty());
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "INPUT_REQUIRED", "질문", false, null, null, null));
    // 사람 작업을 3시간 전으로 — 무소식
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.UPDATED_AT, OffsetDateTime.now().minusHours(3))
        .where(AGENT_WORK.WORKER_ID.eq(humanId))
        .execute();
    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list).extracting(AgentWorkView::state).containsExactly("INPUT_REQUIRED", "WORKING");
    assertThat(list.get(1).stale()).isTrue();
    assertThat(list.get(0).stale()).isFalse(); // INPUT_REQUIRED 은 무소식 경고 없음
  }

  @Test
  void onHumanReply_는_AI구성원_답변필요를_작업중으로() {
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "INPUT_REQUIRED", null, false, null, null, null));
    service.onHumanReply(new IssueHumanReplyPosted(issueId));
    assertThat(repo.findActive(issueId, agentId).orElseThrow().state()).isEqualTo("WORKING");
  }

  /** INPUT_REQUIRED 에서 새 note 없이 다른 상태로 보고하면 질문 note 를 지운다. */
  @Test
  void 보고_INPUT_REQUIRED에서_note없이_WORKING이면_note_지움() {
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "INPUT_REQUIRED", "A안/B안 중 무엇으로 할까요?", false, null, null, null));
    var v =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, "WORKING", null, false, null, null, null));
    assertThat(v.state()).isEqualTo("WORKING");
    assertThat(v.note()).isNull();
  }

  /** INPUT_REQUIRED 에서 새 note 와 함께 보고하면 새 note 를 쓴다. */
  @Test
  void 보고_INPUT_REQUIRED에서_새_note면_새_note() {
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "INPUT_REQUIRED", "질문", false, null, null, null));
    var v =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, "WORKING", "A안으로 진행", false, null, null, null));
    assertThat(v.note()).isEqualTo("A안으로 진행");
  }

  @Test
  void onHumanReply_는_질문_note_를_지움() {
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "INPUT_REQUIRED", "질문", false, null, null, null));
    service.onHumanReply(new IssueHumanReplyPosted(issueId));
    var row = repo.findActive(issueId, agentId).orElseThrow();
    assertThat(row.state()).isEqualTo("WORKING");
    assertThat(row.note()).isNull();
  }

  /** MCP 쓰기 터치로 INPUT_REQUIRED → WORKING 복귀 시 note 를 지운다. */
  @Test
  void 터치_INPUT_REQUIRED_복귀시_note_지움() {
    assigneeRepository.add(issueId, humanId, humanId);
    service.startOrUpdate(
        issueId,
        humanId,
        "claude-code",
        new AgentWorkPatch(null, "INPUT_REQUIRED", "질문", false, null, null, null));
    service.onAgentToolWrite(new AgentToolWriteEvent(issueId, humanId, "claude-code", true));
    var row = repo.findActive(issueId, humanId).orElseThrow();
    assertThat(row.state()).isEqualTo("WORKING");
    assertThat(row.note()).isNull();
  }

  /** BLOCKED 는 복귀해도 사유 note 를 유지한다. */
  @Test
  void 터치_BLOCKED_복귀시_note_유지() {
    assigneeRepository.add(issueId, humanId, humanId);
    service.startOrUpdate(
        issueId,
        humanId,
        "claude-code",
        new AgentWorkPatch(null, "BLOCKED", "권한 없음", false, null, null, null));
    service.onAgentToolWrite(new AgentToolWriteEvent(issueId, humanId, "claude-code", true));
    var row = repo.findActive(issueId, humanId).orElseThrow();
    assertThat(row.state()).isEqualTo("WORKING");
    assertThat(row.note()).isEqualTo("권한 없음");
  }

  @Test
  void startOrUpdate_종료된_이슈면_NPE_대신_AgentWorkIssueClosedException() {
    // 보고 검증을 우회해 서비스를 직접 호출 — 동시 종료로 조회에서 이슈가 빠지는 경합과 같은 상황.
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
        .where(ISSUE.ID.eq(issueId))
        .execute();
    assertThatThrownBy(
            () -> service.startOrUpdate(issueId, humanId, "claude-code", AgentWorkPatch.empty()))
        .isInstanceOf(AgentWorkIssueClosedException.class);
  }

  /**
   * insert 가 진행 중 행과 충돌했는데 돌려받기 전에 그 행이 종료돼 조회가 비는 경합 — 500(IllegalStateException)이 아니라 409 로 답한다.
   * 경합은 저장소의 insertOutcome 이 빈 결과를 돌려주는 것으로 재현한다.
   */
  @Test
  void startOrUpdate_충돌한_행이_그사이_종료되면_409_AgentWorkIssueClosedException() {
    doReturn(Optional.empty())
        .when(repo)
        .insertOutcome(anyLong(), anyLong(), any(), any(), any(), any(), any(), any(), any());
    assertThatThrownBy(
            () -> service.startOrUpdate(issueId, humanId, "claude-code", AgentWorkPatch.empty()))
        .isInstanceOf(AgentWorkIssueClosedException.class);
  }

  @Test
  void end_는_진행중이면_true_없으면_false() {
    service.startOrUpdate(issueId, humanId, "claude-code", AgentWorkPatch.empty());
    assertThat(service.end(issueId, humanId, "FAILED", null)).isTrue();
    assertThat(service.end(issueId, humanId, "FAILED", null)).isFalse();
    assertThat(
            dsl.select(AGENT_WORK.STATE)
                .from(AGENT_WORK)
                .where(AGENT_WORK.ISSUE_ID.eq(issueId))
                .fetchOne(AGENT_WORK.STATE))
        .isEqualTo("FAILED");
  }

  @Test
  void cancelAllForIssues_진행중_전부_CANCELED_종료() {
    service.startOrUpdate(issueId, humanId, "claude-code", AgentWorkPatch.empty());
    service.startOrUpdate(issueId, agentId, "claude-code", AgentWorkPatch.empty());
    service.cancelAllForIssues(List.of(issueId));
    assertThat(service.viewsByIssueIds(List.of(issueId))).doesNotContainKey(issueId);
  }

  /** AUTH_REQUIRED 도 터치로 WORKING 에 복귀하며 요청 note 를 지운다. */
  @Test
  void 터치_AUTH_REQUIRED_복귀시_note_지움() {
    assigneeRepository.add(issueId, humanId, humanId);
    service.startOrUpdate(
        issueId,
        humanId,
        "claude-code",
        new AgentWorkPatch(null, "AUTH_REQUIRED", "토큰 필요", false, null, null, null));
    service.onAgentToolWrite(new AgentToolWriteEvent(issueId, humanId, "claude-code", true));
    var row = repo.findActive(issueId, humanId).orElseThrow();
    assertThat(row.state()).isEqualTo("WORKING");
    assertThat(row.note()).isNull();
  }

  /**
   * WP-1365: 시작 전(SUBMITTED) 작업은 MCP 쓰기 터치로 잇지 않는다 — 상태·도구·updated_at 모두 그대로, 이벤트도 알림도 없다(발행 쪽이 알림을
   * 내지 않은 코멘트 경로 issueNotified=false 로 본다).
   */
  @Test
  void 터치_SUBMITTED_는_건드리지_않고_알림도_없음() {
    assigneeRepository.add(issueId, agentId, humanId);
    var submitted = insert(issueId, agentId, null, "SUBMITTED").orElseThrow();
    long before = issueChangeCount();
    service.onAgentToolWrite(new AgentToolWriteEvent(issueId, agentId, "claude-code", false));
    var row = repo.findActive(issueId, agentId).orElseThrow();
    assertThat(row).isEqualTo(submitted);
    assertThat(eventCount(submitted.id())).isEqualTo(1);
    assertThat(issueChangeCount()).isEqualTo(before);
  }

  /** WP-1365: 진행 중 작업이 없으면 MCP 쓰기 터치는 행을 만들지 않고 알림도 내지 않는다. */
  @Test
  void 터치는_작업이_없으면_행을_만들지_않고_알림도_없음() {
    assigneeRepository.add(issueId, agentId, humanId);
    long before = issueChangeCount();
    service.onAgentToolWrite(new AgentToolWriteEvent(issueId, agentId, "claude-code", false));
    assertThat(dsl.fetchCount(AGENT_WORK, AGENT_WORK.ISSUE_ID.eq(issueId))).isZero();
    assertThat(issueChangeCount()).isEqualTo(before);
  }

  /** 일하던 작업을 터치하면 발행 쪽이 알림을 내지 않은 경로(issueNotified=false)에서는 리스너가 이슈 변경 알림을 한 번 낸다. */
  @Test
  void 터치는_일하던_작업이면_알림을_낸다() {
    assigneeRepository.add(issueId, agentId, humanId);
    insert(issueId, agentId, "claude-code", "WORKING");
    long before = issueChangeCount();
    service.onAgentToolWrite(new AgentToolWriteEvent(issueId, agentId, "cursor", false));
    assertThat(repo.findActive(issueId, agentId).orElseThrow().tool()).isEqualTo("cursor");
    assertThat(issueChangeCount()).isEqualTo(before + 1);
  }

  /** 인증 필요 → 답변 필요처럼 중단 상태끼리 바뀔 때도 앞 상태의 note 는 낡으므로 새 note 가 없으면 지운다. */
  @Test
  void 보고_AUTH_REQUIRED에서_INPUT_REQUIRED_로_note없이_바뀌면_note_지움() {
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "AUTH_REQUIRED", "토큰 필요", false, null, null, null));
    var v =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, "INPUT_REQUIRED", null, false, null, null, null));
    assertThat(v.state()).isEqualTo("INPUT_REQUIRED");
    assertThat(v.note()).isNull();
  }

  /** 사람이 응답해도 AUTH_REQUIRED 는 건드리지 않는다. */
  @Test
  void onHumanReply_는_AUTH_REQUIRED_를_건드리지_않음() {
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "AUTH_REQUIRED", "토큰 필요", false, null, null, null));
    service.onHumanReply(new IssueHumanReplyPosted(issueId));
    var row = repo.findActive(issueId, agentId).orElseThrow();
    assertThat(row.state()).isEqualTo("AUTH_REQUIRED");
    assertThat(row.note()).isEqualTo("토큰 필요");
  }

  /** tool 이 null 인 SUBMITTED 작업도 이슈 응답용 뷰로 문제없이 만들어진다(tool 은 null). */
  @Test
  void viewsByIssueIds_tool_이_null_이어도_뷰를_만듦() {
    insert(issueId, agentId, null, "SUBMITTED");
    var list = service.viewsByIssueIds(List.of(issueId)).get(issueId);
    assertThat(list)
        .singleElement()
        .satisfies(
            v -> {
              assertThat(v.state()).isEqualTo("SUBMITTED");
              assertThat(v.tool()).isNull();
              assertThat(v.stale()).isFalse();
            });
  }

  /** 이슈 완료 처리 — 일하던 작업은 COMPLETED, 착수 전 SUBMITTED 는 CANCELED. */
  @Test
  void endAllOnIssueDone_은_SUBMITTED_만_CANCELED() {
    insert(issueId, agentId, null, "SUBMITTED");
    insert(issueId, humanId, "claude-code", "REVIEW");
    service.endAllOnIssueDone(List.of(issueId));
    var states =
        dsl.select(AGENT_WORK.WORKER_ID, AGENT_WORK.STATE)
            .from(AGENT_WORK)
            .where(AGENT_WORK.ISSUE_ID.eq(issueId))
            .fetchMap(AGENT_WORK.WORKER_ID, AGENT_WORK.STATE);
    assertThat(states.get(agentId)).isEqualTo("CANCELED");
    assertThat(states.get(humanId)).isEqualTo("COMPLETED");
  }

  /** 외부→내부 전환 신호는 그 구성원의 SUBMITTED 만 CANCELED 로 닫고(이벤트 포함), 일하던 작업·다른 구성원 작업은 건드리지 않는다. */
  @Test
  void 내부로_전환되면_SUBMITTED_만_CANCELED() {
    long otherAgent = TestFixtures.createAgentNoToken(dsl);
    long submittedId = insert(issueId, agentId, null, "SUBMITTED").orElseThrow().id();
    insert(issueId, otherAgent, null, "SUBMITTED");
    service.onAgentRuntimeChanged(new AgentRuntimeChanged(agentId, AgentRuntime.INTERNAL, null));
    // 취소된 작업의 이슈마다 화면 갱신 알림이 한 번 나간다(열린 레일·AI 작업 목록이 "시작 전" 을 계속 보이지 않게).
    assertThat(issueChangeCount()).isEqualTo(1);
    assertThat(
            dsl.select(AGENT_WORK.STATE)
                .from(AGENT_WORK)
                .where(AGENT_WORK.ID.eq(submittedId))
                .fetchOne(AGENT_WORK.STATE))
        .isEqualTo("CANCELED");
    assertThat(repo.findActive(issueId, otherAgent).orElseThrow().state()).isEqualTo("SUBMITTED");
    assertThat(eventCount(submittedId)).isEqualTo(2);

    // 일하던 작업은 그대로 — 외부로의 전환 신호도 아무것도 하지 않는다.
    insert(issueId, agentId, "claude-code", "WORKING");
    service.onAgentRuntimeChanged(new AgentRuntimeChanged(agentId, AgentRuntime.INTERNAL, null));
    service.onAgentRuntimeChanged(new AgentRuntimeChanged(otherAgent, AgentRuntime.EXTERNAL, null));
    assertThat(repo.findActive(issueId, agentId).orElseThrow().state()).isEqualTo("WORKING");
    assertThat(repo.findActive(issueId, otherAgent).orElseThrow().state()).isEqualTo("SUBMITTED");
    // 취소할 작업이 없던 전환 신호는 알림도 내지 않는다.
    assertThat(issueChangeCount()).isEqualTo(1);
  }

  /** 이 테스트 이슈에 대해 발행된 이슈 변경 알림 수. */
  private long issueChangeCount() {
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> "issue".equals(e.resource()) && e.ids().contains(issueId))
        .count();
  }

  /** 이벤트의 tenant_id 는 GUC 기본값이 아니라 작업 행의 tenant_id 를 그대로 옮긴 값이다. */
  @Test
  void 이벤트는_작업_행의_tenant_id_를_가진다() {
    service.startOrUpdate(issueId, agentId, "claude-code", AgentWorkPatch.empty());
    var work = repo.findActive(issueId, agentId).orElseThrow();
    long workTenant =
        dsl.select(AGENT_WORK.TENANT_ID)
            .from(AGENT_WORK)
            .where(AGENT_WORK.ID.eq(work.id()))
            .fetchOne(AGENT_WORK.TENANT_ID);
    assertThat(
            dsl.select(AGENT_WORK_EVENT.TENANT_ID)
                .from(AGENT_WORK_EVENT)
                .where(AGENT_WORK_EVENT.WORK_ID.eq(work.id()))
                .fetch(AGENT_WORK_EVENT.TENANT_ID))
        .containsOnly(workTenant);
  }

  /** 보고 한 번 = 이벤트 한 번: 첫 보고 1건, 같은 보고 반복 0건, note 변경 1건. */
  @Test
  void startOrUpdate_보고당_이벤트는_한번() {
    var first =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, "REVIEW", "PR 올림", false, 100, null, null));
    long workId = repo.findActive(issueId, agentId).orElseThrow().id();
    assertThat(first.state()).isEqualTo("REVIEW");
    assertThat(eventCount(workId)).isEqualTo(1);

    // 같은 내용 재보고 — 이력 변화 없음.
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "REVIEW", "PR 올림", false, 100, null, null));
    assertThat(eventCount(workId)).isEqualTo(1);

    // 상태만 같은 값으로 재보고해도 변화 없음.
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, "REVIEW", null, false, null, null, null));
    assertThat(eventCount(workId)).isEqualTo(1);

    // note 변경 — 1건 추가.
    service.startOrUpdate(
        issueId,
        agentId,
        "claude-code",
        new AgentWorkPatch(null, null, "리뷰 반영", false, null, null, null));
    assertThat(eventCount(workId)).isEqualTo(2);
  }

  /** WP-2711: 넘어온 경로 note 를 단 작업 예정(SUBMITTED) 행을 만든다 — 워크플로우가 노드를 넘겨 연 행과 같은 모양. */
  private AgentWorkRow insertHandoff() {
    return repo.insertOutcome(
            issueId, agentId, null, "SUBMITTED", "개발 → 리뷰", null, null, null, null)
        .map(InsertOutcome::row)
        .orElseThrow();
  }

  /** WP-2711: 넘어온 경로 note 가 달린 작업 예정 행에 note 없는 첫 보고가 오면 작업 중으로 올라가며 note 가 지워진다. */
  @Test
  void 보고_넘어온경로_SUBMITTED에서_note없는_WORKING이면_note_지움_WP2711() {
    insertHandoff();
    var v =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, "WORKING", null, false, null, null, null));
    assertThat(v.state()).isEqualTo("WORKING");
    assertThat(v.note()).isNull();
    assertThat(repo.findActive(issueId, agentId).orElseThrow().note()).isNull();
  }

  /** WP-2711: 새 note 와 함께 온 첫 보고는 그 note 를 쓴다(경로는 새 note 로 바뀐다). */
  @Test
  void 보고_넘어온경로_SUBMITTED에서_새_note면_새_note_WP2711() {
    insertHandoff();
    var v =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, "WORKING", "테스트 중", false, null, null, null));
    assertThat(v.state()).isEqualTo("WORKING");
    assertThat(v.note()).isEqualTo("테스트 중");
  }

  /** WP-2711: 상태·note 없이 진행률만 온 첫 보고도 작업 중으로 올라가며 note 를 지운다. */
  @Test
  void 보고_넘어온경로_SUBMITTED에서_진행률만_와도_note_지움_WP2711() {
    insertHandoff();
    var v =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, null, null, false, 30, null, null));
    assertThat(v.state()).isEqualTo("WORKING");
    assertThat(v.note()).isNull();
    assertThat(v.progress()).isEqualTo(30);
  }

  /** WP-2711: 상태를 여전히 SUBMITTED 로 보고하면 아직 작업 예정이라 넘어온 경로를 지우지 않는다. */
  @Test
  void 보고_넘어온경로_SUBMITTED_그대로면_note_유지_WP2711() {
    insertHandoff();
    var v =
        service.startOrUpdate(
            issueId,
            agentId,
            "claude-code",
            new AgentWorkPatch(null, "SUBMITTED", null, false, null, null, null));
    assertThat(v.state()).isEqualTo("SUBMITTED");
    assertThat(v.note()).isEqualTo("개발 → 리뷰");
  }

  /** WP-2711: 워크플로우가 상태 전환(markState)으로 작업 예정을 떠나도 note 없이는 넘어온 경로를 지운다. */
  @Test
  void markState_넘어온경로_SUBMITTED를_떠나면_note_지움_WP2711() {
    for (String next : List.of("INPUT_REQUIRED", "WORKING", "BLOCKED")) {
      var row = repo.findActive(issueId, agentId).orElseGet(this::insertHandoff);
      assertThat(row.note()).isEqualTo("개발 → 리뷰");
      assertThat(service.markState(issueId, row, next, null)).isTrue();
      var after = repo.findActive(issueId, agentId).orElseThrow();
      assertThat(after.state()).isEqualTo(next);
      assertThat(after.note()).as(next).isNull();
      dsl.deleteFrom(AGENT_WORK).where(AGENT_WORK.ID.eq(after.id())).execute();
    }
  }

  /** WP-2711: 넘어온 경로 note 가 달린 작업 예정 행이 note 없이 곧장 종료(보고·markState)되면 note 도 지운다. */
  @Test
  void 종료_넘어온경로_SUBMITTED에서_note없이_곧장_종료하면_note_지움_WP2711() {
    var row = insertHandoff();
    assertThat(service.end(issueId, agentId, "COMPLETED", AgentWorkPatch.empty())).isTrue();
    assertThat(noteOf(row.id())).isNull();

    var again = insertHandoff();
    assertThat(service.markState(issueId, again, "CANCELED", null)).isTrue();
    assertThat(noteOf(again.id())).isNull();
  }

  /** WP-2711: 종료 보고가 note 를 담아 오면 작업 예정 행에서도 그 note 를 쓴다. */
  @Test
  void 종료_넘어온경로_SUBMITTED에서_note를_담아_종료하면_그_note_WP2711() {
    var row = insertHandoff();
    var values = new AgentWorkPatch(null, null, "끝", false, null, null, null);
    assertThat(service.end(issueId, agentId, "COMPLETED", values)).isTrue();
    assertThat(noteOf(row.id())).isEqualTo("끝");
  }

  /** WP-2711: 작업 중 행의 마지막 보고 note 는 note 없는 종료에도 남는다. */
  @Test
  void 종료_WORKING의_마지막_note는_note없이_종료해도_유지_WP2711() {
    var row =
        repo.insertOutcome(issueId, agentId, "claude-code", "WORKING", "중", null, null, null, null)
            .map(InsertOutcome::row)
            .orElseThrow();
    assertThat(service.end(issueId, agentId, "COMPLETED", AgentWorkPatch.empty())).isTrue();
    assertThat(noteOf(row.id())).isEqualTo("중");
  }

  /** WP-2711: 이슈 완료(DONE)의 일괄 종료는 작업 예정 행(CANCELED)의 넘어온 경로 note 를 지운다. */
  @Test
  void 이슈완료_일괄종료_넘어온경로_SUBMITTED의_note_지움_WP2711() {
    var row = insertHandoff();
    service.endAllOnIssueDone(List.of(issueId));
    assertThat(noteOf(row.id())).isNull();
    assertThat(
            dsl.select(AGENT_WORK.STATE)
                .from(AGENT_WORK)
                .where(AGENT_WORK.ID.eq(row.id()))
                .fetchOne(0, String.class))
        .isEqualTo("CANCELED");
  }

  /** 종료 여부와 무관하게 행의 note 를 읽는다. */
  private String noteOf(long workId) {
    return dsl.select(AGENT_WORK.NOTE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ID.eq(workId))
        .fetchOne(0, String.class);
  }

  private int eventCount(long workId) {
    return dsl.fetchCount(AGENT_WORK_EVENT, AGENT_WORK_EVENT.WORK_ID.eq(workId));
  }
}
