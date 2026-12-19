package com.workplace.agentaccount;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;

import com.workplace.agentaccount.dto.AgentAccountRequest;
import com.workplace.agentaccount.service.AgentAccountBindingService;
import com.workplace.agentaccount.service.AgentAccountService;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.service.AccountModelProbeSource;
import com.workplace.auth.service.AgentReportedModelService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3014 Pod 모델 보고의 받기 결과 반영(onPodReport)이 실패해도 보고가 사라지지 않는지 확인한다 — 반영은 보고 저장 뒤 세이브포인트 안에서 하므로
 * 던져도, SQL 오류로 Postgres 트랜잭션이 abort 돼도 보고 저장은 그대로 남고 같은 트랜잭션에서 이어서 읽힌다. 로그인 값은 가짜다.
 */
@Transactional
class AgentReportedModelProbeFailureTest extends IntegrationTestBase {

  private static final String GEMINI_JSON =
      "{\"token\":{\"access_token\":\"a\",\"refresh_token\":\"secret-refresh-xyz\","
          + "\"expiry\":\"2026-12-16T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":1}}";

  /** onPodReport 를 마음대로 실패시키려고 받기 창구를 목으로 바꾼다. */
  @MockitoBean AccountModelProbeSource probeSource;

  @Autowired DSLContext dsl;
  @Autowired AgentAccountService accountService;
  @Autowired AgentAccountBindingService bindingService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentReportedModelService reportedModels;

  private long agent;
  private long secretVersion;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    long admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    long account =
        accountService
            .register(admin, new AgentAccountRequest("gemini", null, null, null, GEMINI_JSON, null))
            .id();
    agent = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("antigravity", null, Map.of(), null));
    bindingService.bind(admin, agent, account);
    secretVersion =
        dsl.select(AGENT_ACCOUNT.SECRET_VERSION)
            .from(AGENT_ACCOUNT)
            .where(AGENT_ACCOUNT.ID.eq(account))
            .fetchOne(AGENT_ACCOUNT.SECRET_VERSION);
  }

  /** onPodReport 가 예외를 던져도 보고는 저장되고 report() 는 던지지 않는다. */
  @Test
  void report_isKept_whenOnPodReportThrows() {
    doThrow(new IllegalStateException("probe boom"))
        .when(probeSource)
        .onPodReport(anyLong(), anyLong(), anyString());

    reportedModels.report(agent, secretVersion, List.of(new ModelOption("m-1", "M1", null)));

    verify(probeSource).onPodReport(anyLong(), anyLong(), anyString());
    assertThat(reportedModels.findFor(agent, secretVersion))
        .extracting(ModelOption::id)
        .containsExactly("m-1");
  }

  /** onPodReport 안에서 SQL 오류(트랜잭션 abort)가 나도 세이브포인트로 되돌려져 보고가 남고 트랜잭션이 계속 쓸 수 있다. */
  @Test
  void report_isKept_whenOnPodReportAbortsTransaction() {
    doAnswer(
            inv -> {
              dsl.execute("select 1/0");
              return null;
            })
        .when(probeSource)
        .onPodReport(anyLong(), anyLong(), anyString());

    reportedModels.report(agent, secretVersion, List.of(new ModelOption("m-2", "M2", null)));

    // abort 가 남았다면 이 조회 자체가 「current transaction is aborted」 로 실패한다.
    assertThat(reportedModels.findFor(agent, secretVersion))
        .extracting(ModelOption::id)
        .containsExactly("m-2");
  }
}
