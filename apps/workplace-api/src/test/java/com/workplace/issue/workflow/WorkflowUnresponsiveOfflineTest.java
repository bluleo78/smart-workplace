package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.service.WorkflowRebalanceService;
import com.workplace.issue.workflow.service.WorkflowUnresponsiveService;
import com.workplace.jooq.tables.records.NodeRunRecord;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * WP-3035 반응 없음 감시의 오프라인 2시간 규칙 — 외부 AI 가 오프라인 기준 시간(PT2H) 넘게 접속하지 않으면, 시작 전 노드는 먼저 온라인 후보로 옮기고(옮기면
 * 멈추지 않는다) 옮길 곳이 없거나 이미 시작한 노드는 까닭 OFFLINE 으로 멈춘다. 시험 모양은 {@link WorkflowRebalanceOfflineTest} 와
 * 같다(시험 트랜잭션 안에서 감시 서비스를 직접 부른다). 시드는 {@link WorkflowRebalanceTestBase} 를 쓴다.
 */
@Transactional
class WorkflowUnresponsiveOfflineTest extends WorkflowRebalanceTestBase {

  @Autowired IssueClock issueClock;
  @Autowired WorkflowUnresponsiveService unresponsiveService;
  @Autowired AgentApiKeyService agentKeyService;

  /** 옮기기 실패를 흉내 내려고 감싼다 — 안 건드리는 시험은 실제 구현 그대로 돈다. */
  @MockitoSpyBean WorkflowRebalanceService rebalanceService;

  long agentA;
  long agentB;

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
    // 서버 재분배 스위치를 끄는 시험이 다른 시험에 새지 않게 되돌린다(스파이 인스턴스의 필드).
    ReflectionTestUtils.setField(rebalanceService, "enabled", true);
  }

  @Test
  @DisplayName("rebalance 설정이 없는 노드도 2시간 오프라인이면 감시가 온라인 후보로 옮긴다 — 실행 RUNNING·알림 없음")
  void rebalanceOffNodeMovesAtTwoHours() {
    long issue = scenario("", 120, 180, false);

    runDue(Instant.now());

    assertMovedToB(issue);
  }

  @Test
  @DisplayName("rebalance 를 켠 노드(after 길게)도 2시간 오프라인이면 감시가 옮긴다")
  void rebalanceOnNodeMovesAtTwoHours() {
    long issue = scenario("    rebalance: { after: PT10H }\n", 120, 180, false);

    runDue(Instant.now());

    assertMovedToB(issue);
  }

  @Test
  @DisplayName("1시간 59분 접속하지 않았으면 멈추지도 옮기지도 않는다")
  void underTwoHoursNoSuspendNoMove() {
    long issue = scenario("", 119, 180, false);

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
    assertThat(notices(issue)).isEmpty();
  }

  @Test
  @DisplayName("옮길 온라인 후보가 없으면 OFFLINE 으로 멈추고 알림은 사람 담당·관리자에게 한 번씩 — 다시 돌려도 늘지 않는다")
  void noOnlineCandidateSuspendsOffline() {
    long issue = scenario("", 120, 180, true);

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
    List<JsonNode> events = unresponsiveEvents(issue);
    assertThat(events).hasSize(1);
    assertThat(events.getFirst().get("rule").asString()).isEqualTo("OFFLINE");
    assertThat(events.getFirst().get("thresholdMinutes").asLong()).isEqualTo(120);
    String error = visit(issue).getError();
    assertThat(error).startsWith("담당 AI ").contains("오프라인");
    assertThat(events.getFirst().get("message").asString()).isEqualTo(error);
    assertThat(recipients(issue)).containsExactlyInAnyOrder(lead, pm);
    // 알림 행에 까닭이 실린다 — 웹·푸시가 「오프라인」 문구를 고르는 칸(notification.agent_work_state).
    assertThat(notices(issue)).containsOnly("OFFLINE");
    // WP-3035 화면·MCP 가 읽는 멈춘 까닭 — rule 은 계약대로 UNRESPONSIVE, 오프라인은 cause 로 갈린다.
    JsonNode reason =
        ok(get(API + "/issues/" + issue + "/workflow"), pm).get("currentNode").get("suspendReason");
    assertThat(reason.get("rule").asString()).isEqualTo("UNRESPONSIVE");
    assertThat(reason.get("cause").asString()).isEqualTo("OFFLINE");
    assertThat(reason.get("message").asString()).isEqualTo(error);

    runDue(Instant.now().plus(Duration.ofMinutes(5)));

    assertThat(recipients(issue)).containsExactlyInAnyOrder(lead, pm);
    assertThat(unresponsiveEvents(issue)).hasSize(1);
  }

  @Test
  @DisplayName("이미 시작한(WAITING) 행은 옮기지 않고 OFFLINE 으로 멈춘다")
  void startedWaitingSuspendsOffline() {
    long issue = scenario("", 120, 180, false);
    setWorkState(issue, agentA, "WAITING");

    // 행이 방금 갱신됐으므로(최근 보고는 활동) 접속·보고가 모두 2시간 넘게 끊긴 때로 돌린다.
    runDue(Instant.now().plus(Duration.ofMinutes(121)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
    assertThat(unresponsiveEvents(issue).getFirst().get("rule").asString()).isEqualTo("OFFLINE");
  }

  @Test
  @DisplayName("WORKING 이 소식 없음(SILENCE)으로 이미 멈췄으면 2시간 뒤 다시 돌려도 SILENCE 그대로 — 알림도 그대로")
  void workingSilenceSuspendKept() {
    long issue = scenario("", 120, 180, false);
    setWorkState(issue, agentA, "WORKING");
    Instant now = Instant.now();

    runDue(now.plus(Duration.ofMinutes(61)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(unresponsiveEvents(issue).getFirst().get("rule").asString()).isEqualTo("SILENCE");
    int notices = notices(issue).size();
    assertThat(notices).isEqualTo(2);

    runDue(now.plus(Duration.ofHours(2)));

    assertThat(unresponsiveEvents(issue)).hasSize(1);
    assertThat(unresponsiveEvents(issue).getFirst().get("rule").asString()).isEqualTo("SILENCE");
    assertThat(notices(issue)).hasSize(notices);
    // SILENCE 알림에는 오프라인 까닭이 실리지 않는다.
    assertThat(notices(issue)).doesNotContain("OFFLINE");
  }

  @Test
  @DisplayName("비managed 외부 AI 가 WORKING 이고 소식(하트비트)이 최근이면 접속이 2시간 끊겼어도 OFFLINE 으로 멈추지 않는다")
  void workingRecentNewsAndOfflineTwoHoursIsNotSuspended() {
    // WP-3035: 이벤트 연결 없이 MCP 로만 일하는 비managed 외부 AI 는 접속 기록이 쌓이지 않지만 보고·하트비트는 남긴다 — 최근 소식은 활동이라
    // 일하는 중에 2시간에 멈추지 않는다(소식이 2시간 넘게 끊겨야 OFFLINE).
    long issue = plainExternalScenario();
    setWorkState(issue, agentA, "WORKING");
    touchHeartbeat(agentA);

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(notices(issue)).isEmpty();
  }

  @Test
  @DisplayName("옮기기(moveOffline)가 예외로 실패해도 OFFLINE 으로 멈추고 알림은 한 번 — 매 조회마다 되풀이하지 않는다")
  void moveOfflineFailureStillSuspendsOffline() {
    long issue = scenario("", 120, 180, false);
    doThrow(new IllegalStateException("옮기기 실패(시험)"))
        .when(rebalanceService)
        .moveOffline(anyLong(), anyString(), any());

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    List<JsonNode> events = unresponsiveEvents(issue);
    assertThat(events).hasSize(1);
    assertThat(events.getFirst().get("rule").asString()).isEqualTo("OFFLINE");
    assertThat(recipients(issue)).containsExactlyInAnyOrder(lead, pm);
    assertThat(notices(issue)).containsOnly("OFFLINE");

    // 이미 멈춘 실행은 다시 돌려도 알림이 늘지 않는다.
    runDue(Instant.now().plus(Duration.ofMinutes(5)));
    assertThat(unresponsiveEvents(issue)).hasSize(1);
  }

  @Test
  @DisplayName("managed AI 는 하트비트가 최근이면 접속이 2시간 끊겼어도(시작함) OFFLINE 으로 멈추지 않는다 — 살아 있음이 이긴다")
  void managedHeartbeatRecentButConnectionStaleIsNotSuspended() {
    long issue = scenario("", 120, 180, false);
    setWorkState(issue, agentA, "WORKING");
    touchHeartbeat(agentA);

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(notices(issue)).isEmpty();
  }

  @Test
  @DisplayName("managed AI 가 하트비트로 살아 있으면 시작 전 노드도 옮기거나 멈추지 않는다")
  void managedHeartbeatingNotStartedIsNeitherMovedNorSuspended() {
    long issue = scenario("", 120, 180, false);
    touchHeartbeat(agentA);

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
    assertThat(notices(issue)).isEmpty();
  }

  @Test
  @DisplayName("접속한 적 없는 AI 는 방문 기준 시각부터 2시간 뒤에 옮긴다")
  void neverConnectedAgentMovesAfterTwoHoursFromVisit() {
    long issue = scenario("", -1, 120, false);

    runDue(Instant.now());

    assertMovedToB(issue);
  }

  @Test
  @DisplayName("OFFLINE 멈춤 뒤 「다시 시도」하면 새 방문부터 2시간을 다시 센다 — 1분 뒤 다시 멈추지 않는다")
  void retryRestartsOfflineClock() {
    long issue = scenario("", 120, 180, true);
    runDue(Instant.now());
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    int notices = notices(issue).size();

    ok(recover(issue, "RETRY", runRevision(issue)), lead);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(Instant.now().plus(Duration.ofMinutes(1)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).hasSize(1);
    assertThat(notices(issue)).hasSize(notices);
  }

  @Test
  @DisplayName(
      "돌아온 방문(visitNo 2)은 오프라인 AI 여도 옮기지 않고 기존 PICKUP(31분)으로 멈춘다 — 다시 시도 뒤에는 오프라인으로 옮기지 않는다(WP-3035)")
  void returnedVisitKeepsPickupAndIsNotMoved() {
    long issue = scenario("", 120, 180, true);
    runDue(Instant.now());
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    // 다시 시도하면 방문 번호가 하나 올라 옮길 수 없는 방문이 된다 — 받는 쪽이 온라인이어도 옮기지 않는다.
    lastSeenMinutesAgo(agentB, 1);
    ok(recover(issue, "RETRY", runRevision(issue)), lead);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(visit(issue).getVisitNo()).isEqualTo(2);

    // 30분 전에는 아직 기다린다 — 오프라인 기준(2시간)이 아니라 PICKUP 기준(30분)이다.
    runDue(Instant.now().plus(Duration.ofMinutes(29)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(Instant.now().plus(Duration.ofMinutes(35)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
    List<JsonNode> events = unresponsiveEvents(issue);
    assertThat(events).hasSize(2);
    assertThat(events.getLast().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName("OFFLINE 멈춤 뒤 담당 AI 가 report_agent_work 로 보고하면 실행이 RUNNING 으로 풀린다(WP-2347)")
  void agentReportResumesOfflineSuspend() {
    long issue = scenario("", 120, 180, true);
    runDue(Instant.now());
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    report(issue, agentA, "WORKING", "돌아왔습니다");

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("OFFLINE 멈춤 뒤 사람이 담당을 온라인 AI 로 바꾸고 다시 시도하면 RUNNING 으로 이어진다")
  void reassignThenRetryContinues() {
    long issue = scenario("", 120, 180, true);
    runDue(Instant.now());
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    // 사람이 B 를 다시 온라인으로 확인하고 담당을 B 로 바꾼다.
    lastSeenMinutesAgo(agentB, 1);
    // 담당 바꾸기는 프로젝트 관리자만 할 수 있다.
    ok(reassign(issue, runRevision(issue), List.of(agentB)), pm);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    ok(recover(issue, "RETRY", runRevision(issue)), lead);

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentB);
    runDue(Instant.now().plus(Duration.ofMinutes(1)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("노드의 반응 없음 감시가 꺼져 있으면(unresponsive: off) 오프라인이어도 멈추지도 옮기지도 않는다")
  void unresponsiveOffNodeIgnoresOffline() {
    long issue = scenario("    unresponsive: off\n", 120, 180, false);

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
    assertThat(notices(issue)).isEmpty();
  }

  @Test
  @DisplayName(
      "서버 재분배 스위치(workplace.workflow.rebalance.enabled)가 꺼져 있으면 오프라인 2시간 노드도 옮기지 않고 OFFLINE 으로 멈춘다 — 알림 한 번")
  void serverRebalanceDisabledSuspendsOfflineWithoutMove() {
    long issue = scenario("", 120, 180, false);
    ReflectionTestUtils.setField(rebalanceService, "enabled", false);

    runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
    List<JsonNode> events = unresponsiveEvents(issue);
    assertThat(events).hasSize(1);
    assertThat(events.getFirst().get("rule").asString()).isEqualTo("OFFLINE");
    assertThat(recipients(issue)).containsExactlyInAnyOrder(lead, pm);
    assertThat(notices(issue)).containsOnly("OFFLINE");
  }

  @Test
  @DisplayName("오프라인 이동으로 받은 AI(접속 중이지만 살아 있지 않음)는 옮긴 시각부터 PICKUP 을 센다 — 옮긴 뒤 29분엔 멈추지 않고 31분에 멈춘다")
  void movedAgentGetsFreshPickupWindow() {
    long issue = scenario("", 120, 180, false);
    // 받을 B 는 접속 중(후보가 될 수 있음)이지만 runner 가 접속 문제로 판정해 살아 있지 않고, 시작 보고도 없다.
    notAlive(agentB);
    Instant moved = Instant.now();

    runDue(moved);

    assertMovedToB(issue);

    // 방문에 들어간 지는 3시간이 넘었지만 B 는 방금 받았으므로 시작할 시간을 새로 받는다.
    runDue(moved.plus(Duration.ofMinutes(29)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();

    runDue(moved.plus(Duration.ofMinutes(31)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentB);
    List<JsonNode> events = unresponsiveEvents(issue);
    assertThat(events).hasSize(1);
    assertThat(events.getFirst().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName("사람이 담당을 바꾼 방문도 바꾼 시각부터 PICKUP 을 센다 — 들어간 지 25분에 바꾸면 바꾼 뒤 15분엔 멈추지 않고 31분에 멈춘다")
  void manualReassignRestartsPickupWindow() {
    // 담당 A 는 접속 중이라 들어간 지 25분엔 아직 아무 일도 없다.
    long issue = scenario("", 1, 25, false);
    // 새 담당 B 는 접속 중이지만 살아 있지 않고 시작 보고도 없다.
    notAlive(agentB);

    ok(reassign(issue, runRevision(issue), List.of(agentB)), pm);
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentB);
    Instant changed = Instant.now();

    // 들어간 지 40분(바꾼 뒤 15분) — 들어간 시각부터 세면 이미 30분이 넘었지만 B 는 바꾼 시각부터 센다.
    runDue(changed.plus(Duration.ofMinutes(15)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();

    runDue(changed.plus(Duration.ofMinutes(31)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    List<JsonNode> events = unresponsiveEvents(issue);
    assertThat(events).hasSize(1);
    assertThat(events.getFirst().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName("이미 일하는 AI 의 SILENCE 는 다른 AI 를 더한 담당 바꿈으로 다시 세지 않는다 — 새 담당만 PICKUP 을 새로 받는다")
  void addingAssigneeDoesNotRestartSilenceOfWorkingAgent() {
    // A 는 3시간 전 들어간 방문에서 일하는 중(WORKING)이고 마지막 소식은 50분 전, 접속은 2시간 전(오프라인 — SILENCE 대상)이다.
    long issue = scenario("", 120, 180, false);
    setWorkState(issue, agentA, "WORKING");
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.UPDATED_AT, OffsetDateTime.now().minusMinutes(50))
        .set(AGENT_WORK.HEARTBEAT_AT, (OffsetDateTime) null)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(agentA))
        .execute();
    // 사람이 B 를 더한다. B 는 접속 중이지만 살아 있지 않고 시작 보고도 없다.
    notAlive(agentB);
    ok(reassign(issue, runRevision(issue), List.of(agentA, agentB)), pm);
    Instant changed = Instant.now();

    // 바꾼 뒤 31분 — B 는 바꾼 시각부터 PICKUP(30분)을 넘겼고, A 는 마지막 소식부터 81분이라 SILENCE(60분)를 넘겼다.
    // 담당 바꿈이 A 의 SILENCE 를 다시 세게 하면 A 가 「반응 있음」이 되어 멈추지 않는다.
    runDue(changed.plus(Duration.ofMinutes(31)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    // 문구도 A 를 판정한 기준(마지막 소식)으로 센다 — 담당 바꿈 시각부터 세면 「31분째」로 실제보다 짧게 보인다(리뷰 후속).
    List<JsonNode> events = unresponsiveEvents(issue);
    assertThat(events).hasSize(1);
    assertThat(events.getFirst().get("message").asString()).contains("1시간 21분째 소식 없음");
  }

  // ───────────────────────── 시험 도우미 ─────────────────────────

  /** 옮겨졌고(담당 B·댓글 한 건) 실행은 RUNNING 이며 멈춤 알림이 없는지. */
  private void assertMovedToB(long issue) {
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentB);
    List<String> comments = comments(issue);
    assertThat(comments).hasSize(1);
    assertThat(comments.getFirst()).startsWith("[재할당] ");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(notices(issue)).isEmpty();
  }

  /**
   * 시나리오 시드 — A(담당)·B(후보) 둘 다 Works 가 띄우는 외부 AI. A 는 lastSeenMinutes 분 전에 마지막 접속(음수면 접속 기록 없음), 방문은
   * visitMinutes 분 전에 들어갔다. bOffline 이면 B 도 오프라인(2시간 전 접속).
   */
  private long scenario(String workExtra, int lastSeenMinutes, int visitMinutes, boolean bOffline) {
    agentA = managed("RUN", true, 1, "MID");
    agentB = managed("RUN", true, 2, "MID");
    if (lastSeenMinutes >= 0) lastSeenMinutesAgo(agentA, lastSeenMinutes);
    else dsl.deleteFrom(AGENT_CONNECTION).where(AGENT_CONNECTION.USER_ID.eq(agentA)).execute();
    if (bOffline) lastSeenMinutesAgo(agentB, 120);
    long issue = started(yaml(List.of(agentA, agentB), workExtra), agentA);
    // 시작이 이슈 담당을 바꿀 수 있어 알림을 받을 사람 담당(lead)을 다시 확인해 둔다.
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    NodeRunRecord visit = visit(issue);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ENTERED_AT, OffsetDateTime.now().minusMinutes(visitMinutes))
        .where(NODE_RUN.ID.eq(visit.getId()))
        .execute();
    return issue;
  }

  /**
   * 비managed 외부 AI(실행 설정 행 없음) 한 명이 맡은 시나리오 — 접속은 2시간 전, 방문은 3시간 전. managed 가 아니라 alive == online
   * 이다(WP-3035).
   */
  private long plainExternalScenario() {
    agentA = agent("EXTERNAL");
    lastSeenMinutesAgo(agentA, 120);
    long issue = started(yaml(List.of(agentA), ""), agentA);
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    NodeRunRecord visit = visit(issue);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ENTERED_AT, OffsetDateTime.now().minusMinutes(180))
        .where(NODE_RUN.ID.eq(visit.getId()))
        .execute();
    return issue;
  }

  /**
   * 접속 중이지만 살아 있지 않은 AI 로 만든다 — managed AI 의 실행 설정을 runner 가 접속 문제(RESTARTING)로 판정한 상태로 바꾼다. 판정 시각은
   * 방문에 들어가기 전(1시간 전)이라 시작 안 함 기준은 들어간 시각·담당 바꾼 시각부터 센다. 접속(agent_connection)은 그대로라 B 는 오프라인 후보가
   * 아니고, 외부 AI 는 접속 중이면 PICKUP 이 아니라 반응 있음이므로 이 상태라야 PICKUP 을 받는다.
   */
  private void notAlive(long agent) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, AGENT_RUNTIME_SETTING.GENERATION)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION, "RESTARTING")
        .set(
            AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION_SINCE,
            Instant.now().minus(Duration.ofMinutes(60)).atOffset(ZoneOffset.UTC))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 그 AI 의 모든 작업 행에 방금 하트비트를 남긴다 — 접속(agent_connection)과 따로 쌓이는 「일하는 중」 신호(WP-2352). */
  private void touchHeartbeat(long agent) {
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.HEARTBEAT_AT, OffsetDateTime.now())
        .where(AGENT_WORK.WORKER_ID.eq(agent))
        .execute();
  }

  /** 시각을 고정하고 반응 없음 감시를 한 번 돌린다. */
  private int runDue(Instant now) {
    doReturn(now).when(issueClock).now();
    return unresponsiveService.runDue(now);
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }

  /** 이슈 실행의 NODE_UNRESPONSIVE 이벤트 payload(일어난 순서). */
  private List<JsonNode> unresponsiveEvents(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_UNRESPONSIVE"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(r -> om.readTree(r.value1().data()));
  }

  /** 그 이슈의 WORKFLOW_UNRESPONSIVE 알림을 받은 사람. */
  private List<Long> recipients(long issue) {
    return dsl.select(NOTIFICATION.RECIPIENT_ID)
        .from(NOTIFICATION)
        .where(NOTIFICATION.ISSUE_ID.eq(issue))
        .and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))
        .orderBy(NOTIFICATION.RECIPIENT_ID)
        .fetch(NOTIFICATION.RECIPIENT_ID);
  }

  /** 그 이슈의 WORKFLOW_UNRESPONSIVE 알림 행마다의 까닭 칸(agent_work_state) — 까닭이 없으면 null 이 들어간다. */
  private List<String> notices(long issue) {
    return dsl.select(NOTIFICATION.AGENT_WORK_STATE)
        .from(NOTIFICATION)
        .where(NOTIFICATION.ISSUE_ID.eq(issue))
        .and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))
        .fetch(NOTIFICATION.AGENT_WORK_STATE);
  }

  private MockHttpServletRequestBuilder recover(long issue, String action, int revision) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("action", action);
    body.put("expectedRevision", revision);
    return post(API + "/issues/" + issue + "/workflow/recover")
        .content(om.writeValueAsString(body));
  }

  private MockHttpServletRequestBuilder reassign(long issue, int revision, List<Long> ids) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("nodeKey", "work");
    body.put("expectedRevision", revision);
    body.put("assigneeIds", ids);
    return post(API + "/issues/" + issue + "/workflow/reassign")
        .content(om.writeValueAsString(body));
  }

  /** AI 의 키로 작업 보고(report_agent_work 와 같은 REST)를 보낸다. */
  private void report(long issue, long worker, String state, String note) {
    String agentKey =
        agentKeyService.issue(pm, worker, new IssueAgentKeyRequest("wf")).plaintextKey();
    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("state", state);
    body.put("note", note);
    MockHttpServletRequestBuilder req =
        put(API + "/projects/" + key + "/issues/" + number + "/agent-work")
            .content(om.writeValueAsString(body))
            .contentType(MediaType.APPLICATION_JSON)
            .header("Authorization", "Bearer " + agentKey)
            .header(AgentToolContext.HEADER, "claude-code");
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(200);
    } catch (Exception e) {
      throw new IllegalStateException("AI 요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }
}
