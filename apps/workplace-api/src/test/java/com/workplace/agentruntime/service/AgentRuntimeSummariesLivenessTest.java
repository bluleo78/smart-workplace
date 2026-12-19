package com.workplace.agentruntime.service;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.agentruntime.repository.AgentRuntimeSlotRepository;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2753 「살아 있지 않게 된 시각」 기록 — {@link AgentRuntimeSummaries#recordLiveness}가 감시 회차 시작에 각 설정 행의
 * running 을 계산해 칸(not_running_since)을 채우고 비우는지, {@code summariesOf} 가 그 칸을 요약에 싣는지 검증한다.
 */
@Transactional
class AgentRuntimeSummariesLivenessTest extends IntegrationTestBase {

  private static final OffsetDateTime T0 =
      OffsetDateTime.of(2026, 12, 12, 10, 0, 0, 0, ZoneOffset.UTC);
  private static final OffsetDateTime T1 = T0.plusMinutes(5);

  @Autowired DSLContext dsl;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentRuntimeSettingRepository settings;
  @Autowired AgentRuntimeSummaries summaries;

  private long agent;

  /** 실행 설정 하나(켜짐) 시드 — 기본은 desired RUN. phase 는 각 테스트가 정한다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    long admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    agent = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("claude-code", null, Map.of(), null));
    settingService.start(admin, agent);
  }

  private void phase(String phase) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 지금 Pod 가 시작된 시각(started_at)을 직접 쓴다 — null 이면 비운다. */
  private void startedAt(OffsetDateTime at) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.STARTED_AT, at)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 에이전트가 마지막으로 보고한 시각(agent_reported_at)을 직접 쓴다 — null 이면 비운다. */
  private void reportedAt(OffsetDateTime at) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_REPORTED_AT, at)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 칸(not_running_since)을 직접 시드한다 — 운영 코드의 조건부 쓰기를 거치지 않고 테스트 전제를 만든다(WP-2756). */
  private void setSince(OffsetDateTime at) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.NOT_RUNNING_SINCE, at)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  private OffsetDateTime since() {
    return settings.find(agent).map(Row::notRunningSince).orElse(null);
  }

  /**
   * 살아 있는(RUN·RUNNING) 행에 값이 남아 있으면 비운다 — 살아 있음이면 NULL. 시드가 started_at 을 비워 두므로 이 테스트는 「started_at
   * null 경로」(시작 시각을 몰라 유예를 못 재니 바로 비움)를 본다.
   */
  @Test
  void running_clearsSince() {
    phase("RUNNING");
    setSince(T0);

    summaries.recordLiveness(T1.toInstant());

    assertThat(since()).isNull();
  }

  /** 살아 있는 행(RUNNING)에 칸이 원래 비어 있으면 Pod 시작이 유예 안(1분 전)이어도 비어 있는 채로 둔다 — 쓰지 않는다. */
  @Test
  void running_noSince_staysNull() {
    phase("RUNNING");
    startedAt(T1.minusMinutes(1));

    summaries.recordLiveness(T1.toInstant());

    assertThat(since()).isNull();
  }

  /** 살아 있지 않은 행에 값이 없으면 now 로 기록한다. */
  @Test
  void notRunning_recordsNow() {
    phase("STARTING");

    summaries.recordLiveness(T1.toInstant());

    assertThat(since().toInstant()).isEqualTo(T1.toInstant());
  }

  /** 이미 값이 있는 살아 있지 않은 행은 다른 시각으로 불러도 처음 본 시각을 지킨다. */
  @Test
  void notRunning_keepsExistingSince() {
    phase("STARTING");
    setSince(T0);

    summaries.recordLiveness(T1.toInstant());

    assertThat(since().toInstant()).isEqualTo(T0.toInstant());
  }

  /** 유예 안(AC1): 살아 있어도 Pod 시작이 10분 안이면 칸을 남긴다 — 짧은 복귀로는 처음 본 시각을 지우지 않는다. */
  @Test
  void running_withinGrace_keepsSince() {
    phase("RUNNING");
    setSince(T0);
    startedAt(T0.plusSeconds(30));

    summaries.recordLiveness(T0.plusMinutes(1).toInstant());

    assertThat(since().toInstant()).isEqualTo(T0.toInstant());
  }

  /** 유예 경계(AC2): 시작 + 10분 − 1초는 남기고 정각은 비운다. 비운 뒤 다시 멈추면 그 시각을 새로 기록한다. */
  @Test
  void running_afterGrace_clearsSince_thenStopRecordsNew() {
    OffsetDateTime s = T0.plusMinutes(3);
    phase("RUNNING");
    setSince(T0);
    startedAt(s);

    summaries.recordLiveness(
        s.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE).minusSeconds(1).toInstant());
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());

    summaries.recordLiveness(s.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE).toInstant());
    assertThat(since()).isNull();

    phase("STARTING");
    summaries.recordLiveness(s.plusMinutes(20).toInstant());
    assertThat(since().toInstant()).isEqualTo(s.plusMinutes(20).toInstant());
  }

  /**
   * 크래시 루프(AC3): 5분 주기로 Pod 가 새로 떴다 죽어도(RUNNING 샘플은 유예 안) 처음 멈춘 시각 T0 가 끝까지 남는다. 회차마다 {@code
   * started_at} 이 새 Pod 의 시작으로 바뀌는 경우다 — 같은 Pod 안에서 컨테이너만 재시작하면 {@code started_at} 이 안 바뀌어 이 규칙이 잡지
   * 못한다(한계, {@code RECOVERY_GRACE} 참고).
   */
  @Test
  void crashLoop_keepsFirstStoppedAt() {
    setSince(T0);

    for (int i = 0; i < 5; i++) {
      OffsetDateTime start = T0.plusMinutes(1 + 5L * i);
      startedAt(start);

      phase("RUNNING");
      summaries.recordLiveness(start.plusMinutes(3).toInstant());
      assertThat(since().toInstant()).isEqualTo(T0.toInstant());

      phase("STARTING");
      reportedAt(start.plusMinutes(3));
      summaries.recordLiveness(start.plusMinutes(4).toInstant());
      assertThat(since().toInstant()).isEqualTo(T0.toInstant());
    }
  }

  /** 시작 시각을 모르면(AC4) 유예를 잴 수 없어 살아 있는 즉시 비운다 — 옛 동작 그대로. */
  @Test
  void running_startedAtNull_clearsImmediately() {
    phase("RUNNING");
    setSince(T0);
    startedAt(null);

    summaries.recordLiveness(T0.plusMinutes(1).toInstant());

    assertThat(since()).isNull();
  }

  /** 샘플 사이 재장애(AC5): 칸 이후 시작한 새 Pod 가 10분 정각 살았다 꺼졌으면 now 로 다시 센다. 같은 입력은 멱등. */
  @Test
  void notRunning_longLivedNewPod_restampsNow() {
    phase("STARTING");
    setSince(T0);
    OffsetDateTime started = T0.plusMinutes(5);
    startedAt(started);
    reportedAt(started.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE));

    summaries.recordLiveness(T0.plusMinutes(30).toInstant());
    assertThat(since().toInstant()).isEqualTo(T0.plusMinutes(30).toInstant());

    summaries.recordLiveness(T0.plusMinutes(31).toInstant());
    assertThat(since().toInstant()).isEqualTo(T0.plusMinutes(30).toInstant());
  }

  /** 시계 여유(WP-2756): 시작이 칸보다 30초 이내로만 뒤면 같은 Pod 로 보고 지키고, 30초를 넘게 뒤면 새 Pod 로 보고 다시 센다. */
  @Test
  void notRunning_startedWithinClockSkew_keepsSince() {
    phase("STARTING");
    setSince(T0);
    Instant now = T0.plusMinutes(30).toInstant();

    OffsetDateTime withinSkew = T0.plus(AgentRuntimeSlotRepository.POD_START_CLOCK_SKEW_GRACE);
    startedAt(withinSkew);
    reportedAt(withinSkew.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE));
    summaries.recordLiveness(now);
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());

    OffsetDateTime pastSkew = withinSkew.plusSeconds(1);
    startedAt(pastSkew);
    reportedAt(pastSkew.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE));
    summaries.recordLiveness(now);
    assertThat(since().toInstant()).isEqualTo(now);
  }

  /** 샘플 사이 재장애 아님(AC5 뒤쪽): 10분 1초 모자라게 살았거나, 옛 Pod 이거나, 시각을 모르면 칸을 그대로 둔다. */
  @Test
  void notRunning_shortLivedNewPod_keepsSince() {
    phase("STARTING");
    setSince(T0);
    OffsetDateTime started = T0.plusMinutes(5);
    Instant now = T0.plusMinutes(30).toInstant();

    startedAt(started);
    reportedAt(started.plus(AgentRuntimeSummariesImpl.RECOVERY_GRACE).minusSeconds(1));
    summaries.recordLiveness(now);
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());

    // 옛 Pod(started ≤ 칸): 오래 살았어도 칸 이전 시작이라 새 장애가 아니다.
    startedAt(T0);
    reportedAt(T0.plusMinutes(20));
    summaries.recordLiveness(now);
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());

    // 시각을 모르면 새 Pod 인지 알 수 없어 건드리지 않는다.
    startedAt(null);
    reportedAt(null);
    summaries.recordLiveness(now);
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());

    startedAt(started);
    reportedAt(null);
    summaries.recordLiveness(now);
    assertThat(since().toInstant()).isEqualTo(T0.toInstant());
  }

  /**
   * summariesOf 가 칸을 그대로 싣는다 — RUN·RUNNING 이어도 칸에 남은 값을 가리지 않는다(WP-3034). 다시 뜬 AI 가 Ready 뒤 접속 전 틈에
   * 「살아 있지 않음」(접속 기준)이 되므로, 그 틈 동안 꺼진 시각부터 시작 안 함을 세려면 칸이 필요하다. recordLiveness 가 새 Pod 가 유예를 넘겨 살 때
   * 칸을 비우므로 오래 살아 있는 AI 의 칸은 이미 null 이다.
   */
  @Test
  void summariesOf_carriesNotRunningSince_evenWhileRunning() {
    phase("STARTING");
    setSince(T0);
    AgentRuntimeSummary notRunning = summaries.summariesOf(List.of(agent)).get(agent);
    assertThat(notRunning.running()).isFalse();
    assertThat(notRunning.notRunningSince()).isEqualTo(Instant.from(T0));

    phase("RUNNING");
    AgentRuntimeSummary running = summaries.summariesOf(List.of(agent)).get(agent);
    assertThat(running.running()).isTrue();
    assertThat(running.notRunningSince()).isEqualTo(Instant.from(T0));
  }
}
