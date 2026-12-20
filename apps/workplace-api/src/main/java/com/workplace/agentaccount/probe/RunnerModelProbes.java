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

  /**
   * 사용량 저장용 savepoint(NESTED) — 받기 결과와 같은 트랜잭션·커넥션 안에서 저장하되, 실패하면 그 지점까지만 되돌려 모델 결과는 남긴다. 호출마다 만들지
   * 않고 생성자에서 한 번만 만든다.
   */
  private final TransactionTemplate savepoint;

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
    // 커밋 콜백·새 트랜잭션(REQUIRES_NEW)으로 두 번째 커넥션을 빌리지 않는다 — 요청 커넥션을 쥔 채 풀을 기다리면 동시 보고가 풀 크기만큼 오면
    // 서로를 기다리며 멈춘다(AfterCommit Javadoc). 같은 커넥션의 savepoint 로 실패만 가둔다.
    this.savepoint = new TransactionTemplate(txManager);
    this.savepoint.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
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
   * 저장은 부가라 같은 트랜잭션의 savepoint 안에서 하고, 실패하면 그 지점까지만 되돌려 로그만 남긴다.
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
   * 보고된 사용량을 거르고 저장한다 — 남는 창이 없으면 저장하지 않는다(버려진 창이 있으면 지난 주기의 옛 창만 지운다). 저장은 받기 결과와 같은 트랜잭션의
   * savepoint(NESTED) 안에서 한다: 저장 실패(락 대기·SQL 오류)는 savepoint 까지만 되돌려 이미 쓴 모델 결과를 지키고, 커밋 콜백·새 트랜잭션처럼
   * 두 번째 커넥션을 빌리지 않아 동시 보고가 커넥션 풀을 막지 않는다. 실패는 probeId 만 로그에 남기고 삼킨다(값·원문은 싣지 않는다).
   *
   * <p>보고된 창이 범위 밖·모양 틀림으로 버려졌으면 저장된 창을 갈아 끼우지 않는다 — 버려진 창의 옛 값이 지워지지 않게 남은 창만 덮어쓴다. 다만 그 옛 값이 지난
   * 주기의 것이면 저장 쪽이 지운다(리뷰 후속 — {@link AgentAccountUsageCollector#saveReported}). 버린 창이 없으면 Pod 보고와
   * 같이 보고에 없는 창의 옛 값을 지운다(보고는 그때 있는 창 전부다).
   *
   * <p>남는 창이 없어도 보고된 창이 모두 버려졌다면(WP-3099) 저장은 하지 않되 옛 창 정리만 한다({@link
   * AgentAccountUsageCollector#pruneStaleReported}) — 그렇지 않으면 지난 주기의 옛 창이 영영 남는다. 보고에 창이 하나도
   * 없었다면(버린 창도 없음) 아무것도 건드리지 않는다. 정리도 같은 savepoint·실패 삼킴 안에서 한다.
   */
  private void saveUsage(ModelProbeRow row, long probeId, JsonNode usage) {
    if (!usage.isObject()) return;
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    Instant now = Instant.now();
    List<UsageSnapshot> windows = new ArrayList<>();
    boolean fiveHourKept = addWindow(windows, UsageWindow.FIVE_HOUR, usage.get("fiveHour"), now);
    boolean weeklyKept = addWindow(windows, UsageWindow.WEEKLY, usage.get("weekly"), now);
    boolean nothingDropped = fiveHourKept && weeklyKept;
    // 창이 하나도 없는 보고(버린 창도 없음)는 건드릴 것이 없다.
    if (windows.isEmpty() && nothingDropped) return;
    UsageReading reading = new UsageReading(windows, false);
    try {
      savepoint.executeWithoutResult(s -> saveOrPrune(tenantId, row, reading, nothingDropped));
    } catch (RuntimeException e) {
      log.warn("받기 결과 사용량 저장 실패: probeId={}", probeId, e);
    }
  }

  /** 받은 창이 있으면 저장하고(버린 창이 있으면 갈아 끼우지 않는다), 보고된 창이 모두 버려졌으면 저장 없이 지난 주기의 옛 창만 지운다(WP-3099). */
  private void saveOrPrune(
      long tenantId, ModelProbeRow row, UsageReading reading, boolean nothingDropped) {
    if (reading.windows().isEmpty()) {
      usageCollector.pruneStaleReported(tenantId, row.accountId(), row.secretVersion());
    } else {
      usageCollector.saveReported(
          tenantId, row.accountId(), row.secretVersion(), reading, nothingDropped);
    }
  }

  /**
   * 창 하나를 스냅샷으로 — 객체가 아니거나 사용률이 0~100 의 숫자가 아니면 그 창을 버리고, 보조 사용률만 범위 밖이면 보조만 비운다. 시각은 ISO-8601 문자열이
   * 아니면 그 값만 null. 한도 도달은 provider 가 알리지 않으므로 false(Pod 보고와 같다).
   *
   * @return 보고된 창을 버렸으면 false, 받았거나 보고에 그 창이 없었으면(null) true — 호출자가 저장된 창을 갈아 끼울지 정한다
   */
  private static boolean addWindow(
      List<UsageSnapshot> out, UsageWindow window, JsonNode w, Instant now) {
    // 키가 없거나 JSON null 이면 보고되지 않은 창이다 — 버린 창이 아니다(runner 는 버린 창을 빈 객체로 보낸다).
    if (w == null || w.isNull()) return true;
    if (!w.isObject()) return false;
    BigDecimal used = decimalOf(w.get("usedPercent"));
    if (!inRange(used)) return false;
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
    return true;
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
