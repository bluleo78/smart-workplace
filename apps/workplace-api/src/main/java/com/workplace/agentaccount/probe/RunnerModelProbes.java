package com.workplace.agentaccount.probe;

import com.workplace.agentaccount.dto.AgentAccountRow;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.agentaccount.usage.AgentAccountUsageCollector;
import com.workplace.agentaccount.usage.UsageReading;
import com.workplace.agentaccount.usage.UsageSnapshot;
import com.workplace.agentaccount.usage.UsageWindow;
import com.workplace.agentruntime.dto.RunnerModelProbeSecretResponse;
import com.workplace.agentruntime.service.RunnerModelProbeSource;
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.service.AgentProviders;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AfterCommit;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * {@link RunnerModelProbeSource} 구현(WP-3014) — runner 에 모델 목록 받기 요청·원문을 내주고 결과를 받는다. 위치 조건은 쿼리/비교에
 * 둔다 — 다른 위치의 받기 행이 보이거나 고쳐지지 않게.
 */
@Slf4j
@Component
@Transactional
public class RunnerModelProbes implements RunnerModelProbeSource {

  private final ModelProbeRepository repo;
  private final ModelProbeService probes;
  private final AgentAccountRepository accounts;
  private final EncryptionService encryptionService;
  private final AgentAccountUsageCollector usageCollector;

  /** 사용량 저장용 새 트랜잭션(REQUIRES_NEW) — 호출마다 만들지 않고 생성자에서 한 번만 만든다. */
  private final TransactionTemplate freshTx;

  public RunnerModelProbes(
      ModelProbeRepository repo,
      ModelProbeService probes,
      AgentAccountRepository accounts,
      EncryptionService encryptionService,
      AgentAccountUsageCollector usageCollector,
      PlatformTransactionManager txManager) {
    this.repo = repo;
    this.probes = probes;
    this.accounts = accounts;
    this.encryptionService = encryptionService;
    this.usageCollector = usageCollector;
    // 커밋 직후 콜백에서는 끝난 트랜잭션의 자원이 아직 묶여 있어 REQUIRED 는 그것에 합류한다 — 반드시 새 트랜잭션으로 연다.
    this.freshTx = new TransactionTemplate(txManager);
    this.freshTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
  }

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

  /**
   * 결과 반영 — 그 위치의 행이 아니면 false, 그 밖에는 {@link ModelProbeService#complete} 규칙(PENDING·만료 전만 쓴다). 결과가
   * READY 로 쓰였고 usage 가 있으면(WP-3043) 그 계정·받은 원문 버전의 사용량으로 저장한다 — 저장 쪽이 계정이 폐기됐거나 원문이 바뀌었으면 버린다. 사용량
   * 저장은 부가라 커밋 뒤 새 트랜잭션에서 하고 실패는 로그만 남긴다.
   */
  @Override
  public boolean complete(
      long locationId,
      long probeId,
      boolean ok,
      List<ModelOption> models,
      String reason,
      JsonNode usage) {
    Optional<ModelProbeRow> found = ownedAt(locationId, probeId);
    if (found.isEmpty()) return false;
    // 이 행이 실제로 READY 가 됐을 때만(ok 인데 빈 목록 → FAILED parse 는 제외) 사용량을 남긴다.
    boolean ready = probes.complete(probeId, ok, models, reason);
    if (ready && usage != null) saveUsage(found.get(), probeId, usage);
    return true;
  }

  /**
   * 보고된 사용량을 거르고 저장한다 — 남는 창이 없으면 저장하지 않는다. 저장은 받기 결과 트랜잭션이 커밋된 <b>뒤</b>에 새 트랜잭션으로 한다: 같은 트랜잭션에서 하면
   * 저장 실패(락 대기·SQL 오류)가 그 트랜잭션을 rollback-only 로 만들어 이미 쓴 모델 결과까지 되돌린다. 실패는 probeId 만 로그에 남기고
   * 삼킨다(값·원문은 싣지 않는다).
   */
  private void saveUsage(ModelProbeRow row, long probeId, JsonNode usage) {
    if (!usage.isObject()) return;
    // 커밋 콜백 시점에는 TenantContext 가 이미 비었을 수 있어 지금 캡처해 두고, 저장은 그 테넌트로 다시 세워 돌린다.
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    Instant now = Instant.now();
    List<UsageSnapshot> windows = new ArrayList<>();
    addWindow(windows, UsageWindow.FIVE_HOUR, usage.get("fiveHour"), now);
    addWindow(windows, UsageWindow.WEEKLY, usage.get("weekly"), now);
    if (windows.isEmpty()) return;
    UsageReading reading = new UsageReading(windows, false);
    // 콜백이 행 전체를 붙들지 않게 필요한 값만 지역 변수로 옮겨 둔다.
    long accountId = row.accountId();
    long secretVersion = row.secretVersion();
    // AfterCommit 의 "미룬 일은 DB 를 쓰지 않아야 한다" 주의는 여기에 해당하지 않는다 — persistUsage 가 자기 REQUIRES_NEW 트랜잭션을
    // 열어 쓴다.
    AfterCommit.run(() -> persistUsage(tenantId, accountId, secretVersion, reading, probeId));
  }

  /**
   * 커밋 뒤 새 트랜잭션에서 사용량을 저장한다 — 캡처한 테넌트로 다시 세워 돌리고(이전 컨텍스트는 runAs 가 복원), 실패는 probeId 만 로그에 남기고 삼킨다.
   */
  private void persistUsage(
      long tenantId, long accountId, long secretVersion, UsageReading reading, long probeId) {
    try {
      TenantContext.runAs(
          tenantId,
          () ->
              freshTx.executeWithoutResult(
                  s -> usageCollector.saveReported(tenantId, accountId, secretVersion, reading)));
    } catch (RuntimeException e) {
      log.warn("받기 결과 사용량 저장 실패: probeId={}", probeId, e);
    }
  }

  /**
   * 창 하나를 스냅샷으로 — 객체가 아니거나 사용률이 0~100 의 숫자가 아니면 그 창을 버리고, 보조 사용률만 범위 밖이면 보조만 비운다. 시각은 ISO-8601 문자열이
   * 아니면 그 값만 null. 한도 도달은 provider 가 알리지 않으므로 false(Pod 보고와 같다).
   */
  private static void addWindow(
      List<UsageSnapshot> out, UsageWindow window, JsonNode w, Instant now) {
    if (w == null || !w.isObject()) return;
    BigDecimal used = decimalOf(w.get("usedPercent"));
    if (!inRange(used)) return;
    BigDecimal secondary = decimalOf(w.get("secondaryUsedPercent"));
    boolean secondaryOk = inRange(secondary);
    out.add(
        UsageSnapshot.reported(
            window,
            used,
            parseInstant(textOf(w.get("resetsAt"))),
            secondaryOk ? secondary : null,
            secondaryOk ? parseInstant(textOf(w.get("secondaryResetsAt"))) : null,
            now));
  }

  /** JSON 숫자 노드만 수로 읽는다 — 없거나 숫자가 아니면(문자열 "n/a" 등) null. */
  private static BigDecimal decimalOf(JsonNode n) {
    return n != null && n.isNumber() ? n.decimalValue() : null;
  }

  /** JSON 문자열 노드만 문자열로 읽는다 — 없거나 문자열이 아니면 null. */
  private static String textOf(JsonNode n) {
    return n != null && n.isString() ? n.asString("") : null;
  }

  /** 사용률로 받을 수 있는 값인지 — null 이 아니고 0 이상 100 이하. */
  private static boolean inRange(BigDecimal v) {
    return v != null && v.signum() >= 0 && v.compareTo(BigDecimal.valueOf(100)) <= 0;
  }

  /** ISO-8601 순간으로 읽는다 — 없거나 형식이 틀리면 null(그 값만 버린다). */
  private static Instant parseInstant(String s) {
    if (s == null || s.isBlank()) return null;
    try {
      return Instant.parse(s.trim());
    } catch (DateTimeParseException e) {
      return null;
    }
  }

  /** 그 위치에 맡겨진 받기 행 — 없거나 다른 위치(위치 없음 포함)의 행이면 empty. 다른 위치의 행이 보이거나 고쳐지지 않게 하는 한 관문이다. */
  private Optional<ModelProbeRow> ownedAt(long locationId, long probeId) {
    return repo.findById(probeId)
        .filter(row -> row.locationId() != null && row.locationId() == locationId);
  }
}
