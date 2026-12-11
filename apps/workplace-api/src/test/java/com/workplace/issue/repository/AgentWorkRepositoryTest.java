package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AGENT_WORK_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.workplace.issue.dto.AgentWorkPatch;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.repository.AgentWorkRepository.AgentWorkRow;
import com.workplace.issue.repository.AgentWorkRepository.InsertOutcome;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * AgentWorkRepository 통합 테스트(WP-377) — 진행 중 1건 유니크·부분 갱신·일괄 조회·답변 필요 복귀·DB 제약, 그리고 쓰기 경로마다 남는 상태 변경
 * 이력(agent_work_event).
 */
@Transactional
class AgentWorkRepositoryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AgentWorkRepository repo;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectService projectService;

  long humanId;
  long agentId;
  long projectId;
  long issueId;
  long otherIssueId;

  /** 사람·AI 사용자와 같은 프로젝트의 이슈 2건을 만든다. */
  @BeforeEach
  void setUp() {
    humanId = TestFixtures.createHuman(dsl);
    agentId = TestFixtures.createAgentNoToken(dsl);
    String key = uniqueProjectKey("W");
    var project = projectService.create(humanId, new CreateProjectRequest(key, "PW-" + key, "x"));
    projectId = project.id();
    issueId =
        IssueSeeds.insert(
                issueRepository, baseDsl, project.id(), 1, "i1", null, "MID", null, humanId)
            .id();
    otherIssueId =
        IssueSeeds.insert(
                issueRepository, baseDsl, project.id(), 2, "i2", null, "MID", null, humanId)
            .id();
  }

  /** 진행 중 작업을 만들고 행만 돌려준다(충돌이면 기존 행). 대부분의 테스트는 삽입 여부를 보지 않는다. */
  private Optional<AgentWorkRow> insert(long issue, long worker, String tool, String state) {
    return insert(issue, worker, tool, state, null, null, null, null);
  }

  private Optional<AgentWorkRow> insert(
      long issue,
      long worker,
      String tool,
      String state,
      String note,
      Integer progress,
      Integer stepsDone,
      Integer stepsTotal) {
    return repo.insertOutcome(
            issue, worker, tool, state, note, progress, stepsDone, stepsTotal, null)
        .map(InsertOutcome::row);
  }

  /** 같은 이슈·작업자의 진행 중 작업은 한 건만 생긴다. */
  @Test
  void insertOutcome_keepsOneActivePerIssueAndWorker() {
    var a = insert(issueId, humanId, "claude-code", AgentWorkState.WORKING).orElseThrow();
    var b = insert(issueId, humanId, "cursor", AgentWorkState.INPUT_REQUIRED).orElseThrow();
    assertThat(b.id()).isEqualTo(a.id());
    assertThat(b.tool()).isEqualTo("claude-code"); // 경합 시 기존 행 그대로
  }

  /** 종료한 뒤 다시 만들면 새 행이 생긴다. */
  @Test
  void insertOutcome_createsNewRow_afterEndActive() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    assertThat(repo.endActive(List.of(issueId), AgentWorkState.CANCELED)).isEqualTo(1);
    assertThat(repo.findActive(issueId, humanId)).isEmpty();
    var b = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    assertThat(b.id()).isNotEqualTo(a.id());
  }

  /** update 의 null 값은 기존 값을 유지하고, clearNote 는 note 를 지운다. */
  @Test
  void update_keepsNullFields_andClearNoteClears() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    repo.update(a.id(), new AgentWorkPatch(null, null, "헤더 처리 중", false, 40, null, null));
    repo.update(a.id(), new AgentWorkPatch(null, "REVIEW", null, false, null, 3, 5));
    var r = repo.findActive(issueId, humanId).orElseThrow();
    assertThat(r.note()).isEqualTo("헤더 처리 중");
    assertThat(r.progress()).isEqualTo(40);
    assertThat(r.stepsDone()).isEqualTo(3);
    assertThat(r.state()).isEqualTo("REVIEW");
    repo.update(a.id(), new AgentWorkPatch(null, null, null, true, null, null, null));
    assertThat(repo.findActive(issueId, humanId).orElseThrow().note()).isNull();
  }

  /**
   * 작업자 요약에도 이 워크스페이스의 활성 여부가 실린다(WP-1160) — 담당자가 아닌 작업자도 화면이 정지 여부를 알 수 있게. 진행 중 작업 조회와 종료 작업
   * 조회(AI 위임 작업 「완료」 보기) 둘 다.
   */
  @Test
  void workers_carryWorkspaceActive_inActiveAndEndedLookups() {
    insert(issueId, humanId, "claude-code", "WORKING");
    insert(issueId, agentId, "claude-code", "WORKING");
    TestFixtures.ensureActiveMember(dsl, humanId, 1L);
    TestFixtures.ensureActiveMember(dsl, agentId, 1L);
    TestFixtures.suspendMember(dsl, agentId, 1L);
    var active = repo.findActiveByIssueIds(List.of(issueId)).get(issueId);
    assertThat(active)
        .extracting(w -> w.worker().id(), w -> w.worker().active())
        .containsExactlyInAnyOrder(tuple(humanId, true), tuple(agentId, false));

    var agentWork = repo.findActive(issueId, agentId).orElseThrow();
    repo.endActive(List.of(issueId), AgentWorkState.COMPLETED);
    var ended = repo.findEndedByIds(List.of(agentWork.id())).get(issueId);
    assertThat(ended.worker().active()).isFalse();
  }

  /** 여러 이슈의 진행 중 작업을 작업자 정보와 함께 한 번에 읽는다. */
  @Test
  void findActiveByIssueIds_returnsAllWithWorkers() {
    insert(issueId, humanId, "claude-code", "WORKING");
    insert(issueId, agentId, "claude-code", "INPUT_REQUIRED");
    insert(otherIssueId, humanId, "cursor", "PAUSED");
    var m = repo.findActiveByIssueIds(List.of(issueId, otherIssueId));
    assertThat(m.get(issueId)).hasSize(2);
    assertThat(m.get(issueId))
        .extracting(w -> w.worker().kind())
        .containsExactlyInAnyOrder("HUMAN", "AGENT");
    assertThat(m.get(otherIssueId))
        .singleElement()
        .extracting(w -> w.work().tool())
        .isEqualTo("cursor");
  }

  /** AI 구성원의 답변 필요만 작업 중으로 되돌린다. */
  @Test
  void resumeInputRequiredAgents_resumesOnlyAiInputRequired() {
    insert(issueId, humanId, "claude-code", "INPUT_REQUIRED");
    insert(issueId, agentId, "claude-code", "INPUT_REQUIRED");
    assertThat(repo.resumeInputRequiredAgents(issueId)).containsExactly(agentId);
    assertThat(repo.findActive(issueId, agentId).orElseThrow().state()).isEqualTo("WORKING");
    assertThat(repo.findActive(issueId, humanId).orElseThrow().state()).isEqualTo("INPUT_REQUIRED");
  }

  /** 단계(stepsDone/stepsTotal) 제약을 어기면 DB 가 거절한다. */
  @Test
  void stepsConstraintViolation_rejectedByDb() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    assertThatThrownBy(
            () -> repo.update(a.id(), new AgentWorkPatch(null, null, null, false, null, 6, 5)))
        .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
  }

  // ---------------------------------------------------------------- A2A 상태·DB 제약

  /** SUBMITTED 는 도구를 모른 채(tool NULL) 만들 수 있고, 진행 상태라 ended_at 이 없다. */
  @Test
  void submitted_createdWithoutTool() {
    var r = insert(issueId, agentId, null, AgentWorkState.SUBMITTED).orElseThrow();
    assertThat(r.tool()).isNull();
    assertThat(r.state()).isEqualTo("SUBMITTED");
  }

  /** 정합 CHECK — 진행 상태에 ended_at 이 있거나 종료 상태에 ended_at 이 없는 행은 DB 가 거절한다. */
  @Test
  void stateEndedAtMismatch_rejectedByDb() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    assertThatThrownBy(
            () ->
                dsl.update(AGENT_WORK)
                    .set(AGENT_WORK.ENDED_AT, java.time.OffsetDateTime.now())
                    .where(AGENT_WORK.ID.eq(a.id()))
                    .execute())
        .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
  }

  /** 알 수 없는 상태 값은 DB(CHECK)가 거절한다. */
  @Test
  void unknownState_rejectedByDb() {
    assertThatThrownBy(() -> insert(issueId, humanId, "claude-code", "NOT_A_STATE"))
        .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
  }

  /** 종료 상태가 아닌 값으로 종료 메서드를 부르면 거절한다. */
  @Test
  void endActive_rejectsNonEndedState() {
    insert(issueId, humanId, "claude-code", "WORKING");
    assertThatThrownBy(() -> repo.endActive(List.of(issueId), "WORKING"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  // ---------------------------------------------------------------- 상태 변경 이력(agent_work_event)

  /** 작업 행의 이벤트 상태를 시간순으로. */
  private List<String> eventStates(long workId) {
    return dsl.select(AGENT_WORK_EVENT.STATE)
        .from(AGENT_WORK_EVENT)
        .where(AGENT_WORK_EVENT.WORK_ID.eq(workId))
        .orderBy(AGENT_WORK_EVENT.ID.asc())
        .fetch(AGENT_WORK_EVENT.STATE);
  }

  /** 이벤트: insertOutcome 이 충돌로 행을 만들지 않으면 생성 이벤트도 없다. */
  @Test
  void insertOutcome_recordsNoEvent_onConflict() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    assertThat(eventStates(a.id())).containsExactly("WORKING");
    // 충돌로 아무것도 안 들어가면(기존 진행 중 행 반환) 이벤트도 추가되지 않는다.
    var b = insert(issueId, humanId, "cursor", "INPUT_REQUIRED").orElseThrow();
    assertThat(b.id()).isEqualTo(a.id());
    assertThat(eventStates(a.id())).containsExactly("WORKING");
  }

  /** 이벤트: update 는 변경 후 값의 스냅샷을 남긴다. */
  @Test
  void update_recordsSnapshotAfterChange() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    repo.update(a.id(), new AgentWorkPatch(null, "REVIEW", "PR 올림", false, 80, 3, 5));
    var e =
        dsl.selectFrom(AGENT_WORK_EVENT)
            .where(AGENT_WORK_EVENT.WORK_ID.eq(a.id()))
            .orderBy(AGENT_WORK_EVENT.ID.desc())
            .limit(1)
            .fetchOne();
    assertThat(e.getState()).isEqualTo("REVIEW");
    assertThat(e.getNote()).isEqualTo("PR 올림");
    assertThat(e.getProgress()).isEqualTo((short) 80);
    assertThat(e.getStepsDone()).isEqualTo((short) 3);
    assertThat(e.getStepsTotal()).isEqualTo((short) 5);
    // note 지우기도 변경이라 스냅샷(note NULL)이 남는다.
    repo.update(a.id(), new AgentWorkPatch(null, null, null, true, null, null, null));
    assertThat(eventStates(a.id())).containsExactly("WORKING", "REVIEW", "REVIEW");
  }

  /** 무소식(stale) 판정(WP-2352) — updated_at 이 3시간 전이어도 하트비트가 최근이면 stale 이 아니고, 둘 다 오래되면 stale. */
  @Test
  void stale_countsHeartbeatAsNews() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    dsl.execute(
        "update agent_work set updated_at = now() - interval '3 hours' where id = ?", a.id());
    assertThat(isStale(a.id())).isTrue();
    dsl.execute(
        "update agent_work set heartbeat_at = now() - interval '10 minutes' where id = ?", a.id());
    assertThat(isStale(a.id())).isFalse();
    dsl.execute(
        "update agent_work set heartbeat_at = now() - interval '3 hours' where id = ?", a.id());
    assertThat(isStale(a.id())).isTrue();
  }

  private boolean isStale(long workId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(AGENT_WORK)
            .where(AGENT_WORK.ID.eq(workId))
            .and(AgentWorkRepository.stale()));
  }

  /** 도구 값 갱신·터치만 하는 update 는 이력을 부풀리지 않는다. */
  @Test
  void update_recordsNoEvent_whenTouchOnly() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    repo.update(a.id(), AgentWorkPatch.empty());
    repo.update(a.id(), AgentWorkPatch.empty().withTool("cursor"));
    assertThat(eventStates(a.id())).containsExactly("WORKING");
  }

  /** 이벤트: endActive 는 종료 상태 이벤트를 남긴다. */
  @Test
  void endActive_recordsEndedStateEvent() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    var b = insert(issueId, agentId, "claude-code", "INPUT_REQUIRED").orElseThrow();
    assertThat(repo.endActive(List.of(issueId), AgentWorkState.COMPLETED)).isEqualTo(2);
    assertThat(eventStates(a.id())).containsExactly("WORKING", "COMPLETED");
    assertThat(eventStates(b.id())).containsExactly("INPUT_REQUIRED", "COMPLETED");
    // 이미 끝난 행은 다시 닫지 않으므로 이벤트도 늘지 않는다.
    assertThat(repo.endActive(List.of(issueId), AgentWorkState.CANCELED)).isZero();
    assertThat(eventStates(a.id())).containsExactly("WORKING", "COMPLETED");
  }

  /** 이벤트: 이슈 완료 시 한 문장으로 SUBMITTED 는 CANCELED, 나머지는 COMPLETED 로 끝낸다. */
  @Test
  void endActiveOnIssueDone_cancelsSubmitted_andCompletesOthers() {
    var submitted = insert(issueId, agentId, null, "SUBMITTED").orElseThrow();
    var working = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    assertThat(repo.endActiveOnIssueDone(List.of(issueId))).isEqualTo(2);
    // 행마다 실제로 들어간 종료 상태가 이벤트에 남는다.
    assertThat(eventStates(submitted.id())).containsExactly("SUBMITTED", "CANCELED");
    assertThat(eventStates(working.id())).containsExactly("WORKING", "COMPLETED");
    assertThat(repo.findActive(issueId, humanId)).isEmpty();
    assertThat(repo.findActive(issueId, agentId)).isEmpty();
  }

  /** WP-2711: 넘어온 경로 note 가 달린 작업 예정(SUBMITTED) 행이 note 없이 곧장 종료되면 note 도 함께 지운다. */
  @Test
  void endActiveForWorker_submittedWithHandoffNote_clearsNote_whenNoNoteGiven() {
    var a = insert(issueId, agentId, null, "SUBMITTED", "개발 → 리뷰", null, null, null).orElseThrow();
    assertThat(repo.endActiveForWorker(issueId, agentId, "COMPLETED", AgentWorkPatch.empty()))
        .isEqualTo(1);
    assertThat(noteOf(a.id())).isNull();
    assertThat(eventNotes(a.id())).containsExactly("개발 → 리뷰", null);
  }

  /** WP-2711: 종료 보고가 새 note 를 담아 오면 작업 예정 행도 그 note 를 쓴다. */
  @Test
  void endActiveForWorker_submittedWithHandoffNote_keepsGivenNote() {
    var a = insert(issueId, agentId, null, "SUBMITTED", "개발 → 리뷰", null, null, null).orElseThrow();
    var values = new AgentWorkPatch(null, null, "끝", false, null, null, null);
    assertThat(repo.endActiveForWorker(issueId, agentId, "COMPLETED", values)).isEqualTo(1);
    assertThat(noteOf(a.id())).isEqualTo("끝");
  }

  /** WP-2711: 작업 중(WORKING) 행의 마지막 보고 note 는 note 없이 종료돼도 그대로 남는다(작업 예정 행만 지운다). */
  @Test
  void endActiveForWorker_working_keepsLastReportNote() {
    var a = insert(issueId, agentId, "claude-code", "WORKING", "중", null, null, null).orElseThrow();
    assertThat(repo.endActiveForWorker(issueId, agentId, "COMPLETED", AgentWorkPatch.empty()))
        .isEqualTo(1);
    assertThat(noteOf(a.id())).isEqualTo("중");
  }

  /** WP-2711: 일괄 종료(endActive·종료 상태 한정·프로젝트 제거)도 작업 예정 행의 넘어온 경로 note 를 지운다. */
  @Test
  void bulkEnds_submittedWithHandoffNote_clearNote() {
    var a = insert(issueId, agentId, null, "SUBMITTED", "개발 → 리뷰", null, null, null).orElseThrow();
    assertThat(repo.endActive(List.of(issueId), "CANCELED")).isEqualTo(1);
    assertThat(noteOf(a.id())).isNull();
    var b = insert(issueId, agentId, null, "SUBMITTED", "개발 → 리뷰", null, null, null).orElseThrow();
    assertThat(repo.endActiveForWorkers(issueId, List.of(agentId), "CANCELED")).isEqualTo(1);
    assertThat(noteOf(b.id())).isNull();
    var c = insert(issueId, agentId, null, "SUBMITTED", "개발 → 리뷰", null, null, null).orElseThrow();
    assertThat(repo.endActiveForWorkerInStates(agentId, List.of("SUBMITTED"), "CANCELED"))
        .containsExactly(issueId);
    assertThat(noteOf(c.id())).isNull();
  }

  /** WP-2711: 이슈 완료(DONE)의 일괄 종료도 작업 예정 행(CANCELED)의 note 를 지우고, 작업 중 행의 note 는 둔다. */
  @Test
  void endActiveOnIssueDone_clearsHandoffNoteOfSubmitted_keepsWorkingNote() {
    var submitted =
        insert(issueId, agentId, null, "SUBMITTED", "개발 → 리뷰", null, null, null).orElseThrow();
    var working =
        insert(issueId, humanId, "claude-code", "WORKING", "중", null, null, null).orElseThrow();
    assertThat(repo.endActiveOnIssueDone(List.of(issueId))).isEqualTo(2);
    assertThat(noteOf(submitted.id())).isNull();
    assertThat(noteOf(working.id())).isEqualTo("중");
  }

  /** 종료 여부와 무관하게 행의 note 를 읽는다. */
  private String noteOf(long workId) {
    return dsl.select(AGENT_WORK.NOTE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ID.eq(workId))
        .fetchOne(0, String.class);
  }

  /** 행의 이벤트 note 를 발생 순으로 읽는다. */
  private List<String> eventNotes(long workId) {
    return dsl.select(AGENT_WORK_EVENT.NOTE)
        .from(AGENT_WORK_EVENT)
        .where(AGENT_WORK_EVENT.WORK_ID.eq(workId))
        .orderBy(AGENT_WORK_EVENT.ID.asc())
        .fetch(AGENT_WORK_EVENT.NOTE);
  }

  /** insertOutcome 은 실제로 넣었는지 알려 준다. */
  @Test
  void insertOutcome_reportsWhetherInserted() {
    var first =
        repo.insertOutcome(issueId, humanId, "claude-code", "WORKING", null, null, null, null, null)
            .orElseThrow();
    var second =
        repo.insertOutcome(issueId, humanId, "cursor", "REVIEW", null, null, null, null, null)
            .orElseThrow();
    assertThat(first.inserted()).isTrue();
    assertThat(second.inserted()).isFalse();
    assertThat(second.row().id()).isEqualTo(first.row().id());
    // 삽입 결과 행은 재조회 없이 INSERT 의 RETURNING 스냅샷으로 만든다 — 저장된 행과 같아야 한다.
    assertThat(first.row()).isEqualTo(repo.findActive(issueId, humanId).orElseThrow());
  }

  /** 여러 작업자의 시작 전 작업을 한 문장으로 만들고 되풀이해도 행·이벤트가 늘지 않는다. */
  @Test
  void insertSubmitted_createsManyInOneStatement_idempotently() {
    repo.insertSubmitted(issueId, List.of(humanId, agentId), null);
    repo.insertSubmitted(issueId, List.of(humanId, agentId), null);
    var rows = repo.findActiveByIssueIds(List.of(issueId)).get(issueId);
    assertThat(rows).hasSize(2);
    assertThat(rows).allSatisfy(r -> assertThat(r.work().state()).isEqualTo("SUBMITTED"));
    assertThat(eventStates(rows.get(0).work().id())).containsExactly("SUBMITTED");
    assertThat(eventStates(rows.get(1).work().id())).containsExactly("SUBMITTED");
  }

  /** 이벤트: endActiveForWorkers 는 지정한 작업자의 작업만 끝낸다. */
  @Test
  void endActiveForWorkers_endsOnlyGivenWorkers() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    var b = insert(issueId, agentId, "claude-code", "WORKING").orElseThrow();
    assertThat(repo.endActiveForWorkers(issueId, List.of(humanId), "REJECTED")).isEqualTo(1);
    assertThat(eventStates(a.id())).containsExactly("WORKING", "REJECTED");
    assertThat(eventStates(b.id())).containsExactly("WORKING");
  }

  /** 이벤트: endActiveForWorkerInProject 는 그 프로젝트 이슈의 작업만 끝낸다. */
  @Test
  void endActiveForWorkerInProject_endsOnlyProjectIssues() {
    var a = insert(issueId, agentId, "claude-code", "WORKING").orElseThrow();
    var b = insert(otherIssueId, agentId, "claude-code", "REVIEW").orElseThrow();
    var keep = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    assertThat(repo.endActiveForWorkersInProject(projectId, java.util.List.of(agentId), "CANCELED"))
        .isEqualTo(2);
    assertThat(eventStates(a.id())).containsExactly("WORKING", "CANCELED");
    assertThat(eventStates(b.id())).containsExactly("REVIEW", "CANCELED");
    assertThat(eventStates(keep.id())).containsExactly("WORKING");
  }

  /** 이벤트: resumeInputRequiredAgents 는 WORKING 이벤트를 남긴다. */
  @Test
  void resumeInputRequiredAgents_recordsWorkingEvent() {
    var a = insert(issueId, agentId, "claude-code", "INPUT_REQUIRED").orElseThrow();
    var auth = insert(otherIssueId, agentId, "claude-code", "AUTH_REQUIRED");
    assertThat(repo.resumeInputRequiredAgents(issueId)).containsExactly(agentId);
    assertThat(eventStates(a.id())).containsExactly("INPUT_REQUIRED", "WORKING");
    // AUTH_REQUIRED 는 사람 답으로 재개하지 않는다.
    assertThat(repo.resumeInputRequiredAgents(otherIssueId)).isEmpty();
    assertThat(eventStates(auth.orElseThrow().id())).containsExactly("AUTH_REQUIRED");
  }

  /** 종료된 행에는 update 가 아무것도 쓰지 않는다(0행) — 진행 상태 값이 종료 행에 써져 정합 CHECK 가 깨지거나 이력이 늘지 않는다. */
  @Test
  void update_writesNothing_onEndedRow() {
    var a = insert(issueId, humanId, "claude-code", "WORKING").orElseThrow();
    repo.endActive(List.of(issueId), AgentWorkState.COMPLETED);
    assertThat(eventStates(a.id())).containsExactly("WORKING", "COMPLETED");

    int changed =
        repo.update(a.id(), new AgentWorkPatch(null, "WORKING", "되살림", false, 10, null, null));

    assertThat(changed).isZero();
    var row = dsl.selectFrom(AGENT_WORK).where(AGENT_WORK.ID.eq(a.id())).fetchOne();
    assertThat(row.getState()).isEqualTo("COMPLETED");
    assertThat(row.getNote()).isNull();
    assertThat(eventStates(a.id())).containsExactly("WORKING", "COMPLETED");
  }

  /** 첫 보고 값을 insert 에 함께 담으면 이벤트는 그 값 하나다. */
  @Test
  void insertOutcome_withReportValues_recordsSingleEvent() {
    var a = insert(issueId, humanId, "claude-code", "REVIEW", "PR 올림", 90, 4, 5).orElseThrow();
    var events =
        dsl.selectFrom(AGENT_WORK_EVENT).where(AGENT_WORK_EVENT.WORK_ID.eq(a.id())).fetch();
    assertThat(events)
        .singleElement()
        .satisfies(
            e -> {
              assertThat(e.getState()).isEqualTo("REVIEW");
              assertThat(e.getNote()).isEqualTo("PR 올림");
              assertThat(e.getProgress()).isEqualTo((short) 90);
              assertThat(e.getStepsDone()).isEqualTo((short) 4);
              assertThat(e.getStepsTotal()).isEqualTo((short) 5);
            });
  }

  /** 갱신 전과 값이 같은 update 는 행은 갱신해도(1행) 이벤트를 남기지 않고, 값이 달라지면 하나만 남긴다. */
  @Test
  void update_recordsEvent_onlyWhenValuesChange() {
    var a = insert(issueId, humanId, "claude-code", "WORKING", "시작", 10, null, null).orElseThrow();
    assertThat(eventStates(a.id())).hasSize(1);

    // 같은 상태·note·진행률 재보고 — 행은 갱신(1)되지만 이벤트는 그대로.
    assertThat(
            repo.update(a.id(), new AgentWorkPatch(null, "WORKING", "시작", false, 10, null, null)))
        .isEqualTo(1);
    assertThat(eventStates(a.id())).hasSize(1);

    // note 만 바뀜 — 이벤트 1건 추가.
    repo.update(a.id(), new AgentWorkPatch(null, null, "진행 중", false, null, null, null));
    assertThat(eventStates(a.id())).hasSize(2);
  }
}
