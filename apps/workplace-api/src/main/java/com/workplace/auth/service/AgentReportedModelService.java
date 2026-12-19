package com.workplace.auth.service;

import com.workplace.auth.dto.AiAgentCredentialRow;
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.repository.AgentReportedModelRepository;
import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.global.tenant.TenantContext;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 로그인 계정 모델 목록 보고 서비스(WP-1297). ChatGPT 로그인은 refresh token 이 1회용이라 Works 서버가 저장된 로그인으로 모델 목록을 조회하면
 * Pod 안 프로그램의 로그인이 풀린다 — 그래서 목록은 Pod 가 자기 AI 키로 보고하고, 서버는 보고를 저장해 두었다가 모델 목록 조회가 그대로 돌려준다.
 *
 * <p>보고는 보고 당시의 로그인 정보 버전과 함께 저장한다. 버전은 활성 연결의 행 id 이거나 AI 가 묶인 계정의 version ({@link
 * PodAccountSource} 참조 id = 계정 {@code secret_version}) — 지금 그 버전일 때만 조회가 써서, 연결을 다른 계정/연결로 바꾸면 옛
 * 목록이 안 섞인다(목록이 비어 보이다가 Pod 가 다시 보고하면 채워진다).
 *
 * <p>평문 로그인 정보는 다루지 않는다 — 활성 연결의 id·provider 만 본다.
 */
@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class AgentReportedModelService {

  private final AgentReportedModelRepository repo;
  private final AiAgentCredentialRepository credentials;
  private final PodAccountSource podAccountSource;
  private final AccountModelProbeSource probeSource;
  private final ModelOptionJson modelJson;
  private final PlatformTransactionManager txManager;

  /**
   * 보고를 저장한다. 활성 연결이 로그인 계정(genia·chatgpt)이고 Pod 가 보고한 로그인 version 이 그 행일 때만, 또는 버전이 그 AI 가 묶인 로그인
   * 계정의 version(계정 {@code secret_version})일 때만 저장한다 — 계정 목록 경로를 쓰는 AI 의 보고도 함께 남아야 관리자 모델 목록이 그 계정의
   * 목록을 돌려준다. 아니면(연결 없음·서버 실행 계정·테넌트 미정·옛 로그인의 Pod·다른 계정) 아무것도 저장하지 않는다 — 관리자가 연결/묶음을 바꾸는 사이에 옛 계정의
   * 목록이 새 계정으로 저장되지 않는다. 오류로 올리지 않고 조용히 무시한다.
   *
   * @param loginVersion Pod 가 받은 로그인 정보의 version(= 활성 연결 행 id 이거나 묶인 계정의 secret_version)
   */
  public void report(long agentUserId, long loginVersion, List<ModelOption> models) {
    if (TenantContext.get() == null) return;
    // 판정 순서는 옛 동작 그대로 — 활성 연결을 먼저 보고, 아니면 묶인 계정을 본다(묶음 조회는 이 판정 안에서만, 실패해도 던지지 않는다).
    if (!isAcceptedLoginVersion(agentUserId, loginVersion)) return;
    // 정리·직렬화는 한 번만 — Pod 보고 저장과 받기 결과 반영이 같은 JSON 을 쓴다.
    List<ModelOption> normalized = modelJson.normalize(models);
    String json = modelJson.serialize(normalized);
    repo.upsert(agentUserId, loginVersion, json);
    // 비어 있는 보고는 받기 상태를 가리지 않도록 반영하지 않는다.
    if (!normalized.isEmpty()) {
      reflectToProbe(agentUserId, loginVersion, json);
    }
  }

  /**
   * WP-3014: 묶인 Gemini 계정이고 보고가 그 계정 버전이면 같은 목록을 받기 결과로도 반영한다(같은 계정을 쓰는 다른 AI 의 모델 목록도 이 값으로 채워진다).
   * 보고 저장은 이미 끝났으므로 이 반영이 어떻게 실패해도 보고를 잃지 않게 세이브포인트(NESTED) 안에서 한다 — 안에서 난 SQL 오류는 Postgres 트랜잭션을
   * abort 시키는데, 세이브포인트로 되돌리면 바깥 트랜잭션(보고 저장)은 멀쩡히 커밋된다. 실패는 잡아 로그만 남긴다(보고 응답은 그대로 성공).
   */
  private void reflectToProbe(long agentUserId, long loginVersion, String json) {
    TransactionTemplate nested = new TransactionTemplate(txManager);
    nested.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
    try {
      nested.executeWithoutResult(
          status -> {
            PodAccountSource.BoundRef bound = findBound(agentUserId);
            if (bound != null
                && AgentProviders.GEMINI.equals(AgentProviders.normalize(bound.ref().provider()))
                && bound.ref().id() == loginVersion) {
              probeSource.onPodReport(bound.accountId(), bound.secretVersion(), json);
            }
          });
    } catch (RuntimeException e) {
      log.warn("Pod 보고의 받기 결과 반영 실패(보고는 저장됨): agent={} {}", agentUserId, e.getMessage());
    }
  }

  /** AI 가 묶인 계정(폐기 아님) — 없거나 조회가 실패하면 null. 판정 자체의 안전장치라 조회가 실패해도 던지지 않는다(저장 판정은 옛 동작대로 거절). */
  private PodAccountSource.BoundRef findBound(long agentUserId) {
    try {
      return podAccountSource.findBoundRefs(List.of(agentUserId)).get(agentUserId);
    } catch (RuntimeException e) {
      return null;
    }
  }

  /**
   * 보고 버전이 지금 저장 대상인가 — 활성 로그인 연결 행이거나, AI 가 묶인 로그인 계정의 version({@link PodAccountSource} 참조가 폐기되지
   * 않은 계정만 싣는다). 확인이 안 되면 옛 동작대로 저장하지 않는다.
   */
  private boolean isAcceptedLoginVersion(long agentUserId, long loginVersion) {
    Optional<AiAgentCredentialRow> active = credentials.findActive(agentUserId);
    if (active.isPresent()
        && AgentProviders.isLogin(active.get().provider())
        && active.get().id() == loginVersion) {
      return true;
    }
    PodAccountSource.BoundRef bound = findBound(agentUserId);
    return bound != null
        && AgentProviders.isLogin(AgentProviders.normalize(bound.ref().provider()))
        && bound.ref().id() == loginVersion;
  }

  /**
   * 그 연결 행 때 보고한 모델 목록 — 보고가 없거나 다른 연결 행 때의 것이면 빈 목록. efforts 는 모델 목록 응답 계약({@link ModelOption})대로
   * 대문자로 돌려준다.
   */
  @Transactional(readOnly = true)
  public List<ModelOption> findFor(long agentUserId, long credentialId) {
    return modelJson.read(repo.find(agentUserId, credentialId).orElse(null));
  }
}
