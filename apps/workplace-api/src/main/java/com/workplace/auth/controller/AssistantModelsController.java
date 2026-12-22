package com.workplace.auth.controller;

import com.workplace.auth.dto.AgentModelsResponse;
import com.workplace.auth.dto.AiAgentCredentialRow;
import com.workplace.auth.dto.ModelJson;
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.dto.ProbeModelsRequest;
import com.workplace.auth.dto.ProbeModelsResponse;
import com.workplace.auth.dto.ProviderConfig;
import com.workplace.auth.dto.ProviderCredentialRedeemResponse;
import com.workplace.auth.exception.AssistantModelsProbeException;
import com.workplace.auth.exception.InvalidProviderCredentialException;
import com.workplace.auth.outbound.AiAgentModelsClient;
import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.auth.service.AccountModelProbeSource;
import com.workplace.auth.service.AgentProviders;
import com.workplace.auth.service.AgentReportedModelService;
import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.auth.service.AiAgentCredentialService.ActiveProviderSecret;
import com.workplace.auth.service.AssistantModels;
import com.workplace.auth.service.ModelBaseUrlGuard;
import com.workplace.auth.service.PodAccountSource;
import com.workplace.global.exception.CryptoException;
import com.workplace.global.security.RequireAdmin;
import com.workplace.global.security.RequirePermission;
import com.workplace.user.service.WorkspaceMemberGuard;
import jakarta.validation.Valid;
import java.util.List;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

/**
 * Task10 — 프로바이더 모델 목록/프로브 API. 등록 전(POST .../probe, 임의 baseURL+apiKey) 과 등록 후(GET .../models, 저장된
 * 자격증명 기준) 양쪽을 제공한다. anthropic·opencode 모두 ai-agent 에 위임해 실시간 조회하며, anthropic 은 실패 시 정적
 * 목록(AssistantModels)으로 폴백한다(#873).
 */
@Slf4j
@RestController
@RequiredArgsConstructor
public class AssistantModelsController {

  private final AiAgentModelsClient modelsClient;
  private final AiAgentCredentialService credentialService;
  private final PodAccountSource podAccountSource;
  private final PersonalAssistantRepository personalRepo;
  private final ObjectMapper objectMapper;
  private final ModelBaseUrlGuard urlGuard;
  private final WorkspaceMemberGuard memberGuard;
  private final AgentReportedModelService reportedModels;
  private final AccountModelProbeSource probeSource;

  /**
   * 관리자 — 임의 baseURL+apiKey 로 등록 전 모델 프로브. 이 핸들러 자체는 리포지토리를 호출하지 않지만, 같은 컨트롤러가 {@link
   * PersonalAssistantRepository} 를 주입받아 #640 아키텍처 가드 대상이라 클래스 단위로 {@code @Transactional} 을 통일한다.
   */
  @PostMapping("/api/v1/admin/agents/models/probe")
  @RequirePermission("user:write")
  @RequireAdmin // WP-729: AI 관리는 ADMIN 만
  @Transactional(readOnly = true)
  public ProbeModelsResponse adminProbe(@Valid @RequestBody ProbeModelsRequest req) {
    return probe(req.providerConfig());
  }

  /** 본인 — 임의 baseURL+apiKey 로 등록 전 모델 프로브(개인 비서). */
  @PostMapping("/api/v1/users/me/assistant/models/probe")
  @Transactional(readOnly = true)
  public ProbeModelsResponse myProbe(@Valid @RequestBody ProbeModelsRequest req) {
    return probe(req.providerConfig());
  }

  /** 관리자 — AGENT 의 저장된 자격증명 기준 모델 목록. */
  @GetMapping("/api/v1/admin/agents/{userId}/models")
  @RequirePermission("user:write")
  @RequireAdmin // WP-729: AI 관리는 ADMIN 만
  @Transactional(readOnly = true)
  public AgentModelsResponse adminModels(@PathVariable Long userId) {
    // WP-703: 다른 워크스페이스 AI 의 연결로 모델을 조회하지 못하게(404).
    memberGuard.require(userId);
    return resolveAgentModels(userId);
  }

  /**
   * 관리자 — AGENT 가 묶인 Gemini 계정의 모델 목록을 다시 받는다(WP-3014). 받기를 다시 걸고 바로 202 로 돌려준다 — 결과는 runner 가 일회성
   * Pod 로 받아 오는 대로 모델 목록 조회(GET)가 보여 준다. 응답의 probe 는 PENDING(받는 중) 또는 연결된 위치가 없을 때 FAILED. 이미 받는
   * 중이면 409(MODEL_PROBE_IN_PROGRESS), 묶인 Gemini 계정이 없으면 400(MODEL_PROBE_NOT_SUPPORTED).
   */
  @PostMapping("/api/v1/admin/agents/{userId}/models/refresh")
  @RequirePermission("user:write")
  @RequireAdmin // WP-729: AI 관리는 ADMIN 만
  @ResponseStatus(HttpStatus.ACCEPTED)
  @Transactional
  public AgentModelsResponse adminRefreshModels(@PathVariable Long userId) {
    // WP-703: 다른 워크스페이스 AI 는 404.
    memberGuard.require(userId);
    return new AgentModelsResponse(
        AgentProviders.GEMINI, List.of(), probeSource.refresh(userId), true);
  }

  /**
   * 본인 — 개인 비서의 저장된 자격증명 기준 모델 목록. 개인 비서 미설정이면 409(IllegalStateException 공통 매핑).
   *
   * <p>{@code user} 테이블 자체는 RLS 대상이 아니라 지금 당장 fail-closed 로 이어지진 않지만, 컨트롤러가 리포지토리를 직접 호출하는 경로는 #640
   * 아키텍처 가드(RlsTransactionalArchTest)가 일괄로 {@code @Transactional} 을 요구한다.
   */
  @GetMapping("/api/v1/users/me/assistant/models")
  @Transactional(readOnly = true)
  public AgentModelsResponse myModels(@AuthenticationPrincipal Long callerId) {
    long agentId =
        personalRepo
            .findAgentId(callerId)
            .orElseThrow(() -> new IllegalStateException("개인 비서가 설정되지 않았습니다."));
    return resolveAgentModels(agentId);
  }

  // 등록 전 프로브도 저장 형식(providerId/modelId)과 동일하게 접두해 반환한다 — 그래야 프론트가
  // 응답을 가공 없이 그대로 assistant_config.model 에 저장해도 실행 시점 splitOpencodeModel 이 통과한다.
  // (실측 버그: 접두 누락 시 저장된 model 이 'google.gemma-...' 형태로 남아 opencode 실행이 즉시 실패)
  private ProbeModelsResponse probe(ProviderConfig config) {
    String baseUrl = requireOption(config, "baseURL");
    requireOption(config, "apiKey");
    urlGuard.validate(baseUrl);
    String prefix = config.providerId() + "/";
    return new ProbeModelsResponse(probedOptions(prefix, modelsClient.probeModels(config)));
  }

  /** 모델 목록 원천 선택(WP-1458) — 묶인 계정(폐기 아님)이 있으면 계정이, 없고 그 AI 에 옛 AI별 연결만 있으면 옛 연결이 답한다. */
  private AgentModelsResponse resolveAgentModels(long agentId) {
    // WP-1458: 묶인 계정(agent_account_binding, 폐기 아님)이 있으면 그 계정이 모델 목록의 원천이다. 없고 옛 AI별 연결뿐이면
    // 지금과 같은 경로로 간다(‘묶인 계정 우선, 없으면 옛 연결’).
    var bound = podAccountSource.findBoundRefs(List.of(agentId)).get(agentId);
    if (bound != null) {
      return resolveBoundModels(agentId, bound);
    }
    return resolveLegacyModels(agentId);
  }

  private AgentModelsResponse resolveLegacyModels(long agentId) {
    // 활성 연결은 복호화 없이 한 번만 읽고(없으면 404) 그 provider 로 가른다 — 복호화는 아래에서 그 행으로, 필요한 경우에만.
    AiAgentCredentialRow row = credentialService.requireActiveRow(agentId);
    // 로그인 정보 계정(genia·chatgpt·gemini)은 서버가 모델 목록을 조회할 수 없다(WP-1296·1297) — ChatGPT 의
    // refresh token 이 1회용이라 서버가 갱신하면 Pod 의 로그인이 풀린다. 그래서 Pod 가 보고해 둔 목록(보고 당시 연결 행이 지금 활성 행과
    // 같을 때만)을 돌려주고, 없으면 빈 목록이다. 아래 anthropic 분기가 로그인 정보를 Claude 토큰으로 잘못 읽지 않게
    // 먼저 돌려준다.
    if (AgentProviders.isLogin(row.provider())) {
      return new AgentModelsResponse(row.provider(), reportedModels.findFor(agentId, row.id()));
    }
    if (!"opencode".equals(row.provider())) {
      return new AgentModelsResponse(row.provider(), anthropicModels(row));
    }

    // 모델 목록 조회는 실제 LLM 호출이 아니므로 last_used_at 을 갱신하는 redeemSelf 가 아니라 읽기 전용
    // decryptPayload 를 쓴다(단순 드롭다운 오픈이 "사용" 으로 집계되지 않도록 — anthropic 경로도 동일). agentId 가 실제로 이
    // 자격증명의 소유 AGENT 라는 사실은 위의 requireActiveRow(agentId) 조회 자체(및 그 앞의 관리자 권한/본인 원칙)로 이미 보장된다.
    ProviderCredentialRedeemResponse redeemed = credentialService.decryptPayload(row);
    ProviderConfig config = parsePayload(redeemed.payload());
    String baseUrl = requireOption(config, "baseURL");
    urlGuard.validate(baseUrl);

    String prefix = config.providerId() + "/";
    // WP-1322: 비서 설정 드롭다운 경로만 생각의 깊이 단계를 묻는다(등록 전 프로브는 빠르게 — withEfforts 없음).
    List<ModelOption> prefixed = probedOptions(prefix, modelsClient.probeModels(config, true));
    return new AgentModelsResponse("opencode", withSavedModel(prefixed, redeemed.model()));
  }

  /**
   * 묶인 계정이 모델 목록의 원천일 때(WP-1458) — 계정 종류별로 기존 경로와 같은 규칙: 로그인 정보 계정(genia·chatgpt·gemini)은 서버가 조회할 수
   * 없어 Pod 보고분을, OpenAI 호환은 계정의 연결 설정으로 실시간 프로브를, Claude 구독은 계정 원문으로 실시간 조회(정적 폴백)를 쓴다.
   */
  private AgentModelsResponse resolveBoundModels(long agentId, PodAccountSource.BoundRef binding) {
    String provider = AgentProviders.normalize(binding.ref().provider());
    if (AgentProviders.isLogin(provider)) {
      List<ModelOption> reported = reportedModels.findFor(agentId, binding.ref().id());
      boolean gemini = AgentProviders.GEMINI.equals(provider);
      if (gemini && reported.isEmpty()) {
        return geminiProbeModels(binding, provider);
      }
      // 묶인 Gemini 계정은 Pod 보고가 있어도 다시 받기를 걸 수 있다(canProbe)
      return new AgentModelsResponse(provider, reported, null, gemini);
    }
    ActiveProviderSecret secret = null;
    try {
      secret = podAccountSource.findBoundSecret(agentId).orElse(null);
    } catch (CryptoException e) {
      if (AgentProviders.OPENCODE.equals(provider)) throw e;
      log.warn("묶인 계정 토큰 복호화 실패 — 정적 목록으로 폴백: agentUserId={}", agentId);
      return new AgentModelsResponse(provider, AssistantModels.ANTHROPIC);
    }
    if (secret == null) {
      // 묶음 참조와 계정 조회 사이의 경합(그 사이 해제·폐기)으로 묶인 계정 원문이 없으면, 묶이지 않은 것과 같은 규칙으로
      // 옛 연결 경로를 쓴다 — 참조 없는 조회가 500 대신 기존 계약(옛 연결 목록 또는 404)으로 끝나게 한다.
      return resolveLegacyModels(agentId);
    }
    if (AgentProviders.OPENCODE.equals(provider)) {
      ProviderConfig config = parsePayload(secret.plaintext());
      String baseUrl = requireOption(config, "baseURL");
      urlGuard.validate(baseUrl);
      String prefix = config.providerId() + "/";
      return new AgentModelsResponse(
          provider, probedOptions(prefix, modelsClient.probeModels(config, true)));
    }
    // WP-1496: 계정에 워크스페이스 ID 가 있으면 함께 넘긴다.
    return new AgentModelsResponse(
        provider, anthropicModels(secret.plaintext(), secret.workspaceId(), null));
  }

  /**
   * 묶인 Gemini 계정인데 Pod 보고가 비어 있을 때(WP-3014) — 그 계정의 받기 행이 READY 면 그 목록, 아니면 빈 목록에 받기
   * 상태(PENDING·FAILED)를 싣는다. 행이 아직 없으면(받기 기능 전에 만든 계정 등) 상태 없이 빈 목록. 묶인 계정이라 다시 받기를 걸 수 있으므로
   * canProbe 는 늘 true 다. 서버가 Gemini 로그인으로 직접 조회하지 않는 것은 그대로다 — 받기는 runner 의 일회성 Pod 가 한다.
   */
  private AgentModelsResponse geminiProbeModels(
      PodAccountSource.BoundRef binding, String provider) {
    return probeSource
        .forAccount(binding.accountId())
        .map(view -> new AgentModelsResponse(provider, view.models(), view.probe(), true))
        .orElseGet(() -> new AgentModelsResponse(provider, List.of(), null, true));
  }

  /**
   * Anthropic 실시간 모델 목록(+저장된 모델). 토큰 복호화 실패(키 교체·손상 행)와 조회 실패(토큰 만료·네트워크·ai-agent 장애)는 502/500 으로
   * 올리지 않고 정적 목록으로 폴백한다. 폴백 시에도 저장된 모델은 유지한다.
   */
  private List<ModelOption> anthropicModels(AiAgentCredentialRow row) {
    ProviderCredentialRedeemResponse redeemed;
    try {
      redeemed = credentialService.decryptPayload(row);
    } catch (CryptoException e) {
      log.warn("Anthropic 토큰 복호화 실패 — 정적 모델 목록으로 폴백");
      return anthropicModels(null, null, null);
    }
    return anthropicModels(redeemed.token(), redeemed.workspaceId(), redeemed.model());
  }

  /** workspaceId 는 연결·계정에 저장된 Anthropic 워크스페이스 ID(WP-1496, 선택) — 없으면 null. */
  private List<ModelOption> anthropicModels(String token, String workspaceId, String savedModel) {
    try {
      // 실시간 목록에는 그 계열 모델이 있는 별칭만 붙는다 — 계열이 없어 빠진 별칭을 저장해 둔 경우는 withSavedModel 이 별칭 이름으로 맨 앞에
      // 되살린다(WP-3207). 폴백 ANTHROPIC 은 별칭을 이미 포함한다.
      return token == null
          ? AssistantModels.ANTHROPIC
          : withSavedModel(
              AssistantModels.withAliases(modelsClient.listAnthropicModels(token, workspaceId)),
              savedModel);
    } catch (AssistantModelsProbeException e) {
      log.warn("Anthropic 모델 실시간 조회 실패 — 정적 목록으로 폴백");
      return withSavedModel(AssistantModels.ANTHROPIC, savedModel);
    }
  }

  /**
   * 저장된 모델이 목록에 없으면 맨 앞에 덧붙인다. 별칭(opus·sonnet, WP-3207)·폴백 목록 밖 모델을 고른 경우에도 드롭다운이 현재 값을 빈칸으로 표시하지
   * 않게 하기 위함. 저장값이 별칭이면 id 대신 별칭 표시명(「Opus(최신)」 등)으로 보인다.
   */
  private static List<ModelOption> withSavedModel(List<ModelOption> models, String saved) {
    if (saved == null || saved.isBlank() || models.stream().anyMatch(m -> m.id().equals(saved))) {
      return models;
    }
    return Stream.concat(
            Stream.of(
                AssistantModels.aliasOption(saved).orElseGet(() -> new ModelOption(saved, saved))),
            models.stream())
        .toList();
  }

  /**
   * OpenAI 호환 프로브 응답 → providerId/ 접두 옵션(WP-2174). Gen:iA /v1/models 등 upstream 이 항목에 싣는 api 가
   * responses 면 chat completions 로 못 쓰는 모델이라 제외하고, 필드가 없는 항목은 그대로 통과한다 — 샘플 없는 필터가 목록을 통째로 걸러내지
   * 않도록(Review Focus 5). 등록 전 프로브·등록 후 목록(resolveLegacyModels·묶인 계정) 세 곳이 이 공통 함수를 거쳐 같은 규칙이 걸린다.
   */
  private static List<ModelOption> probedOptions(String prefix, List<ModelJson> models) {
    return models.stream()
        .filter(m -> !isResponsesApi(m))
        .map(ModelJson::toOption)
        .map(m -> new ModelOption(prefix + m.id(), prefix + m.label(), m.efforts()))
        .toList();
  }

  /**
   * 프로브 응답 항목이 responses API 모델인가 — Gen:iA 가 chat completions 를 받지 않는 모델이라 개인 비서 모델 목록에서
   * 제외한다(WP-2174). api 필드가 없으면(null) false 로 그대로 통과한다.
   */
  private static boolean isResponsesApi(ModelJson m) {
    return "responses".equals(m.api());
  }

  private ProviderConfig parsePayload(String payload) {
    try {
      return objectMapper.readValue(payload, ProviderConfig.class);
    } catch (Exception e) {
      throw new AssistantModelsProbeException("저장된 provider config 를 읽을 수 없습니다.", e);
    }
  }

  /** options 맵에서 문자열 값 추출 — 없거나 빈 문자열이면 400. */
  private String requireOption(ProviderConfig config, String key) {
    Object value = config.options() != null ? config.options().get(key) : null;
    if (!(value instanceof String s) || s.isBlank()) {
      throw new InvalidProviderCredentialException("providerConfig.options." + key + " 가 필요합니다");
    }
    return s;
  }
}
