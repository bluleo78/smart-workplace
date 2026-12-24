package com.workplace.issue.controller;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.realtime.AgentConnectionTracker;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.realtime.relay.NoopSseEventRelay;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.domain.IssueKeys;
import com.workplace.issue.dto.AgentWorkPatch;
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.AgentUsernames;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * AI 위임 작업 「AI별」 보기 API(WP-1201) — GET /api/v1/me/ai-agents. 실 JWT + MockMvc 로 범위(나와 관련·전체)·볼 수 없는
 * 프로젝트 작업 건수·동시 진행 자리 수(work-loop 상한 기준)·연결 여부·상태 시각 갱신 규칙을 검증한다. 테스트 트랜잭션 안에서 시드하고 롤백한다.
 */
@Transactional
class AiAgentsControllerTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueRepository issueRepository;
  @Autowired AgentWorkRepository agentWorkRepository;
  @Autowired SseRegistry sseRegistry;
  @Autowired AgentConnectionRepository agentConnectionRepository;

  private static final Instant T0 = Instant.parse("2026-10-10T00:00:00Z");

  /** 호출자(사람). */
  private long me;

  /** 다른 사람 — 호출자가 멤버가 아닌 프로젝트의 주인. */
  private long other;

  /** 호출자가 멤버인 프로젝트. */
  private long projectId;

  /** 호출자가 멤버가 아닌 프로젝트. */
  private long hiddenProjectId;

  private int nextNumber = 1;

  /** 테스트가 SSE 연결을 연 사용자 — 끝나면 닫는다(레지스트리는 컨텍스트 공유). */
  private final List<Long> connectedUsers = new ArrayList<>();

  /** 다른 파드 흉내 — 테스트가 만든 별도 레지스트리와 기록기(같은 DB). 타이머는 시작하지 않는다. */
  private SseRegistry podA;

  private AgentConnectionTracker podATracker;

  /** 파드 A 에 연 사용자 — 끝나면 닫는다. */
  private final List<Long> podAUsers = new ArrayList<>();

  @BeforeEach
  void seedUsersAndProjects() {
    // 다른 파드 흉내 — 중계 없이 자기 파드 연결만 다룬다(WP-1973 뒤 생성자가 중계를 받는다).
    podA = new SseRegistry(new NoopSseEventRelay());
    podATracker = new AgentConnectionTracker(podA, agentConnectionRepository);
    // 요청 토큰이 테넌트#1 을 싣으므로 호출자는 그 테넌트의 ACTIVE 멤버여야 한다.
    me = withMembership(createUser("ag-me"));
    other = createUser("ag-ot");
    projectId = projectService.create(me, new CreateProjectRequest(key("AG"), "P-ag", "x")).id();
    hiddenProjectId =
        projectService.create(other, new CreateProjectRequest(key("AH"), "P-hidden", "x")).id();
  }

  @AfterEach
  void closeStreams() {
    connectedUsers.forEach(sseRegistry::closeAll);
    podAUsers.forEach(podA::closeAll);
  }

  /** 파드 A 에 연결을 열고 기록기에 알린다 — 요청을 받는 컨텍스트(파드 B)의 레지스트리에는 아무것도 없다. */
  private void connectOnPodA(long agent) {
    podA.register(agent);
    podAUsers.add(agent);
    podATracker.connected(agent);
  }

  /** DB now() 기준 n분 전 시각으로 행만 만든다 — 콜백 없는 죽음·재시작처럼 파드 메모리에는 흔적이 없다. */
  private void seedLastSeenMinutesAgo(long agent, int minutes) {
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, agent)
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, minutes))
        .execute();
  }

  private Instant storedLastSeen(long agent) {
    return dsl.select(AGENT_CONNECTION.LAST_SEEN_AT)
        .from(AGENT_CONNECTION)
        .where(AGENT_CONNECTION.USER_ID.eq(agent))
        .fetchOne(AGENT_CONNECTION.LAST_SEEN_AT)
        .toInstant();
  }

  /** 전체 범위 — 활성 AI 가 모두 나오고, 열린 작업·검토 대기·마지막 종료 시각·자리 수(작업 중·대기 중·답변 필요만 셈)가 실린다. */
  @Test
  void list_whenScopeAll_returnsAgentsWithWorksAndSlots() throws Exception {
    long busy = createAgentUserWithMembership("ag-busy");
    long idle = createAgentUserWithMembership("ag-idle");
    long working = issue(projectId, "작업 중 이슈", me);
    long waiting = issue(projectId, "대기 중 이슈", me);
    long blocked = issue(projectId, "막힌 이슈", me);
    long review = issue(projectId, "검토 대기 이슈", me);
    long asking = issue(projectId, "답변 필요 이슈", me);
    work(working, busy, "WORKING", Instant.now());
    work(waiting, busy, "WAITING", T0);
    work(blocked, busy, "BLOCKED", T0);
    work(review, busy, "REVIEW", T0);
    work(asking, busy, "INPUT_REQUIRED", T0);
    endedWork(issue(projectId, "끝난 이슈", me), idle, Instant.parse("2026-10-09T03:00:00Z"));

    JsonNode body = getJson("/api/v1/me/ai-agents?scope=ALL");

    assertThat(body.get("slotLimit").asInt()).isEqualTo(5);
    JsonNode b = agent(body, busy);
    assertThat(b.get("agent").get("kind").asString()).isEqualTo("AGENT");
    // 작업 중·대기 중·답변 필요가 자리를 쥔다 — 막힘·검토 대기는 세지 않는다(WP-1810).
    assertThat(b.get("slotsUsed").asInt()).isEqualTo(3);
    assertThat(b.get("hiddenWorks").asInt()).isZero();
    assertThat(field(b.get("works"), "title"))
        .containsExactly("작업 중 이슈", "대기 중 이슈", "막힌 이슈", "검토 대기 이슈", "답변 필요 이슈");
    JsonNode first = b.get("works").get(0);
    assertThat(first.get("state").asString()).isEqualTo("WORKING");
    assertThat(first.get("projectKey").asString()).isNotBlank();
    assertThat(first.get("stateChangedAt").asString()).isNotBlank();
    JsonNode i = agent(body, idle);
    assertThat(i.get("works")).isEmpty();
    assertThat(i.get("slotsUsed").asInt()).isZero();
    assertThat(Instant.parse(i.get("lastEndedAt").asString()))
        .isEqualTo(Instant.parse("2026-10-09T03:00:00Z"));
  }

  /** 개인 비서·사용 중지(멤버십 정지)된 AI·사람은 목록에 없다. */
  @Test
  void list_excludesPersonalAssistantsSuspendedAgentsAndHumans() throws Exception {
    long active = createAgentUserWithMembership("ag-on");
    long personal = createAgentUserWithMembership(AgentUsernames.PERSONAL_ASSISTANT_PREFIX + "9");
    long suspended = createAgentUserWithMembership("ag-off");
    dsl.update(MEMBERSHIP)
        .set(MEMBERSHIP.STATUS, "SUSPENDED")
        .where(MEMBERSHIP.USER_ID.eq(suspended))
        .execute();

    List<Long> ids = ids(getJson("/api/v1/me/ai-agents?scope=ALL"));

    assertThat(ids).contains(active).doesNotContain(personal, suspended, me, other);
  }

  /** 나와 관련 — 내가 보고자·담당자인 이슈를 진행 중인 AI 만. 쉬는 AI·남의 이슈만 하는 AI 는 빠진다. */
  @Test
  void list_whenScopeMine_returnsOnlyAgentsOnMyIssues() throws Exception {
    long onMine = createAgentUserWithMembership("ag-mine");
    long onAssigned = createAgentUserWithMembership("ag-asg");
    long onOthers = createAgentUserWithMembership("ag-oth");
    long idle = createAgentUserWithMembership("ag-rest");
    projectMember(projectId, other);
    work(issue(projectId, "내가 만든 이슈", me), onMine, "WORKING", T0);
    long assignedToMe = issue(projectId, "남이 만들고 내가 담당", other);
    assign(assignedToMe, me);
    work(assignedToMe, onAssigned, "WORKING", T0);
    work(issue(projectId, "남의 이슈", other), onOthers, "WORKING", T0);

    List<Long> mine = ids(getJson("/api/v1/me/ai-agents?scope=MINE"));
    List<Long> byDefault = ids(getJson("/api/v1/me/ai-agents"));

    assertThat(mine).contains(onMine, onAssigned).doesNotContain(onOthers, idle);
    assertThat(byDefault).isEqualTo(mine);
  }

  /** 담당에 AI 가 없어도 진행 중 작업이 있으면 「AI별」 보기에 남는다 — 위임 작업 목록과 어긋나지 않게 고정(WP-3456). */
  @Test
  void list_keepsWorkWhenAgentIsNotAssignee() throws Exception {
    long agent = createAgentUserWithMembership("ag-unassigned");
    work(issue(projectId, "담당 없는 검토", me), agent, "REVIEW", T0);

    for (String scope : List.of("MINE", "ALL")) {
      JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=" + scope), agent);
      assertThat(field(a.get("works"), "title")).containsExactly("담당 없는 검토");
    }
  }

  /** 볼 수 없는 프로젝트의 작업은 싣지 않고 건수만 주지만, 자리 수에는 센다. */
  @Test
  void list_whenWorkInInvisibleProject_countsHiddenAndSlot() throws Exception {
    long agent = createAgentUserWithMembership("ag-hide");
    work(issue(hiddenProjectId, "못 보는 이슈", other), agent, "WORKING", Instant.now());
    work(issue(projectId, "보이는 이슈", me), agent, "INPUT_REQUIRED", T0);

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(field(a.get("works"), "title")).containsExactly("보이는 이슈");
    assertThat(a.get("hiddenWorks").asInt()).isEqualTo(1);
    assertThat(a.get("slotsUsed").asInt()).isEqualTo(2);
  }

  /** 자리 수 — 자리를 쥔(센) 하위가 있는 부모와 무소식(2시간 넘게 보고 없는 작업 중)은 세지 않는다(work-loop 상한 기준, WP-1810). */
  @Test
  void list_excludesParentWithCountedChildAndStaleFromSlots() throws Exception {
    long agent = createAgentUserWithMembership("ag-slot");
    long parent = issue(projectId, "부모", me);
    long child = issue(projectId, "하위", me);
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, parent).where(ISSUE.ID.eq(child)).execute();
    work(parent, agent, "INPUT_REQUIRED", Instant.now());
    work(child, agent, "WORKING", Instant.now());
    work(issue(projectId, "무소식", me), agent, "WORKING", Instant.now().minusSeconds(3 * 3600));

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("slotsUsed").asInt()).isEqualTo(1);
    assertThat(field(a.get("works"), "stale")).containsExactly("false", "false", "true");
  }

  /**
   * 자리 수 — 반복 이슈 대기열의 줄 대기(대기 중, 메모 「같은 AI의 앞 회차가 끝나기를 기다립니다」)는 서버 안 AI 가 한 번에 하나만 돌리므로 세지 않는다. 다른
   * 대기 중(PR 리뷰 대기 등)은 센다(WP-1810 리뷰 후속).
   */
  @Test
  void list_excludesRecurrenceQueuedWaitingFromSlots() throws Exception {
    long agent = createAgentUserWithMembership("ag-queued");
    long q1 = issue(projectId, "회차 1", me);
    long q2 = issue(projectId, "회차 2", me);
    work(q1, agent, "WAITING", Instant.now());
    work(q2, agent, "WAITING", Instant.now());
    // IssueRecurrenceService 의 TOOL·NOTE_QUEUED 와 같은 값 — 줄 대기 행으로 만든다.
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.TOOL, "workplace")
        .set(AGENT_WORK.NOTE, "같은 AI의 앞 회차가 끝나기를 기다립니다")
        .where(AGENT_WORK.ISSUE_ID.in(q1, q2))
        .execute();
    work(issue(projectId, "PR 리뷰 대기", me), agent, "WAITING", Instant.now());
    // 다른 도구가 같은 문구로 남긴 대기 중은 줄 대기가 아니라 센다.
    long sameText = issue(projectId, "같은 문구 대기", me);
    work(sameText, agent, "WAITING", Instant.now());
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.NOTE, "같은 AI의 앞 회차가 끝나기를 기다립니다")
        .where(AGENT_WORK.ISSUE_ID.eq(sameText))
        .execute();

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("slotsUsed").asInt()).isEqualTo(2);
  }

  /**
   * 자리 수 — 「AI」와 조사를 띄어 쓰던 때 저장된 옛 문구(NOTE_QUEUED_LEGACY)의 줄 대기 행도 같은 줄 대기로 보고 세지 않는다(WP-2932 — 배포
   * 전에 저장된 행).
   */
  @Test
  void list_excludesLegacyRecurrenceQueuedWaitingFromSlots() throws Exception {
    long agent = createAgentUserWithMembership("ag-queued-legacy");
    long legacy = issue(projectId, "옛 문구 회차", me);
    long current = issue(projectId, "새 문구 회차", me);
    work(legacy, agent, "WAITING", Instant.now());
    work(current, agent, "WAITING", Instant.now());
    // IssueRecurrenceService 의 TOOL·NOTE_QUEUED_LEGACY / NOTE_QUEUED 와 같은 값 — 줄 대기 행으로 만든다.
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.TOOL, "workplace")
        .set(AGENT_WORK.NOTE, "같은 AI 의 앞 회차가 끝나기를 기다립니다")
        .where(AGENT_WORK.ISSUE_ID.eq(legacy))
        .execute();
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.TOOL, "workplace")
        .set(AGENT_WORK.NOTE, "같은 AI의 앞 회차가 끝나기를 기다립니다")
        .where(AGENT_WORK.ISSUE_ID.eq(current))
        .execute();
    work(issue(projectId, "PR 리뷰 대기", me), agent, "WAITING", Instant.now());

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("slotsUsed").asInt()).isEqualTo(1);
  }

  /** 하위가 대기 중(WP-1810)이어도 자리를 쥔 하위이므로, 하위가 각자 세고 부모는 뺀다. */
  @Test
  void list_excludesParentWhoseChildIsWaiting() throws Exception {
    assertThat(slotsUsedWithWorkingParent("ag-wait-child", "WAITING", Instant.now())).isEqualTo(1);
  }

  /** 하위가 무소식(stale)이면 자리를 쥔 것이 아니므로, 부모는 빠지지 않고 센다(회귀 고정). */
  @Test
  void list_countsParentWhenChildIsStale() throws Exception {
    assertThat(
            slotsUsedWithWorkingParent(
                "ag-stale-child", "WORKING", Instant.now().minusSeconds(3 * 3600)))
        .isEqualTo(1);
  }

  /**
   * 자리 수 — 하위가 답변 필요(사람 답 대기)여도 자리를 쥔 하위라 부모(「하위 차례로 진행」 작업 중)는 빼고 하위 하나만 센다(WP-1810 — 센 하위가 있는 부모를
   * 뺀다).
   */
  @Test
  void list_excludesParentWhoseChildIsInputRequired() throws Exception {
    assertThat(slotsUsedWithWorkingParent("ag-ask-child", "INPUT_REQUIRED", Instant.now()))
        .isEqualTo(1);
  }

  /**
   * 부모 작업 중(지금 보고) + 하위 하나(주어진 상태·보고 시각)를 가진 새 AI 를 만들고, AI별 보기의 자리 수를 돌려준다 — 부모 빼기 규칙(센 하위가 있는 부모를
   * 뺀다, WP-1810)을 하위 상태별로 확인하는 테스트가 함께 쓴다.
   */
  private int slotsUsedWithWorkingParent(String agentName, String childState, Instant childAt)
      throws Exception {
    long agent = createAgentUserWithMembership(agentName);
    long parent = issue(projectId, "부모", me);
    long child = issue(projectId, "하위", me);
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, parent).where(ISSUE.ID.eq(child)).execute();
    work(parent, agent, "WORKING", Instant.now());
    work(child, agent, childState, childAt);
    return agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent).get("slotsUsed").asInt();
  }

  /**
   * AI 본인 조회(get_member("me") 가 부르는 GET /members/{내 id})에 실리는 자리(WP-1205)는 AI별 보기의 자리 수와 같은 값이다 — 못
   * 보는 프로젝트 작업은 세고, 자리를 쥔(센) 하위가 있는 부모·무소식·막힘은 세지 않고 대기 중도 센다(WP-1810). 자리를 쥔 이슈 키도 함께 싣는다.
   */
  @Test
  void memberSelf_whenAgent_carriesSameSlotsAsRoster() throws Exception {
    long agent = createAgentUserWithMembership("ag-self");
    projectMember(projectId, agent);
    long hidden = issue(hiddenProjectId, "못 보는 이슈", other);
    long parent = issue(projectId, "부모", me);
    long child = issue(projectId, "하위", me);
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, parent).where(ISSUE.ID.eq(child)).execute();
    work(hidden, agent, "WORKING", Instant.now());
    work(parent, agent, "INPUT_REQUIRED", Instant.now());
    work(child, agent, "WORKING", Instant.now());
    work(issue(projectId, "무소식", me), agent, "WORKING", Instant.now().minusSeconds(3 * 3600));
    work(issue(projectId, "막힌 이슈", me), agent, "BLOCKED", T0);
    long review = issue(projectId, "리뷰 대기", me);
    work(review, agent, "WAITING", Instant.now());

    JsonNode slots = getJson("/api/v1/members/" + agent, agent).get("slots");
    JsonNode roster = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(slots.get("used").asInt()).isEqualTo(roster.get("slotsUsed").asInt()).isEqualTo(3);
    assertThat(slots.get("limit").asInt()).isEqualTo(5);
    assertThat(texts(slots.get("issues"))).containsExactly(issueKey(child), issueKey(review));
  }

  /**
   * 선행이 풀렸지만 자리가 차 기다리는 대기 중(WP-1956)은 저장된 note 로 가려 두 조회 모두 자리에서 뺀다 — 세면 그 행이 스스로를 막는다. 목록에는 그대로
   * 남고, 다른 note 의 대기 중과 같은 note 로 다시 작업 중이 된 행은 센다.
   */
  @Test
  void slots_excludeSlotWaitAfterBlockerInBothQueries() throws Exception {
    long agent = createAgentUserWithMembership("ag-slot-wait");
    projectMember(projectId, agent);
    long full = issue(projectId, "자리 대기", me);
    long hold = issue(projectId, "새 작업 안 받음", me);
    long review = issue(projectId, "리뷰 대기", me);
    long resumed = issue(projectId, "다시 작업 중", me);
    long asking = issue(projectId, "답 기다림", me);
    // AiAgentStatusService.SLOT_WAIT_NOTE_PREFIX(패키지 전용)로 시작하는, 스킬이 남기는 두 문구.
    String slotWait = "선행 풀림 — 자리 대기(앞 WP-1)";
    work(full, agent, "WAITING", Instant.now(), slotWait);
    work(hold, agent, "WAITING", Instant.now(), "선행 풀림 — 자리 대기(새 작업 받지 않는 중)");
    work(review, agent, "WAITING", Instant.now(), "AI 팀장 리뷰 — 통합 PR 에 실림");
    work(resumed, agent, "WORKING", Instant.now(), slotWait);
    // 빼는 행(2)과 세는 행(3)의 수를 다르게 둔다 — 거꾸로 세도 같은 숫자가 되지 않게.
    work(asking, agent, "INPUT_REQUIRED", Instant.now());

    JsonNode slots = getJson("/api/v1/members/" + agent, agent).get("slots");
    JsonNode roster = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(slots.get("used").asInt()).isEqualTo(3);
    assertThat(roster.get("slotsUsed").asInt()).isEqualTo(3);
    assertThat(texts(slots.get("issues")))
        .containsExactlyInAnyOrder(issueKey(review), issueKey(resumed), issueKey(asking));
    assertThat(field(roster.get("works"), "title"))
        .containsExactlyInAnyOrder("자리 대기", "새 작업 안 받음", "리뷰 대기", "다시 작업 중", "답 기다림");
  }

  /** 실행 설정 행을 만든다(WP-1754) — slotLimit 이 null 이면 덮어쓴 값 없음(템플릿 기본을 따른다). */
  private void seedSetting(long agent, String template, Integer slotLimit) {
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, agent)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, template)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.SLOT_LIMIT, slotLimit == null ? null : slotLimit.shortValue())
        .execute();
  }

  /**
   * AI 마다 동시 진행 상한(WP-1754) — genia-code 는 템플릿 기본 1, 설정 없는 AI 는 5, 덮어쓴 AI 는 그 값, 레지스트리에 없는 템플릿 이름은
   * 5. 목록의 agents[].slotLimit 과 AI 본인 조회의 slots.limit 이 같은 값이고 최상위 slotLimit 은 하위 호환으로 5 그대로다.
   */
  @Test
  void slotLimit_isPerAgent() throws Exception {
    long genia = createAgentUserWithMembership("ag-lim1");
    long none = createAgentUserWithMembership("ag-lim5");
    long overridden = createAgentUserWithMembership("ag-lim3");
    long unknown = createAgentUserWithMembership("ag-limx");
    seedSetting(genia, "genia-code", null);
    seedSetting(overridden, "genia-code", 3);
    seedSetting(unknown, "no-such-template", null);

    JsonNode body = getJson("/api/v1/me/ai-agents?scope=ALL");

    assertThat(body.get("slotLimit").asInt()).isEqualTo(5);
    assertThat(agent(body, genia).get("slotLimit").asInt()).isEqualTo(1);
    assertThat(agent(body, none).get("slotLimit").asInt()).isEqualTo(5);
    assertThat(agent(body, overridden).get("slotLimit").asInt()).isEqualTo(3);
    assertThat(agent(body, unknown).get("slotLimit").asInt()).isEqualTo(5);
    assertThat(getJson("/api/v1/members/" + genia, genia).get("slots").get("limit").asInt())
        .isEqualTo(1);
    assertThat(getJson("/api/v1/members/" + none, none).get("slots").get("limit").asInt())
        .isEqualTo(5);
    assertThat(
            getJson("/api/v1/members/" + overridden, overridden).get("slots").get("limit").asInt())
        .isEqualTo(3);
  }

  /** 자리는 AI 본인 조회에만 — 사람이 AI 를 조회하거나 사람이 자기를 조회하면 키째 없다. */
  @Test
  void member_whenNotAgentSelf_omitsSlots() throws Exception {
    long agent = createAgentUserWithMembership("ag-other");
    work(issue(projectId, "작업", me), agent, "WORKING", Instant.now());

    assertThat(getJson("/api/v1/members/" + agent).has("slots")).isFalse();
    assertThat(getJson("/api/v1/members/" + me).has("slots")).isFalse();
  }

  /** 닫힌 이슈에 남은 진행 중 행은 작업으로 치지 않는다. */
  @Test
  void list_ignoresLiveRowsOnClosedIssues() throws Exception {
    long agent = createAgentUserWithMembership("ag-closed");
    long done = issue(projectId, "닫힌 이슈", me);
    work(done, agent, "WORKING", T0);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
        .where(ISSUE.ID.eq(done))
        .execute();

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("works")).isEmpty();
    assertThat(a.get("slotsUsed").asInt()).isZero();
  }

  /**
   * 다른 파드에 붙은 외부 AI — 요청을 받는 이 컨텍스트(파드 B)의 레지스트리는 비어 있어도 DB 에 적힌 연결 시각으로 연결됨. 파드 A 는 테스트가 따로 만든
   * 레지스트리와 기록기다.
   */
  @Test
  void list_whenStreamIsOnAnotherPod_reportsConnected() throws Exception {
    long agent = externalAgent("ag-pod-a");
    connectOnPodA(agent);

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(sseRegistry.isConnected(agent)).isFalse();
    assertThat(a.get("connected").asBoolean()).isTrue();
    assertThat(a.get("disconnectedAt").isNull()).isTrue();
  }

  /** 연결 여부 — 외부 AI 만 판단한다. 한 번도 안 붙었으면 끊김(시각 모름), 서버 안 AI 는 null. */
  @Test
  void list_reportsConnectionForExternalAgentsOnly() throws Exception {
    long online = externalAgent("ag-online");
    long offline = externalAgent("ag-offline");
    long internal = createAgentUserWithMembership("ag-internal");
    connectOnPodA(online);

    JsonNode body = getJson("/api/v1/me/ai-agents?scope=ALL");

    assertThat(agent(body, online).get("connected").asBoolean()).isTrue();
    assertThat(agent(body, offline).get("connected").asBoolean()).isFalse();
    assertThat(agent(body, offline).get("disconnectedAt").isNull()).isTrue();
    assertThat(agent(body, internal).get("connected").isNull()).isTrue();
    assertThat(agent(body, internal).get("disconnectedAt").isNull()).isTrue();
  }

  /** 막 끊긴 외부 AI 는 다시 붙는 동안(유예 3분)에는 연결로 본다 — 1시간마다 다시 붙는 틈에 「연결 끊김」이 깜빡이지 않게. */
  @Test
  void list_whenJustDisconnected_staysConnectedWithinGrace() throws Exception {
    long agent = externalAgent("ag-blink");
    connectOnPodA(agent);
    podA.closeAll(agent);
    podATracker.flush();

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("connected").asBoolean()).isTrue();
    assertThat(a.get("disconnectedAt").isNull()).isTrue();
  }

  /** 콜백 없는 죽음·재시작 — 행만 4분 전이면 끊김, 끊긴 시각은 그 행의 값. */
  @Test
  void list_whenLastSeenOlderThanGrace_reportsDisconnectedWithTime() throws Exception {
    long agent = externalAgent("ag-dead");
    seedLastSeenMinutesAgo(agent, 4);

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("connected").asBoolean()).isFalse();
    assertThat(Instant.parse(a.get("disconnectedAt").asString())).isEqualTo(storedLastSeen(agent));
  }

  /** 끊긴 지 하루가 넘으면 시각은 모름 — 오래 안 쓴 AI 가 목록에서 막 끊긴 AI 위로 올라오지 않게(WP-1201 의 보존 하루 그대로). */
  @Test
  void list_whenLastSeenOlderThanRetention_reportsDisconnectedWithoutTime() throws Exception {
    long agent = externalAgent("ag-gone");
    seedLastSeenMinutesAgo(agent, 25 * 60);

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("connected").asBoolean()).isFalse();
    assertThat(a.get("disconnectedAt").isNull()).isTrue();
  }

  /** DB 가 오래됐다 하면 이 파드에 스트림이 있어도 끊김 — 파드마다 같은 답을 낸다(메모리와 OR 하지 않는다). */
  @Test
  void list_ignoresLocalStreamWhenDbSaysStale() throws Exception {
    long agent = externalAgent("ag-local");
    sseRegistry.register(agent);
    connectedUsers.add(agent);
    seedLastSeenMinutesAgo(agent, 4);

    JsonNode a = agent(getJson("/api/v1/me/ai-agents?scope=ALL"), agent);

    assertThat(a.get("connected").asBoolean()).isFalse();
  }

  /** 상태 시각 — note 만 바꾼 보고는 그대로 두고, 상태를 바꾸면 올린다. 같은 상태 재보고도 그대로. */
  @Test
  void update_movesStateChangedAtOnlyWhenStateChanges() {
    long agent = createAgentUserWithMembership("ag-time");
    long issueId = issue(projectId, "시각 이슈", me);
    work(issueId, agent, "WORKING", T0);
    long workId = workId(issueId);

    agentWorkRepository.update(
        workId, new AgentWorkPatch(null, null, "메모만", false, null, null, null));
    agentWorkRepository.update(
        workId, new AgentWorkPatch(null, "WORKING", "같은 상태", false, null, null, null));
    Instant afterNote = stateChangedAt(workId);
    agentWorkRepository.update(
        workId, new AgentWorkPatch(null, "INPUT_REQUIRED", "질문", false, null, null, null));
    Instant afterState = stateChangedAt(workId);

    assertThat(afterNote).isEqualTo(T0);
    assertThat(afterState).isAfter(T0);
  }

  /** 사람이 답해 답변 필요 → 작업 중으로 되돌리면 상태 시각도 올린다. */
  @Test
  void resumeInputRequiredAgents_movesStateChangedAt() {
    long agent = createAgentUserWithMembership("ag-resume");
    long issueId = issue(projectId, "답 기다리는 이슈", me);
    work(issueId, agent, "INPUT_REQUIRED", T0);

    agentWorkRepository.resumeInputRequiredAgents(issueId);

    assertThat(stateChangedAt(workId(issueId))).isAfter(T0);
  }

  // ---------------------------------------------------------------- 시드·요청 도우미

  private long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    grantUserRole(id);
    return id;
  }

  /** 외부 실행 AI(EXTERNAL) — 연결 여부를 판단하는 대상. */
  private long externalAgent(String prefix) {
    long id = createAgentUserWithMembership(prefix);
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    return id;
  }

  private static String key(String prefix) {
    return uniqueProjectKey(prefix);
  }

  private void projectMember(long project, long userId) {
    projectMemberRepository.insert(project, userId, "MEMBER");
  }

  private long issue(long project, String title, long reporter) {
    return IssueSeeds.insert(
            issueRepository, baseDsl, project, nextNumber++, title, null, "MID", null, reporter)
        .id();
  }

  private void assign(long issueId, long userId) {
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, issueId)
        .set(ISSUE_ASSIGNEE.USER_ID, userId)
        .set(ISSUE_ASSIGNEE.ASSIGNED_BY, me)
        .execute();
  }

  /** 진행 중 작업 시드 — 마지막 보고·상태 시각을 같은 값으로. */
  private void work(long issueId, long workerId, String state, Instant at) {
    work(issueId, workerId, state, at, null);
  }

  /** 메모까지 있는 진행 중 작업 시드 — 메모로 갈리는 자리 규칙을 DB 값으로 확인할 때. */
  private void work(long issueId, long workerId, String state, Instant at, String note) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, workerId)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.NOTE, note)
        .set(AGENT_WORK.UPDATED_AT, at.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.STATE_CHANGED_AT, at.atOffset(ZoneOffset.UTC))
        .execute();
  }

  private void endedWork(long issueId, long workerId, Instant endedAt) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, workerId)
        .set(AGENT_WORK.STATE, "COMPLETED")
        .set(AGENT_WORK.UPDATED_AT, endedAt.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.ENDED_AT, endedAt.atOffset(ZoneOffset.UTC))
        .execute();
  }

  private long workId(long issueId) {
    return dsl.select(AGENT_WORK.ID)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issueId))
        .fetchOne(AGENT_WORK.ID);
  }

  private Instant stateChangedAt(long workId) {
    OffsetDateTime t =
        dsl.select(AGENT_WORK.STATE_CHANGED_AT)
            .from(AGENT_WORK)
            .where(AGENT_WORK.ID.eq(workId))
            .fetchOne(AGENT_WORK.STATE_CHANGED_AT);
    return t.toInstant();
  }

  private JsonNode getJson(String url) throws Exception {
    return getJson(url, me);
  }

  /** 호출자를 골라 GET — AI 본인 조회(WP-1205)처럼 사람이 아닌 신원으로 부를 때. */
  private JsonNode getJson(String url, long caller) throws Exception {
    var res =
        mvc.perform(
                get(url)
                    .header(
                        "Authorization",
                        "Bearer "
                            + jwtTokenProvider.generateAccessToken(caller, "user-" + caller, 1L)))
            .andReturn()
            .getResponse();
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    return om.readTree(body);
  }

  /** 응답에서 한 AI — 없으면 실패. */
  private static JsonNode agent(JsonNode body, long id) {
    for (JsonNode a : body.get("agents")) {
      if (a.get("agent").get("id").asLong() == id) return a;
    }
    throw new AssertionError("AI " + id + " 가 응답에 없다: " + body);
  }

  private static List<Long> ids(JsonNode body) {
    List<Long> out = new ArrayList<>();
    body.get("agents").forEach(a -> out.add(a.get("agent").get("id").asLong()));
    return out;
  }

  private static List<String> field(JsonNode rows, String name) {
    List<String> out = new ArrayList<>();
    rows.forEach(r -> out.add(r.get(name).asString()));
    return out;
  }

  /** 문자열 배열 → 목록. */
  private static List<String> texts(JsonNode arr) {
    List<String> out = new ArrayList<>();
    arr.forEach(v -> out.add(v.asString()));
    return out;
  }

  /** 이슈 키(예: AG1234-5). */
  private String issueKey(long issueId) {
    var r =
        dsl.select(PROJECT.KEY, ISSUE.NUMBER)
            .from(ISSUE)
            .join(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(ISSUE.ID.eq(issueId))
            .fetchOne();
    return IssueKeys.format(r.get(PROJECT.KEY), r.get(ISSUE.NUMBER));
  }
}
