package com.workplace.wiki.recording.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.wiki.recording.dto.RecordingExpiringResponse;
import com.workplace.wiki.recording.dto.RecordingPolicy;
import com.workplace.wiki.recording.dto.RecordingPolicyResponse;
import com.workplace.wiki.recording.engine.SpeechEngineConfig;
import com.workplace.wiki.recording.exception.RecordingException;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import java.net.URI;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 워크스페이스 녹음 정책(WP-3232) — 관리자가 기능 켬과 소리 보관 기간을 읽고 바꾼다. 권한({@code wiki_share:manage})은 컨트롤러가 본다.
 *
 * <p>엔진은 서버 설정이라 화면에서 바꿀 수 없고, 무엇이 붙어 있는지만 보여 준다 — 종류와 주소의 호스트 이름만(경로·포트·키는 내보내지 않는다). 엔진이 없으면 켤 수
 * 없다(끄기·기간 바꾸기는 된다).
 */
@Slf4j
@Service
public class RecordingPolicyService {

  /** 고를 수 있는 소리 보관 일수 — 이 밖에 null(계속 보관)도 된다. */
  public static final Set<Integer> RETENTION_CHOICES = Set.of(30, 90, 365);

  private final RecordingPolicyRepository policies;
  private final WikiRecordingRepository recordings;
  private final RecordingRetentionScheduler retention;
  private final TransactionTemplate tx;

  /** 정규화한 엔진 종류. 엔진이 없으면 null. */
  private final String engineName;

  /** 엔진 주소의 호스트 이름. 주소가 없거나 읽을 수 없거나 엔진이 없으면 null. */
  private final String engineHost;

  public RecordingPolicyService(
      RecordingPolicyRepository policies,
      WikiRecordingRepository recordings,
      RecordingRetentionScheduler retention,
      PlatformTransactionManager txManager,
      @Value("${workplace.wiki.recording.engine.type:none}") String engineType,
      @Value("${workplace.wiki.recording.engine.base-url:}") String engineBaseUrl) {
    this.policies = policies;
    this.recordings = recordings;
    this.retention = retention;
    this.tx = new TransactionTemplate(txManager);
    String type = SpeechEngineConfig.normalizeType(engineType);
    this.engineName = SpeechEngineConfig.NONE.equals(type) ? null : type;
    this.engineHost = engineName == null ? null : hostOf(engineBaseUrl);
  }

  /** 지금 정책과 붙어 있는 엔진. */
  @Transactional(readOnly = true)
  public RecordingPolicyResponse get() {
    return toResponse(policies.find(TenantContext.require()));
  }

  /**
   * 정책을 통째로 바꾼다. 보관 기간이 줄었으면 저장이 커밋된 뒤 같은 스레드에서 바로 한 번 정리한다(다음 새벽을 기다리지 않게). 정리는 녹음마다 짧은 트랜잭션을 따로
   * 열어야 해서 이 메서드는 트랜잭션 밖에서 부른다.
   *
   * @throws RecordingException 기간이 고를 수 있는 값이 아니면 400 {@code RECORDING_INVALID_RETENTION}, 엔진이 없는데
   *     켜면 409 {@code RECORDING_DISABLED}
   */
  public RecordingPolicyResponse update(RecordingPolicy req) {
    requireChoice(req.retentionDays());
    if (req.enabled() && engineName == null) {
      throw RecordingException.disabled();
    }
    long tenantId = TenantContext.require();
    Integer before =
        tx.execute(
            st -> {
              Integer old = policies.find(tenantId).retentionDays();
              policies.save(tenantId, req);
              return old;
            });
    if (shortened(before, req.retentionDays())) {
      // 정책은 이미 저장됐다 — 바로 정리가 실패해도 PUT 은 저장된 정책을 돌려주고, 못 지운 녹음은 새벽 정리가 맡는다. 내용은 남기지 않고 예외 종류만 적는다.
      try {
        retention.purgeCurrentTenant();
      } catch (RuntimeException e) {
        log.warn("녹음 보관 기간 즉시 정리 실패 — 새벽 정리로 넘김: {}", e.getClass().getSimpleName());
      }
    }
    return toResponse(req);
  }

  /** 보관 기간을 retentionDays 로 바꾸면 지금 바로 소리가 지워질 녹음 수. 계속 보관(null)이면 0. */
  @Transactional(readOnly = true)
  public RecordingExpiringResponse preview(Integer retentionDays) {
    requireChoice(retentionDays);
    if (retentionDays == null) {
      return new RecordingExpiringResponse(0);
    }
    return new RecordingExpiringResponse(recordings.countAudioExpired(retentionDays));
  }

  private RecordingPolicyResponse toResponse(RecordingPolicy policy) {
    return new RecordingPolicyResponse(
        policy.enabled(), policy.retentionDays(), engineName, engineHost);
  }

  /** 계속 보관 → 기한 있음, 또는 더 짧은 기한이면 줄어든 것이다. */
  private static boolean shortened(Integer before, Integer after) {
    return after != null && (before == null || after < before);
  }

  private static void requireChoice(Integer retentionDays) {
    if (retentionDays != null && !RETENTION_CHOICES.contains(retentionDays)) {
      throw RecordingException.invalidRetention();
    }
  }

  /** 주소의 호스트 이름만 — 비었거나 읽을 수 없으면 null. */
  private static String hostOf(String baseUrl) {
    if (baseUrl == null || baseUrl.isBlank()) {
      return null;
    }
    try {
      return URI.create(baseUrl.strip()).getHost();
    } catch (IllegalArgumentException e) {
      return null;
    }
  }
}
