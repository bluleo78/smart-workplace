package com.workplace.agentaccount.probe;

import com.workplace.agentaccount.dto.AgentAccountRow;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.agentruntime.dto.RunnerModelProbeSecretResponse;
import com.workplace.agentruntime.service.RunnerModelProbeSource;
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.service.AgentProviders;
import com.workplace.global.security.EncryptionService;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link RunnerModelProbeSource} 구현(WP-3014) — runner 에 모델 목록 받기 요청·원문을 내주고 결과를 받는다. 위치 조건은 쿼리/비교에
 * 둔다 — 다른 위치의 받기 행이 보이거나 고쳐지지 않게.
 */
@Component
@Transactional
@RequiredArgsConstructor
public class RunnerModelProbes implements RunnerModelProbeSource {

  private final ModelProbeRepository repo;
  private final ModelProbeService probes;
  private final AgentAccountRepository accounts;
  private final EncryptionService encryptionService;

  /** 이 위치의 유효 PENDING id — 만료 전이고 계정이 그 원문 버전일 때만. */
  @Override
  @Transactional(readOnly = true)
  public List<Long> pendingIdsAt(long locationId) {
    return repo
        .findValidPendingAt(locationId, ModelProbeService.cutoff(OffsetDateTime.now()))
        .stream()
        .map(ModelProbeRow::id)
        .toList();
  }

  /**
   * 원문 — 그 위치의 PENDING 행일 때만. 시간이 지난 PENDING 이면 FAILED(timeout)로 쓰고 empty(이 메서드는 던지지 않으므로 그 쓰기가
   * 롤백되지 않는다). 계정이 폐기됐거나 원문이 바뀌어(secret_version 불일치) 이 행이 낡았으면 원문을 내주지 않는다.
   */
  @Override
  public Optional<RunnerModelProbeSecretResponse> secretFor(long locationId, long probeId) {
    Optional<ModelProbeRow> found = ownedAt(locationId, probeId);
    if (found.isEmpty()) return Optional.empty();
    ModelProbeRow row = found.get();
    OffsetDateTime now = OffsetDateTime.now();
    if (probes.expireIfStale(row, now)) return Optional.empty();
    if (!ModelProbeRepository.PENDING.equals(probes.effectiveStatus(row, now)))
      return Optional.empty();
    return accounts
        .findActive(row.accountId())
        .filter(a -> a.secretVersion() == row.secretVersion())
        .map(
            (AgentAccountRow a) ->
                new RunnerModelProbeSecretResponse(
                    row.id(),
                    AgentProviders.GEMINI,
                    encryptionService.decrypt(a.encryptedSecret())));
  }

  /** 결과 반영 — 그 위치의 행이 아니면 false, 그 밖에는 {@link ModelProbeService#complete} 규칙(PENDING·만료 전만 쓴다). */
  @Override
  public boolean complete(
      long locationId, long probeId, boolean ok, List<ModelOption> models, String reason) {
    if (ownedAt(locationId, probeId).isEmpty()) return false;
    probes.complete(probeId, ok, models, reason);
    return true;
  }

  /** 그 위치에 맡겨진 받기 행 — 없거나 다른 위치(위치 없음 포함)의 행이면 empty. 다른 위치의 행이 보이거나 고쳐지지 않게 하는 한 관문이다. */
  private Optional<ModelProbeRow> ownedAt(long locationId, long probeId) {
    return repo.findById(probeId)
        .filter(row -> row.locationId() != null && row.locationId() == locationId);
  }
}
