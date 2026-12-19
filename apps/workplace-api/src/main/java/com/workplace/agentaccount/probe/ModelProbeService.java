package com.workplace.agentaccount.probe;

import com.workplace.agentaccount.exception.ModelProbeException;
import com.workplace.agentaccount.repository.AgentAccountBindingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.RunnerWakeup;
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.service.ModelOptionJson;
import com.workplace.global.tenant.TenantContext;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Gemini 계정 모델 목록 받기(WP-3014) — 계정을 넣거나 원문을 바꾸면(secret_version 이 새로 나오면) 그 버전의 받기 행을 만들고, 일을 맡길
 * runner 위치를 골라 깨운다. 실제 `agy models` 는 runner 가 일회성 Pod 로 돌린다(이 서비스는 요청·결과 기록만).
 *
 * <ul>
 *   <li>요청은 계정 저장과 같은 트랜잭션에서 한다 — 받기 문제가 계정 저장을 막지 않게 위치가 없으면 던지지 않고 FAILED 행으로 남긴다.
 *   <li>PENDING 이 {@link #TIMEOUT} 을 넘기면 읽을 때 FAILED 로 본다(지연 판정) — 스케줄러 없이 {@link
 *       #effectiveStatus}·{@link #expireIfStale}·{@link #complete} 가 같은 기준을 쓴다.
 * </ul>
 */
@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class ModelProbeService {

  /** PENDING 이 이 시간을 넘기면 실패(timeout)로 본다 — runner 가 90초 안에 끝내지 못했거나 죽은 경우를 가린다. */
  public static final Duration TIMEOUT = Duration.ofMinutes(5);

  /** 위치를 못 골라 바로 실패한 행의 사유. */
  static final String REASON_NO_LOCATION = "no_location";

  /** 시간 초과로 실패한 행의 사유. */
  static final String REASON_TIMEOUT = "timeout";

  /** 사유를 모르거나 믿을 수 없을 때 쓰는 사유(알려진 코드가 아닌 것은 이것으로 낮춘다). */
  static final String REASON_FAILED = "failed";

  /** 받은 결과를 목록으로 읽지 못했을 때(성공이라는데 모델이 하나도 없음 포함)의 사유. */
  static final String REASON_PARSE = "parse";

  /**
   * 저장을 받는 실패 사유 코드 — runner·이미지가 붙이는 코드와 서버가 붙이는 코드({@code no_location}·{@code timeout})다. 이 밖의
   * 글자는 화면에 쓰이지 않고 형식도 믿을 수 없어 {@link #REASON_FAILED} 로 낮춘다(컬럼 VARCHAR(64) 에도 항상 들어간다).
   */
  private static final Set<String> KNOWN_REASONS =
      Set.of(
          REASON_NO_LOCATION,
          REASON_TIMEOUT,
          REASON_FAILED,
          "deadline",
          "sign_in",
          REASON_PARSE,
          "image",
          // runner 가 바로 실패로 올리는 코드(WP-3014 리뷰) — 같은 이름 남의 리소스·클러스터 거절·컨테이너 설정 오류·배치 불가
          "conflict",
          "rejected",
          "config",
          "unschedulable");

  private final ModelProbeRepository repo;
  private final AgentAccountBindingRepository bindings;
  private final AgentRuntimeSettingRepository settings;
  private final AgentLocationService locations;
  private final RunnerWakeup wakeup;
  private final ModelOptionJson modelJson;

  /**
   * (계정, secret_version) 의 받기를 요청한다 — 일을 맡길 위치를 고르고 행을 넣는다. 같은 버전의 행이 이미 있으면 아무것도 하지 않는다. 위치가 없으면
   * 바로 FAILED({@code no_location}). PENDING 으로 넣었으면 커밋 뒤 그 위치의 runner 를 깨운다(커밋 전에 깨우면 runner 가 아직
   * 보이지 않는 행을 놓친다).
   */
  public void request(long accountId, long secretVersion) {
    Optional<Long> picked = pickLocation(accountId);
    if (picked.isEmpty()) {
      repo.insertIfAbsent(
          accountId,
          secretVersion,
          null,
          ModelProbeRepository.FAILED,
          REASON_NO_LOCATION,
          OffsetDateTime.now());
      return;
    }
    long locationId = picked.get();
    boolean inserted =
        repo.insertIfAbsent(
            accountId, secretVersion, locationId, ModelProbeRepository.PENDING, null, null);
    if (inserted) wakeAfterCommit(locationId);
  }

  /**
   * 일을 맡길 위치 — 그 계정에 묶인 AI 들의 실행 설정 위치 중 runner 가 연결된(CONNECTED) 첫 위치(위치를 지정하지 않은 설정은 기본 위치로 본다),
   * 없으면 기본 위치가 연결돼 있을 때 그것, 아니면 비어 있음. 묶인 AI 의 위치를 먼저 보는 이유: 그 계정의 AI 가 뜰 곳이라 그 위치 runner 로 받는 것이
   * 가장 가깝다.
   */
  @Transactional(readOnly = true)
  public Optional<Long> pickLocation(long accountId) {
    List<Long> agentIds = bindings.findAgentsByAccounts(List.of(accountId)).get(accountId);
    // 후보 위치 — 묶인 AI 들의 위치를 AI id 순서로, 같은 위치는 한 번만(isConnected 를 거듭 부르지 않게).
    // 위치를 지정하지 않은 설정이 있을 때만 기본 위치를 읽고, 읽었으면 마지막 대안에도 그 값을 쓴다.
    Set<Long> candidates = new LinkedHashSet<>();
    Optional<Long> defaultId = null;
    if (agentIds != null && !agentIds.isEmpty()) {
      List<AgentRuntimeSettingRepository.Row> rows =
          settings.findByAgentIds(agentIds).stream()
              .sorted(Comparator.comparingLong(AgentRuntimeSettingRepository.Row::agentUserId))
              .toList();
      for (AgentRuntimeSettingRepository.Row row : rows) {
        if (row.locationId() != null) {
          candidates.add(row.locationId());
          continue;
        }
        if (defaultId == null) defaultId = locations.defaultLocationId();
        defaultId.ifPresent(candidates::add);
      }
    }
    for (Long candidate : candidates) {
      if (locations.isConnected(candidate)) return Optional.of(candidate);
    }
    if (defaultId == null) defaultId = locations.defaultLocationId();
    return defaultId.filter(id -> !candidates.contains(id)).filter(locations::isConnected);
  }

  /** 계정의 <b>현재</b> secret_version 의 받기 행 — 원문을 바꾸기 전 버전의 행은 보지 않는다. */
  @Transactional(readOnly = true)
  public Optional<ModelProbeRow> findCurrent(long accountId) {
    return repo.findCurrent(accountId);
  }

  /** 행의 유효 상태 — PENDING 인데 요청 뒤 {@link #TIMEOUT} 이 지났으면 FAILED, 그 밖에는 저장된 상태 그대로. */
  public String effectiveStatus(ModelProbeRow r, OffsetDateTime now) {
    return isStale(r, now) ? ModelProbeRepository.FAILED : r.status();
  }

  /**
   * 시간이 지난 PENDING 이면 행을 FAILED({@code timeout}, finished_at=now)로 쓰고 true. 지나지 않았거나 이미 끝난 행이면
   * false. 읽기 경로(readOnly) 가 아니라 쓰기 경로에서 불러 지연 판정을 DB 에 반영한다.
   */
  public boolean expireIfStale(ModelProbeRow r, OffsetDateTime now) {
    if (!isStale(r, now)) return false;
    return repo.failIfPending(r.id(), REASON_TIMEOUT, now) > 0;
  }

  /**
   * runner 가 보고한 결과를 반영한다 — PENDING(만료 전)일 때만 READY(목록, 중복 제거·최대 100개)/FAILED(사유 64자 자름, ok 인데 목록이
   * 비면 parse)로 쓴다. 이미 끝났거나 시간이 지난 행이면 아무것도 하지 않는다(늦게 온 결과가 끝난 행을 되돌리지 않게).
   *
   * @return 행을 READY(목록 있음)로 썼으면 true. 이미 끝났거나 만료라 쓰지 않았거나, FAILED(실패 보고·ok 인데 빈 목록 → parse)로 썼으면
   *     false — 호출자가 「모델 목록이 실제로 남았는가」로 부가 처리(사용량 저장 등)를 가르게 한다
   */
  public boolean complete(long probeId, boolean ok, List<ModelOption> models, String reason) {
    OffsetDateTime now = OffsetDateTime.now();
    // ok 인데 정리한 목록이 비면 받지 못한 것으로 본다 — 빈 READY 는 화면에 목록도 실패도 없어 「다시 받기」를 막는다
    List<ModelOption> normalized = ok ? modelJson.normalize(models) : List.of();
    boolean ready = !normalized.isEmpty();
    int written =
        repo.finishIfPending(
            probeId,
            cutoff(now),
            ready ? ModelProbeRepository.READY : ModelProbeRepository.FAILED,
            ready ? modelJson.serialize(normalized) : null,
            ready ? null : ok ? REASON_PARSE : normalizeReason(reason),
            now);
    return written > 0 && ready;
  }

  /**
   * (계정, secret_version) 을 READY·목록으로 만든다 — 행이 없으면 만들고 있으면 덮는다. Pod 가 직접 보고한 목록을 받기 결과로 반영할 때 쓴다(가장
   * 최근 것이 이긴다). 목록은 이미 정리된 저장 형식 JSON 이다({@link ModelOptionJson#serialize}).
   */
  public void markReady(long accountId, long secretVersion, String modelsJson) {
    repo.upsertReady(accountId, secretVersion, modelsJson, OffsetDateTime.now());
  }

  /**
   * (계정, secret_version) 의 받기를 다시 건다(관리자 「다시 받기」) — 행을 PENDING·요청 시각 지금·목록/사유/끝난 시각 비움으로 되돌리고 위치를
   * 다시 고른다. 위치가 없으면 바로 FAILED({@code no_location}). 유효한 PENDING 이면 아무것도 쓰지 않고 {@link
   * ModelProbeException#inProgress()}(만료된 PENDING 은 실패로 보므로 다시 건다). PENDING 으로 걸었으면 커밋 뒤 그 위치의
   * runner 를 깨운다.
   *
   * @return 쓴 뒤의 유효 상태 — PENDING 또는 FAILED
   */
  public String refresh(long accountId, long secretVersion) {
    OffsetDateTime now = OffsetDateTime.now();
    OffsetDateTime requestedAfter = cutoff(now);
    Optional<Long> picked = pickLocation(accountId);
    int written =
        picked.isEmpty()
            ? repo.resetUnlessPending(
                accountId,
                secretVersion,
                null,
                ModelProbeRepository.FAILED,
                REASON_NO_LOCATION,
                now,
                requestedAfter)
            : repo.resetUnlessPending(
                accountId,
                secretVersion,
                picked.get(),
                ModelProbeRepository.PENDING,
                null,
                null,
                requestedAfter);
    if (written == 0) throw ModelProbeException.inProgress();
    if (picked.isEmpty()) return ModelProbeRepository.FAILED;
    wakeAfterCommit(picked.get());
    return ModelProbeRepository.PENDING;
  }

  /**
   * 만료 기준 시각 — PENDING 이 이 시각보다 뒤에 요청돼야(requested_at &gt; cutoff) 유효하다. 같거나 앞서면 {@link #TIMEOUT} 이
   * 지난 것. 만료 판정(읽기·쓰기·runner 에 내줄 목록)이 모두 이 한 기준을 쓴다.
   */
  public static OffsetDateTime cutoff(OffsetDateTime now) {
    return now.minus(TIMEOUT);
  }

  /** PENDING 이고 요청 뒤 {@link #TIMEOUT} 이 지났는가. */
  private static boolean isStale(ModelProbeRow r, OffsetDateTime now) {
    return ModelProbeRepository.PENDING.equals(r.status()) && !r.requestedAt().isAfter(cutoff(now));
  }

  /** 사유를 알려진 코드로만 저장한다 — 비었거나 모르는 코드면 {@link #REASON_FAILED}. */
  private static String normalizeReason(String reason) {
    String stripped = reason == null ? null : reason.strip();
    return stripped != null && KNOWN_REASONS.contains(stripped) ? stripped : REASON_FAILED;
  }

  /**
   * 커밋 뒤에 그 위치의 runner 를 깨운다 — 트랜잭션 밖에서 불렸으면 바로. 깨우기 실패가 계정 저장(이미 커밋)을 되돌리지 못하므로 로그만 남긴다(runner 는
   * 폴링으로도 받아 간다).
   */
  private void wakeAfterCommit(long locationId) {
    long tenantId = TenantContext.require();
    Runnable wake =
        () -> {
          try {
            wakeup.publishChanged(tenantId, locationId);
          } catch (RuntimeException e) {
            log.warn("모델 목록 받기 runner 깨우기 실패: location={}", locationId, e);
          }
        };
    if (TransactionSynchronizationManager.isSynchronizationActive()) {
      TransactionSynchronizationManager.registerSynchronization(
          new TransactionSynchronization() {
            @Override
            public void afterCommit() {
              wake.run();
            }
          });
    } else {
      wake.run();
    }
  }
}
