package com.workplace.agentruntime.service;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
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

  private OffsetDateTime since() {
    return settings.find(agent).map(Row::notRunningSince).orElse(null);
  }

  /** 살아 있는(RUN·RUNNING) 행에 값이 남아 있으면 비운다 — 살아 있음이면 NULL. */
  @Test
  void running_clearsSince() {
    phase("RUNNING");
    settings.setNotRunningSince(agent, T0);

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
    settings.setNotRunningSince(agent, T0);

    summaries.recordLiveness(T1.toInstant());

    assertThat(since().toInstant()).isEqualTo(T0.toInstant());
  }

  /** summariesOf 가 칸을 싣는다 — 살아 있지 않으면 값, RUN·RUNNING 이면 칸에 남은 값이 있어도 null. */
  @Test
  void summariesOf_carriesNotRunningSince() {
    phase("STARTING");
    settings.setNotRunningSince(agent, T0);
    AgentRuntimeSummary notRunning = summaries.summariesOf(List.of(agent)).get(agent);
    assertThat(notRunning.running()).isFalse();
    assertThat(notRunning.notRunningSince()).isEqualTo(Instant.from(T0));

    phase("RUNNING");
    AgentRuntimeSummary running = summaries.summariesOf(List.of(agent)).get(agent);
    assertThat(running.running()).isTrue();
    assertThat(running.notRunningSince()).isNull();
  }
}
