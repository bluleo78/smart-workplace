package com.workplace.agentaccount.usage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.workplace.agentaccount.repository.AgentAccountBindingRepository;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.global.ai.AgentAccountLimit;
import com.workplace.global.ai.AgentAccountLimits;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2401 AI 계정 한도 조회 포트 통합 테스트 — 한도 도달 상태·풀리는 시각·계정 이름, 창이 풀린 뒤의 상태, 묶이지 않은 AI 제외, 즉시 조회 위임을 확인한다.
 * 실제 Anthropic 호출을 막으려고 수집기는 스파이로 둔다.
 */
@Transactional
class AgentAccountLimitsImplTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired AgentAccountRepository accounts;
  @MockitoSpyBean AgentAccountBindingRepository bindings;
  @Autowired AgentAccountUsageRepository usage;
  @Autowired AgentAccountLimits limits;
  @MockitoSpyBean AgentAccountUsageCollector collector;

  private long account;
  private long agent;
  // DB(timestamptz)는 마이크로초까지만 저장하므로 비교 기준도 마이크로초로 자른다 — 나노초가 남으면 resetsAt 비교가 어긋난다.
  private final Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);

  /** 워크스페이스 1 에 계정 하나와 묶인 AI 하나, 그리고 100% 로 거절된 5시간 창(2시간 뒤 풀림)을 시드한다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    agent = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    account =
        accounts.insert(
            "anthropic", "한도계정", "iv:cipher", null, null, "ACTIVE", null, null, true, null);
    bindings.upsert(agent, account, null, null, null);
    usage.saveSuccess(
        account,
        List.of(
            new UsageSnapshot(
                UsageWindow.FIVE_HOUR,
                new BigDecimal("100"),
                now.plus(Duration.ofHours(2)),
                "rejected",
                now)),
        true);
  }

  @Test
  void limitsOfReportsLimitReachedWithResetsAtAndLabel() {
    AgentAccountLimit l = limits.limitsOf(List.of(agent), now).get(agent);
    assertThat(l.status()).isEqualTo("LIMIT_REACHED");
    assertThat(l.limitReached()).isTrue();
    assertThat(l.resetsAt()).isEqualTo(now.plus(Duration.ofHours(2)));
    assertThat(l.accountLabel()).isEqualTo("한도계정");
    assertThat(l.accountId()).isEqualTo(account);
    assertThat(l.checkedAt()).isNotNull();
  }

  @Test
  void limitsOfReportsOkAfterResetsAtPassed() {
    Instant later = now.plus(Duration.ofHours(2)).plus(Duration.ofMinutes(1));
    AgentAccountLimit l = limits.limitsOf(List.of(agent), later).get(agent);
    assertThat(l.status()).isNotEqualTo("LIMIT_REACHED");
    assertThat(l.limitReached()).isFalse();
  }

  @Test
  void limitsOfOmitsUnboundAgent() {
    long unbound =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    Map<Long, AgentAccountLimit> out = limits.limitsOf(List.of(unbound), now);
    assertThat(out).doesNotContainKey(unbound);
  }

  @Test
  void requestCheckReturnsFalseForUnboundAgent() {
    long unbound =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    assertThat(limits.requestCheck(unbound)).isFalse();
  }

  @Test
  void requestCheckDelegatesToCollector() {
    // requestCheck 는 트랜잭션 밖(NOT_SUPPORTED)에서 돌아 테스트 트랜잭션의 미커밋 묶음이 안 보이므로 묶음 조회를 고정한다.
    doReturn(Optional.of(account)).when(bindings).findAccountId(agent);
    doReturn(true).when(collector).collectAccount(anyLong(), eq(account));
    assertThat(limits.requestCheck(agent)).isTrue();
    verify(collector, times(1)).collectAccount(anyLong(), eq(account));
  }
}
