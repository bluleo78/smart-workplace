package com.workplace.agentaccount.usage;

import com.workplace.agentaccount.dto.AgentAccountRow;
import com.workplace.agentaccount.repository.AgentAccountBindingRepository;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.global.ai.AgentAccountLimit;
import com.workplace.global.ai.AgentAccountLimits;
import com.workplace.global.tenant.TenantContext;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AgentAccountLimits} 구현(WP-2401) — AI 가 묶인 계정의 저장된 사용량으로 한도 상태를 계산한다. 상태 계산은 계정 화면과 같은
 * {@link UsageStatusCalculator} 를 같은 입력으로 불러 두 곳의 판정이 갈라지지 않게 한다.
 */
@Service
@Transactional(readOnly = true)
public class AgentAccountLimitsImpl implements AgentAccountLimits {

  private final AgentAccountBindingRepository bindingRepository;
  private final AgentAccountRepository accountRepository;
  private final AgentAccountUsageRepository usageRepository;
  private final AgentAccountUsageCollector collector;
  private final AgentAccountUsageProperties usageProperties;

  public AgentAccountLimitsImpl(
      AgentAccountBindingRepository bindingRepository,
      AgentAccountRepository accountRepository,
      AgentAccountUsageRepository usageRepository,
      AgentAccountUsageCollector collector,
      AgentAccountUsageProperties usageProperties) {
    this.bindingRepository = bindingRepository;
    this.accountRepository = accountRepository;
    this.usageRepository = usageRepository;
    this.collector = collector;
    this.usageProperties = usageProperties;
  }

  /** 묶인 계정을 찾아(폐기 제외) 저장된 스냅샷·조회 기록으로 상태를 계산한다. 묶이지 않은 AI·폐기 계정은 뺀다. */
  @Override
  public Map<Long, AgentAccountLimit> limitsOf(Collection<Long> agentIds, Instant now) {
    if (agentIds.isEmpty()) return Map.of();
    Map<Long, Long> accountIdOfAgent = bindingRepository.findAccountIds(agentIds);
    if (accountIdOfAgent.isEmpty()) return Map.of();
    List<Long> accountIds = accountIdOfAgent.values().stream().distinct().toList();
    Map<Long, AgentAccountRow> accounts = accountRepository.findActiveByIds(accountIds);
    if (accounts.isEmpty()) return Map.of();
    Map<Long, List<UsageSnapshot>> snapshots = usageRepository.findSnapshots(accountIds);
    Map<Long, UsageCheckRow> checks = usageRepository.findChecks(accountIds);
    BigDecimal nearLimit = BigDecimal.valueOf(usageProperties.nearLimitPercent());

    Map<Long, AgentAccountLimit> out = new HashMap<>();
    accountIdOfAgent.forEach(
        (agentId, accountId) -> {
          AgentAccountRow row = accounts.get(accountId);
          if (row == null) return; // 폐기된 계정
          List<UsageSnapshot> snaps = snapshots.getOrDefault(accountId, List.of());
          UsageCheckRow check = checks.get(accountId);
          String status =
              UsageStatusCalculator.status(
                  row.provider(), row.status(), snaps, check, nearLimit, now);
          out.put(
              agentId,
              new AgentAccountLimit(
                  accountId,
                  row.label(),
                  status,
                  UsageStatusCalculator.limitResetsAt(snaps, now),
                  check == null ? null : check.checkedAt()));
        });
    return out;
  }

  /** 수집기가 네트워크를 부르므로 트랜잭션 없이 돈다. 묶인 계정이 없으면 false. */
  @Override
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  public boolean requestCheck(long agentId) {
    Optional<Long> accountId = bindingRepository.findAccountId(agentId);
    if (accountId.isEmpty()) return false;
    return collector.collectAccount(TenantContext.get(), accountId.get());
  }
}
