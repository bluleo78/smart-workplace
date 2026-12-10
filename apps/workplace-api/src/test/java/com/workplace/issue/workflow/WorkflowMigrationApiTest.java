package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2490 진행 중 실행을 최신 게시 버전으로 옮기는 한 건 REST({@code POST /issues/{id}/workflow/migrate}).
 *
 * <p>v1 로 시작한 실행(지금 노드 work)에 v2 를 게시한 뒤 옮긴다. 시험 트랜잭션에 합류하고 롤백된다.
 */
@Transactional
@RecordApplicationEvents
class WorkflowMigrationApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  /** work 노드 결과 — 기본(done→check, escalate→triage). */
  private static final String OUTCOMES_DEFAULT =
      "done: { to: check, assignTo: lead }\n      escalate: { to: triage, assignTo: lead }";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired ApplicationEvents events;

  /** 일괄 옮기기의 목록 읽기를 낡게 만드는 데 쓰는 스파이(경합 재현). */
  @MockitoSpyBean WorkflowRunRepository runRepository;

  /** 한 건의 잠금 단계에서 예외를 내는 데 쓰는 스파이. */
  @MockitoSpyBean IssueRepository issueRepository;

  /** 프로젝트 OWNER(관리자). */
  private long pm;

  /** 일반 구성원 — 관리자가 아니다. */
  private long lead;

  private long bot;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WM");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "옮기기", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("지시만 다른 v2 로 옮기면 200 — 버전 2, 지금 노드 지시가 v2 문구")
  void migrate_instructionsOnly_movesToLatest() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));

    JsonNode r = ok(migrate(s.issue, revision(s.issue), null), pm);

    assertThat(r.get("fromVersionNo").asInt()).isEqualTo(1);
    assertThat(r.get("toVersionNo").asInt()).isEqualTo(2);
    assertThat(r.get("migrated").asBoolean()).isTrue();
    assertThat(r.get("workflow").get("versionNo").asInt()).isEqualTo(2);
    JsonNode view = ok(get(API + "/issues/" + s.issue + "/workflow"), pm);
    assertThat(view.get("versionNo").asInt()).isEqualTo(2);
    assertThat(view.get("currentNode").get("instructions").asString()).isEqualTo("새 작업");
  }

  @Test
  @DisplayName("옮긴 뒤 이동은 새 버전의 결과·다음 노드를 따른다")
  void migrate_thenMoveFollowsNewVersion() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(
        s.wf,
        yaml(
            "작업",
            "done: { to: triage, assignTo: lead }\n      escalate: { to: triage, assignTo: lead }"));
    ok(migrate(s.issue, revision(s.issue), null), pm);

    expectAsBot(move(s.issue, revision(s.issue)), 200);

    JsonNode view = ok(get(API + "/issues/" + s.issue + "/workflow"), pm);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("triage");
  }

  @Test
  @DisplayName("옮기면 revision 이 올라 옛 revision 의 이동은 409 STALE")
  void migrate_bumpsRevision_oldMoveIsStale() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    int before = revision(s.issue);
    ok(migrate(s.issue, before, null), pm);

    assertThat(revision(s.issue)).isEqualTo(before + 1);
    JsonNode e = expectAsBot(move(s.issue, before), 409);
    assertThat(code(e)).isEqualTo("WORKFLOW_STALE");
  }

  @Test
  @DisplayName("VERSION_MIGRATED 이벤트 — 버전 번호·지금 노드·실행자")
  void migrate_recordsEvent() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    ok(migrate(s.issue, revision(s.issue), null), pm);

    Record ev = lastEventOfType(s.issue, "VERSION_MIGRATED");
    JsonNode payload = om.readTree(ev.get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("fromVersionNo").asInt()).isEqualTo(1);
    assertThat(payload.get("toVersionNo").asInt()).isEqualTo(2);
    assertThat(payload.get("node").asString()).isEqualTo("work");
    assertThat(payload.get("actor").asLong()).isEqualTo(pm);
    assertThat(ev.get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isEqualTo(pm);
  }

  @Test
  @DisplayName("dryRun — 호환이면 200 migrated=false, 버전·revision·이벤트 그대로")
  void dryRun_writesNothing() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    int rev = revision(s.issue);

    JsonNode r = ok(migrate(s.issue, rev, true), pm);

    assertThat(r.get("dryRun").asBoolean()).isTrue();
    assertThat(r.get("migrated").asBoolean()).isFalse();
    assertThat(r.get("toVersionNo").asInt()).isEqualTo(2);
    assertThat(r.get("workflow").get("versionNo").asInt()).isEqualTo(1);
    assertThat(revision(s.issue)).isEqualTo(rev);
    assertThat(versionNo(s.issue)).isEqualTo(1);
    assertThat(eventCount(s.issue, "VERSION_MIGRATED")).isZero();
  }

  @Test
  @DisplayName("지금 노드가 v2 에 없으면 422 CURRENT_NODE_MISSING, 버전 그대로")
  void currentNodeRemoved_422() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yamlWithoutWork());

    JsonNode e = expect(migrate(s.issue, revision(s.issue), null), pm, 422);

    assertThat(code(e)).isEqualTo("WORKFLOW_MIGRATE_INCOMPATIBLE");
    assertThat(e.get("errors").get("reasons").get(0).get("code").asString())
        .isEqualTo("CURRENT_NODE_MISSING");
    assertThat(e.get("errors").get("fromVersionNo").asInt()).isEqualTo(1);
    assertThat(e.get("errors").get("toVersionNo").asInt()).isEqualTo(2);
    assertThat(versionNo(s.issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("dryRun 도 비호환이면 422")
  void dryRun_incompatible_422() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yamlWithoutWork());

    JsonNode e = expect(migrate(s.issue, revision(s.issue), true), pm, 422);

    assertThat(code(e)).isEqualTo("WORKFLOW_MIGRATE_INCOMPATIBLE");
  }

  @Test
  @DisplayName("지금 노드의 결과가 없어지면 422 CURRENT_OUTCOME_REMOVED")
  void currentOutcomeRemoved_422() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("작업", "escalate: { to: triage, assignTo: lead }"));

    JsonNode e = expect(migrate(s.issue, revision(s.issue), null), pm, 422);

    List<String> codes =
        e.get("errors").get("reasons").valueStream().map(n -> n.get("code").asString()).toList();
    assertThat(codes).contains("CURRENT_OUTCOME_REMOVED");
    assertThat(versionNo(s.issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("관리자가 아니면 403 NOT_MANAGER")
  void nonManager_403() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));

    JsonNode e = expect(migrate(s.issue, revision(s.issue), null), lead, 403);

    assertThat(code(e)).isEqualTo("WORKFLOW_NOT_MANAGER");
    assertThat(versionNo(s.issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("틀린 revision 은 409 STALE")
  void staleRevision_409() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));

    JsonNode e = expect(migrate(s.issue, revision(s.issue) + 5, null), pm, 409);

    assertThat(code(e)).isEqualTo("WORKFLOW_STALE");
    assertThat(versionNo(s.issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("이미 최신 게시 버전이면 409 ALREADY_LATEST")
  void alreadyLatest_409() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));

    JsonNode e = expect(migrate(s.issue, revision(s.issue), null), pm, 409);

    assertThat(code(e)).isEqualTo("WORKFLOW_ALREADY_LATEST");
  }

  @Test
  @DisplayName("실행이 없는 이슈는 409 NOT_ACTIVE")
  void noActiveRun_409() {
    long issue = newIssue();

    JsonNode e = expect(migrate(issue, 0, null), pm, 409);

    assertThat(code(e)).isEqualTo("WORKFLOW_NOT_ACTIVE");
  }

  @Test
  @DisplayName("멈춘(SUSPENDED) 실행도 옮겨지고 멈춘 채 남는다")
  void migrate_suspendedRun_staysSuspended() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    reportBlocked(s.issue);
    assertThat(runStatus(s.issue)).isEqualTo("SUSPENDED");
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));

    JsonNode r = ok(migrate(s.issue, revision(s.issue), null), pm);

    assertThat(r.get("migrated").asBoolean()).isTrue();
    assertThat(r.get("workflow").get("status").asString()).isEqualTo("SUSPENDED");
    assertThat(runStatus(s.issue)).isEqualTo("SUSPENDED");
    assertThat(versionNo(s.issue)).isEqualTo(2);
  }

  // ───────────────────────── 일괄 ─────────────────────────

  @Test
  @DisplayName("일괄 — 호환은 옮기고 비호환은 이유와 함께 거절, 남은 실행 수가 줄어든다")
  void bulk_partialReject() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    long wf = a.wf;
    long b = startedOn(wf);
    expectAsBot(move(b, revision(b)), 200); // B 는 check 로 간다
    publishNext(wf, yamlWithoutCheck());

    JsonNode r = ok(bulk(wf, null, false), pm);

    assertThat(r.get("toVersionNo").asInt()).isEqualTo(2);
    assertThat(r.get("dryRun").asBoolean()).isFalse();
    assertThat(r.get("migrated")).hasSize(1);
    assertThat(r.get("migrated").get(0).get("runId").asLong()).isEqualTo(runId(a.issue));
    assertThat(r.get("migrated").get(0).get("currentNode").asString()).isEqualTo("work");
    assertThat(r.get("migrated").get(0).get("currentNodeName").asString()).isNotBlank();
    assertThat(r.get("migrated").get(0).get("fromVersionNo").asInt()).isEqualTo(1);
    assertThat(r.get("migrated").get(0).get("toVersionNo").asInt()).isEqualTo(2);
    assertThat(r.get("migrated").get(0).get("issueKey").asString()).startsWith(key + "-");
    assertThat(r.get("rejected")).hasSize(1);
    assertThat(r.get("rejected").get(0).get("runId").asLong()).isEqualTo(runId(b));
    assertThat(r.get("rejected").get(0).get("reasons").get(0).get("code").asString())
        .isEqualTo("CURRENT_NODE_MISSING");
    assertThat(r.get("remaining").asInt()).isZero();
    assertThat(versionNo(a.issue)).isEqualTo(2);
    assertThat(versionNo(b)).isEqualTo(1);
    JsonNode versions = ok(get(API + "/workflows/" + wf + "/versions"), pm);
    int v1Active = -1;
    for (JsonNode v : versions) {
      if (v.get("versionNo").asInt() == 1) v1Active = v.get("activeRuns").asInt();
    }
    assertThat(v1Active).isEqualTo(1);
  }

  @Test
  @DisplayName("일괄 dryRun — 목록은 채워지지만 아무것도 쓰지 않는다")
  void bulk_dryRun_writesNothing() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    int rev = revision(a.issue);

    JsonNode r = ok(bulk(a.wf, null, true), pm);

    assertThat(r.get("dryRun").asBoolean()).isTrue();
    assertThat(r.get("migrated")).hasSize(1);
    assertThat(versionNo(a.issue)).isEqualTo(1);
    assertThat(revision(a.issue)).isEqualTo(rev);
    assertThat(eventCount(a.issue, "VERSION_MIGRATED")).isZero();
  }

  @Test
  @DisplayName("일괄 — 끝난(취소된) 실행은 어느 목록에도 없다")
  void bulk_excludesEndedRuns() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "CANCELED")
        .set(WORKFLOW_RUN.ENDED_AT, java.time.OffsetDateTime.now())
        .where(WORKFLOW_RUN.ISSUE_ID.eq(a.issue))
        .execute();

    JsonNode r = ok(bulk(a.wf, null, false), pm);

    assertThat(r.get("migrated")).isEmpty();
    assertThat(r.get("rejected")).isEmpty();
    assertThat(r.get("remaining").asInt()).isZero();
  }

  @Test
  @DisplayName("일괄 fromVersionNo — 그 버전의 실행만 대상")
  void bulk_fromVersionNo_filters() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT)); // v1
    publishNext(a.wf, yaml("둘째", OUTCOMES_DEFAULT)); // v2
    long b = startedOn(a.wf); // v2 실행
    publishNext(a.wf, yaml("셋째", OUTCOMES_DEFAULT)); // v3

    JsonNode r = ok(bulk(a.wf, 1, false), pm);

    assertThat(r.get("toVersionNo").asInt()).isEqualTo(3);
    assertThat(r.get("migrated")).hasSize(1);
    assertThat(r.get("migrated").get(0).get("runId").asLong()).isEqualTo(runId(a.issue));
    assertThat(versionNo(a.issue)).isEqualTo(3);
    assertThat(versionNo(b)).isEqualTo(2);
  }

  @Test
  @DisplayName("일괄 — 없는 fromVersionNo 와 게시본 없는 정의는 빈 결과")
  void bulk_unknownFrom_empty() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));

    JsonNode r = ok(bulk(a.wf, 9, false), pm);

    assertThat(r.get("migrated")).isEmpty();
    assertThat(r.get("rejected")).isEmpty();
    assertThat(versionNo(a.issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("일괄 — 관리자가 아니면 403, 없는 정의는 404")
  void bulk_nonManager_403() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));

    JsonNode e = expect(bulk(a.wf, null, false), lead, 403);

    assertThat(code(e)).isEqualTo("WORKFLOW_NOT_MANAGER");
    assertThat(versionNo(a.issue)).isEqualTo(1);
    expect(bulk(987654321L, null, false), pm, 404);
  }

  @Test
  @DisplayName("일괄 — 프로젝트를 못 보는 비멤버는 실재 id 도 없는 id 와 같은 404")
  void bulk_nonMember_404_sameAsMissing() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    long outsider = human(); // 프로젝트 멤버로 넣지 않는다

    JsonNode real = expect(bulk(a.wf, null, false), outsider, 404);
    JsonNode realDry = expect(bulk(a.wf, null, true), outsider, 404);
    JsonNode missing = expect(bulk(987654321L, null, false), outsider, 404);

    assertThat(code(real)).isEqualTo(code(missing));
    assertThat(real.path("message").asText()).isEqualTo(missing.path("message").asText());
    assertThat(code(realDry)).isEqualTo(code(missing));
    // dryRun 응답 본문 메시지도 없는 id 와 같아야 한다 — dryRun 응답 메시지로도 존재가 새지 않음을 고정(WP-2640)
    assertThat(realDry.path("message").asText()).isEqualTo(missing.path("message").asText());
    assertThat(versionNo(a.issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("일괄 — OPEN 프로젝트는 비멤버도 볼 수 있으므로 관리자가 아니면 403(404 로 숨기지 않음)")
  void bulk_openProjectNonMember_403() {
    // OPEN 프로젝트는 누구나 읽으므로 존재가 이미 보인다 — 404 로 숨길 이유가 없다.
    // canRead 판정의 다른 쪽(읽을 수 있으나 관리자 아님 → 403)을 고정한다(WP-2640).
    TenantContext.set(1L);
    long openProject =
        projectService
            .create(pm, new CreateProjectRequest(uniqueProjectKey("WO"), "공개", "x", "OPEN"))
            .id();
    JsonNode created =
        expect(
            post(API + "/projects/" + openProject + "/workflows")
                .content(
                    json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml("작업", OUTCOMES_DEFAULT))),
            pm,
            201);
    long wf = created.get("id").asLong();
    long outsider = human(); // 프로젝트 멤버로 넣지 않는다

    JsonNode e = expect(bulk(wf, null, true), outsider, 403);

    assertThat(code(e)).isEqualTo("WORKFLOW_NOT_MANAGER");
  }

  @Test
  @DisplayName(
      "일괄 — 목록을 읽은 뒤 끝난 실행·이미 최신인 실행은 잠근 뒤 재확인에서 NOT_ACTIVE·ALREADY_LATEST 로 거절되고 다른 건은 옮겨진다")
  void bulk_recheckAfterLock_rejectsStaleTargets() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    long ended = startedOn(a.wf);
    long latest = startedOn(a.wf);
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    // v2 게시 뒤에 시작한 실행은 이미 최신 버전이다
    long onLatest = startedOn(a.wf);
    RunRow endedRow = runRepository.findRun(runId(ended)).orElseThrow();
    RunRow latestRow = runRepository.findRun(runId(onLatest)).orElseThrow();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "CANCELED")
        .set(WORKFLOW_RUN.ENDED_AT, java.time.OffsetDateTime.now())
        .where(WORKFLOW_RUN.ISSUE_ID.eq(ended))
        .execute();
    // 목록 읽기와 잠금 사이 경합을 재현한다 — 목록(읽기 단계)이 낡아서 끝난 실행·이미 최신인 실행을 함께 돌려준다
    doAnswer(
            inv -> {
              List<RunRow> real = new java.util.ArrayList<>((List<RunRow>) inv.callRealMethod());
              real.add(endedRow);
              real.add(latestRow);
              return real;
            })
        .when(runRepository)
        .findActiveRunsNotOnVersion(anyLong(), anyLong(), any(), anyInt());

    JsonNode r = ok(bulk(a.wf, null, false), pm);

    assertThat(r.get("migrated")).hasSize(2);
    assertThat(versionNo(a.issue)).isEqualTo(2);
    assertThat(versionNo(latest)).isEqualTo(2);
    assertThat(r.get("rejected")).hasSize(2);
    Map<Long, String> codes = new java.util.HashMap<>();
    for (JsonNode j : r.get("rejected")) {
      codes.put(j.get("runId").asLong(), j.get("reasons").get(0).get("code").asString());
    }
    assertThat(codes.get(endedRow.id())).isEqualTo("NOT_ACTIVE");
    assertThat(codes.get(latestRow.id())).isEqualTo("ALREADY_LATEST");
  }

  @Test
  @DisplayName("일괄 — 한 건이 예외로 실패하면 그 건만 ERROR 거절 하나로 돌아오고 다른 건은 옮겨진다")
  void bulk_oneRunThrows_isolatedAsError() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    long b = startedOn(a.wf);
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    // b 이슈의 잠금 단계에서만 데이터 문제로 예외가 나게 한다(건 트랜잭션 안에서 터지는 런타임 예외)
    doAnswer(
            inv -> {
              if ((long) inv.getArgument(0) == b) {
                throw new IllegalStateException("이슈를 읽을 수 없음");
              }
              return inv.callRealMethod();
            })
        .when(issueRepository)
        .findActiveByIdForNoKeyUpdate(anyLong());

    JsonNode r = ok(bulk(a.wf, null, false), pm);

    assertThat(r.get("migrated")).hasSize(1);
    assertThat(r.get("migrated").get(0).get("runId").asLong()).isEqualTo(runId(a.issue));
    assertThat(r.get("rejected")).hasSize(1);
    assertThat(r.get("rejected").get(0).get("runId").asLong()).isEqualTo(runId(b));
    assertThat(r.get("rejected").get(0).get("reasons")).hasSize(1);
    assertThat(r.get("rejected").get(0).get("reasons").get(0).get("code").asString())
        .isEqualTo("ERROR");
    assertThat(versionNo(a.issue)).isEqualTo(2);
    assertThat(versionNo(b)).isEqualTo(1);
  }

  @Test
  @DisplayName("질문 기록(_qa)이 context 에 있어도 옮겨진다 — 예약 키는 노드 출력으로 읽지 않는다")
  void migrate_contextWithQaKey_works() {
    Started s = started(yamlGate("작업"));
    dsl.update(WORKFLOW_RUN)
        .set(
            WORKFLOW_RUN.CONTEXT,
            JSONB.valueOf("{\"_qa\":[{\"node\":\"work\",\"question\":\"?\"}]}"))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(s.issue))
        .execute();
    publishNext(s.wf, yamlGate("새 작업"));

    JsonNode r = ok(migrate(s.issue, revision(s.issue), null), pm);

    assertThat(r.get("migrated").asBoolean()).isTrue();
    assertThat(versionNo(s.issue)).isEqualTo(2);
  }

  @Test
  @DisplayName("지금 노드의 출력을 읽는 뒤 분기가 있어도 옮겨진다 — 지금 노드는 아직 출력이 없다")
  void migrate_currentNodeOutputReadDownstream_works() {
    Started s = started(yamlGate("작업"));
    publishNext(s.wf, yamlGate("새 작업"));

    JsonNode r = ok(migrate(s.issue, revision(s.issue), null), pm);

    assertThat(r.get("migrated").asBoolean()).isTrue();
    assertThat(r.get("toVersionNo").asInt()).isEqualTo(2);
  }

  @Test
  @DisplayName("옮기면 이슈 갱신 알림(resource.changed issue/updated)이 나간다")
  void migrate_emitsIssueUpdated() {
    Started s = started(yaml("작업", OUTCOMES_DEFAULT));
    publishNext(s.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    long before = issueUpdatedCount(s.issue);

    ok(migrate(s.issue, revision(s.issue), null), pm);

    assertThat(issueUpdatedCount(s.issue)).isGreaterThan(before);
  }

  private long issueUpdatedCount(long issue) {
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> "issue".equals(e.resource()) && "updated".equals(e.op()))
        .filter(e -> e.ids().contains(issue))
        .count();
  }

  @Test
  @DisplayName("일괄 — 한 건이 잠금 실패(CannotAcquireLockException)면 그 건만 LOCKED 거절, 다른 건은 옮겨진다")
  void bulk_oneRunLockFailure_isolatedAsLocked() {
    Started a = started(yaml("작업", OUTCOMES_DEFAULT));
    long b = startedOn(a.wf);
    publishNext(a.wf, yaml("새 작업", OUTCOMES_DEFAULT));
    doAnswer(
            inv -> {
              if ((long) inv.getArgument(0) == b) {
                throw new CannotAcquireLockException("lock timeout");
              }
              return inv.callRealMethod();
            })
        .when(issueRepository)
        .findActiveByIdForNoKeyUpdate(anyLong());

    JsonNode r = ok(bulk(a.wf, null, false), pm);

    assertThat(r.get("migrated")).hasSize(1);
    assertThat(r.get("migrated").get(0).get("runId").asLong()).isEqualTo(runId(a.issue));
    assertThat(r.get("rejected")).hasSize(1);
    assertThat(r.get("rejected").get(0).get("runId").asLong()).isEqualTo(runId(b));
    assertThat(r.get("rejected").get(0).get("reasons").get(0).get("code").asString())
        .isEqualTo("LOCKED");
    assertThat(versionNo(a.issue)).isEqualTo(2);
    assertThat(versionNo(b)).isEqualTo(1);
  }

  // ───────────────────────── 도우미 ─────────────────────────

  private record Started(long wf, long issue) {}

  /** work(agent_task, bot)에 머무는 정의. 결과 블록은 들여쓰기 6칸 기준으로 이어 붙인다. */
  private String yaml(String instructions, String outcomes) {
    return """
    schema: genia/workflow@1
    name: 옮기기
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: bot
        instructions: %s
        outcomes:
          %s
      triage: { type: human_task, role: lead, outcomes: { ok: { to: end }, more: { to: check } } }
      check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot), instructions, outcomes);
  }

  /** work(agent_task, 출력 pr)가 끝나면 gate(decision)가 work.pr 로 가르는 정의 — 지금 노드 work 의 출력을 뒤 분기가 읽는다. */
  private String yamlGate(String instructions) {
    return """
    schema: genia/workflow@1
    name: 옮기기
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: bot
        instructions: %s
        outputs: { pr: { type: string, required: true } }
        outcomes:
          done: { to: gate }
      gate:
        type: decision
        conditions:
          - { when: { context: work.pr, equals: x }, to: end }
        default: end
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot), instructions);
  }

  /** work 노드가 없는 정의 — route 가 바로 triage 로 간다. */
  private String yamlWithoutWork() {
    return """
    schema: genia/workflow@1
    name: 옮기기
    roles:
      lead: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: triage }
      triage: { type: human_task, role: lead, outcomes: { ok: { to: end }, more: { to: check } } }
      check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead));
  }

  private Started started(String yaml) {
    long wf = publish(yaml);
    long issue = newIssue();
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    return new Started(wf, issue);
  }

  /** 이미 게시된 정의로 새 이슈에서 실행을 시작한다. */
  private long startedOn(long wf) {
    long issue = newIssue();
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    return issue;
  }

  private long runId(long issue) {
    return dsl.select(WORKFLOW_RUN.ID)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.ID);
  }

  private MockHttpServletRequestBuilder bulk(long wf, Integer fromVersionNo, boolean dryRun) {
    Map<String, Object> body = new LinkedHashMap<>();
    if (fromVersionNo != null) body.put("fromVersionNo", fromVersionNo);
    body.put("dryRun", dryRun);
    return post(API + "/workflows/" + wf + "/runs/migrate").content(om.writeValueAsString(body));
  }

  /** check 노드가 없는 정의 — triage 의 more 도 없앴다. work 는 그대로(done·escalate 모두 triage). */
  private String yamlWithoutCheck() {
    return """
    schema: genia/workflow@1
    name: 옮기기
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: bot
        instructions: 작업
        outcomes:
          done: { to: triage, assignTo: lead }
          escalate: { to: triage, assignTo: lead }
      triage: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot));
  }

  /** 초안을 바꿔 다음 버전을 게시한다. */
  private void publishNext(long wf, String yaml) {
    expect(put(API + "/workflows/" + wf + "/draft").content(json("yaml", yaml)), pm, 200);
    expect(post(API + "/workflows/" + wf + "/publish").content("{}"), pm, 200);
  }

  private MockHttpServletRequestBuilder migrate(long issue, int revision, Boolean dryRun) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("expectedRevision", revision);
    if (dryRun != null) body.put("dryRun", dryRun);
    return post(API + "/issues/" + issue + "/workflow/migrate")
        .content(om.writeValueAsString(body));
  }

  /** work 의 done 결과로 옮기는 이동 요청. */
  private MockHttpServletRequestBuilder move(long issue, int revision) {
    return post(API + "/issues/" + issue + "/workflow/move")
        .content(
            json(
                "fromNode",
                "work",
                "outcome",
                "done",
                "expectedRevision",
                revision,
                "idempotencyKey",
                UUID.randomUUID().toString()));
  }

  private long publish(String yaml) {
    JsonNode created =
        expect(
            post(API + "/projects/" + projectId + "/workflows")
                .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml)),
            pm,
            201);
    long id = created.get("id").asLong();
    expect(post(API + "/workflows/" + id + "/publish"), pm, 200);
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm);
    return id;
  }

  private long newIssue() {
    JsonNode body =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    long id = body.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, id, lead);
    return id;
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private long agent() {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    // 이동을 직접 하려면 issue:write 를 가진 USER 역할이 필요하다(없으면 담당 판정 앞에서 403).
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  /** bot 이 BLOCKED 를 보고해 실행을 멈춘다. */
  private void reportBlocked(long issue) {
    int number =
        dsl.select(com.workplace.jooq.Tables.ISSUE.NUMBER)
            .from(com.workplace.jooq.Tables.ISSUE)
            .where(com.workplace.jooq.Tables.ISSUE.ID.eq(issue))
            .fetchSingle(com.workplace.jooq.Tables.ISSUE.NUMBER);
    var req =
        put(API + "/projects/" + key + "/issues/" + number + "/agent-work")
            .contentType(MediaType.APPLICATION_JSON)
            .content(json("state", "BLOCKED", "note", "막힘"));
    send(req, botKey(), 200, true);
  }

  private String botKey() {
    return agentKeyService.issue(pm, bot, new IssueAgentKeyRequest("wf")).plaintextKey();
  }

  private int revision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.STATUS);
  }

  /** 실행이 가리키는 버전의 번호. */
  private int versionNo(long issue) {
    return ok(get(API + "/issues/" + issue + "/workflow"), pm).get("versionNo").asInt();
  }

  private int eventCount(long issue, String type) {
    return dsl.fetchCount(
        dsl.select()
            .from(WORKFLOW_RUN_EVENT)
            .join(WORKFLOW_RUN)
            .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
            .and(WORKFLOW_RUN_EVENT.TYPE.eq(type)));
  }

  private Record lastEventOfType(long issue, String type) {
    return dsl.select(
            WORKFLOW_RUN_EVENT.TYPE, WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq(type))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  private static String code(JsonNode body) {
    return body.get("errors").get("code").asString();
  }

  private String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  private JsonNode expectAsBot(MockHttpServletRequestBuilder req, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    return send(req, botKey(), status, false);
  }

  /** AI 키·수행 도구 헤더로 보낸다. */
  private JsonNode send(
      MockHttpServletRequestBuilder req, String agentKey, int status, boolean ignored) {
    req.header("Authorization", "Bearer " + agentKey);
    req.header(AgentToolContext.HEADER, "claude-code");
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(status);
      return text.isBlank() ? null : om.readTree(text);
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }

  private JsonNode ok(MockHttpServletRequestBuilder req, long caller) {
    return expect(req, caller, 200);
  }

  private JsonNode expect(MockHttpServletRequestBuilder req, long caller, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(status);
      return text.isBlank() ? null : om.readTree(text);
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }
}
