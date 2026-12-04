package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_LOCATION;
import static com.workplace.jooq.Tables.AGENT_NODE_DISK_STATE;
import static com.workplace.jooq.Tables.AGENT_RUNNER_TOKEN;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.NOTIFICATION_SETTING;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.repository.AgentNodeDiskStateRepository;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentNodeDiskClock;
import com.workplace.global.tenant.TenantContext;
import com.workplace.jooq.tables.records.AgentNodeDiskStateRecord;
import com.workplace.notify.dto.NotificationActor;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.repository.NotificationSettingRepository;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

/**
 * WP-2361 runner 관찰 보고의 노드 디스크(nodeDisks) → 관리자 알림. 넘음(OVER)은 24시간마다, 해소(기준 −5%p 미만 OK)면 다시 바로,
 * 압박(PRESSURE)은 넘음과 따로 1시간마다 한 번 — 받는 사람은 워크스페이스의 활성 사람(HUMAN) 관리자뿐이다.
 *
 * <p>알림은 요청 트랜잭션 커밋 뒤 알림 풀에서 비동기로 만들어진다 — 그래서 테스트 트랜잭션을 쓰지 않고(시드는 커밋, 끝에 지운다), 보고마다 알림 풀이 빌 때까지 기다린
 * 뒤 센다. 「지금」은 {@link AgentNodeDiskClock} spy 로 옮겨 24시간·1시간 경계를 실제 대기 없이 만든다.
 */
class RunnerNodeDiskAlertApiTest extends IntegrationTestBase {

  private static final String OBSERVED = "/api/v1/agent-runtime/runner/observed";
  private static final Instant T0 = Instant.parse("2026-12-01T00:00:00Z");
  private static final long GB = 1024L * 1024 * 1024;

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired AgentLocationService locationService;
  @Autowired AgentNodeDiskClock clock;
  @Autowired NotificationSettingRepository settingRepo;
  @Autowired AgentNodeDiskStateRepository stateRepo;

  @Autowired
  @Qualifier("notifyEventExecutor")
  Executor notifyEventExecutor;

  private final List<Long> users = new ArrayList<>();
  private String locationName;
  private long locationId;
  private String runnerToken;
  private long admin1;
  private long admin2;
  private long inactiveAdmin;
  private long member;
  private long aiAdmin;
  private long agentA;
  private long agentB;

  /** 사람 관리자 2·정지된 관리자 1·사람 멤버 1·AI 관리자 1, 많이 쓰는 AI 로 보일 AI 2, 실행 위치 1(모두 커밋). */
  @BeforeEach
  void seed() {
    locationName = "DISK-" + UUID.randomUUID().toString().substring(0, 8);
    callInTenant(
        1L,
        () -> {
          admin1 = human(true);
          admin2 = human(true);
          inactiveAdmin = human(true);
          TestFixtures.suspendMember(dsl, inactiveAdmin, 1L);
          member = human(false);
          aiAdmin =
              track(
                  TestFixtures.activeMemberOfCurrentTenant(
                      dsl, TestFixtures.createAgentNoToken(dsl)));
          TestFixtures.grantRole(dsl, aiAdmin, "ADMIN");
          agentA =
              track(
                  TestFixtures.activeMemberOfCurrentTenant(
                      dsl, TestFixtures.createAgentNoToken(dsl)));
          agentB =
              track(
                  TestFixtures.activeMemberOfCurrentTenant(
                      dsl, TestFixtures.createAgentNoToken(dsl)));
          dsl.update(USER).set(USER.NAME, "개발자 A").where(USER.ID.eq(agentA)).execute();
          dsl.update(USER).set(USER.NAME, "개발자 B").where(USER.ID.eq(agentB)).execute();
          var created =
              locationService.create(admin1, new CreateAgentLocationRequest(locationName, null, 5));
          locationId = created.location().id();
          runnerToken = created.plaintextToken();
          return null;
        });
    at(T0);
  }

  @AfterEach
  void cleanup() {
    // 커밋 뒤 알림이 아직 행을 넣는 중이면 사용자 삭제가 FK 로 막힌다 — 알림 풀이 빌 때까지 먼저 기다린다.
    AsyncPools.awaitIdle(notifyEventExecutor);
    cleanupInTenant(
        1L,
        () -> {
          // 이 위치 이름이 든 알림은 시드 관리자 몫까지 지운다(받는 사람은 테넌트의 모든 활성 사람 관리자다).
          dsl.deleteFrom(NOTIFICATION)
              .where(NOTIFICATION.TYPE.eq("AGENT_NODE_DISK"))
              .and(NOTIFICATION.MESSAGE.contains(locationName))
              .execute();
          dsl.deleteFrom(NOTIFICATION).where(NOTIFICATION.RECIPIENT_ID.in(users)).execute();
          dsl.deleteFrom(NOTIFICATION_SETTING)
              .where(NOTIFICATION_SETTING.USER_ID.in(users))
              .execute();
          dsl.deleteFrom(AGENT_RUNNER_TOKEN)
              .where(AGENT_RUNNER_TOKEN.LOCATION_ID.eq(locationId))
              .execute();
          dsl.deleteFrom(AGENT_LOCATION).where(AGENT_LOCATION.ID.eq(locationId)).execute();
          dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
          dsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
        });
    TenantContext.clear();
  }

  // ---- 도우미 ----

  private long track(long id) {
    users.add(id);
    return id;
  }

  /** 이 테넌트의 활성 사람 — admin 이면 ADMIN 역할도 준다. */
  private long human(boolean admin) {
    long id = track(TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl)));
    if (admin) TestFixtures.grantRole(dsl, id, "ADMIN");
    return id;
  }

  /** 알림 판정의 「지금」을 정한다. */
  private void at(Instant now) {
    doReturn(now).when(clock).now();
  }

  /** runner 토큰으로 관찰 보고를 보낸다 — 요청은 자기 트랜잭션을 열고 커밋한다. 커밋 뒤 알림이 다 만들어질 때까지 기다린다. */
  private ResultActions report(String token, long tenantId, String nodeDisksJson) throws Exception {
    String body =
        "{\"agents\":[]"
            + (nodeDisksJson == null ? "" : ",\"nodeDisks\":[" + nodeDisksJson + "]")
            + "}";
    TenantContext.set(tenantId);
    ResultActions r =
        mvc.perform(
            post(OBSERVED)
                .header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    TenantContext.set(1L);
    AsyncPools.awaitIdle(notifyEventExecutor);
    return r;
  }

  private void report(String nodeDisksJson) throws Exception {
    report(runnerToken, 1L, nodeDisksJson).andExpect(status().isOk());
  }

  /** 측정 항목(OK·OVER) — 기준 75%, 많이 쓰는 AI 는 OVER 일 때만 싣는다(runner 와 같은 모양). */
  private String measured(String state, int used) {
    String top =
        "OVER".equals(state)
            ? "{\"agentUserId\":"
                + agentA
                + ",\"bytes\":"
                + (61 * GB)
                + "},{\"agentUserId\":"
                + agentB
                + ",\"bytes\":"
                + (40 * GB)
                + "}"
            : "";
    return "{\"node\":\"node-1\",\"state\":\""
        + state
        + "\",\"usedPercent\":"
        + used
        + ",\"availableBytes\":"
        + (42 * GB)
        + ",\"thresholdPercent\":75,\"topAgents\":["
        + top
        + "],\"pressureAgents\":[]}";
  }

  /** 압박 항목 — 사용률·남은 칸은 null. */
  private String pressure() {
    return pressure("{\"agentUserId\":" + agentA + ",\"reason\":\"Evicted\"}");
  }

  /** 압박 항목 — pressureAgents 칸에 넣을 JSON 조각을 그대로 받는다. */
  private String pressure(String pressureAgentsJson) {
    return "{\"node\":\"node-1\",\"state\":\"PRESSURE\",\"usedPercent\":null,\"availableBytes\":null,"
        + "\"thresholdPercent\":75,\"topAgents\":[],\"pressureAgents\":["
        + pressureAgentsJson
        + "]}";
  }

  /** 이 위치의 디스크 알림 중 받는 사람 한 명 몫. */
  private List<String> noticesOf(long recipient) {
    return callInTenant(
        1L,
        () ->
            dsl.select(NOTIFICATION.MESSAGE)
                .from(NOTIFICATION)
                .where(NOTIFICATION.RECIPIENT_ID.eq(recipient))
                .and(NOTIFICATION.TYPE.eq("AGENT_NODE_DISK"))
                .and(NOTIFICATION.MESSAGE.contains(locationName))
                .orderBy(NOTIFICATION.ID)
                .fetch(NOTIFICATION.MESSAGE));
  }

  // ---- 넘음(OVER) ----

  @Test
  void over_firstReport_notifiesEachActiveHumanAdminOnly() throws Exception {
    report(measured("OVER", 85));

    assertThat(noticesOf(admin1)).hasSize(1);
    assertThat(noticesOf(admin2)).hasSize(1);
    assertThat(noticesOf(inactiveAdmin)).isEmpty();
    assertThat(noticesOf(member)).isEmpty();
    assertThat(noticesOf(aiAdmin)).isEmpty();
    assertThat(noticesOf(admin1).get(0))
        .isEqualTo(
            locationName
                + " · node-1 디스크 85% (남은 42GB) — 기준 75% 넘음. 많이 쓰는 AI: 개발자 A 61GB · 개발자 B 40GB");
  }

  @Test
  void over_repeatedWithin24h_noNewNotice() throws Exception {
    report(measured("OVER", 85));
    at(T0.plus(Duration.ofHours(23)));
    report(measured("OVER", 90));

    assertThat(noticesOf(admin1)).hasSize(1);
  }

  @Test
  void over_after24h_notifiesAgain() throws Exception {
    report(measured("OVER", 85));
    at(T0.plus(Duration.ofHours(24).plusMinutes(1)));
    report(measured("OVER", 85));

    assertThat(noticesOf(admin1)).hasSize(2);
  }

  @Test
  void over_concurrentReports_notifyOnce() throws Exception {
    // 겹친 관찰 보고(같은 노드 OVER)가 동시에 와도 노드 행을 잠가 판정하므로 한 번만 알린다(읽고-쓰기 경합 막기).
    int n = 4;
    ExecutorService pool = Executors.newFixedThreadPool(n);
    CountDownLatch start = new CountDownLatch(1);
    try {
      List<Future<Integer>> results = new ArrayList<>();
      for (int i = 0; i < n; i++) {
        results.add(
            pool.submit(
                () -> {
                  start.await();
                  TenantContext.set(1L);
                  try {
                    return mvc.perform(
                            post(OBSERVED)
                                .header("Authorization", "Bearer " + runnerToken)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                    "{\"agents\":[],\"nodeDisks\":[" + measured("OVER", 85) + "]}"))
                        .andReturn()
                        .getResponse()
                        .getStatus();
                  } finally {
                    TenantContext.clear();
                  }
                }));
      }
      start.countDown();
      for (Future<Integer> f : results) assertThat(f.get(30, TimeUnit.SECONDS)).isEqualTo(200);
    } finally {
      pool.shutdownNow();
    }
    AsyncPools.awaitIdle(notifyEventExecutor);

    assertThat(noticesOf(admin1)).hasSize(1);
  }

  @Test
  void lockOrCreate_blocksSecondTransactionUntilFirstCommits() throws Exception {
    // 앞 트랜잭션이 노드 행을 잡고 있으면 뒤 트랜잭션의 잠금은 앞이 끝날 때까지 기다린다 — 뒤는 앞이 적은 알림 시각을 읽는다.
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> first =
          pool.submit(
              () ->
                  callInTenant(
                      1L,
                      () -> {
                        AgentNodeDiskStateRepository.State s =
                            stateRepo.lockOrCreate(1L, locationId, "node-lock");
                        stateRepo.save(
                            new AgentNodeDiskStateRepository.State(
                                s.tenantId(),
                                s.locationId(),
                                s.nodeName(),
                                "OVER",
                                85,
                                null,
                                null,
                                T0.atOffset(ZoneOffset.UTC),
                                null));
                        locked.countDown();
                        try {
                          release.await(30, TimeUnit.SECONDS);
                        } catch (InterruptedException e) {
                          Thread.currentThread().interrupt();
                        }
                        return null;
                      }));
      assertThat(locked.await(30, TimeUnit.SECONDS)).isTrue();
      Future<AgentNodeDiskStateRepository.State> second =
          pool.submit(
              () -> callInTenant(1L, () -> stateRepo.lockOrCreate(1L, locationId, "node-lock")));
      // 앞이 잡고 있는 동안 뒤는 끝나지 못한다.
      assertThatThrownBy(() -> second.get(500, TimeUnit.MILLISECONDS))
          .isInstanceOf(TimeoutException.class);
      release.countDown();
      first.get(30, TimeUnit.SECONDS);
      assertThat(second.get(30, TimeUnit.SECONDS).overNotifiedAt()).isNotNull();
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  // ---- 해소(OK) ----

  @Test
  void ok_belowThresholdMinus5_thenOver_notifiesImmediately() throws Exception {
    report(measured("OVER", 85));
    at(T0.plus(Duration.ofHours(1)));
    report(measured("OK", 69));
    at(T0.plus(Duration.ofHours(2)));
    report(measured("OVER", 85));

    assertThat(noticesOf(admin1)).hasSize(2);
  }

  @Test
  void ok_betweenThresholdMinus5AndThreshold_doesNotReset() throws Exception {
    report(measured("OVER", 85));
    at(T0.plus(Duration.ofHours(1)));
    report(measured("OK", 72));
    at(T0.plus(Duration.ofHours(2)));
    report(measured("OVER", 85));

    assertThat(noticesOf(admin1)).hasSize(1);
    // 마지막 측정은 그대로 저장된다.
    AgentNodeDiskStateRecord row = stateOf(locationId, 1L);
    assertThat(row.getLastState()).isEqualTo("OVER");
    assertThat(row.getLastUsedPercent()).isEqualTo(85);
    assertThat(row.getLastAvailableBytes()).isEqualTo(42 * GB);
  }

  // ---- 압박(PRESSURE) ----

  @Test
  void pressure_notifiesRegardlessOfOver_andThrottles1h() throws Exception {
    // 넘음 알림 직후에 같은 노드의 압박이 와도 따로 알린다.
    report(measured("OVER", 85) + "," + pressure());
    List<String> first = noticesOf(admin1);
    assertThat(first).hasSize(2);
    assertThat(first).contains(locationName + " · node-1 디스크 부족으로 Pod 가 쫓겨났습니다 — 개발자 A (Evicted)");

    at(T0.plus(Duration.ofMinutes(30)));
    report(pressure());
    assertThat(noticesOf(admin1)).hasSize(2);

    at(T0.plus(Duration.ofMinutes(61)));
    report(pressure());
    assertThat(noticesOf(admin1)).hasSize(3);

    // 압박 알림이 넘음 쪽 시각을 건드리지 않았다 — 24시간 안의 넘음은 여전히 조용하다.
    at(T0.plus(Duration.ofHours(2)));
    report(measured("OVER", 85));
    assertThat(noticesOf(admin1)).hasSize(3);
  }

  @Test
  void pressure_diskPressureOnly_saysPodCannotStart_andOmitsBlankReason() throws Exception {
    // 쫓겨난 AI 없이 disk-pressure(Pending)만 있으면 「쫓겨났습니다」가 아니라 「뜨지 못합니다」, 사유가 없는 AI 는 괄호를 뺀다.
    report(
        pressure(
            "{\"agentUserId\":"
                + agentA
                + ",\"reason\":\"disk-pressure\"},{\"agentUserId\":"
                + agentB
                + ",\"reason\":null}"));

    assertThat(noticesOf(admin1))
        .containsExactly(
            locationName + " · node-1 디스크 부족으로 Pod 가 뜨지 못합니다 — 개발자 A (disk-pressure) · 개발자 B");
  }

  @Test
  void pressure_mixedEvictedAndDiskPressure_saysEvicted() throws Exception {
    report(
        pressure(
            "{\"agentUserId\":"
                + agentA
                + ",\"reason\":\"disk-pressure\"},{\"agentUserId\":"
                + agentB
                + ",\"reason\":\"Evicted\"}"));

    assertThat(noticesOf(admin1))
        .containsExactly(
            locationName
                + " · node-1 디스크 부족으로 Pod 가 쫓겨났습니다 — 개발자 A (disk-pressure) · 개발자 B (Evicted)");
  }

  // ---- 설정·옛 runner·관리자 없음 ----

  @Test
  void settingOff_adminDoesNotReceive() throws Exception {
    callInTenant(
        1L,
        () -> {
          settingRepo.upsertCell(
              admin2, NotificationSettingItem.AGENT_NODE_DISK, NotificationActor.HUMAN, false);
          return null;
        });

    report(measured("OVER", 85));

    assertThat(noticesOf(admin1)).hasSize(1);
    assertThat(noticesOf(admin2)).isEmpty();
  }

  @Test
  void applyFailure_doesNotFailObservedReport() throws Exception {
    // 노드 디스크 반영이 실패해도(여기서는 판정 시각을 읽다 던짐) 관찰 보고는 200 으로 커밋된다 — 반영은 세이브포인트에서 돌아
    // 바깥 트랜잭션이 rollback-only 로 표시되지 않는다(REQUIRED 로 참여하면 커밋 때 UnexpectedRollbackException 으로 500).
    doThrow(new IllegalStateException("시계 고장")).when(clock).now();

    report(measured("OVER", 85));

    int rows =
        callInTenant(
            1L,
            () ->
                dsl.fetchCount(
                    AGENT_NODE_DISK_STATE, AGENT_NODE_DISK_STATE.LOCATION_ID.eq(locationId)));
    assertThat(rows).isZero();
    assertThat(noticesOf(admin1)).isEmpty();
  }

  @Test
  void oldRunner_withoutNodeDisks_returns200_andStoresNothing() throws Exception {
    report(runnerToken, 1L, null).andExpect(status().isOk());

    int rows =
        callInTenant(
            1L,
            () ->
                dsl.fetchCount(
                    AGENT_NODE_DISK_STATE, AGENT_NODE_DISK_STATE.LOCATION_ID.eq(locationId)));
    assertThat(rows).isZero();
    assertThat(noticesOf(admin1)).isEmpty();
  }

  @Test
  void noHumanAdmin_storesStateWithoutNotice() throws Exception {
    // 사람 관리자가 없는 워크스페이스 — AI 관리자 한 명만 있다(역할 없는 새 테넌트라 관리자 판정에도 걸리지 않는다).
    long tenant = TestFixtures.createTenant(baseDsl, "ACTIVE");
    long[] loc = new long[1];
    String[] token = new String[1];
    long aiOnly =
        callInTenant(
            tenant,
            () -> {
              long ai =
                  TestFixtures.activeMemberOfCurrentTenant(
                      dsl, TestFixtures.createAgentNoToken(dsl));
              var created =
                  locationService.create(ai, new CreateAgentLocationRequest(locationName, null, 5));
              loc[0] = created.location().id();
              token[0] = created.plaintextToken();
              return ai;
            });
    try {
      report(token[0], tenant, measured("OVER", 85)).andExpect(status().isOk());

      AgentNodeDiskStateRecord row = stateOf(loc[0], tenant);
      assertThat(row.getLastState()).isEqualTo("OVER");
      assertThat(row.getOverNotifiedAt()).isNotNull();
      int notices =
          callInTenant(
              tenant, () -> dsl.fetchCount(NOTIFICATION, NOTIFICATION.TYPE.eq("AGENT_NODE_DISK")));
      assertThat(notices).isZero();
    } finally {
      cleanupInTenant(
          tenant,
          () -> {
            dsl.deleteFrom(AGENT_RUNNER_TOKEN)
                .where(AGENT_RUNNER_TOKEN.LOCATION_ID.eq(loc[0]))
                .execute();
            dsl.deleteFrom(AGENT_LOCATION).where(AGENT_LOCATION.ID.eq(loc[0])).execute();
            dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(aiOnly)).execute();
            dsl.deleteFrom(USER).where(USER.ID.eq(aiOnly)).execute();
          });
    }
  }

  private AgentNodeDiskStateRecord stateOf(long location, long tenantId) {
    return callInTenant(
        tenantId,
        () ->
            dsl.selectFrom(AGENT_NODE_DISK_STATE)
                .where(AGENT_NODE_DISK_STATE.LOCATION_ID.eq(location))
                .and(AGENT_NODE_DISK_STATE.NODE_NAME.eq("node-1"))
                .fetchOne());
  }
}
