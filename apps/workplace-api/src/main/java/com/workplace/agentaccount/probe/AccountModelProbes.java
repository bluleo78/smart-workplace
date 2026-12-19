package com.workplace.agentaccount.probe;

import com.workplace.agentaccount.dto.AgentAccountRow;
import com.workplace.agentaccount.exception.ModelProbeException;
import com.workplace.agentaccount.repository.AgentAccountBindingRepository;
import com.workplace.agentaccount.repository.AgentAccountBindingRepository.Binding;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.auth.service.AccountModelProbeSource;
import com.workplace.auth.service.AgentProviders;
import com.workplace.auth.service.ModelOptionJson;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link AccountModelProbeSource} 구현(WP-3014) — AI 가 묶인 gemini 계정의 받기 행을 읽고(관리자 모델 목록), 다시 걸고(다시
 * 받기), Pod 가 보고한 목록을 받기 결과로 반영한다. 묶인 계정이 gemini 가 아니면 모두 「해당 없음」이다.
 */
@Component
@Transactional(readOnly = true)
@RequiredArgsConstructor
public class AccountModelProbes implements AccountModelProbeSource {

  private final AgentAccountBindingRepository bindings;
  private final AgentAccountRepository accounts;
  private final ModelProbeService probes;
  private final ModelOptionJson modelJson;

  /** 계정의 현재 secret_version 받기 행 — 유효 상태(5분 넘은 PENDING 은 FAILED)와 READY 목록. */
  @Override
  public Optional<ProbeView> forAccount(long accountId) {
    return probes
        .findCurrent(accountId)
        .map(
            row -> {
              String status = probes.effectiveStatus(row, OffsetDateTime.now());
              return ModelProbeRepository.READY.equals(status)
                  ? new ProbeView(modelJson.read(row.modelsJson()), null)
                  : new ProbeView(List.of(), status);
            });
  }

  /** 다시 받기 — 묶인 gemini 계정이 없으면 400, 유효 PENDING 이면 409(둘 다 {@link ModelProbeException}). */
  @Override
  @Transactional
  public String refresh(long agentUserId) {
    AgentAccountRow row =
        boundGemini(agentUserId)
            .map(BoundGemini::row)
            .orElseThrow(ModelProbeException::notSupported);
    return probes.refresh(row.id(), row.secretVersion());
  }

  /**
   * Pod 보고 반영 — 받기 행을 READY·그 목록으로 만든다. 보고가 그 AI 의 묶인 계정 버전인지는 호출자(보고 서비스)가 이미 확인했으므로 여기서 묶음·계정을 다시
   * 읽지 않는다.
   */
  @Override
  @Transactional
  public void onPodReport(long accountId, long secretVersion, String modelsJson) {
    probes.markReady(accountId, secretVersion, modelsJson);
  }

  /** 묶음과 그 계정 — gemini 이고 폐기되지 않았을 때만. */
  private Optional<BoundGemini> boundGemini(long agentUserId) {
    return bindings
        .findBinding(agentUserId)
        .flatMap(
            binding ->
                accounts
                    .findActive(binding.accountId())
                    .filter(
                        row ->
                            AgentProviders.GEMINI.equals(AgentProviders.normalize(row.provider())))
                    .map(row -> new BoundGemini(binding, row)));
  }

  private record BoundGemini(Binding binding, AgentAccountRow row) {}
}
