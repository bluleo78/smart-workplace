package com.workplace.issue.controller;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.jooq.Tables.WORKFLOW_VERSION;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueAssigneeService;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import com.workplace.support.TestFixtures;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * AI 위임 작업 목록·건수 API(WP-377 §5.2) — GET /api/v1/me/ai-tasks, /counts. 실 JWT + MockMvc 로 범위(나와
 * 관련·전체)·급한 순 정렬·상태 필터·복합 커서 페이지 경계·건수를 검증한다. 테스트 트랜잭션 안에서 시드하고 롤백한다.
 */
@Transactional
class AiTasksControllerTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueAssigneeService issueAssigneeService;

  /** 호출자(사람). */
  private long me;

  /** 같은 프로젝트의 다른 사람. */
  private long other;

  /** AI 구성원. */
  private long agent;

  /** 호출자가 소유한(=멤버인) 프로젝트. */
  private long projectId;

  /** 다음 이슈 번호. */
  private int nextNumber = 1;

  /** 웹 「완료」 칩이 보내는 종료 상태 묶음(WP-396). */
  private static final String DONE_STATES = "COMPLETED,FAILED,CANCELED,REJECTED";

  @BeforeEach
  void seedUsersAndProject() {
    me = createUser("ai-me");
    other = createUser("ai-ot");
    agent = createAgentUser("ai-agent");
    var project = projectService.create(me, new CreateProjectRequest(uniqueKey("AT"), "P-ai", "x"));
    projectId = project.id();
    projectMemberRepository.insert(projectId, other, "MEMBER");
  }

  // ---------------------------------------------------------------- 사람 차례(WP-2265)

  /** agent_work 가 없어도 활성 실행이 사람 노드에 있으면 MINE(담당자=나)·ALL·건수·답변 필요 필터에 나온다. */
  @Test
  void 사람_차례_이슈는_작업기록이_없어도_목록과_건수에_답변필요로_나온다() throws Exception {
    long t = issue("turn", other);
    humanTurn(t, "RUNNING", "confirm", me);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("turn");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL"))).containsExactly("turn");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=INPUT_REQUIRED")))
        .containsExactly("turn");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 1)
        .containsEntry("inputRequired", 1)
        .containsEntry("working", 0)
        .containsEntry("done", 0);
    // 완료 보기에는 나오지 않는다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES))).isEmpty();
  }

  /** AI 노드이거나 끝난·멈춘 실행, 종료된 이슈는 사람 차례가 아니다 — 멈춘(SUSPENDED) 실행은 이제 「조치 필요」다(WP-2362). */
  @Test
  void AI노드_끝난실행_SUSPENDED_종료이슈는_사람_차례가_아니다() throws Exception {
    humanTurn(issue("agent-node", me), "RUNNING", "dev", me, "agent_task");
    humanTurn(issue("completed", me), "COMPLETED", "confirm", me);
    humanTurn(issue("canceled", me), "CANCELED", "confirm", me);
    humanTurn(issue("suspended", me), "SUSPENDED", "confirm", me);
    long closed = issue("closed", me);
    humanTurn(closed, "WAITING", "confirm", me);
    setStatus(closed, "DONE");
    long waiting = issue("waiting", me);
    humanTurn(waiting, "WAITING", "confirm", me);

    // 사람 차례(답변 필요)에는 waiting 만 든다. 멈춘 실행(suspended)은 조치 필요로 따로 나온다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=INPUT_REQUIRED")))
        .containsExactly("waiting");
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL"))
        .containsEntry("all", 2)
        .containsEntry("inputRequired", 1)
        .containsEntry("actionRequired", 1);
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=ACTION_REQUIRED")))
        .containsExactly("suspended");
  }

  /** 내 이슈도·내 담당 방문도 아니면 MINE 에는 없고 ALL 에는 있다. 내가 방문 담당이면 MINE 에도 나온다. */
  @Test
  void 사람_차례_범위_MINE_은_내_이슈나_내_담당_방문만() throws Exception {
    humanTurn(issue("not-mine", other), "RUNNING", "confirm", other);
    humanTurn(issue("mine-node", other), "RUNNING", "confirm", me);
    humanTurn(issue("mine-issue", me), "RUNNING", "confirm", other);

    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactlyInAnyOrder("mine-node", "mine-issue");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL")))
        .containsExactlyInAnyOrder("not-mine", "mine-node", "mine-issue");
    assertThat(counts("/api/v1/me/ai-tasks/counts")).containsEntry("all", 2);
  }

  /** AI 행 INPUT_REQUIRED 와 사람 차례가 겹쳐도 한 행·건수 1. */
  @Test
  void AI_질문대기와_사람_차례가_겹쳐도_한_행_건수_1() throws Exception {
    long t = issue("both", me);
    assign(t, agent);
    work(t, agent, "INPUT_REQUIRED");
    humanTurn(t, "WAITING", "confirm", me);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("both");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 1)
        .containsEntry("inputRequired", 1);
  }

  /** 응답 항목에 workflowTurn(노드 이름·담당·enteredAt·asking)이 실리고, 일반 항목은 생략된다. */
  @Test
  void 사람_차례_응답에_workflowTurn_이_실린다() throws Exception {
    long t = issue("turn", me);
    humanTurn(t, "WAITING", "confirm", me, "human_task", "검토", "dev");
    long ask = issue("ask", me);
    humanTurn(ask, "WAITING", "q", me, "human_task", null, null);
    long w = issue("work", me);
    assign(w, agent);
    work(w, agent, "WORKING");

    JsonNode items = getJson("/api/v1/me/ai-tasks?scope=ALL").get("items");
    JsonNode turn = null;
    JsonNode plainNode = null;
    JsonNode work = null;
    for (JsonNode it : items) {
      switch (it.get("title").asString()) {
        case "turn" -> turn = it.get("workflowTurn");
        case "ask" -> plainNode = it.get("workflowTurn");
        default -> work = it.get("workflowTurn");
      }
    }
    assertThat(turn.get("nodeKey").asString()).isEqualTo("confirm");
    assertThat(turn.get("nodeName").asString()).isEqualTo("검토");
    // returnTo 가 있는 노드는 질문 대기(asking=true), 없는 노드는 false·이름 없으면 key.
    assertThat(turn.get("asking").asBoolean()).isTrue();
    assertThat(turn.get("assignees").get(0).get("id").asLong()).isEqualTo(me);
    assertThat(turn.get("enteredAt").asString()).isNotBlank();
    assertThat(plainNode.get("nodeName").asString()).isEqualTo("q");
    assertThat(plainNode.get("asking").asBoolean()).isFalse();
    assertThat(work).isNull();
  }

  /** 사람 차례 행이 커서 페이지 경계에서 중복·누락되지 않는다. */
  @Test
  void 사람_차례_행은_커서_페이지에서_중복_누락_없다() throws Exception {
    for (int i = 0; i < 5; i++) {
      humanTurn(issue("turn-" + i, me), "RUNNING", "confirm", me);
    }
    long w = issue("work", me);
    assign(w, agent);
    work(w, agent, "WORKING");

    List<String> all = field(walk(2), "title");
    assertThat(all).hasSize(6).doesNotHaveDuplicates();
  }

  /** 살아 있는 AI 행이 있으면 사람 차례는 「답변 필요」로 세지 않는다 — 화면 배지는 AI 상태라 칩·정렬이 어긋나지 않게(WP-2265 리뷰 후속). */
  @Test
  void 살아있는_AI_행이_있으면_사람_차례는_답변필요로_세지_않고_AI_상태로_센다() throws Exception {
    long t = issue("live-ai", me);
    assign(t, agent);
    work(t, agent, "WORKING");
    humanTurn(t, "WAITING", "confirm", me);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("live-ai");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 1)
        .containsEntry("working", 1)
        .containsEntry("inputRequired", 0);
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=INPUT_REQUIRED"))).isEmpty();
  }

  /** 내 범위 밖 사람 차례는 다른 이유로 목록에 든 행에도 workflowTurn 을 싣지 않는다(전체 범위는 싣는다). */
  @Test
  void 범위_밖_사람_차례는_다른_이유로_보이는_행에도_workflowTurn_을_싣지_않는다() throws Exception {
    long t = issue("out-of-scope", other);
    work(t, me, "WORKING");
    humanTurn(t, "RUNNING", "confirm", other);

    JsonNode mine = getJson("/api/v1/me/ai-tasks").get("items");
    assertThat(mine).hasSize(1);
    assertThat(mine.get(0).get("workflowTurn")).isNull();
    JsonNode all = getJson("/api/v1/me/ai-tasks?scope=ALL").get("items");
    assertThat(all.get(0).get("workflowTurn")).isNotNull();
  }

  // ---------------------------------------------------------------- 조치 필요(WP-2362)

  /** 멈춘(SUSPENDED) 실행은 작업 기록이 없어도 목록·건수·조치 필요 필터에 나오고 멈춘 지점·까닭이 실린다. 완료 보기에는 없다. */
  @Test
  void 멈춘_실행은_조치필요로_목록_건수_필터에_나온다() throws Exception {
    long human = issue("blocked-human", me);
    suspended(human, me, "human_task", "승인", "배포 승인 대기 불가", "NODE_BLOCKED");
    // AI 노드(agent_task) 멈춤도 나온다.
    long ai = issue("failed-ai", me);
    suspended(ai, agent, "agent_task", "개발", "빌드 실패", "NODE_FAILED");

    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactlyInAnyOrder("blocked-human", "failed-ai");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=ACTION_REQUIRED")))
        .containsExactlyInAnyOrder("blocked-human", "failed-ai");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 2)
        .containsEntry("actionRequired", 2)
        .containsEntry("inputRequired", 0)
        .containsEntry("blocked", 0)
        .containsEntry("done", 0);
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES))).isEmpty();

    for (JsonNode it : getJson("/api/v1/me/ai-tasks?agentState=ACTION_REQUIRED").get("items")) {
      JsonNode s = it.get("workflowSuspended");
      assertThat(s).isNotNull();
      if (it.get("title").asString().equals("blocked-human")) {
        assertThat(s.get("nodeKey").asString()).isEqualTo("node-s");
        assertThat(s.get("nodeName").asString()).isEqualTo("승인");
        assertThat(s.get("suspendReason").get("rule").asString()).isEqualTo("BLOCKED");
        assertThat(s.get("suspendReason").get("message").asString()).isEqualTo("배포 승인 대기 불가");
        // 담당 칸용 — 멈춘 방문의 담당 사용자가 실린다(AI 작업 기록이 없어도).
        assertThat(s.get("assignees")).hasSize(1);
        assertThat(s.get("assignees").get(0).get("id").asLong()).isEqualTo(me);
        // 멈춘 시각은 멈춤 이벤트 시각(약 1시간 전)이지 방문 진입 시각(약 3시간 전)이 아니다.
        long mins =
            Duration.between(Instant.parse(s.get("suspendedAt").asString()), Instant.now())
                .toMinutes();
        assertThat(mins).isBetween(55L, 65L);
      } else {
        assertThat(s.get("nodeName").asString()).isEqualTo("개발");
        assertThat(s.get("suspendReason").get("rule").asString()).isEqualTo("FAILED");
        assertThat(s.get("assignees").get(0).get("id").asLong()).isEqualTo(agent);
      }
    }
  }

  /** 반응 없음 멈춤(NODE_UNRESPONSIVE)은 UNRESPONSIVE 로 읽힌다. */
  @Test
  void 반응없음_멈춤_이벤트는_UNRESPONSIVE_rule_로_실린다() throws Exception {
    suspended(issue("unresponsive", me), agent, "agent_task", "개발", null, "NODE_UNRESPONSIVE");

    JsonNode s = getJson("/api/v1/me/ai-tasks").get("items").get(0).get("workflowSuspended");
    assertThat(s.get("suspendReason").get("rule").asString()).isEqualTo("UNRESPONSIVE");
  }

  /** 담당 없음 멈춤(WP-3243) — 이슈에 AI 담당이 없고 방문 담당도 비어도 조치 필요로 나오고 까닭 cause 가 UNASSIGNED 로 실린다. */
  @Test
  void actionRequired_includesUnassignedRunWithoutAgentAssignee() throws Exception {
    long t = issue("unassigned-susp", me);
    suspended(t, agent, "agent_task", "개발", "이 단계를 맡은 담당이 없습니다", "NODE_UNRESPONSIVE");
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[0])
        .where(NODE_RUN.NODE_KEY.eq("node-s"))
        .and(
            NODE_RUN.RUN_ID.in(
                dsl.select(WORKFLOW_RUN.ID).from(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.eq(t))))
        .execute();
    dsl.update(WORKFLOW_RUN_EVENT)
        .set(
            WORKFLOW_RUN_EVENT.PAYLOAD,
            org.jooq.impl.DSL.field(
                "{0} || '{\"rule\":\"UNASSIGNED\"}'::jsonb",
                org.jooq.JSONB.class, WORKFLOW_RUN_EVENT.PAYLOAD))
        .where(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_UNRESPONSIVE"))
        .and(
            WORKFLOW_RUN_EVENT.RUN_ID.in(
                dsl.select(WORKFLOW_RUN.ID).from(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.eq(t))))
        .execute();

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=ACTION_REQUIRED")))
        .containsExactly("unassigned-susp");
    JsonNode s =
        getJson("/api/v1/me/ai-tasks?agentState=ACTION_REQUIRED")
            .get("items")
            .get(0)
            .get("workflowSuspended");
    assertThat(s.get("suspendReason").get("cause").asString()).isEqualTo("UNASSIGNED");
  }

  /** 조치 필요는 살아 있는 AI 작업이 있어도 우선하고, 다른 상태 칩·필터에서는 빠진다(미완료 보기에는 든다). */
  @Test
  void 조치필요는_살아있는_AI_작업이_있어도_우선하고_다른_칩에서는_빠진다() throws Exception {
    long t = issue("susp-and-working", me);
    assign(t, agent);
    work(t, agent, "WORKING");
    suspended(t, agent, "agent_task", "개발", "멈춤", "NODE_BLOCKED");

    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 1)
        .containsEntry("actionRequired", 1)
        .containsEntry("working", 0)
        .containsEntry("inputRequired", 0);
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=WORKING"))).isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=ACTION_REQUIRED")))
        .containsExactly("susp-and-working");
    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("susp-and-working");
  }

  /**
   * WP-2689: 보고가 끊긴 WORKING(사람) + 살아 있는 SCHEDULED(AI) 한 이슈 — 칩은 SCHEDULED 로만 걸리고(WORKING 칩에서 빠진다),
   * 정렬은 같은 SCHEDULED 이슈와 같은 급(이슈 id 최신순)이다.
   */
  @Test
  void 끊긴_작업기록은_칩과_정렬에서_살아있는_기록_뒤로_WP2689() throws Exception {
    long mixed = issue("mixed", me);
    assign(mixed, agent);
    work(mixed, me, "WORKING", Instant.now().minus(Duration.ofHours(3)));
    work(mixed, agent, "SCHEDULED", Instant.now());
    long sched = issue("sched-only", me);
    assign(sched, agent);
    work(sched, agent, "SCHEDULED", Instant.now());
    long working = issue("working-fresh", me);
    assign(working, agent);
    work(working, agent, "WORKING", Instant.now());

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=WORKING")))
        .containsExactly("working-fresh");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=SCHEDULED")))
        .containsExactlyInAnyOrder("mixed", "sched-only");
    // 같은 SCHEDULED 급 안은 이슈 id 최신순(sched-only → mixed), WORKING 보다 뒤.
    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactly("working-fresh", "sched-only", "mixed");
  }

  /**
   * WP-2689 리뷰 후속: 마지막 보고 시각(정렬 시각과 같은 값)도 순위와 같은 기록 집합(fresh)으로 — 부모의 끊긴 WORKING 의 더 늦은
   * 보고(REF-3h)가 아니라 대표 SCHEDULED 의 보고(REF-6h)가 가족 최근 보고가 된다(하위는 그보다 이른 REF-8h).
   */
  @Test
  void 마지막_보고_시각도_끊긴_기록을_빼고_본다_WP2689() throws Exception {
    long p = issue("P", me);
    long c = issue("C", me);
    setParent(c, p);
    for (long id : List.of(p, c)) assign(id, agent);
    work(p, me, "WORKING", REF.minus(Duration.ofHours(3)));
    work(p, agent, "SCHEDULED", REF.minus(Duration.ofHours(6)));
    work(c, agent, "SCHEDULED", REF.minus(Duration.ofHours(8)));

    JsonNode f = rowOf(getJson("/api/v1/me/ai-tasks?size=100"), "P").at("/aiGroup/family");
    assertThat(Instant.parse(f.get("lastReportAt").asString()))
        .isEqualTo(REF.minus(Duration.ofHours(6)));
    // 대표가 살아 있는 SCHEDULED 라 끊긴 WORKING 하나로 가족 머리가 무소식이 되지 않는다(리뷰 수정 요청).
    assertThat(f.get("stale").asBoolean()).isFalse();
  }

  /** WP-2689: 끊긴 WORKING 하나뿐인 가족 머리는 여전히 무소식이다(하위도 오래됨). */
  @Test
  void 끊긴_작업기록뿐인_가족_머리는_여전히_무소식이다_WP2689() throws Exception {
    long p = issue("P", me);
    long c = issue("C", me);
    setParent(c, p);
    for (long id : List.of(p, c)) assign(id, agent);
    work(p, agent, "WORKING", REF.minus(Duration.ofHours(3)));
    work(c, agent, "SCHEDULED", REF.minus(Duration.ofHours(8)));

    JsonNode f = rowOf(getJson("/api/v1/me/ai-tasks?size=100"), "P").at("/aiGroup/family");
    assertThat(f.get("stale").asBoolean()).isTrue();
  }

  /** WP-2689: 끊긴 WORKING 하나뿐이면 여전히 WORKING 칩에 걸리고, 끊긴 WORKING + 질문 대기는 질문 대기 급이다. */
  @Test
  void 끊긴_작업기록뿐이면_그대로_칩에_걸린다_WP2689() throws Exception {
    long only = issue("stale-only", me);
    assign(only, agent);
    work(only, agent, "WORKING", Instant.now().minus(Duration.ofHours(3)));
    long input = issue("stale-and-input", me);
    assign(input, agent);
    work(input, me, "WORKING", Instant.now().minus(Duration.ofHours(3)));
    work(input, agent, "INPUT_REQUIRED", Instant.now());

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=WORKING")))
        .containsExactly("stale-only");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=INPUT_REQUIRED")))
        .containsExactly("stale-and-input");
    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactly("stale-and-input", "stale-only");
  }

  /** 정렬 — 조치 필요는 답변 필요와 같은 순위(같은 순위 안은 이슈 id 최신순)이고 검토 필요보다 앞이다. */
  @Test
  void 조치필요는_답변필요와_같은_순위로_정렬된다() throws Exception {
    long inputA = issue("input-a", me);
    assign(inputA, agent);
    work(inputA, agent, "INPUT_REQUIRED");
    long susp = issue("susp", me);
    suspended(susp, agent, "agent_task", "개발", "멈춤", "NODE_BLOCKED");
    long inputB = issue("input-b", me);
    assign(inputB, agent);
    work(inputB, agent, "INPUT_REQUIRED");
    long review = issue("review", me);
    assign(review, agent);
    work(review, agent, "REVIEW");

    // 같은 순위(input-b, susp, input-a 가 id 최신순)이고 순위가 낮은 review 는 가장 뒤.
    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactly("input-b", "susp", "input-a", "review");
  }

  /**
   * 범위 — MINE 은 내 이슈·내 담당 방문의 멈춤만, ALL 은 모두. 종료 이슈의 멈춘 실행은 어디에도 없다. 범위 밖이면 workflowSuspended 도 싣지
   * 않는다.
   */
  @Test
  void 범위_밖_멈춘_실행은_새지_않는다() throws Exception {
    suspended(issue("not-mine", other), other, "human_task", "승인", "x", "NODE_BLOCKED");
    suspended(issue("mine-node", other), me, "human_task", "승인", "x", "NODE_BLOCKED");
    suspended(issue("mine-issue", me), other, "human_task", "승인", "x", "NODE_BLOCKED");
    long closed = issue("closed", me);
    suspended(closed, me, "human_task", "승인", "x", "NODE_BLOCKED");
    setStatus(closed, "DONE");
    // 내 범위 밖 멈춤이 다른 이유(내가 AI 도구로 작업 중)로 보이는 행에는 workflowSuspended 가 없어야 한다.
    long leak = issue("leak", other);
    work(leak, me, "WORKING");
    suspended(leak, other, "human_task", "승인", "x", "NODE_BLOCKED");

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=ACTION_REQUIRED")))
        .containsExactlyInAnyOrder("mine-node", "mine-issue");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("actionRequired", 2)
        .containsEntry("working", 1);
    for (JsonNode it : getJson("/api/v1/me/ai-tasks").get("items")) {
      String title = it.get("title").asString();
      if (title.equals("leak")) {
        assertThat(it.get("workflowSuspended")).isNull();
      } else {
        assertThat(it.get("workflowSuspended")).as(title).isNotNull();
      }
    }

    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=ACTION_REQUIRED")))
        .containsExactlyInAnyOrder("not-mine", "mine-node", "mine-issue", "leak");
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL")).containsEntry("actionRequired", 4);
  }

  /**
   * 지금 노드의 옛 방문(1)만 내가 담당이었고 최근 방문(2)은 남이 담당이면 — 범위는 최근 방문 기준이라 MINE 에는 없고 ALL 에는 있다(WP-2362 리뷰).
   */
  @Test
  void 옛_방문만_내_담당이면_범위_밖이다_최근_방문_기준() throws Exception {
    long t = issue("old-visit-mine", other);
    suspended(t, me, "human_task", "승인", "x", "NODE_BLOCKED");
    long run =
        dsl.select(WORKFLOW_RUN.ID)
            .from(WORKFLOW_RUN)
            .where(WORKFLOW_RUN.ISSUE_ID.eq(t))
            .fetchOne(WORKFLOW_RUN.ID);
    dsl.insertInto(NODE_RUN)
        .set(NODE_RUN.RUN_ID, run)
        .set(NODE_RUN.NODE_KEY, "node-s")
        .set(NODE_RUN.VISIT_NO, 2)
        .set(NODE_RUN.STATUS, "FAILED")
        .set(NODE_RUN.ERROR, "다시 멈춤")
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {other})
        .execute();

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=ACTION_REQUIRED"))).isEmpty();
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 0)
        .containsEntry("actionRequired", 0);
    JsonNode all = getJson("/api/v1/me/ai-tasks?scope=ALL").get("items");
    assertThat(all).hasSize(1);
    assertThat(all.get(0).get("workflowSuspended").get("suspendReason").get("message").asString())
        .isEqualTo("다시 멈춤");
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL")).containsEntry("actionRequired", 1);
  }

  /** 멈춤 이벤트가 없으면 연쇄 한도(VISIT_LIMIT), 시각은 방문 진입 시각. 노드 이름이 없으면 key 로 대신한다. */
  @Test
  void 멈춤_이벤트가_없으면_VISIT_LIMIT_노드이름이_없으면_key() throws Exception {
    suspended(issue("limit", me), agent, "agent_task", null, "방문 한도", null);

    JsonNode s = getJson("/api/v1/me/ai-tasks").get("items").get(0).get("workflowSuspended");
    assertThat(s.get("suspendReason").get("rule").asString()).isEqualTo("VISIT_LIMIT");
    assertThat(s.get("suspendReason").get("message").asString()).isEqualTo("방문 한도");
    assertThat(s.get("nodeName").asString()).isEqualTo("node-s");
    long mins =
        Duration.between(Instant.parse(s.get("suspendedAt").asString()), Instant.now()).toMinutes();
    assertThat(mins).isBetween(175L, 185L);
  }

  /** 조치 필요 행이 커서 페이지 경계에서 중복·누락되지 않는다. */
  @Test
  void 조치필요_행은_커서_페이지에서_중복_누락_없다() throws Exception {
    for (int i = 0; i < 5; i++) {
      suspended(issue("susp-" + i, me), agent, "agent_task", "개발", "멈춤", "NODE_BLOCKED");
    }
    long w = issue("work", me);
    assign(w, agent);
    work(w, agent, "WORKING");

    List<String> all = field(walk(2), "title");
    assertThat(all).hasSize(6).doesNotHaveDuplicates();
    assertThat(all.subList(0, 5)).allMatch(s -> s.startsWith("susp-"));
  }

  /**
   * 이슈에 멈춘(SUSPENDED) 실행을 심는다(WP-2362) — 지금 노드(node-s, nodeType, 이름 name)에 담당 {@code assignee} 의
   * 방문(BLOCKED/FAILED, error)을 두고, eventType 이 있으면 그 멈춤 이벤트를 방문에 묶어 남긴다. 방문 진입은 3시간 전, 멈춤 이벤트는 1시간
   * 전이다.
   */
  private void suspended(
      long issueId, long assignee, String nodeType, String name, String error, String eventType) {
    long wf =
        dsl.insertInto(WORKFLOW)
            .set(WORKFLOW.PROJECT_ID, projectId)
            .set(WORKFLOW.NAME, "wf-" + UUID.randomUUID())
            .set(WORKFLOW.DRAFT_YAML, "x")
            .set(WORKFLOW.DRAFT_UPDATED_AT, OffsetDateTime.now())
            .returning(WORKFLOW.ID)
            .fetchOne()
            .getId();
    String model =
        "{\"nodes\":[{\"key\":\"node-s\",\"type\":\""
            + nodeType
            + "\""
            + (name == null ? "" : ",\"name\":\"" + name + "\"")
            + "}]}";
    long ver =
        dsl.insertInto(WORKFLOW_VERSION)
            .set(WORKFLOW_VERSION.WORKFLOW_ID, wf)
            .set(WORKFLOW_VERSION.VERSION_NO, 1)
            .set(WORKFLOW_VERSION.SOURCE_YAML, "x")
            .set(WORKFLOW_VERSION.MODEL, org.jooq.JSONB.valueOf(model))
            .returning(WORKFLOW_VERSION.ID)
            .fetchOne()
            .getId();
    long run =
        dsl.insertInto(WORKFLOW_RUN)
            .set(WORKFLOW_RUN.ISSUE_ID, issueId)
            .set(WORKFLOW_RUN.WORKFLOW_VERSION_ID, ver)
            .set(WORKFLOW_RUN.STATUS, "SUSPENDED")
            .set(WORKFLOW_RUN.CURRENT_NODE, "node-s")
            .returning(WORKFLOW_RUN.ID)
            .fetchOne()
            .getId();
    long visit =
        dsl.insertInto(NODE_RUN)
            .set(NODE_RUN.RUN_ID, run)
            .set(NODE_RUN.NODE_KEY, "node-s")
            .set(NODE_RUN.VISIT_NO, 1)
            .set(NODE_RUN.STATUS, "NODE_BLOCKED".equals(eventType) ? "BLOCKED" : "FAILED")
            .set(NODE_RUN.ERROR, error)
            .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {assignee})
            .set(NODE_RUN.ENTERED_AT, OffsetDateTime.now().minusHours(3))
            .returning(NODE_RUN.ID)
            .fetchOne()
            .getId();
    if (eventType != null) {
      dsl.insertInto(WORKFLOW_RUN_EVENT)
          .set(WORKFLOW_RUN_EVENT.RUN_ID, run)
          .set(WORKFLOW_RUN_EVENT.TYPE, eventType)
          .set(WORKFLOW_RUN_EVENT.PAYLOAD, org.jooq.JSONB.valueOf("{\"nodeRunId\":" + visit + "}"))
          .set(WORKFLOW_RUN_EVENT.AT, OffsetDateTime.now().minusHours(1))
          .execute();
    }
  }

  /** 이슈에 활성 실행을 심고 지금 노드(node, type)에 담당 {@code assignee} 의 ACTIVE 방문을 둔다. */
  private void humanTurn(long issueId, String runStatus, String node, long assignee) {
    humanTurn(issueId, runStatus, node, assignee, "human_task");
  }

  private void humanTurn(
      long issueId, String runStatus, String node, long assignee, String nodeType) {
    humanTurn(issueId, runStatus, node, assignee, nodeType, null, null);
  }

  /** 노드 이름·returnTo 까지 지정한다(null 이면 모델 노드에 싣지 않음). */
  private void humanTurn(
      long issueId,
      String runStatus,
      String node,
      long assignee,
      String nodeType,
      String name,
      String returnTo) {
    long wf =
        dsl.insertInto(WORKFLOW)
            .set(WORKFLOW.PROJECT_ID, projectId)
            .set(WORKFLOW.NAME, "wf-" + UUID.randomUUID())
            .set(WORKFLOW.DRAFT_YAML, "x")
            .set(WORKFLOW.DRAFT_UPDATED_AT, OffsetDateTime.now())
            .returning(WORKFLOW.ID)
            .fetchOne()
            .getId();
    String model =
        "{\"nodes\":[{\"key\":\""
            + node
            + "\",\"type\":\""
            + nodeType
            + "\""
            + (name == null ? "" : ",\"name\":\"" + name + "\"")
            + (returnTo == null ? "" : ",\"returnTo\":\"" + returnTo + "\"")
            + "}]}";
    long ver =
        dsl.insertInto(WORKFLOW_VERSION)
            .set(WORKFLOW_VERSION.WORKFLOW_ID, wf)
            .set(WORKFLOW_VERSION.VERSION_NO, 1)
            .set(WORKFLOW_VERSION.SOURCE_YAML, "x")
            .set(WORKFLOW_VERSION.MODEL, org.jooq.JSONB.valueOf(model))
            .returning(WORKFLOW_VERSION.ID)
            .fetchOne()
            .getId();
    boolean ended = runStatus.equals("COMPLETED") || runStatus.equals("CANCELED");
    long run =
        dsl.insertInto(WORKFLOW_RUN)
            .set(WORKFLOW_RUN.ISSUE_ID, issueId)
            .set(WORKFLOW_RUN.WORKFLOW_VERSION_ID, ver)
            .set(WORKFLOW_RUN.STATUS, runStatus)
            .set(WORKFLOW_RUN.CURRENT_NODE, node)
            .set(WORKFLOW_RUN.ENDED_AT, ended ? OffsetDateTime.now() : null)
            .returning(WORKFLOW_RUN.ID)
            .fetchOne()
            .getId();
    dsl.insertInto(NODE_RUN)
        .set(NODE_RUN.RUN_ID, run)
        .set(NODE_RUN.NODE_KEY, node)
        .set(NODE_RUN.VISIT_NO, 1)
        .set(NODE_RUN.STATUS, "ACTIVE")
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {assignee})
        .execute();
  }

  // ---------------------------------------------------------------- 범위

  @Test
  void MINE_은_내가_만든_AI담당_이슈와_내가_AI도구로_작업중인_이슈() throws Exception {
    long a = issue("a", me);
    assign(a, agent);
    work(a, agent, "WORKING");
    long b = issue("b", other);
    work(b, me, "WORKING");
    long c = issue("c", other);
    assign(c, agent);
    work(c, agent, "WORKING");
    long d = issue("d", me);
    assign(d, me);
    long e = issue("e", other);
    work(e, other, "WORKING");
    // 내 작업이 이미 끝난 이슈는 진행 중이 아니므로 미완료(기본)에서 빠진다(완료 보기에 나온다).
    long f = issue("f", other);
    work(f, me, "WORKING");
    endWork(f);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactlyInAnyOrder("a", "b");
  }

  /**
   * WP-2833: 담당만 AI 로 지정된 시작 전 이슈(작업 기록도 진행 중 워크플로우 실행도 없음)는 미완료에 나오지 않는다. 진행 중 실행이 있으면 나오되 작업 상태별
   * 목록과 건수에는 들지 않고(WP-2817), 끝나거나 취소된 실행만 남은 이슈는 나오지 않는다.
   */
  @Test
  void 작업기록도_실행도_없는_AI담당_이슈는_미완료에_나오지_않는다_WP2833() throws Exception {
    long open = issue("open-no-record", me);
    assign(open, agent);
    assign(issue("others-open-no-record", other), agent);
    long closed = issue("closed-no-record", me);
    assign(closed, agent);
    setStatus(closed, "DONE");
    issue("unassigned-no-record", me);
    var inaccessible =
        projectService.create(other, new CreateProjectRequest(uniqueKey("PV"), "P-priv", "x"));
    assign(issueIn(inaccessible.id(), "inaccessible-no-record", me), agent);

    // 담당만 지정된 시작 전 이슈는 기본·전체 목록과 건수 어디에도 없다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL"))).isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).isEmpty();
    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(0, 0, 0, 0, 0, 0));
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL")).isEqualTo(counts(0, 0, 0, 0, 0, 0));

    // 실행만 있고 작업 기록은 없는 이슈 — 진행 중 실행(AI 노드라 사람 차례 아님)이어도 미완료에 보인다.
    long runOnly = issue("run-only", me);
    assign(runOnly, agent);
    humanTurn(runOnly, "RUNNING", "develop", agent, "agent_task", null, null);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("run-only");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL"))).containsExactly("run-only");
    String activeStates = String.join(",", AgentWorkState.ACTIVE);
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=" + activeStates)))
        .isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=ACTION_REQUIRED")))
        .isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=" + DONE_STATES)))
        .isEmpty();
    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(1, 0, 0, 0, 0, 0));
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL")).isEqualTo(counts(1, 0, 0, 0, 0, 0));

    // 끝나거나 취소된 실행만 남고 작업 기록이 없으면 돌고 있는 일이 없으므로 보이지 않는다 — 「시작 전」으로 영영 남지 않게.
    long endedRunOnly = issue("ended-run-only", me);
    assign(endedRunOnly, agent);
    humanTurn(endedRunOnly, "COMPLETED", "develop", agent, "agent_task", null, null);
    long canceledRunOnly = issue("canceled-run-only", me);
    assign(canceledRunOnly, agent);
    humanTurn(canceledRunOnly, "CANCELED", "develop", agent, "agent_task", null, null);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("run-only");
    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(1, 0, 0, 0, 0, 0));

    // 닫힌 이슈는 실행이 있어도 보이지 않는다.
    long closedRunOnly = issue("closed-run-only", me);
    assign(closedRunOnly, agent);
    setStatus(closedRunOnly, "DONE");
    humanTurn(closedRunOnly, "RUNNING", "develop", agent, "agent_task", null, null);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("run-only");

    // 작업 기록만 있는 이슈(실행 없음)도 보이고, 해당 작업 상태 목록에 한 번만 든다.
    long workOnly = issue("workon-only", me);
    assign(workOnly, agent);
    work(workOnly, me, "WORKING");

    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactlyInAnyOrder("run-only", "workon-only");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=WORKING")))
        .containsExactly("workon-only");
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL")).isEqualTo(counts(2, 0, 0, 0, 1, 0));
  }

  @Test
  void MINE_은_내가_담당자_워커_보고자_중_하나이면_보인다_WP395() throws Exception {
    // 내가 만들고 AI 에게 맡김.
    long reportedByMeDelegated = issue("reported-me-delegated", me);
    assign(reportedByMeDelegated, agent);
    work(reportedByMeDelegated, agent, "WORKING");
    // 다른 사람 이슈를 내가 AI 도구로 작업.
    long othersIssueIWork = issue("others-issue-i-work", other);
    work(othersIssueIWork, me, "WORKING");
    // 내가 담당, 다른 사람이 AI 도구로 작업 — 지금까지는 안 보였던 경우.
    long assignedToMeOthersWork = issue("assigned-me-others-work", other);
    assign(assignedToMeOthersWork, me);
    work(assignedToMeOthersWork, other, "WORKING");
    // AI 와 내가 공동 담당(내가 만들지 않음) — 지금까지는 안 보였던 경우.
    long coAssignedWithAgent = issue("co-assigned-with-agent", other);
    assign(coAssignedWithAgent, agent);
    assign(coAssignedWithAgent, me);
    work(coAssignedWithAgent, agent, "WORKING");
    // 내가 만들고 다른 사람이 담당, 그 사람이 AI 도구로 작업 — 지금까지는 안 보였던 경우.
    long reportedByMeOthersWork = issue("reported-me-others-work", me);
    assign(reportedByMeOthersWork, other);
    work(reportedByMeOthersWork, other, "WORKING");
    // 음성 대조군 — 담당·워커·보고자 어디에도 내가 없으면 여전히 안 보임.
    long notMine = issue("not-mine", other);
    assign(notMine, agent);
    work(notMine, agent, "WORKING");

    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactlyInAnyOrder(
            "reported-me-delegated",
            "others-issue-i-work",
            "assigned-me-others-work",
            "co-assigned-with-agent",
            "reported-me-others-work");
  }

  @Test
  void ALL_은_접근가능한_모든_AI_이슈_접근불가_프로젝트_제외() throws Exception {
    long a = issue("a", me);
    assign(a, agent);
    work(a, agent, "WORKING");
    long b = issue("b", other);
    work(b, me, "WORKING");
    long c = issue("c", other);
    assign(c, agent);
    work(c, agent, "WORKING");
    long d = issue("d", me);
    assign(d, me);
    long e = issue("e", other);
    work(e, other, "WORKING");
    // 호출자가 멤버가 아닌 프로젝트 — AI 담당·사람 작업이 있어도 보이지 않아야 한다.
    var priv =
        projectService.create(other, new CreateProjectRequest(uniqueKey("PV"), "P-priv", "x"));
    var x =
        IssueSeeds.insert(
            issueRepository, baseDsl, priv.id(), 1, "priv-x", null, "MID", null, other);
    assign(x.id(), agent);
    work(x.id(), agent, "WORKING");
    var y =
        IssueSeeds.insert(
            issueRepository, baseDsl, priv.id(), 2, "priv-y", null, "MID", null, other);
    work(y.id(), other, "INPUT_REQUIRED");

    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=all")))
        .containsExactlyInAnyOrder("a", "b", "c", "e");
  }

  /**
   * 담당 해제 API 를 거친 실제 흐름(WP-3456) — 담당이던 팀장 AI 를 빼도 담당 밖 개발자 AI 의 검토 필요 기록은 남아 목록에 보인다. 일하던 AI 를 직접
   * 빼면 그 작업은 취소로 끝나 미완료·완료 어디에도 나오지 않는다.
   */
  @Test
  void 담당에서_AI_를_빼도_다른_AI_의_작업은_남고_거둔_작업은_사라진다_WP3456() throws Exception {
    long lead = createAgentUser("ai-lead");
    long merged = issue("merged", me);
    assign(merged, me);
    assign(merged, lead);
    work(merged, agent, "REVIEW");
    long withdrawn = issue("withdrawn", me);
    assign(withdrawn, me);
    assign(withdrawn, agent);
    work(withdrawn, agent, "WORKING");
    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactlyInAnyOrder("merged", "withdrawn");

    replaceAssignees(merged, me);
    replaceAssignees(withdrawn, me);

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("merged");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 1)
        .containsEntry("review", 1)
        .containsEntry("done", 0);
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES))).isEmpty();
  }

  /** 담당에 AI 가 없어도(담당이 사람뿐이거나 없음) 살아 있는 AI 작업 기록이 있는 열린 이슈는 미완료에 남는다(WP-3456). */
  @Test
  void 담당에_AI_가_없어도_살아있는_AI_작업은_미완료에_남는다_WP3456() throws Exception {
    long review = issue("review", me);
    assign(review, me);
    work(review, agent, "REVIEW");
    long others = issue("others", other); // 남의 이슈 — 전체에만
    work(others, agent, "REVIEW");
    // 호출자가 멤버가 아닌 프로젝트의 AI 작업은 「전체」로도 새지 않는다.
    long hiddenProject =
        projectService
            .create(other, new CreateProjectRequest(uniqueKey("AH"), "P-hidden", "x"))
            .id();
    work(issueIn(hiddenProject, "hidden", other), agent, "REVIEW");

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("review");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=REVIEW"))).containsExactly("review");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=REVIEW")))
        .containsExactlyInAnyOrder("review", "others");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 1)
        .containsEntry("review", 1);
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL"))
        .containsEntry("all", 2)
        .containsEntry("review", 2);

    setStatus(review, "DONE"); // 완료하면 미완료에서 빠진다
    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).isEmpty();
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 0)
        .containsEntry("review", 0);
  }

  // ---------------------------------------------------------------- 정렬·필터

  /** 급한 순 — 답변 필요·검토 필요·막힘·작업 중·대기 중(WP-1024)·다음 회차 대기·일시 중지. */
  @Test
  void sortsByUrgency_inputReviewBlockedWorkingWaitingScheduledPaused() throws Exception {
    // 일부러 급한 순과 다른 순서로 만든다. 작업 기록 없이 실행만 있는 AI 담당 이슈(none)는 맨 뒤에 온다(WP-2817·WP-2833).
    long none = issue("none", me);
    assign(none, agent);
    humanTurn(none, "RUNNING", "develop", agent, "agent_task", null, null);
    work(issue("paused", other), me, "PAUSED");
    work(issue("working", other), me, "WORKING");
    work(issue("scheduled", other), me, "SCHEDULED");
    work(issue("waiting", other), me, "WAITING");
    work(issue("blocked", other), me, "BLOCKED");
    work(issue("review", other), me, "REVIEW");
    work(issue("inputRequired", other), me, "INPUT_REQUIRED");

    var items = getJson("/api/v1/me/ai-tasks").get("items");
    List<String> states = new ArrayList<>();
    items.forEach(
        it -> states.add(it.has("agentWork") ? it.at("/agentWork/0/state").asString() : null));
    assertThat(states)
        .containsExactly(
            "INPUT_REQUIRED",
            "REVIEW",
            "BLOCKED",
            "WORKING",
            "WAITING",
            "SCHEDULED",
            "PAUSED",
            null);
  }

  /** WP-1024: 대기 중 칩 — 건수에 잡히고 agentState=WAITING 으로 목록이 걸러진다(미완료에도 포함, 다음 회차 대기와 따로 센다). */
  @Test
  void waitingChip_countsAndFiltersByAgentState() throws Exception {
    work(issue("waiting", other), me, "WAITING");
    work(issue("scheduled", other), me, "SCHEDULED");

    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(2, 0, 0, 0, 0, 1, 1, 0));
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=WAITING")))
        .containsExactly("waiting");
  }

  /** WP-450: 다음 회차 대기 칩 — 건수에 잡히고 agentState=SCHEDULED 로 목록이 걸러진다(미완료에도 포함). */
  @Test
  void 다음회차대기_칩_건수와_agentState_필터() throws Exception {
    work(issue("scheduled", other), me, "SCHEDULED");
    work(issue("working", other), me, "WORKING");

    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(2, 0, 0, 0, 1, 1, 0));
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=SCHEDULED")))
        .containsExactly("scheduled");
    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("working", "scheduled");
  }

  /**
   * WP-690: 같은 순위는 보고 시각이 아니라 이슈 id(최근 생성 먼저)로 동률을 깬다 — older 의 보고가 newer 보다 더 최근이어도 순서는 바뀌지
   * 않는다(재조회해도 항상 같은 순서).
   */
  @Test
  void 같은_순위는_id_역순으로_고정되고_보고_시각과_무관하다() throws Exception {
    long older = issue("older", other);
    // older 를 더 늦게, 더 최근 시각으로 보고해도 — id 가 더 작으므로 뒤로 간다.
    long newer = issue("newer", other);
    work(newer, me, "WORKING", Instant.parse("2026-09-01T00:00:00Z"));
    work(older, me, "WORKING", Instant.parse("2026-10-02T00:00:00Z"));
    // 한 이슈에 여러 작업이면 가장 급한 상태가 순위 — AI 구성원 INPUT_REQUIRED 가 사람 WORKING 보다 앞선다.
    long mixed = issue("mixed", me);
    assign(mixed, agent);
    work(mixed, me, "WORKING");
    work(mixed, agent, "INPUT_REQUIRED");

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("mixed", "newer", "older");
    // 재조회해도 흔들리지 않는다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("mixed", "newer", "older");
  }

  /**
   * WP-690: 같은 에픽 묶음 안, 같은 순위인 행끼리도 보고 시각이 아니라 id 로 동률을 깐다 — c1 에 c2 보다 훨씬 최근인 새 보고가 들어와도(묶음 안 머리
   * 다음 자리의 순서가 sortAt 기준이면 뒤바뀌어야 하지만) id 로 고정돼 바뀌지 않는다.
   */
  @Test
  void 같은_묶음_안_같은_순위도_id_역순으로_고정되고_보고_시각과_무관하다() throws Exception {
    long e = issue("E", me);
    setType(e, epicTypeId());
    assign(e, agent);
    work(e, agent, "WORKING", Instant.parse("2026-10-01T00:00:00Z"));
    long c1 = issue("C1", me);
    setParent(c1, e);
    assign(c1, agent);
    work(c1, agent, "WORKING", Instant.parse("2026-10-01T00:00:00Z"));
    long c2 = issue("C2", me);
    setParent(c2, e);
    assign(c2, agent);
    work(c2, agent, "WORKING", Instant.parse("2026-10-02T00:00:00Z"));

    // c1·c2 는 같은 순위(WORKING) — id 가 더 큰(나중에 만든) c2 가 앞.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?size=100"))).containsExactly("E", "C2", "C1");

    // c1 에 c2 보다 훨씬 최근인 새 보고가 들어와도 순서는 그대로다(id 로 고정, WP-690).
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.UPDATED_AT, Instant.parse("2026-10-10T00:00:00Z").atOffset(ZoneOffset.UTC))
        .where(AGENT_WORK.ISSUE_ID.eq(c1))
        .execute();
    assertThat(titles(getJson("/api/v1/me/ai-tasks?size=100"))).containsExactly("E", "C2", "C1");
  }

  @Test
  void agentState_필터는_진행중_작업_상태로_거르고_모르는_값은_무시() throws Exception {
    work(issue("inputRequired", other), me, "INPUT_REQUIRED");
    work(issue("review", other), me, "REVIEW");
    work(issue("working", other), me, "WORKING");
    long done = issue("done", other);
    work(done, me, "WORKING");
    endWork(done);

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=INPUT_REQUIRED, REVIEW")))
        .containsExactlyInAnyOrder("inputRequired", "review");
    // 모르는 값만 오면 필터 없음(=미완료 기본 보기) — 종료된 작업만 있는 이슈는 빠진다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=NOPE")))
        .containsExactlyInAnyOrder("inputRequired", "review", "working");
  }

  /** WP-661: 이슈 상태·우선순위 필터는 이슈 검색과 같은 규칙 — 없는 값은 400(빈 목록을 정답처럼 돌려주지 않는다), 소문자는 정식 값으로. */
  @Test
  void 이슈_상태_우선순위_필터의_없는_값은_400_소문자는_받아준다() throws Exception {
    work(issue("todo", other), me, "WORKING");

    assertThat(titles(getJson("/api/v1/me/ai-tasks?status=todo&priority=mid")))
        .containsExactly("todo");
    var badStatus = perform("/api/v1/me/ai-tasks?status=FOO").getResponse();
    assertThat(badStatus.getStatus()).isEqualTo(400);
    assertThat(badStatus.getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
        .contains("FOO");
    assertThat(perform("/api/v1/me/ai-tasks/counts?priority=XYZ").getResponse().getStatus())
        .isEqualTo(400);
  }

  // ---------------------------------------------------------------- 완료 보기(WP-396)

  /** 담당에 AI 가 없는 이슈도 AI 가 끝낸 작업은 완료 보기·건수에 든다. 취소만 남은(맡기기를 거둔) 열린 이슈는 들지 않는다. */
  @Test
  void 담당에_AI_가_없어도_AI_가_끝낸_작업은_완료_보기에_나온다_WP3456() throws Exception {
    long done = issue("done", me);
    setStatus(done, "DONE");
    endedWork(done, agent, "COMPLETED", Instant.parse("2026-10-05T00:00:00Z"));
    // 완료 뒤 더 늦은 AI 취소가 있어도 대표는 완료
    endedWork(done, agent, "CANCELED", Instant.parse("2026-10-06T00:00:00Z"));
    // 맡기기를 거둔 이슈 — AI 취소만 남으면 나오지 않는다
    endedWork(issue("withdrawn", me), agent, "CANCELED", Instant.parse("2026-10-07T00:00:00Z"));
    // 남의 이슈 — 전체에만
    endedWork(issue("others", other), agent, "COMPLETED", Instant.parse("2026-10-04T00:00:00Z"));

    // 이슈 자체를 취소해 닫힌 AI 작업은 취소로 나온다 — 미완료에 있던 이슈가 어디에도 없이 사라지지 않게
    long canceled = issue("canceled", me);
    setStatus(canceled, "CANCELED");
    endedWork(canceled, agent, "CANCELED", Instant.parse("2026-10-03T00:00:00Z"));

    JsonNode mine = getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES);
    assertThat(titles(mine)).containsExactly("done", "canceled");
    assertThat(mine.at("/items/0/agentWork/0/state").asString()).isEqualTo("COMPLETED");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=" + DONE_STATES)))
        .containsExactly("done", "others", "canceled");
    assertThat(counts("/api/v1/me/ai-tasks/counts")).containsEntry("done", 2);
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL")).containsEntry("done", 3);
  }

  /**
   * 완료 보기 = 진행 중 작업이 없고 종료 작업이 있는 이슈. 대표 작업(agentWork[0])은 가장 최근 종료 1건이고, 최근 종료순으로 정렬한다(완료 보기의 종료
   * 시각은 보고처럼 다시 바뀌지 않는 안정적인 값이라 WP-690 의 id-우선 동률 깨기 대상이 아니다). 진행 중 작업이 하나라도 남은 이슈는 종료 작업이 있어도 미완료
   * 쪽에만 나온다(두 보기는 배타적).
   */
  @Test
  void 완료_보기는_진행중_작업이_없고_종료작업이_있는_이슈만_최근종료순() throws Exception {
    long completed = issue("completed", me);
    assign(completed, agent);
    endedWork(completed, agent, "COMPLETED", Instant.parse("2026-10-03T00:00:00Z"));
    long failed = issue("failed", me);
    assign(failed, agent);
    endedWork(failed, agent, "FAILED", Instant.parse("2026-10-05T00:00:00Z"));
    // 먼저 실패했다가 나중에 다시 일해 완료 — 대표는 가장 최근 종료(COMPLETED).
    long retried = issue("retried", me);
    assign(retried, agent);
    endedWork(retried, agent, "FAILED", Instant.parse("2026-10-01T00:00:00Z"));
    endedWork(retried, agent, "COMPLETED", Instant.parse("2026-10-04T00:00:00Z"));
    // 반려(REJECTED) — 사람 작업자(나)가 AI 도구로 하다 끝낸 이슈도 "나와 관련" 완료에 든다.
    long rejected = issue("rejected", other);
    endedWork(rejected, me, "REJECTED", Instant.parse("2026-10-02T00:00:00Z"));
    // 취소 — 남의 사람 작업은 MINE 범위 밖.
    long othersCanceled = issue("others-canceled", other);
    endedWork(othersCanceled, other, "CANCELED", Instant.parse("2026-10-06T00:00:00Z"));
    // 종료 작업 + 진행 중 작업이 함께 있으면 미완료.
    long mixed = issue("mixed", me);
    assign(mixed, agent);
    endedWork(mixed, agent, "COMPLETED", Instant.parse("2026-10-07T00:00:00Z"));
    work(mixed, me, "WORKING");

    JsonNode body = getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES);
    assertThat(titles(body)).containsExactly("failed", "retried", "completed", "rejected");
    List<String> states = new ArrayList<>();
    body.get("items").forEach(it -> states.add(it.at("/agentWork/0/state").asString()));
    assertThat(states).containsExactly("FAILED", "COMPLETED", "COMPLETED", "REJECTED");
    // 종료 작업은 대표 1건만 싣는다.
    body.get("items").forEach(it -> assertThat(it.get("agentWork")).hasSize(1));

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("mixed");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL&agentState=" + DONE_STATES)))
        .containsExactly("others-canceled", "failed", "retried", "completed", "rejected");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 1)
        .containsEntry("done", 4);
  }

  /**
   * 나와 관련(ASSISTED)은 보기의 현재 국면에 맞는 내 작업으로 판정한다 — 내가 예전에 끝낸 이슈를 지금 남이 작업 중이면 내 미완료가 아니고(남의 일), 완료로도
   * 보이지 않는다(진행 중 작업이 있으므로).
   */
  @Test
  void 내가_끝낸_이슈를_남이_다시_작업중이면_나와_관련_어느_보기에도_없다() throws Exception {
    long x = issue("x", other);
    endedWork(x, me, "COMPLETED", Instant.parse("2026-10-01T00:00:00Z"));
    work(x, other, "WORKING");

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES))).isEmpty();
    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(0, 0, 0, 0, 0, 0));
    // 전체 범위에서는 남의 진행 중 작업으로 미완료에 보인다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?scope=ALL"))).containsExactly("x");
  }

  /** 이슈 완료가 한 문장으로 닫은 작업(같은 종료 시각) — 착수 전이라 취소된 행보다 실제 결과(완료)를 대표로 고른다. */
  @Test
  void 같은_시각에_닫힌_작업이면_취소보다_실제_결과를_대표로() throws Exception {
    long i = issue("i", me);
    assign(i, agent);
    Instant at = Instant.parse("2026-10-05T00:00:00Z");
    endedWork(i, agent, "COMPLETED", at);
    // id 가 더 큰 취소 행 — id 동률 깨기만으로는 이쪽이 대표가 된다.
    endedWork(i, other, "CANCELED", at);

    var item = getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES).get("items").get(0);
    assertThat(item.at("/agentWork/0/state").asString()).isEqualTo("COMPLETED");
  }

  /**
   * 대표 종료 작업은 행을 걸리게 한 조건 안에서 고른다 — 나와 관련 범위의 사람 작업 이슈면 내 작업만, 요청한 종료 상태 안에서만. 정렬 시각도 그 대표의 종료
   * 시각이고, 응답에 종료 시각(endedAt)이 실린다.
   */
  @Test
  void 대표_종료작업은_행을_걸리게_한_조건_안에서_고르고_종료시각을_싣는다() throws Exception {
    // 남의 이슈 — 나는 반려(10-02), 다른 사람은 나중에 취소(10-06). 나와 관련에서는 내 반려가 대표.
    long assisted = issue("assisted", other);
    endedWork(assisted, me, "REJECTED", Instant.parse("2026-10-02T00:00:00Z"));
    endedWork(assisted, other, "CANCELED", Instant.parse("2026-10-06T00:00:00Z"));
    // AI 담당 — 실패(10-03) 후 재시도 완료(10-04). 실패만 요청하면 대표도 실패, 정렬도 실패 시각.
    long retried = issue("retried", me);
    assign(retried, agent);
    endedWork(retried, agent, "FAILED", Instant.parse("2026-10-03T00:00:00Z"));
    endedWork(retried, agent, "COMPLETED", Instant.parse("2026-10-04T00:00:00Z"));

    JsonNode all = getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES);
    assertThat(titles(all)).containsExactly("retried", "assisted");
    assertThat(all.at("/items/0/agentWork/0/state").asString()).isEqualTo("COMPLETED");
    assertThat(all.at("/items/0/agentWork/0/endedAt").asString()).isEqualTo("2026-10-04T00:00:00Z");
    assertThat(all.at("/items/1/agentWork/0/state").asString()).isEqualTo("REJECTED");
    assertThat(all.at("/items/1/agentWork/0/worker/id").asLong()).isEqualTo(me);

    JsonNode failed = getJson("/api/v1/me/ai-tasks?agentState=FAILED");
    assertThat(titles(failed)).containsExactly("retried");
    assertThat(failed.at("/items/0/agentWork/0/state").asString()).isEqualTo("FAILED");
    assertThat(failed.at("/items/0/agentWork/0/endedAt").asString())
        .isEqualTo("2026-10-03T00:00:00Z");
  }

  /**
   * WP-395 범위(보고자·담당자·작업자)는 완료 보기에도 같다. 대표 종료 작업은 행을 걸리게 한 근거의 후보 안에서 — 내가 담당한 이슈면 그 이슈의 사람 작업 중
   * 최근, 내가 작업자로만 걸린 이슈면 내 작업 중 최근.
   */
  @Test
  void 완료_보기도_담당자를_나와_관련에_포함하고_대표는_걸린_근거의_후보에서() throws Exception {
    // 내가 담당, 다른 사람이 AI 도구로 끝냄(취소 10-06) — 내 반려(10-02)보다 최근인 남의 작업이 대표.
    long assignedToMe = issue("assigned-me", other);
    assign(assignedToMe, me);
    endedWork(assignedToMe, me, "REJECTED", Instant.parse("2026-10-02T00:00:00Z"));
    endedWork(assignedToMe, other, "CANCELED", Instant.parse("2026-10-06T00:00:00Z"));
    // AI 와 내가 공동 담당(내가 만들지 않음) — AI 의 완료.
    long coAssigned = issue("co-assigned", other);
    assign(coAssigned, agent);
    assign(coAssigned, me);
    endedWork(coAssigned, agent, "COMPLETED", Instant.parse("2026-10-05T00:00:00Z"));
    // 담당·보고자 아님 — 다른 사람이 끝낸 작업만 있으면 나와 관련 밖.
    long notMine = issue("not-mine", other);
    endedWork(notMine, other, "COMPLETED", Instant.parse("2026-10-07T00:00:00Z"));

    JsonNode body = getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES);
    assertThat(titles(body)).containsExactly("assigned-me", "co-assigned");
    assertThat(body.at("/items/0/agentWork/0/state").asString()).isEqualTo("CANCELED");
    assertThat(body.at("/items/0/agentWork/0/worker/id").asLong()).isEqualTo(other);
    assertThat(body.at("/items/1/agentWork/0/state").asString()).isEqualTo("COMPLETED");
    assertThat(counts("/api/v1/me/ai-tasks/counts")).containsEntry("done", 2);
  }

  /**
   * 진행 중 판정은 ended_at IS NULL 이면 무조건이다(AgentWorkRepository.liveWork 와 같다) — 자바 ACTIVE 목록에 아직 없는
   * 상태(예: DB 에 새 진행 상태가 먼저 추가된 롤링 배포)의 진행 중 행도 진행 중으로 쳐서, 종료 작업이 함께 있어도 완료 보기에 나오지 않는다. 순위는 맨 뒤.
   */
  @Test
  void ACTIVE_목록에_없는_상태의_진행중_행도_진행중으로_친다() throws Exception {
    // 상태 CHECK 를 소유자(app) 연결로 잠시 풀어 모르는 진행 상태를 심는다 — 런타임 롤(app_tenant)은 DDL 권한이 없다. 클래스
    // 끝(@AfterAll)에서 되돌린다.
    dropStateChecks();
    long i = issue("future-state", me);
    assign(i, agent);
    endedWork(i, agent, "COMPLETED", Instant.parse("2026-10-01T00:00:00Z"));
    work(i, other, "FUTURE_STATE");
    work(issue("working", other), me, "WORKING");

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES))).isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("working", "future-state");
    assertThat(counts("/api/v1/me/ai-tasks/counts"))
        .containsEntry("all", 2)
        .containsEntry("done", 0);
  }

  /** 미완료 보기 행은 진행 중 작업만 싣는다 — 종료 시각(endedAt)도, 예전 종료 작업도 섞이지 않는다. */
  @Test
  void 미완료_보기_행에는_종료작업이_섞이지_않는다() throws Exception {
    long i = issue("i", me);
    assign(i, agent);
    endedWork(i, agent, "FAILED", Instant.parse("2026-10-01T00:00:00Z"));
    work(i, agent, "WORKING");

    JsonNode body = getJson("/api/v1/me/ai-tasks");
    assertThat(titles(body)).containsExactly("i");
    assertThat(body.at("/items/0/agentWork")).hasSize(1);
    assertThat(body.at("/items/0/agentWork/0/state").asString()).isEqualTo("WORKING");
    assertThat(body.at("/items/0/agentWork/0").has("endedAt")).isFalse();
  }

  @Test
  void 완료_보기도_커서로_나눠_받으면_한번에_받은_순서와_같다() throws Exception {
    for (int i = 0; i < 5; i++) {
      long t = issue("d" + i, me);
      assign(t, agent);
      // 둘씩 같은 종료 시각 — id 로 동률을 깬다.
      endedWork(t, agent, "COMPLETED", Instant.parse("2026-10-0" + (1 + i / 2) + "T00:00:00Z"));
    }
    String base = "/api/v1/me/ai-tasks?agentState=" + DONE_STATES;
    List<String> all = titles(getJson(base + "&size=100"));
    assertThat(all).hasSize(5);

    List<String> paged = new ArrayList<>();
    String cursor = null;
    int pages = 0;
    do {
      JsonNode page = getJson(base + "&size=2" + (cursor == null ? "" : "&cursor=" + cursor));
      paged.addAll(titles(page));
      cursor = page.get("hasMore").asBoolean() ? page.get("nextCursor").asString() : null;
      assertThat(++pages).as("페이지 순회가 끝나지 않는다").isLessThan(10);
    } while (cursor != null);
    assertThat(paged).isEqualTo(all);
  }

  @Test
  void status_priority_필터() throws Exception {
    long todo = issue("todo", other);
    work(todo, me, "WORKING");
    long doing = issue("doing", other);
    work(doing, me, "WORKING");
    setStatus(doing, "IN_PROGRESS");
    dsl.update(ISSUE).set(ISSUE.PRIORITY, "HIGH").where(ISSUE.ID.eq(todo)).execute();

    assertThat(titles(getJson("/api/v1/me/ai-tasks?status=IN_PROGRESS"))).containsExactly("doing");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?priority=HIGH"))).containsExactly("todo");
  }

  // ---------------------------------------------------------------- 커서

  @Test
  void 페이지_경계에서_중복_누락_없음() throws Exception {
    // 앞쪽 3행: 진행 중 작업이 있어 순위가 앞선다(첫 경계에서 rank > r 분기를 탄다).
    work(issue("w1", other), me, "INPUT_REQUIRED");
    work(issue("r1", other), me, "REVIEW");
    work(issue("k1", other), me, "WORKING");
    // 뒤쪽 5행: 일시 중지 AI 작업 — 같은 순위·같은 마지막 보고 시각(마이크로초 포함). 두 번째 경계가 이들 사이를 자른다(id 동률 깨기).
    Instant same = Instant.parse("2026-10-14T01:02:03.123456Z");
    for (int i = 0; i < 5; i++) {
      long t = issue("t" + i, me);
      assign(t, agent);
      work(t, agent, "PAUSED", same);
    }

    List<String> expected = titles(getJson("/api/v1/me/ai-tasks?scope=ALL&size=100"));
    assertThat(expected).hasSize(8);

    List<String> seen = new ArrayList<>();
    String cursor = null;
    int pages = 0;
    do {
      var page =
          getJson(
              "/api/v1/me/ai-tasks?scope=ALL&size=3" + (cursor == null ? "" : "&cursor=" + cursor));
      seen.addAll(titles(page));
      cursor = page.get("hasMore").asBoolean() ? page.get("nextCursor").asString() : null;
      assertThat(++pages).as("페이지 순회가 끝나지 않는다").isLessThan(10);
    } while (cursor != null);

    assertThat(seen).doesNotHaveDuplicates().containsExactlyElementsOf(expected);
  }

  @Test
  void 잘못된_커서_400() throws Exception {
    assertThat(status("/api/v1/me/ai-tasks?cursor=zzz")).isEqualTo(400);
    // base64 로는 맞지만 형식이 다른 커서(기존 이슈 커서 모양)도 400.
    String issueCursorLike =
        java.util.Base64.getUrlEncoder().withoutPadding().encodeToString("123:45".getBytes());
    assertThat(status("/api/v1/me/ai-tasks?cursor=" + issueCursorLike)).isEqualTo(400);
  }

  // WP-1586: 커서 시각이 앱 공통 범위 밖이면 400 — Instant 끝 근처는 seek 의 atOffset 에서 500, 10000년 이후는 DB 비교에서 409
  // 였다.
  @Test
  void 범위_밖_시각_커서_400() throws Exception {
    Instant ok = Instant.parse("2026-05-22T03:14:00Z");
    for (String bad : new String[] {"+1000000000-01-01T00:00:00Z", "+10000-01-01T00:00:00Z"}) {
      String cursor =
          new com.workplace.issue.dto.AiTaskCursor(
                  0, ok, 1, 0, ok, 1, 0, 0, ok, 1, 0, 0, Instant.parse(bad), 9)
              .encode();
      assertThat(status("/api/v1/me/ai-tasks?cursor=" + cursor)).isEqualTo(400);
    }
  }

  // ---------------------------------------------------------------- 에픽 묶음(WP-375)

  /** 묶음 시드 기준 시각 — 실제 시각과 무관하게 고정한다. */
  private static final Instant REF = Instant.parse("2026-10-14T03:00:00Z");

  /** 에픽 묶음 시드에서 만든 이슈 id. */
  private record EpicSeed(long e, long c1, long c2, long c3, long s1, long s2) {}

  /**
   * 에픽 E(작업 중, t-50분) 아래 C1(답변 필요, t-40분)·C2(검토 필요, t-30분)·C3(완료, 담당·작업 없음 — 목록 밖, 하위 수에만 든다), 단독
   * S1(막힘, t-5분)·S2(답변 필요, t-60분). 모두 내가 만든 AI 담당 이슈라 "나와 관련" 범위.
   */
  private EpicSeed seedEpicGroup() {
    long epicType = epicTypeId();
    long e = issue("E", me);
    setType(e, epicType);
    long c1 = issue("C1", me);
    long c2 = issue("C2", me);
    long c3 = issue("C3", me);
    for (long c : List.of(c1, c2, c3)) setParent(c, e);
    setStatus(c3, "DONE");
    long s1 = issue("S1", me);
    long s2 = issue("S2", me);
    for (long id : List.of(e, c1, c2, s1, s2)) assign(id, agent);
    work(e, agent, "WORKING", REF.minus(Duration.ofMinutes(50)));
    work(c1, agent, "INPUT_REQUIRED", REF.minus(Duration.ofMinutes(40)));
    work(c2, agent, "REVIEW", REF.minus(Duration.ofMinutes(30)));
    work(s1, agent, "BLOCKED", REF.minus(Duration.ofMinutes(5)));
    work(s2, agent, "INPUT_REQUIRED", REF.minus(Duration.ofMinutes(60)));
    return new EpicSeed(e, c1, c2, c3, s1, s2);
  }

  @Test
  void 에픽_묶음은_연속이고_가장_급한_행_순위로_자리잡으며_머리가_먼저() throws Exception {
    EpicSeed s = seedEpicGroup();

    // E 묶음 순위 = min(작업중 4, 답변 필요 0, 검토 2) = 0. 에픽 없는 S1·S2 는 「에픽 없음」 묶음 하나(WP-1211)이고 순위 = min(막힘
    // 3,
    // 답변 필요 0) = 0. 동률은 묶음 키 역순(WP-690) — 「에픽 없음」 키는 음수라 같은 순위의 에픽 묶음 뒤. 묶음 안은 급한 순(S2 → S1).
    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactly("E", "C1", "C2", "S2", "S1");
    JsonNode items = body.get("items");
    JsonNode head = items.get(0).get("aiGroup");
    assertThat(head.get("epicNumber").asInt()).isEqualTo(number(s.e()));
    assertThat(head.get("size").asInt()).isEqualTo(3);
    assertThat(head.get("epicChildCount").asInt()).isEqualTo(3); // C1·C2·C3
    assertThat(head.get("epicChildDoneCount").asInt()).isEqualTo(1); // C3
    // 하위 행도 같은 묶음 정보를 싣는다.
    assertThat(items.get(1).at("/aiGroup/epicNumber").asInt()).isEqualTo(number(s.e()));
    assertThat(items.get(2).at("/aiGroup/size").asInt()).isEqualTo(3);
    // 에픽 없는 행은 「에픽 없음」 묶음 — 에픽 번호 없음, 크기 2, 하위 진행 0.
    for (int i : List.of(3, 4)) {
      JsonNode g = items.get(i).get("aiGroup");
      assertNoEpic(g);
      assertThat(g.get("size").asInt()).isEqualTo(2);
      assertThat(g.get("epicChildCount").asInt()).isZero();
    }
  }

  @Test
  void 하위가_하나뿐인_에픽도_묶음이다() throws Exception {
    long e = issue("E1", me);
    setType(e, epicTypeId());
    long c = issue("C", me);
    setParent(c, e);
    assign(c, agent);
    work(c, agent, "WORKING", REF.minus(Duration.ofMinutes(10)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactly("C");
    JsonNode g = body.get("items").get(0).get("aiGroup");
    assertThat(g.get("epicNumber").asInt()).isEqualTo(number(e));
    assertThat(g.get("size").asInt()).isEqualTo(1);
    assertThat(g.get("epicChildCount").asInt()).isEqualTo(1);
  }

  @Test
  void 에픽_없음_묶음도_가장_급한_행으로_자리잡아_에픽_묶음보다_앞설_수_있다() throws Exception {
    // 에픽 E 의 하위 C 는 작업 중(4). 에픽 없는 S(답변 필요 0)·T(작업 중 4) — 「에픽 없음」 묶음 순위 0 이라 E 묶음보다 위, 덜 급한 T 도
    // 함께 따라온다(맨 아래 고정이 아니다).
    long e = issue("E", me);
    setType(e, epicTypeId());
    long c = issue("C", me);
    setParent(c, e);
    long sId = issue("S", me);
    long t = issue("T", me);
    for (long id : List.of(c, sId, t)) assign(id, agent);
    work(c, agent, "WORKING", REF.minus(Duration.ofMinutes(5)));
    work(sId, agent, "INPUT_REQUIRED", REF.minus(Duration.ofMinutes(30)));
    work(t, agent, "WORKING", REF.minus(Duration.ofMinutes(1)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactly("S", "T", "C");
    // 커서로 한 행씩 받아도 「에픽 없음」 묶음이 끊기지 않고 같은 순서다.
    assertThat(field(walk(1), "title")).containsExactly("S", "T", "C");
  }

  @Test
  void 다른_프로젝트_에픽의_하위는_에픽_없음_묶음에_든다() throws Exception {
    // WP-1038 — 다른 프로젝트 에픽 X 아래 K. 에픽 번호를 같은 프로젝트로 읽으므로 X 로 묶지 않고 K 프로젝트의 「에픽 없음」 묶음에 둔다.
    long pb = otherProject("P-epic");
    long x = issueIn(pb, "X", me);
    setType(x, epicTypeIdIn(pb));
    long k = issue("K", me);
    setParent(k, x);
    long s = issue("S", me);
    for (long id : List.of(k, s)) assign(id, agent);
    work(k, agent, "WORKING", REF.minus(Duration.ofMinutes(5)));
    work(s, agent, "WORKING", REF.minus(Duration.ofMinutes(9)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactlyInAnyOrder("K", "S");
    body.get("items")
        .forEach(
            it -> {
              assertNoEpic(it.get("aiGroup"));
              assertThat(it.at("/aiGroup/size").asInt()).isEqualTo(2);
            });
  }

  @Test
  void 부모가_에픽이_아니면_에픽_없음_묶음에_든다() throws Exception {
    // 비에픽(TASK) 부모 아래 하위 — 부모·하위 모두 프로젝트의 「에픽 없음」 묶음(WP-1211). WP-1800 부터 K 는 부모 P 의 가족이라 더 급해도
    // 머리 P 바로 뒤에 온다(가족 자리는 가장 급한 K 의 순위로 잡힌다).
    long p = issue("P", me);
    long k = issue("K", me);
    setParent(k, p);
    assign(p, agent);
    assign(k, agent);
    work(p, agent, "WORKING", REF.minus(Duration.ofMinutes(10)));
    work(k, agent, "INPUT_REQUIRED", REF.minus(Duration.ofMinutes(20)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactly("P", "K");
    body.get("items")
        .forEach(
            it -> {
              assertNoEpic(it.get("aiGroup"));
              assertThat(it.at("/aiGroup/size").asInt()).isEqualTo(2);
            });
  }

  @Test
  void 에픽_스토리_하위태스크면_하위태스크는_조부모_에픽_묶음에_든다_WP1692() throws Exception {
    // 에픽 E › 스토리 St(TASK 유형, 비에픽) › 하위 태스크 K. K 는 부모가 에픽이 아니어도 조부모 E 가 같은 프로젝트 에픽이라 E 묶음에 든다.
    // 스토리 St 자신도 부모가 에픽이라 E 묶음 — E·St·K 가 한 묶음으로 연속(머리 E 먼저). WP-1800 부터 K 는 St 가족이라 St 바로 뒤.
    long e = issue("E", me);
    setType(e, epicTypeId());
    long st = issue("St", me);
    setParent(st, e);
    long k = issue("K", me);
    setParent(k, st);
    for (long id : List.of(e, st, k)) assign(id, agent);
    work(e, agent, "WORKING", REF.minus(Duration.ofMinutes(30)));
    work(st, agent, "WORKING", REF.minus(Duration.ofMinutes(20)));
    work(k, agent, "INPUT_REQUIRED", REF.minus(Duration.ofMinutes(10)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactly("E", "St", "K");
    body.get("items")
        .forEach(
            it -> {
              assertThat(it.at("/aiGroup/epicNumber").asInt()).isEqualTo(number(e));
              assertThat(it.at("/aiGroup/size").asInt()).isEqualTo(3);
            });
  }

  @Test
  void 스토리가_위임목록에_없어도_하위태스크는_조부모_에픽_묶음에_든다_WP1692() throws Exception {
    // 스토리 St 는 AI 담당이 아니라 목록 밖 — 하위 태스크 K 만 보여도 조부모 E 의 묶음 정보를 싣는다(에픽 행도 목록 밖).
    long e = issue("E", me);
    setType(e, epicTypeId());
    long st = issue("St", me);
    setParent(st, e);
    long k = issue("K", me);
    setParent(k, st);
    long s = issue("S", me);
    for (long id : List.of(k, s)) assign(id, agent);
    work(k, agent, "WORKING", REF.minus(Duration.ofMinutes(10)));
    work(s, agent, "WORKING", REF.minus(Duration.ofMinutes(5)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactlyInAnyOrder("K", "S");
    for (JsonNode it : body.get("items")) {
      JsonNode g = it.get("aiGroup");
      if (it.get("title").asString().equals("K")) {
        assertThat(g.get("epicNumber").asInt()).isEqualTo(number(e));
        assertThat(g.get("size").asInt()).isEqualTo(1);
      } else {
        assertNoEpic(g);
        assertThat(g.get("size").asInt()).isEqualTo(1);
      }
    }
  }

  @Test
  void 조부모가_다른_프로젝트_에픽이면_에픽_없음_묶음에_든다_WP1692() throws Exception {
    // 다른 프로젝트 에픽 X › 스토리 St › 하위 태스크 K — 에픽 번호를 같은 프로젝트로 읽으므로 X 로 묶지 않는다(WP-1038 과 같은 규칙).
    long pb = otherProject("P-grand");
    long x = issueIn(pb, "X", me);
    setType(x, epicTypeIdIn(pb));
    long st = issue("St", me);
    setParent(st, x);
    long k = issue("K", me);
    setParent(k, st);
    assign(k, agent);
    work(k, agent, "WORKING", REF.minus(Duration.ofMinutes(5)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactly("K");
    assertNoEpic(body.get("items").get(0).get("aiGroup"));
  }

  @Test
  void 커서로_나눠_받아도_한번에_받은_순서와_같다() throws Exception {
    seedEpicGroup();

    List<String> all = titles(getJson("/api/v1/me/ai-tasks?size=100"));
    // 크기 1·2 둘 다 — 묶음 안(머리↔하위)과 묶음 사이 경계를 모두 자른다.
    for (int size : List.of(1, 2)) {
      List<String> paged = new ArrayList<>();
      String cursor = null;
      int pages = 0;
      do {
        JsonNode page =
            getJson(
                "/api/v1/me/ai-tasks?size=" + size + (cursor == null ? "" : "&cursor=" + cursor));
        paged.addAll(titles(page));
        // 페이지가 달라도 묶음 크기는 필터 적용 후 전체 기준이다.
        page.get("items")
            .forEach(
                it -> {
                  // 에픽 묶음 E 는 3행, 「에픽 없음」 묶음(S1·S2)은 2행.
                  int expected = it.at("/aiGroup/epicNumber").isNumber() ? 3 : 2;
                  assertThat(it.at("/aiGroup/size").asInt()).isEqualTo(expected);
                });
        cursor = page.get("hasMore").asBoolean() ? page.get("nextCursor").asString() : null;
        assertThat(++pages).as("페이지 순회가 끝나지 않는다").isLessThan(20);
      } while (cursor != null);
      assertThat(paged).as("size=" + size).isEqualTo(all);
    }
  }

  @Test
  void 빠른_필터를_켜면_걸러진_행끼리만_묶는다() throws Exception {
    EpicSeed s = seedEpicGroup();

    // 답변 필요만: C1(묶음 E 의 유일한 남은 행)과 S2(「에픽 없음」 묶음) 가 같은 순위라 묶음 키 역순(WP-690) — 「에픽 없음」 키가 음수라
    // C1 이 먼저. 에픽 행이 빠져도 C1 은 에픽 묶음 정보를, S2 는 걸러진 행만 센 「에픽 없음」 크기 1 을 싣는다.
    JsonNode body = getJson("/api/v1/me/ai-tasks?agentState=INPUT_REQUIRED&size=100");
    assertThat(titles(body)).containsExactly("C1", "S2");
    JsonNode g = body.get("items").get(0).get("aiGroup");
    assertThat(g.get("epicNumber").asInt()).isEqualTo(number(s.e()));
    assertThat(g.get("size").asInt()).isEqualTo(1);
    assertThat(g.get("epicChildCount").asInt()).isEqualTo(3);
    JsonNode none = body.get("items").get(1).get("aiGroup");
    assertNoEpic(none);
    assertThat(none.get("size").asInt()).isEqualTo(1);
  }

  @Test
  void 이전_형식_커서는_400() throws Exception {
    String old =
        java.util.Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString(("1|" + REF + "|5").getBytes(java.nio.charset.StandardCharsets.UTF_8));
    assertThat(status("/api/v1/me/ai-tasks?cursor=" + old)).isEqualTo(400);
    // WP-426: 프로젝트 3키가 붙기 전 7부분 커서(WP-375)도 400.
    String sevenParts =
        java.util.Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString(
                ("1|" + REF + "|5|0|1|" + REF + "|9")
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8));
    assertThat(status("/api/v1/me/ai-tasks?cursor=" + sevenParts)).isEqualTo(400);
  }

  // ---------------------------------------------------------------- 가족(WP-1800)

  /**
   * 가족 시드(WP-1800) — 부모 P1(작업 중, t-15시간)·P2(작업 중, t-8시간), P1 아래 C1(작업 중, t-30분), P2 아래 C2(작업 중,
   * t-40분), C2 아래 손자 G2(작업 중, t-35분). 모두 에픽 없이 「에픽 없음」 묶음 하나이고 AI 담당. 만드는 순서가 id 순서라 기대 순서에 걸린다.
   */
  private record FamilySeed(long p1, long p2, long c1, long c2, long g2) {}

  private FamilySeed seedFamily() {
    long p1 = issue("P1", me);
    long p2 = issue("P2", me);
    long c1 = issue("C1", me);
    setParent(c1, p1);
    long c2 = issue("C2", me);
    setParent(c2, p2);
    long g2 = issue("G2", me);
    setParent(g2, c2);
    for (long id : List.of(p1, p2, c1, c2, g2)) assign(id, agent);
    work(p1, agent, "WORKING", REF.minus(Duration.ofHours(15)));
    work(c1, agent, "WORKING", REF.minus(Duration.ofMinutes(30)));
    work(p2, agent, "WORKING", REF.minus(Duration.ofHours(8)));
    work(c2, agent, "WORKING", REF.minus(Duration.ofMinutes(40)));
    work(g2, agent, "WORKING", REF.minus(Duration.ofMinutes(35)));
    return new FamilySeed(p1, p2, c1, c2, g2);
  }

  @Test
  void 가족은_머리_바로_뒤에_연속으로_온다_WP1800() throws Exception {
    seedFamily();
    // 같은 순위(작업 중) → 가족 키(머리 id) 역순: P2 가족 먼저(P2 id > P1 id), 가족 안은 머리 먼저 → 순위 → id 역순.
    // 손자 G2 는 조부모 P2 가 결과에 있어 P2 가족에 든다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?size=100")))
        .containsExactly("P2", "G2", "C2", "P1", "C1");
  }

  /** 제목으로 행 찾기(WP-1800). */
  private static JsonNode rowOf(JsonNode body, String title) {
    for (JsonNode it : body.get("items")) if (title.equals(it.get("title").asString())) return it;
    throw new AssertionError("행 없음: " + title);
  }

  @Test
  void 가족_머리는_가족_최근_보고를_하위는_머리_번호를_싣는다_WP1800() throws Exception {
    FamilySeed s = seedFamily();
    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    // P2 가족의 최근 보고 = G2(REF-35m), REF 가 한참 과거라 무소식.
    JsonNode p2 = rowOf(body, "P2").at("/aiGroup/family");
    assertThat(Instant.parse(p2.get("lastReportAt").asString()))
        .isEqualTo(REF.minus(Duration.ofMinutes(35)));
    assertThat(p2.get("stale").asBoolean()).isTrue();
    assertThat(p2.has("headNumber")).isFalse();
    for (String t : List.of("G2", "C2")) {
      JsonNode f = rowOf(body, t).at("/aiGroup/family");
      assertThat(f.get("headNumber").asInt()).isEqualTo(number(s.p2()));
      assertThat(f.has("lastReportAt")).isFalse();
      assertThat(f.has("stale")).isFalse();
    }
    JsonNode p1 = rowOf(body, "P1").at("/aiGroup/family");
    assertThat(Instant.parse(p1.get("lastReportAt").asString()))
        .isEqualTo(REF.minus(Duration.ofMinutes(30)));
    assertThat(rowOf(body, "C1").at("/aiGroup/family/headNumber").asInt())
        .isEqualTo(number(s.p1()));
  }

  @Test
  void 하위가_최근에_보고하면_부모는_무소식이_아니다_WP1800() throws Exception {
    long p = issue("P", me);
    long c = issue("C", me);
    setParent(c, p);
    for (long id : List.of(p, c)) assign(id, agent);
    work(p, agent, "WORKING", REF.minus(Duration.ofHours(15)));
    Instant now = Instant.now();
    work(c, agent, "WORKING", now);
    JsonNode f = rowOf(getJson("/api/v1/me/ai-tasks?size=100"), "P").at("/aiGroup/family");
    assertThat(f.get("stale").asBoolean()).isFalse();
    Instant last = Instant.parse(f.get("lastReportAt").asString());
    assertThat(Duration.between(last, now).abs()).isLessThan(Duration.ofSeconds(5));
  }

  @Test
  void 하트비트로만_살아_있는_하위가_있어도_부모는_무소식이_아니고_마지막_보고_시각은_그대로다_WP2352() throws Exception {
    long p = issue("P", me);
    long c = issue("C", me);
    setParent(c, p);
    for (long id : List.of(p, c)) assign(id, agent);
    work(p, agent, "WORKING", REF.minus(Duration.ofHours(15)));
    Instant reported = REF.minus(Duration.ofHours(10));
    work(c, agent, "WORKING", reported);
    // 하위의 보고는 10시간 전이지만 하트비트는 방금이다 — 보고(updated_at)는 건드리지 않는다.
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.HEARTBEAT_AT, Instant.now().atOffset(java.time.ZoneOffset.UTC))
        .where(AGENT_WORK.ISSUE_ID.eq(c))
        .execute();
    JsonNode f = rowOf(getJson("/api/v1/me/ai-tasks?size=100"), "P").at("/aiGroup/family");
    assertThat(f.get("stale").asBoolean()).isFalse();
    // 화면의 마지막 보고 시각은 하트비트로 앞으로 가지 않는다.
    assertThat(Instant.parse(f.get("lastReportAt").asString())).isEqualTo(reported);
  }

  @Test
  void 하위가_없는_행에는_family_가_없다_WP1800() throws Exception {
    seedEpicGroup();
    for (JsonNode it : getJson("/api/v1/me/ai-tasks?size=100").get("items"))
      assertThat(it.get("aiGroup").has("family")).as(it.get("title").asString()).isFalse();
  }

  @Test
  void 에픽_묶음_안의_스토리_가족도_붙는다_WP1800() throws Exception {
    // 에픽 E(작업 없음 — 목록 밖) › 스토리 P › 하위 태스크 C(WP-1692 로 C 도 E 묶음). C 는 부모 P 가 같은 묶음 결과에 있어 P 가족.
    long e = issue("E", me);
    setType(e, epicTypeId());
    long p = issue("P", me);
    setParent(p, e);
    long c = issue("C", me);
    setParent(c, p);
    for (long id : List.of(p, c)) assign(id, agent);
    work(p, agent, "WORKING", REF.minus(Duration.ofHours(15)));
    work(c, agent, "WORKING", REF.minus(Duration.ofMinutes(30)));

    JsonNode body = getJson("/api/v1/me/ai-tasks?size=100");
    assertThat(titles(body)).containsExactly("P", "C");
    body.get("items")
        .forEach(it -> assertThat(it.at("/aiGroup/epicNumber").asInt()).isEqualTo(number(e)));
  }

  @Test
  void 가족은_페이지_경계를_넘어도_한번에_받은_순서와_같다_WP1800() throws Exception {
    seedFamily();
    List<String> all = titles(getJson("/api/v1/me/ai-tasks?size=100"));
    assertThat(all).hasSize(5);
    // 크기 1·2 — 가족 안(머리↔하위)과 가족 사이 경계를 모두 자른다.
    for (int size : List.of(1, 2)) {
      List<String> paged = field(walk(size), "title");
      assertThat(paged).as("size=" + size).doesNotHaveDuplicates().isEqualTo(all);
    }
  }

  @Test
  void 부모가_필터에_안_걸리면_하위는_단독_행이다_WP1800() throws Exception {
    long p = issue("P", me);
    long c = issue("C", me);
    setParent(c, p);
    for (long id : List.of(p, c)) assign(id, agent);
    work(p, agent, "REVIEW", REF.minus(Duration.ofMinutes(20)));
    work(c, agent, "WORKING", REF.minus(Duration.ofMinutes(10)));

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=WORKING&size=100")))
        .containsExactly("C");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=REVIEW&size=100")))
        .containsExactly("P");
    // 필터가 없으면 한 가족 — 머리 P 먼저.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?size=100"))).containsExactly("P", "C");
  }

  @Test
  void 완료_보기의_닫힌_가족은_남은_진행중_행을_가족_보고에_섞지_않는다_WP1800() throws Exception {
    // 닫힌 부모 P·하위 C 모두 종료 작업이 있어 완료 보기에 한 가족으로 나온다. 둘 다 종료되지 않은 고아 행(P 는 오래된, C 는 최근)이
    // 남아 있어도 이슈가 닫혀 살아 있는 작업이 아니므로 가족 최근 보고·무소식에 들어가면 안 된다(리뷰 후속 — hasLive() 조건).
    long p = issue("P", me);
    long c = issue("C", me);
    setParent(c, p);
    for (long id : List.of(p, c)) assign(id, agent);
    endedWork(p, agent, "COMPLETED", REF.minus(Duration.ofHours(2)));
    endedWork(c, agent, "COMPLETED", REF.minus(Duration.ofHours(3)));
    work(p, agent, "WORKING", REF.minus(Duration.ofHours(15)));
    work(c, agent, "WORKING", REF.minus(Duration.ofMinutes(10)));
    setStatus(p, "DONE");
    setStatus(c, "DONE");

    JsonNode body = getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES + "&size=100");
    assertThat(titles(body)).containsExactly("P", "C");
    JsonNode f = rowOf(body, "P").at("/aiGroup/family");
    assertThat(f.has("lastReportAt")).isFalse();
    assertThat(f.path("stale").asBoolean(false)).isFalse();
    assertThat(rowOf(body, "C").at("/aiGroup/family/headNumber").asInt()).isEqualTo(number(p));
  }

  @Test
  void 이전_10부분_커서도_다음_페이지를_준다_WP1800() throws Exception {
    for (String t : List.of("A", "B", "C")) {
      long id = issue(t, me);
      assign(id, agent);
      work(id, agent, "WORKING", REF.minus(Duration.ofMinutes(10)));
    }
    JsonNode first = getJson("/api/v1/me/ai-tasks?size=1");
    String raw =
        new String(
            java.util.Base64.getUrlDecoder()
                .decode(first.get("nextCursor").asString().split("\\.", 2)[0]),
            java.nio.charset.StandardCharsets.UTF_8);
    String[] parts = raw.split("\\|", -1);
    assertThat(parts).hasSize(14);
    // 가족 4키(인덱스 7·8·9·10 — 가족 순위·가족 최근 시각·가족 키·가족 머리)를 뺀 배포 전 10부분 커서.
    List<String> old = new ArrayList<>();
    for (int i = 0; i < parts.length; i++) {
      if (i < 7 || i > 10) old.add(parts[i]);
    }
    assertThat(old).hasSize(10);
    String oldCursor =
        java.util.Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString(
                String.join("|", old).getBytes(java.nio.charset.StandardCharsets.UTF_8));

    JsonNode next = getJson("/api/v1/me/ai-tasks?size=1&cursor=" + oldCursor);
    assertThat(next.get("items")).hasSize(1);
    assertThat(titles(next)).doesNotContainAnyElementsOf(titles(first));
  }

  /** 다음 페이지 — cursor 가 null 이면 첫 페이지(WP-3363 이어 받기 시나리오 공용). */
  private JsonNode page(String url, JsonNode previous) throws Exception {
    if (previous == null) return getJson(url);
    return getJson(url + "&cursor=" + previous.get("nextCursor").asString());
  }

  /** 진행 중 작업의 상태만 바꾼다 — 이어 받는 중 상태가 갱신되는 상황. */
  private void changeState(long issueId, String state) {
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, state)
        .where(AGENT_WORK.ISSUE_ID.eq(issueId))
        .execute();
  }

  /** AI 담당·작업 중 이슈를 count 개 만든다 — 제목(w0…) → id. */
  private Map<String, Long> workingIssues(int count) {
    Map<String, Long> ids = new LinkedHashMap<>();
    for (int i = 0; i < count; i++) {
      long id = issue("w" + i, me);
      assign(id, agent);
      work(id, agent, "WORKING");
      ids.put("w" + i, id);
    }
    return ids;
  }

  @Test
  void 이어_받는_중_상태가_바뀌어도_빠지거나_겹치지_않는다_WP3363() throws Exception {
    Map<String, Long> ids = workingIssues(11);
    String url = "/api/v1/me/ai-tasks?scope=ALL&size=3";
    List<String> seen = new ArrayList<>();
    JsonNode page = null;
    int pages = 0;
    do {
      page = page(url, page);
      seen.addAll(titles(page));
      // 아직 안 온 행 하나는 급해지게(앞으로 이동), 이미 온 행 하나는 덜 급해지게(뒤로 이동) 바꾼다.
      for (String t : ids.keySet()) {
        if (!seen.contains(t)) {
          changeState(ids.get(t), "INPUT_REQUIRED");
          break;
        }
      }
      changeState(ids.get(seen.get(pages)), "SCHEDULED");
      assertThat(++pages).as("페이지 순회가 끝나지 않는다").isLessThan(10);
    } while (page.get("hasMore").asBoolean());

    assertThat(seen).doesNotHaveDuplicates().containsExactlyInAnyOrderElementsOf(ids.keySet());
  }

  @Test
  void 이어_받는_중_급해진_행은_다음_페이지_맨_앞에_온다_WP3363() throws Exception {
    Map<String, Long> ids = workingIssues(6);
    String url = "/api/v1/me/ai-tasks?scope=ALL&size=2";
    JsonNode first = page(url, null);
    String urgent =
        ids.keySet().stream().filter(t -> !titles(first).contains(t)).findFirst().orElseThrow();
    changeState(ids.get(urgent), "INPUT_REQUIRED");

    assertThat(titles(page(url, first))).first().isEqualTo(urgent);
  }

  @Test
  void 완료_보기도_이어_받는_중_새로_끝난_작업이_있어도_빠지지_않는다_WP3363() throws Exception {
    // A(기본 프로젝트)는 오래전에 끝나 뒤에, B 는 최근에 끝나 앞에 선다. A 에는 아직 진행 중인 이슈가 하나 있다.
    long pb = otherProject("P-b");
    List<String> ended = new ArrayList<>();
    for (int i = 0; i < 3; i++) {
      long a = issue("a" + i, me);
      assign(a, agent);
      endedWork(a, agent, "COMPLETED", REF.minus(Duration.ofDays(10 + i)));
      long b = issueIn(pb, "b" + i, me);
      assign(b, agent);
      endedWork(b, agent, "COMPLETED", REF.minus(Duration.ofDays(1 + i)));
      ended.add("a" + i);
      ended.add("b" + i);
    }
    long live = issue("live", me);
    assign(live, agent);
    work(live, agent, "WORKING");

    String url = "/api/v1/me/ai-tasks?size=2&agentState=" + DONE_STATES;
    JsonNode page = page(url, null);
    List<String> seen = new ArrayList<>(titles(page));
    assertThat(seen).containsExactly("b0", "b1");
    // A 의 진행 중 이슈가 방금 끝난다 — A 프로젝트가 맨 위로 올라간다.
    endWork(live);
    int pages = 1;
    while (page.get("hasMore").asBoolean()) {
      page = page(url, page);
      seen.addAll(titles(page));
      assertThat(++pages).as("페이지 순회가 끝나지 않는다").isLessThan(10);
    }

    assertThat(seen).doesNotHaveDuplicates().containsAll(ended);
  }

  @Test
  void id_목록_없는_커서도_다음_페이지를_준다_WP3363() throws Exception {
    workingIssues(5);
    String url = "/api/v1/me/ai-tasks?scope=ALL&size=2";
    JsonNode first = page(url, null);
    // 배포 전 커서 — 정렬 키 부분만 있다. 상태가 그대로면 온전한 커서와 같은 페이지를 준다.
    String positionOnly = first.get("nextCursor").asString().split("\\.", 2)[0];

    assertThat(titles(getJson(url + "&cursor=" + positionOnly)))
        .hasSize(2)
        .containsExactlyElementsOf(titles(page(url, first)));
  }

  // ---------------------------------------------------------------- 프로젝트 묶음(WP-426)

  /**
   * 프로젝트 자리는 "그 프로젝트의 첫 행이 지금 정렬에서 서는 자리" — 프로젝트 안 최소 묶음 순위, 동률은 프로젝트 id 역순(WP-690, 보고 시각이 아니라 불변
   * id 로 깨 순서가 고정된다). B 가 나중에 만든 프로젝트라 A 보다 id 가 커서 위로 온다.
   */
  @Test
  void 프로젝트는_그_프로젝트_첫_행의_자리로_정렬되고_연속이다() throws Exception {
    Instant now = Instant.parse("2026-10-10T12:00:00Z");
    long a1 = issue("A-old-input", other); // 기본 프로젝트(A)
    work(a1, me, "INPUT_REQUIRED", now.minusSeconds(7200));
    long a2 = issue("A-new-working", other);
    work(a2, me, "WORKING", now.minusSeconds(60));
    long pb = otherProject("P-b");
    long b1 = issueIn(pb, "B-input", other);
    // A 쪽 보고가 B 보다 훨씬 최근이어도(sortAt 기준이면 A 가 위) — id 기준이라 여전히 B 가 위.
    work(b1, me, "INPUT_REQUIRED", now.minusSeconds(600));
    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactly("B-input", "A-old-input", "A-new-working");
  }

  /**
   * 세 프로젝트에 급한 정도가 엇갈리는 행 8개(A 에 에픽 묶음 포함) — 크기 1·2·3 으로 커서를 끝까지 따라가도 한 번에 받은 id 순서와 같고, 프로젝트 키
   * 순서열에서 한 번 끝난 프로젝트가 다시 나오지 않는다.
   */
  @Test
  void 프로젝트_묶음은_커서로_나눠_받아도_한번에_받은_순서와_같고_다시_나타나지_않는다() throws Exception {
    // A(기본 프로젝트): E 묶음(E·C1·C2)·S2(답변 필요)·S1(막힘). B: 답변 필요 + 일시 중지. 둘 다 순위 0 이라 A·B 는 프로젝트 id
    // 역순(WP-690)
    // — B 가 나중에 만든 프로젝트라 위.
    seedEpicGroup();
    long pb = otherProject("P-b");
    work(issueIn(pb, "B1", other), me, "INPUT_REQUIRED", REF.minus(Duration.ofMinutes(20)));
    work(issueIn(pb, "B2", other), me, "PAUSED", REF.minus(Duration.ofMinutes(1)));
    // C: 검토 필요 — 순위 2 라 답변 필요가 있는 A·B 뒤.
    long pc = otherProject("P-c");
    work(issueIn(pc, "C-review", other), me, "REVIEW", REF.minus(Duration.ofMinutes(10)));

    JsonNode one = getJson("/api/v1/me/ai-tasks?size=100");
    // A 안에서는 에픽 묶음 E 와 「에픽 없음」 묶음(S2·S1)이 같은 묶음 순위 0 — 묶음 키 역순(WP-690)이라 음수 키인 「에픽 없음」이 뒤.
    assertThat(titles(one)).containsExactly("B1", "B2", "E", "C1", "C2", "S2", "S1", "C-review");
    List<String> all = field(one.get("items"), "id");
    List<String> keys = field(one.get("items"), "projectKey");
    // 한 번 끝난 프로젝트 키가 다시 나오지 않는다 — 연속 구간 수 = 서로 다른 키 수.
    List<String> runs = new ArrayList<>();
    for (String k : keys) if (runs.isEmpty() || !runs.get(runs.size() - 1).equals(k)) runs.add(k);
    assertThat(runs).doesNotHaveDuplicates().hasSize(3);

    for (int size : List.of(1, 2, 3)) {
      List<String> paged = field(walk(size), "id");
      assertThat(paged).as("size=" + size).doesNotHaveDuplicates().isEqualTo(all);
    }
  }

  /**
   * 완료 보기는 모든 행의 순위가 같고 정렬 시각이 종료 시각이라, 같은 정의로 가장 최근 종료가 있는 프로젝트가 먼저다 — 그 프로젝트의 오래된 종료 행도 다른 프로젝트
   * 행보다 앞에 붙는다.
   */
  @Test
  void 완료_보기는_가장_최근_종료가_있는_프로젝트가_먼저() throws Exception {
    endedWork(issue("A-done", other), me, "COMPLETED", REF.minusSeconds(3600));
    long pb = otherProject("P-b");
    endedWork(issueIn(pb, "B-done", other), me, "COMPLETED", REF.minusSeconds(60));
    endedWork(issueIn(pb, "B-old-done", other), me, "COMPLETED", REF.minusSeconds(7200));

    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES)))
        .containsExactly("B-done", "B-old-done", "A-done");
  }

  /**
   * 프로젝트 머리(WP-426)가 이름과 "필터 적용 후 그 프로젝트의 행 수"를 한 행에서 읽을 수 있어야 한다. 건수는 커서(seek) 앞에서 세므로 어느 페이지에서
   * 받아도 같다.
   */
  @Test
  void aiProject_는_프로젝트_이름과_필터적용후_그_프로젝트_행수를_모든_페이지에서_같게() throws Exception {
    // 기본 프로젝트("P-ai") INPUT_REQUIRED 1 + WORKING 2, P-b WORKING 1.
    work(issue("A-input", other), me, "INPUT_REQUIRED", REF.minusSeconds(600));
    work(issue("A-w1", other), me, "WORKING", REF.minusSeconds(120));
    work(issue("A-w2", other), me, "WORKING", REF.minusSeconds(60));
    long pb = otherProject("P-b");
    work(issueIn(pb, "B-w", other), me, "WORKING", REF.minusSeconds(30));

    // 1) size=1 로 끝까지 — 모든 페이지의 행이 같은 프로젝트 건수를 싣는다.
    List<JsonNode> rows = walk(1);
    assertThat(rows).hasSize(4);
    for (JsonNode row : rows) {
      boolean inB = row.get("title").asString().startsWith("B-");
      assertThat(row.at("/aiProject/name").asString()).isEqualTo(inB ? "P-b" : "P-ai");
      assertThat(row.at("/aiProject/size").asInt()).isEqualTo(inB ? 1 : 3);
    }

    // 2) agentState=WORKING — 필터를 통과한 행만 센다(A 는 3 -> 2).
    JsonNode working = getJson("/api/v1/me/ai-tasks?agentState=WORKING");
    assertThat(working.get("items")).hasSize(3);
    for (JsonNode row : working.get("items")) {
      boolean inB = row.get("title").asString().startsWith("B-");
      assertThat(row.at("/aiProject/name").asString()).isEqualTo(inB ? "P-b" : "P-ai");
      assertThat(row.at("/aiProject/size").asInt()).isEqualTo(inB ? 1 : 2);
    }
  }

  /** aiProject 는 /me/ai-tasks 전용 — 같은 이슈를 다른 목록(프로젝트 이슈 목록)으로 받으면 키 자체가 없다(IssueResponse 오염 방지). */
  @Test
  void aiProject_는_다른_이슈_목록_응답에는_없다() throws Exception {
    work(issue("only", other), me, "WORKING");
    String key = getJson("/api/v1/me/ai-tasks").get("items").get(0).get("projectKey").asString();

    JsonNode list = getJson("/api/v1/projects/" + key + "/issues");
    assertThat(list.get("items")).isNotEmpty();
    assertThat(list.get("items").get(0).has("aiProject")).isFalse();
  }

  // ---------------------------------------------------------------- 건수·응답

  @Test
  void counts_는_범위와_이슈상태_필터를_따르고_agentState_는_무시() throws Exception {
    work(issue("inputRequired", other), me, "INPUT_REQUIRED");
    work(issue("review", other), me, "REVIEW");
    work(issue("blocked", other), me, "BLOCKED");
    long working = issue("working", other);
    work(working, me, "WORKING");
    setStatus(working, "IN_PROGRESS");
    // 남의 작업 — MINE 건수에서는 빠지고 ALL 에서는 잡힌다.
    work(issue("others", other), other, "INPUT_REQUIRED");
    // 종료 작업만 있는 이슈 — 미완료(all)가 아니라 완료(done)로 센다.
    long done = issue("done", other);
    endedWork(done, me, "COMPLETED", Instant.parse("2026-10-01T00:00:00Z"));

    assertThat(counts("/api/v1/me/ai-tasks/counts?agentState=INPUT_REQUIRED"))
        .isEqualTo(counts(4, 1, 1, 1, 1, 1));
    assertThat(counts("/api/v1/me/ai-tasks/counts?scope=ALL")).isEqualTo(counts(5, 2, 1, 1, 1, 1));
    assertThat(counts("/api/v1/me/ai-tasks/counts?status=IN_PROGRESS"))
        .isEqualTo(counts(1, 0, 0, 0, 1, 0));
  }

  /** 막힘 칩은 BLOCKED + AUTH_REQUIRED 합. SUBMITTED·PAUSED 는 칩이 없고 전체(all)에만 든다. */
  @Test
  void counts_의_blocked_는_AUTH_REQUIRED_를_포함하고_SUBMITTED_PAUSED_는_칩없음() throws Exception {
    work(issue("blocked", other), me, "BLOCKED");
    work(issue("auth", other), me, "AUTH_REQUIRED");
    work(issue("paused", other), me, "PAUSED");
    work(issue("submitted", other), me, "SUBMITTED");

    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(4, 0, 0, 2, 0, 0));
    // 목록 필터는 값 하나하나로 거른다 — 칩(막힘)은 클라이언트가 두 값을 함께 보낸다.
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=BLOCKED,AUTH_REQUIRED")))
        .containsExactlyInAnyOrder("blocked", "auth");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=SUBMITTED")))
        .containsExactly("submitted");
  }

  /** 급한 순: 인증 필요(1)는 답변 필요(0) 다음, 검토 필요(2) 앞. 시작 전(SUBMITTED)은 일시 중지 다음. */
  @Test
  void 급한순_인증필요와_시작전_위치() throws Exception {
    work(issue("submitted", other), me, "SUBMITTED");
    work(issue("review", other), me, "REVIEW");
    work(issue("auth", other), me, "AUTH_REQUIRED");
    work(issue("paused", other), me, "PAUSED");
    work(issue("input", other), me, "INPUT_REQUIRED");

    assertThat(titles(getJson("/api/v1/me/ai-tasks")))
        .containsExactly("input", "auth", "review", "paused", "submitted");
  }

  @Test
  void 종료된_이슈에_남은_진행중_행은_순위_건수_범위에_반영되지_않는다() throws Exception {
    // AI 담당 + 고아 INPUT_REQUIRED 행이 남은 DONE 이슈 — 진행 중 작업으로 치지 않고, 종료 기록도 없어 어느 보기에도 없다.
    long closed = issue("closed", me);
    assign(closed, agent);
    work(closed, agent, "INPUT_REQUIRED");
    setStatus(closed, "DONE");
    // 사람 고아 행만 있는 DONE 이슈 — 내 작업(ASSISTED)이어도 미완료로 들어오면 안 된다.
    long humanOrphan = issue("human-orphan", other);
    work(humanOrphan, me, "WORKING");
    setStatus(humanOrphan, "DONE");
    long open = issue("open", me);
    assign(open, agent);
    work(open, agent, "WORKING");

    assertThat(titles(getJson("/api/v1/me/ai-tasks"))).containsExactly("open");
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=INPUT_REQUIRED"))).isEmpty();
    assertThat(titles(getJson("/api/v1/me/ai-tasks?agentState=" + DONE_STATES))).isEmpty();
    assertThat(counts("/api/v1/me/ai-tasks/counts")).isEqualTo(counts(1, 0, 0, 0, 1, 0));
  }

  @Test
  void 응답_항목에_agentWork_와_projectKey_포함() throws Exception {
    long b = issue("b", other);
    work(b, me, "REVIEW");

    var item = getJson("/api/v1/me/ai-tasks").get("items").get(0);
    assertThat(item.get("projectKey").asString()).startsWith("AT");
    assertThat(item.at("/agentWork/0/state").asString()).isEqualTo("REVIEW");
    assertThat(item.at("/agentWork/0/tool").asString()).isEqualTo("claude-code");
    assertThat(item.at("/agentWork/0/worker/kind").asString()).isEqualTo("HUMAN");
  }

  // ---------------------------------------------------------------- helpers

  /** 잠시 푼 상태 CHECK 를 되돌리는 DDL — 푼 테스트가 있을 때만 채워진다. */
  private static final List<String> RESTORE_CHECKS = new ArrayList<>();

  /**
   * agent_work 의 상태 CHECK 제약을 소유자 연결(자동 커밋)로 내린다. 테스트 트랜잭션이 agent_work 를 건드리기 전에 불러야 잠금이 겹치지 않는다.
   * 되돌리는 DDL 은 {@link #restoreStateChecks} 가 모든 테스트 트랜잭션이 끝난 뒤 실행한다.
   */
  private static void dropStateChecks() throws SQLException {
    try (Connection c = ownerConnection();
        Statement st = c.createStatement()) {
      List<String[]> checks = new ArrayList<>();
      try (ResultSet rs =
          st.executeQuery(
              "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid ="
                  + " 'agent_work'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE"
                  + " '%state%'")) {
        while (rs.next()) checks.add(new String[] {rs.getString(1), rs.getString(2)});
      }
      for (String[] ck : checks) {
        st.execute("ALTER TABLE agent_work DROP CONSTRAINT " + ck[0]);
        RESTORE_CHECKS.add("ALTER TABLE agent_work ADD CONSTRAINT " + ck[0] + " " + ck[1]);
      }
    }
  }

  @AfterAll
  static void restoreStateChecks() throws SQLException {
    if (RESTORE_CHECKS.isEmpty()) return;
    try (Connection c = ownerConnection();
        Statement st = c.createStatement()) {
      for (String ddl : RESTORE_CHECKS) st.execute(ddl);
    }
    RESTORE_CHECKS.clear();
  }

  private static Connection ownerConnection() throws SQLException {
    var pg = PostgresTestContainer.INSTANCE;
    return DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
  }

  // ---------------------------------------------------------------- 정리 가능 여부
  // viewerCanCancel(WP-2834)

  /** 프로젝트 멤버로 사람 사용자를 더한다 — 이슈의 담당·보고자는 아니다. */
  private long member(String prefix) {
    long id = createUser(prefix);
    projectMemberRepository.insert(projectId, id, "MEMBER");
    return id;
  }

  /**
   * 무소식(3시간 전 마지막 보고) WORKING 행이 있는 이슈 — 작업자·담당자 중 하나는 AI(agent) — AI 위임 목록은 AI 가 담당인 이슈만 담는다 —,
   * 보고자는 other, 사람 담당자는 asg 다. 프로젝트 OWNER 는 me 이고 담당·보고자가 아니다.
   */
  private long staleIssue(String title, long asg) {
    long id = issue(title, other);
    assign(id, asg);
    assign(id, agent);
    work(id, agent, "WORKING", Instant.now().minus(Duration.ofHours(3)));
    return id;
  }

  /** 응답 행 title 의 agentWork[0].viewerCanCancel — 사용자 userId 로 조회한다. */
  private boolean canCancelAs(long userId, String url, String title) throws Exception {
    JsonNode page = getJsonAs(userId, url);
    JsonNode w = rowOf(page, title).get("agentWork").get(0);
    assertThat(w.has("viewerCanCancel")).as("viewerCanCancel 필드").isTrue();
    return w.get("viewerCanCancel").asBoolean();
  }

  private static final String ALL_URL = "/api/v1/me/ai-tasks?scope=ALL&size=100";

  /** 무소식 행은 담당자·보고자·프로젝트 OWNER·작업자 본인에게 true. */
  @Test
  void viewerCanCancel_staleRow_trueForAssigneeReporterOwnerWorkerSelf() throws Exception {
    long asg = member("ai-asg");
    staleIssue("stale", asg);
    // 작업자 본인(AI)도 프로젝트 멤버여야 목록을 읽는다.
    projectMemberRepository.insert(projectId, agent, "MEMBER");

    assertThat(canCancelAs(asg, ALL_URL, "stale")).as("담당자").isTrue();
    assertThat(canCancelAs(other, ALL_URL, "stale")).as("보고자").isTrue();
    assertThat(canCancelAs(me, ALL_URL, "stale")).as("프로젝트 OWNER").isTrue();
    assertThat(canCancelAs(agent, ALL_URL, "stale")).as("작업자 본인(AI)").isTrue();
  }

  /** 프로젝트 이슈 검색(aiDelegation=only) 주소 — /me/ai-tasks 와 같은 agentWork 조립을 쓰는 다른 목록이다. */
  private String projectSearchUrl() {
    String key =
        dsl.select(com.workplace.jooq.Tables.PROJECT.KEY)
            .from(com.workplace.jooq.Tables.PROJECT)
            .where(com.workplace.jooq.Tables.PROJECT.ID.eq(projectId))
            .fetchOne(com.workplace.jooq.Tables.PROJECT.KEY);
    return "/api/v1/projects/" + key + "/issues?aiDelegation=only&size=100";
  }

  /** 이슈 검색 목록도 같은 플래그를 싣는다 — 담당자·OWNER·보고자 true, 일반 멤버 false. 회사 ADMIN 은 비멤버여도 true(우회). */
  @Test
  void viewerCanCancel_projectIssueSearch_sameRule() throws Exception {
    long asg = member("ai-asg");
    long plain = member("ai-plain");
    staleIssue("stale", asg);
    long admin = createUser("ai-admin");
    Long adminRole = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, admin)
        .set(USER_ROLE.ROLE_ID, adminRole)
        .execute();
    String url = projectSearchUrl();

    assertThat(canCancelAs(asg, url, "stale")).as("담당자").isTrue();
    assertThat(canCancelAs(other, url, "stale")).as("보고자").isTrue();
    assertThat(canCancelAs(me, url, "stale")).as("OWNER").isTrue();
    assertThat(canCancelAs(admin, url, "stale")).as("회사 ADMIN(비멤버)").isTrue();
    assertThat(canCancelAs(plain, url, "stale")).as("일반 멤버").isFalse();
  }

  /** 담당·보고 아닌 일반 멤버는 false — 정리 API 가 403 으로 거절할 사람에게 단추를 보이지 않는다. */
  @Test
  void viewerCanCancel_staleRow_falseForPlainMember() throws Exception {
    staleIssue("stale", member("ai-asg"));
    long plain = member("ai-plain");

    assertThat(canCancelAs(plain, ALL_URL, "stale")).isFalse();
  }

  /** AI 담당자가 다른 작업자의 무소식 행을 보면 false — 정리 API 는 AI 호출자의 남의 행 정리를 거절한다. */
  @Test
  void viewerCanCancel_staleRow_falseForAgentCallerOnOthersRow() throws Exception {
    long asg = member("ai-asg");
    long id = staleIssue("stale", asg);
    long agent2 = createAgentUser("ai-agent2");
    projectMemberRepository.insert(projectId, agent2, "MEMBER");
    assign(id, agent2);

    assertThat(canCancelAs(agent2, ALL_URL, "stale")).isFalse();
  }

  /** 예정 시각이 3시간 전에 지난 SCHEDULED 행도 정리 대상 — 담당자 true. */
  @Test
  void viewerCanCancel_overdueScheduled_true() throws Exception {
    long asg = member("ai-asg");
    long id = issue("overdue", other);
    assign(id, asg);
    assign(id, agent);
    work(id, agent, "SCHEDULED");
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.NEXT_RUN_AT, OffsetDateTime.now().minusHours(3))
        .where(AGENT_WORK.ISSUE_ID.eq(id))
        .execute();

    assertThat(canCancelAs(asg, ALL_URL, "overdue")).isTrue();
  }

  /** 정상 진행 중(무소식 아님) 행은 권한자에게도 false — 정리할 행이 아니다. */
  @Test
  void viewerCanCancel_normalRow_false() throws Exception {
    long asg = member("ai-asg");
    long id = issue("normal", other);
    assign(id, asg);
    assign(id, agent);
    work(id, agent, "WORKING", Instant.now());

    assertThat(canCancelAs(asg, ALL_URL, "normal")).isFalse();
    assertThat(canCancelAs(me, ALL_URL, "normal")).isFalse();
  }

  /** 「완료」 보기의 끝난 대표 기록은 false — 이미 끝났다. */
  @Test
  void viewerCanCancel_endedRepresentative_false() throws Exception {
    long asg = member("ai-asg");
    long id = issue("ended", other);
    assign(id, asg);
    assign(id, agent);
    endedWork(id, agent, "COMPLETED", Instant.now().minus(Duration.ofHours(3)));

    String url = "/api/v1/me/ai-tasks?scope=ALL&size=100&agentState=" + DONE_STATES;
    assertThat(canCancelAs(asg, url, "ended")).isFalse();
    assertThat(canCancelAs(me, url, "ended")).isFalse();
  }

  /** 작업 행 담당 AI 가 끊긴 외부 AI 면 workerOffline=true 와 끊긴 시각이 실리고, 연결 중이거나 서버 안 AI 면 false(WP-3006). */
  @Test
  void 작업_행에_담당_AI_오프라인_여부와_끊긴_시각이_실린다() throws Exception {
    long off = externalAgent("ai-off");
    seedLastSeenMinutesAgo(off, 10);
    long on = externalAgent("ai-on");
    seedLastSeenMinutesAgo(on, 1);
    long offIssue = issue("worker-off", me);
    assign(offIssue, off);
    work(offIssue, off, "WORKING");
    long onIssue = issue("worker-on", me);
    assign(onIssue, on);
    work(onIssue, on, "WORKING");
    long internalIssue = issue("worker-internal", me);
    assign(internalIssue, agent);
    work(internalIssue, agent, "WORKING");

    JsonNode body = getJson("/api/v1/me/ai-tasks?scope=ALL&size=100");

    JsonNode offView = rowOf(body, "worker-off").at("/agentWork/0");
    assertThat(offView.get("workerOffline").asBoolean()).isTrue();
    Instant since = Instant.parse(offView.get("workerOfflineSince").asString());
    assertThat(since)
        .isBetween(
            Instant.now().minus(Duration.ofMinutes(10)).minusSeconds(30),
            Instant.now().minus(Duration.ofMinutes(10)).plusSeconds(30));
    JsonNode onView = rowOf(body, "worker-on").at("/agentWork/0");
    assertThat(onView.get("workerOffline").asBoolean()).isFalse();
    assertThat(onView.has("workerOfflineSince")).isFalse();
    assertThat(rowOf(body, "worker-internal").at("/agentWork/0/workerOffline").asBoolean())
        .isFalse();
  }

  /** 외부 실행 AI(EXTERNAL) 시드. */
  private long externalAgent(String prefix) {
    long id = createAgentUser(prefix);
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    return id;
  }

  /** DB now() 기준 n분 전 시각으로 연결 행만 만든다. */
  private void seedLastSeenMinutesAgo(long agent, int minutes) {
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, agent)
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, minutes))
        .execute();
  }

  /** USER 역할이 부여된 사람 사용자 시드. */
  private long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  private static String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  /** 호출자 프로젝트에 이슈를 만든다(제목으로 식별). */
  private long issue(String title, long reporter) {
    return issueIn(projectId, title, reporter);
  }

  /** 호출자 소유의 새 프로젝트(WP-426 프로젝트 묶음 시드) — id. */
  private long otherProject(String name) {
    return projectService.create(me, new CreateProjectRequest(uniqueKey("AB"), name, "x")).id();
  }

  /** 지정한 프로젝트에 이슈를 만든다(제목으로 식별). */
  private long issueIn(long projectId, String title, long reporter) {
    return IssueSeeds.insert(
            issueRepository, baseDsl, projectId, nextNumber++, title, null, "MID", null, reporter)
        .id();
  }

  private void assign(long issueId, long userId) {
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, issueId)
        .set(ISSUE_ASSIGNEE.USER_ID, userId)
        .set(ISSUE_ASSIGNEE.ASSIGNED_BY, me)
        .execute();
  }

  /** 담당자를 한 사람으로 바꾼다 — 행을 직접 고치지 않고 실제 서비스를 거쳐, 빠진 AI 의 작업이 취소로 끝나는 것까지 재현한다. */
  private void replaceAssignees(long issueId, long userId) {
    var row =
        dsl.select(PROJECT.KEY, ISSUE.NUMBER)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(ISSUE.ID.eq(issueId))
            .fetchSingle();
    issueAssigneeService.replace(me, row.value1(), row.value2(), List.of(userId));
  }

  private void work(long issueId, long workerId, String state) {
    work(issueId, workerId, state, Instant.parse("2026-10-10T00:00:00Z"));
  }

  /** 진행 중 작업 시드 — 마지막 보고 시각을 지정한다. */
  private void work(long issueId, long workerId, String state, Instant updatedAt) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, workerId)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, updatedAt.atOffset(ZoneOffset.UTC))
        .execute();
  }

  /** 종료된 작업 시드 — 종료 상태·종료 시각을 지정한다(마지막 보고 시각도 같게). */
  private void endedWork(long issueId, long workerId, String state, Instant endedAt) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, workerId)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, endedAt.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.ENDED_AT, endedAt.atOffset(ZoneOffset.UTC))
        .execute();
  }

  private void endWork(long issueId) {
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, "COMPLETED")
        .set(AGENT_WORK.ENDED_AT, OffsetDateTime.now())
        .where(AGENT_WORK.ISSUE_ID.eq(issueId))
        .execute();
  }

  /** 이 프로젝트의 EPIC 유형 id(프로젝트 생성 시 시스템 유형으로 시드됨). */
  private long epicTypeId() {
    return epicTypeIdIn(projectId);
  }

  /** 지정한 프로젝트의 EPIC 유형 id. */
  private long epicTypeIdIn(long pid) {
    return dsl.select(ISSUE_TYPE_DEF.ID)
        .from(ISSUE_TYPE_DEF)
        .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(pid).and(ISSUE_TYPE_DEF.NAME.eq("EPIC")))
        .fetchOne(ISSUE_TYPE_DEF.ID);
  }

  /** 「에픽 없음」 묶음(WP-1211) — aiGroup 은 있고 에픽 번호가 없다(null). */
  private static void assertNoEpic(JsonNode g) {
    assertThat(g).as("aiGroup").isNotNull();
    assertThat(g.path("epicNumber").isNull() || g.path("epicNumber").isMissingNode()).isTrue();
  }

  /** 유형 직접 갱신 — 규칙 검사 없이 모양만 만든다. */
  private void setType(long issueId, long typeId) {
    dsl.update(ISSUE).set(ISSUE.TYPE_ID, typeId).where(ISSUE.ID.eq(issueId)).execute();
  }

  /** 부모 직접 갱신 — 규칙 검사 없이 모양만 만든다. */
  private void setParent(long issueId, long parentId) {
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, parentId).where(ISSUE.ID.eq(issueId)).execute();
  }

  /** 이슈 번호(응답의 epicNumber 와 비교). */
  private int number(long issueId) {
    return dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issueId)).fetchOne(ISSUE.NUMBER);
  }

  private void setStatus(long issueId, String status) {
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, status)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, status))
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }

  private MvcResult perform(String url) throws Exception {
    return mvc.perform(
            get(url)
                .header(
                    "Authorization",
                    "Bearer " + jwtTokenProvider.generateAccessToken(me, "user-" + me)))
        .andReturn();
  }

  private int status(String url) throws Exception {
    return perform(url).getResponse().getStatus();
  }

  /** 테넌트 멤버십을 이미 준 사용자(중복 삽입 방지). */
  private final java.util.Set<Long> membershipGiven = new java.util.HashSet<>();

  /** 사용자 userId 로 조회한다(WP-2834 — 조회자마다 달라지는 권한 플래그 검사용). */
  private JsonNode getJsonAs(long userId, String url) throws Exception {
    // 프로젝트 이슈 검색은 project:read 권한이 필요하다 — 테넌트 클레임 토큰과 그 테넌트의 ACTIVE 멤버십으로 권한을 읽게 한다.
    if (membershipGiven.add(userId)) withMembership(userId);
    var res =
        mvc.perform(
                get(url)
                    .header(
                        "Authorization",
                        "Bearer "
                            + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, 1L)))
            .andReturn()
            .getResponse();
    String body = res.getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as("user " + userId + " " + body).isEqualTo(200);
    return om.readTree(body);
  }

  private JsonNode getJson(String url) throws Exception {
    var res = perform(url).getResponse();
    String body = res.getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    return om.readTree(body);
  }

  private static List<String> titles(JsonNode page) {
    List<String> out = new ArrayList<>();
    page.get("items").forEach(it -> out.add(it.get("title").asString()));
    return out;
  }

  /** 행들의 한 필드 값(문자열) — 순서 비교용. */
  private static List<String> field(Iterable<JsonNode> rows, String name) {
    List<String> out = new ArrayList<>();
    rows.forEach(it -> out.add(it.get(name).asString()));
    return out;
  }

  /** 기본 목록을 size 단위로 커서를 따라 끝까지 받은 행(WP-426) — 순회가 끝나지 않으면 실패. */
  private List<JsonNode> walk(int size) throws Exception {
    List<JsonNode> rows = new ArrayList<>();
    String cursor = null;
    int pages = 0;
    do {
      JsonNode page =
          getJson("/api/v1/me/ai-tasks?size=" + size + (cursor == null ? "" : "&cursor=" + cursor));
      page.get("items").forEach(rows::add);
      cursor = page.get("hasMore").asBoolean() ? page.get("nextCursor").asString() : null;
      assertThat(++pages).as("페이지 순회가 끝나지 않는다").isLessThan(20);
    } while (cursor != null);
    return rows;
  }

  /** 기대 건수 맵(다음 회차 대기 0) — 응답 필드 순서(미완료 all·답변·검토·막힘·작업 중·다음 회차 대기·완료 done). */
  private static Map<String, Integer> counts(
      int all, int inputRequired, int review, int blocked, int working, int done) {
    return counts(all, inputRequired, review, blocked, working, 0, done);
  }

  private static Map<String, Integer> counts(
      int all, int inputRequired, int review, int blocked, int working, int scheduled, int done) {
    return counts(all, inputRequired, review, blocked, working, 0, scheduled, done);
  }

  /** 대기 중(WP-1024)까지 담은 기대 건수 맵 — 응답 필드 순서(…·작업 중·대기 중·다음 회차 대기·완료). */
  private static Map<String, Integer> counts(
      int all,
      int inputRequired,
      int review,
      int blocked,
      int working,
      int waiting,
      int scheduled,
      int done) {
    return Map.of(
        "all", all,
        "actionRequired", 0,
        "inputRequired", inputRequired,
        "review", review,
        "blocked", blocked,
        "working", working,
        "waiting", waiting,
        "scheduled", scheduled,
        "done", done);
  }

  @SuppressWarnings("unchecked")
  private Map<String, Integer> counts(String url) throws Exception {
    return om.convertValue(getJson(url), Map.class);
  }
}
