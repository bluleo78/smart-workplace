package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2756 「살아 있지 않게 된 시각」 칸의 조건부 쓰기 — {@code setNotRunningSinceIfUnchanged} 가 칸이 읽은 값(expected)과 같을
 * 때만 쓰고, 다르면(동시 회차·다른 인스턴스가 먼저 바꿈) 0행으로 처음 본 시각을 덮지 않는지 검증한다.
 */
@Transactional
class AgentRuntimeSettingRepositoryNotRunningSinceTest extends IntegrationTestBase {

  private static final OffsetDateTime T0 =
      OffsetDateTime.of(2026, 12, 12, 10, 0, 0, 0, ZoneOffset.UTC);
  private static final OffsetDateTime T1 = T0.plusMinutes(5);

  @Autowired DSLContext dsl;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentRuntimeSettingRepository settings;

  private long agent;

  /** 실행 설정 하나(켜짐) 시드 — 칸은 null 로 시작한다. */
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

  /** 칸이 비어 있을 때(expected=null) 처음 본 시각을 쓴다. */
  @Test
  void ifUnchanged_nullToValue_writesWhenCellIsNull() {
    assertThat(settings.setNotRunningSinceIfUnchanged(agent, null, T0)).isEqualTo(1);
    assertThat(since()).isEqualTo(T0);
  }

  /** 읽은 값과 칸이 같으면 비운다(살아 있음으로 복귀). */
  @Test
  void ifUnchanged_valueToNull_writesWhenCellMatches() {
    setSince(T0);
    assertThat(settings.setNotRunningSinceIfUnchanged(agent, T0, null)).isEqualTo(1);
    assertThat(since()).isNull();
  }

  /** 읽은 값과 칸이 같으면 다른 값으로 다시 쓴다. */
  @Test
  void ifUnchanged_valueToValue_rewrites() {
    setSince(T0);
    assertThat(settings.setNotRunningSinceIfUnchanged(agent, T0, T1)).isEqualTo(1);
    assertThat(since()).isEqualTo(T1);
  }

  /** 칸이 읽은 값과 다르면(다른 쪽이 먼저 바꿈) 아무것도 쓰지 않는다. */
  @Test
  void ifUnchanged_mismatch_writesNothing() {
    setSince(T1);
    assertThat(settings.setNotRunningSinceIfUnchanged(agent, T0, null)).isZero();
    assertThat(since()).isEqualTo(T1);

    setSince(null);
    assertThat(settings.setNotRunningSinceIfUnchanged(agent, T0, null)).isZero();
    assertThat(since()).isNull();
  }

  /** 읽을 때 비어 있었는데 그새 값이 생겼으면 덮지 않는다. */
  @Test
  void ifUnchanged_expectedNullButCellHasValue_writesNothing() {
    setSince(T0);
    assertThat(settings.setNotRunningSinceIfUnchanged(agent, null, T1)).isZero();
    assertThat(since()).isEqualTo(T0);
  }
}
