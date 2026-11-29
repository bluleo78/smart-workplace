package com.workplace.auth.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.auth.dto.ActiveCredentialRef;
import com.workplace.auth.dto.AiAgentCredentialRow;
import com.workplace.auth.dto.GeniaLoginMeta;
import com.workplace.auth.dto.OAuthTokenMetaResponse;
import com.workplace.auth.dto.ProviderCredentialRedeemResponse;
import com.workplace.auth.exception.InvalidProviderCredentialException;
import com.workplace.auth.exception.KeyTargetMustBeAgentException;
import com.workplace.auth.exception.OAuthTokenNotFoundException;
import com.workplace.auth.exception.PersonalAssistantAdminChangeForbiddenException;
import com.workplace.auth.outbound.PersonalAssistantCredentialRevokedEvent;
import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.repository.AssistantConfigRepository;
import com.workplace.auth.repository.AssistantConfigRepository.ConfigRow;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.Texts;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.dto.UserKind;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.exception.UserNotFoundException;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Phase 5c-2 후속 (#33), 멀티 프로바이더(#opencode) 확장: AGENT 의 프로바이더 자격증명(Claude CLI OAuth 토큰 / opencode 호환
 * provider config) 등록/회수/redeem. - 등록 시 기존 active 자동 revoke (UPSERT 시맨틱). - 평문 자격증명은 등록 시점과
 * redeemSelf 응답에만 다룬다 — DB 에는 EncryptionService 출력만. - HUMAN 대상은 400
 * (KeyTargetMustBeAgentException). - provider 허용값·payload 형태 검증은 이 서비스 한 곳(chokepoint)에서만 수행한다.
 */
@Service
@Transactional
@Slf4j
@RequiredArgsConstructor
public class AiAgentCredentialService {

  /** 현재 지원하는 provider 값 — 등록 시 이 집합 밖이면 400. genia·chatgpt 는 로그인 정보(WP-1296·1297). */
  private static final Set<String> PROVIDERS = AgentProviders.ALL;

  private final AiAgentCredentialRepository repo;
  private final AssistantConfigRepository configRepo;
  private final UserRepository userRepository;
  private final EncryptionService encryptionService;
  private final AuditLogService auditLogService;
  private final ObjectMapper objectMapper;
  private final ModelBaseUrlGuard urlGuard;
  private final ApplicationEventPublisher publisher;
  private final AgentAccountFitPolicy accountFit;
  private final AnthropicCredentialVerifier anthropicVerifier;

  /** 워크스페이스 ID 를 지정하지 않는 등록(WP-1496, workspaceId=null) — 테스트 등 워크스페이스 ID 를 받지 않는 호출이 쓴다. */
  public OAuthTokenMetaResponse register(
      Long callerId,
      Long agentUserId,
      String provider,
      String plaintextSecret,
      String label,
      String model) {
    return register(callerId, agentUserId, provider, plaintextSecret, label, model, null);
  }

  /** 로그인 메타 없는 등록(WP-2174, geniaLogin=null) — 기존 anthropic·opencode 호출부가 그대로 쓴다. */
  public OAuthTokenMetaResponse register(
      Long callerId,
      Long agentUserId,
      String provider,
      String plaintextSecret,
      String label,
      String model,
      String workspaceId) {
    return register(
        callerId, agentUserId, provider, plaintextSecret, label, model, workspaceId, null);
  }

  /**
   * AGENT 에 새 자격증명 등록 — 기존 active 가 있으면 자동 revoke.
   *
   * <p>provider='anthropic': plaintextSecret=OAuth 토큰. provider='opencode':
   * plaintextSecret=provider config JSON 문자열({"providerId","options":{"baseURL","apiKey",...}}) 이며
   * model 이 필수 — 같은 트랜잭션에서 assistant_config.model 을 함께 upsert한다(maxTurns/timeoutMs 는 기존 값 보존).
   *
   * <p>workspaceId(WP-1496)는 Anthropic 워크스페이스 ID — anthropic 토큰에 선택(앞뒤 공백 제거, 비면 null, 공백 문자
   * 없음·128자 이내). anthropic 토큰은 저장 전에 ai-agent 모델 조회로 키와 워크스페이스가 맞는지 확인한다 — 워크스페이스 ID 필요·거절이면 400 이고
   * 기존 연결은 그대로 남는다. 다른 provider 는 workspaceId 를 버린다(null 저장).
   *
   * <p>geniaLogin(WP-2174)은 Gen:iA 로그인 메타(선택) — 있으면 login_source·login_email·login_expires_at 3칸에
   * 기록하고, 없으면(NULL) 셋 다 NULL 로 넣는다. 기존 active 는 revoke 후 insert 로 새 행을 세우므로 메타 없는 등록이 옛 메타를 자연스럽게
   * 씻는다(연결됨 화면에 옛 이메일·만료일이 남지 않음).
   */
  public OAuthTokenMetaResponse register(
      Long callerId,
      Long agentUserId,
      String provider,
      String plaintextSecret,
      String label,
      String model,
      String workspaceId,
      GeniaLoginMeta geniaLogin) {
    UserResponse agent = assertAgent(agentUserId);
    // WP-1163: 개인 비서의 연결은 주인만 등록·재발급한다 — 관리자 경로(AdminProviderCredentialController)도 이 메서드를 쓰므로
    // 등록 지점 한 곳에서 막는다. 남이 바꾸면 주인의 대화가 주인 모르게 그 사람의 연결로 나간다(403). 회수는 정리 수단으로 남긴다.
    // callerId 가 없으면(비정상 경로) 주인으로 볼 수 없으니 막는다 — long 으로 풀다 NPE 가 나지 않게(WP-1170).
    if (AgentUsernames.isPersonalAssistant(agent.username())
        && (callerId == null
            || AgentUsernames.isOthersPersonalAssistant(agent.username(), callerId))) {
      throw new PersonalAssistantAdminChangeForbiddenException("개인 비서의 AI 연결은 주인만 등록할 수 있습니다");
    }
    if (!PROVIDERS.contains(provider)) {
      throw new InvalidProviderCredentialException("지원하지 않는 provider 입니다: " + provider);
    }
    // WP-1296·1297: 실행 방식에 맞지 않는 계정은 받지 않는다 — 기본 = Claude·OpenAI 호환, 작업 공간 = 그 템플릿의 계정,
    // 내 컴퓨터 = 무엇이든. 관리자·개인 비서 경로가 모두 이 지점을 지난다. 값 형식 검사보다 먼저 — 쓸 수 없는 곳에서
    // 「값을 넣어 주세요」로 안내하지 않게.
    accountFit.requireFits(agentUserId, provider);
    // opencode 연결의 providerId — 추천 모델("providerId/model") 유지 판단에 쓴다. anthropic 은 null.
    String providerId = null;
    // WP-1496: 저장할 워크스페이스 ID — anthropic 토큰에서만 값이 있을 수 있다(아래 anthropic 분기에서 정한다).
    String storedWorkspaceId = null;
    if ("opencode".equals(provider)) {
      providerId =
          validateOpencodePayload(plaintextSecret, accountFit.deliversToPod(agentUserId, provider));
      if (model == null || model.isBlank()) {
        throw new InvalidProviderCredentialException("opencode 등록에는 model 이 필수입니다");
      }
    } else if (AgentProviders.isLogin(provider)) {
      // WP-1296·1297: 로그인 정보는 그 프로그램이 읽는 키만 남겨 다듬은 JSON 을 저장한다(형식이 틀리면 400).
      plaintextSecret = ProviderSecrets.normalize(provider, plaintextSecret);
    } else {
      // WP-1721: 붙여 넣기에서 묻은 앞뒤 공백·개행·보이지 않는 문자를 지운 토큰으로 시험·저장한다 — AI 계정(agentaccount)과 같은 규칙
      // (ProviderSecrets)이라 두 저장소가 같은 깨끗한 토큰을 갖는다.
      plaintextSecret = ProviderSecrets.normalize(provider, plaintextSecret);
      if (plaintextSecret == null) {
        throw new InvalidProviderCredentialException("anthropic 등록에는 token 이 필수입니다");
      }
      // WP-1496: 워크스페이스 ID(선택)를 검증하고, 저장(기존 연결 회수) 전에 ai-agent 로 키를 시험한다 — 필요·거절이면 여기서 400.
      storedWorkspaceId = AnthropicKeys.normalizeWorkspaceId(workspaceId);
      anthropicVerifier.verify(AgentProviders.ANTHROPIC, plaintextSecret, storedWorkspaceId);
    }

    // 회수 전에 가장 최근 행을 한 번 읽어 두 판단에 함께 쓴다(provider NULL 은 AgentProviders.normalize 로 anthropic).
    // - previousProvider: 지금 active 연결의 provider(아래 추천 모델 초기화 판단용) — 최근 행이 회수됐으면 active 가 없다.
    // - providerSwitched(WP-1322): 생각의 깊이 초기화 판단 — 회수된 연결까지 본다(「연결 해제 → 다른 provider 로 등록」도 provider
    // 가
    //   바뀐 것이다). provider 마다 받는 단계가 달라(Claude effort ↔ opencode variant) 예전 provider 에서 고른 단계를 새
    // 연결로 그대로
    //   보내지 않는다.
    Optional<AiAgentCredentialRow> latest = repo.findLatest(agentUserId);
    Optional<String> previousProvider =
        latest.filter(r -> r.revokedAt() == null).map(r -> AgentProviders.normalize(r.provider()));
    boolean providerSwitched =
        latest
            .map(
                r ->
                    !AgentProviders.normalize(r.provider())
                        .equals(AgentProviders.normalize(provider)))
            .orElse(false);
    repo.revokeActive(agentUserId); // 기존 active 가 있으면 회수 (없으면 noop)

    String encrypted = encryptionService.encrypt(plaintextSecret);
    // WP-2174: Gen:iA 로그인 메타 — 비밀 아닌 이메일·만료일만 기록한다. 로그인 정보가 없으면(다른 provider 재등록) 셋 다 NULL 로
    // 넣어, revoke+insert 가 새 행을 세우는 김에 옛 메타가 남지 않게 한다(완료 기준 4).
    // providerId 가 genia 인 등록에만 남긴다 — 다른 provider 에 붙으면 「Gen:iA 로그인」 배지가 그 연결을 오도하므로
    // 버린다(workspaceId 가 다른 provider 에서 null 로 저장되는 것과 같은 규칙).
    GeniaLoginMeta loginMeta = AgentProviders.GENIA.equals(providerId) ? geniaLogin : null;
    String loginSource = loginMeta != null ? AgentProviders.GENIA : null;
    String loginEmail = loginMeta != null ? Texts.stripToNull(loginMeta.email()) : null;
    LocalDateTime loginExpiresAt =
        loginMeta != null ? toLoginLocalDateTime(parseLoginExpiresAt(loginMeta.expiresAt())) : null;
    Long id =
        repo.insert(
            agentUserId,
            provider,
            encrypted,
            label,
            callerId,
            storedWorkspaceId,
            loginSource,
            loginEmail,
            loginExpiresAt);

    // opencode→anthropic 전환처럼 provider 가 바뀌면 이전 provider 형식의 model 문자열
    // (예: "amazon-bedrock-openai/google.gemma-...")이 새 provider 에는 무의미해진다. anthropic 은
    // 등록 폼에 model 입력이 없어 model 인자가 항상 null 이므로, 그 경우 정적 기본값(AssistantDefaults.MODEL)
    // 으로 덮어써 stale 값이 새 provider 에 그대로 흘러가는 걸 막는다(실측 버그: anthropic 재등록 후
    // assistant_config.model 이 이전 opencode 모델 문자열로 남아 실행 시점 오류로 이어짐).
    // WP-1395: 앞뒤 공백은 떼고 저장한다 — 설정 변경 경로(UpdateAssistantSettingsRequest)와 같은 규칙.
    String strippedModel = Texts.stripToNull(model);
    String effectiveModel =
        strippedModel != null
            ? strippedModel
            : (AgentProviders.isAnthropic(provider) ? AssistantDefaults.MODEL : null);
    if (effectiveModel != null || providerSwitched) {
      ConfigRow cur = configRepo.find(agentUserId).orElse(new ConfigRow(null, null, null, null));
      configRepo.upsert(
          agentUserId,
          effectiveModel != null ? effectiveModel : cur.model(),
          providerSwitched ? ThinkingDepths.DEFAULT : cur.thinkingDepth(),
          cur.maxTurns(),
          cur.timeoutMs());
    }
    // WP-139: 추천 질문 모델은 새 연결에서 쓸 수 있을 때만 남기고 아니면 자동(null)으로 되돌린다 — 남겨 두면 새 러너가 모르는 모델로
    // 실행돼 추천·후속 질문이 오류 표시 없이 전부 빠진다.
    if (!suggestionModelUsable(agentUserId, previousProvider, provider, providerId)) {
      configRepo.updateSuggestionModel(agentUserId, null);
    }

    auditLogService.log(
        callerId,
        resolveUsername(callerId),
        "AGENT_OAUTH_TOKEN_REGISTERED",
        "ai_agent_credential",
        String.valueOf(id),
        // WP-706 대상 AI 를 아이디로 적는다(키 기록과 같은 이유).
        "AGENT 프로바이더 자격증명 등록: " + agent.username(),
        null,
        null,
        "SUCCESS",
        null,
        Map.of(
            "agent_user_id", String.valueOf(agentUserId),
            "agentUsername", agent.username(),
            "provider", provider,
            "label", String.valueOf(label)));

    AiAgentCredentialRow row =
        repo.findActive(agentUserId)
            .orElseThrow(() -> new IllegalStateException("등록 직후 active 없음 — 동시성 문제"));
    return toMeta(row);
  }

  /**
   * 관리 경로(AI 관리 화면)에서 이 AI 의 연결을 등록·재발급할 수 있는지(WP-1170) — 개인 비서는 관리자 자신의 것이라도 막는다(403). 주인은 내 설정
   * 경로(/users/me/provider-credential)로 등록한다. 화면이 모든 개인 비서에서 등록 버튼을 숨기는 규칙과 서버를 맞춘다.
   */
  public void assertAdminMayConfigure(Long agentUserId) {
    UserResponse agent = assertAgent(agentUserId);
    if (AgentUsernames.isPersonalAssistant(agent.username())) {
      throw new PersonalAssistantAdminChangeForbiddenException("개인 비서의 AI 연결은 주인만 등록할 수 있습니다");
    }
  }

  /**
   * AGENT 의 active 자격증명 회수. 없으면 noop (idempotent). 주인이 아닌 사람이 개인 비서의 연결을 회수하면(관리자의 정리) 감사 로그에 「개인
   * 비서 정리」 사유를 남기고, 커밋 뒤 주인에게 「다시 연결해 주세요」 알림을 보낸다(WP-1170) — 주인은 비서가 왜 멈췄는지 모른 채 남았다.
   */
  public void revoke(Long callerId, Long agentUserId) {
    UserResponse agent = assertAgent(agentUserId);
    int affected = repo.revokeActive(agentUserId);
    Long ownerId = AgentUsernames.ownerIdOf(agent.username());
    boolean othersPersonal = ownerId != null && !ownerId.equals(callerId);
    if (affected > 0 && othersPersonal) {
      auditLogService.log(
          callerId,
          resolveUsername(callerId),
          "AGENT_OAUTH_TOKEN_REVOKED",
          "ai_agent_credential",
          String.valueOf(agentUserId),
          "개인 비서 정리 — 주인이 아닌 사람이 개인 비서 AI 연결 회수: " + agent.username(),
          null,
          null,
          "SUCCESS",
          null,
          Map.of(
              "agent_user_id", String.valueOf(agentUserId),
              "agentUsername", agent.username(),
              "owner_user_id", String.valueOf(ownerId),
              "reason", "개인 비서 정리"));
      Long tenantId = TenantContext.get();
      if (tenantId != null && callerId != null) {
        publisher.publishEvent(
            new PersonalAssistantCredentialRevokedEvent(tenantId, ownerId, callerId));
      }
    } else if (affected > 0) {
      auditLogService.log(
          callerId,
          resolveUsername(callerId),
          "AGENT_OAUTH_TOKEN_REVOKED",
          "ai_agent_credential",
          String.valueOf(agentUserId),
          "AGENT 프로바이더 자격증명 회수: " + agent.username(),
          null,
          null,
          "SUCCESS",
          null,
          Map.of("agent_user_id", String.valueOf(agentUserId), "agentUsername", agent.username()));
    }
  }

  /** 관리자 GET — 메타만, 평문 없음. 없으면 404. */
  @Transactional(readOnly = true)
  public OAuthTokenMetaResponse getActiveMeta(Long agentUserId) {
    assertAgent(agentUserId);
    AiAgentCredentialRow row =
        repo.findActive(agentUserId).orElseThrow(OAuthTokenNotFoundException::new);
    return toMeta(row);
  }

  /** AGENT 활성 자격증명 메타 — 없으면 empty (throw 없이 조회하려는 개인 비서 상태 화면 등에서 사용). 평문/암호문 미포함. */
  @Transactional(readOnly = true)
  public Optional<OAuthTokenMetaResponse> findActiveMetaIfPresent(Long agentUserId) {
    return repo.findActive(agentUserId).map(this::toMeta);
  }

  /**
   * 여러 AGENT 의 활성 자격증명 id·provider 를 한 번에(WP-1253 — runner desired 의 claude 버전, WP-1296·1297 —
   * login 버전은 provider 가 템플릿 계정과 같을 때만). 없는 AGENT 는 빠진다. 평문/암호문 미포함.
   */
  @Transactional(readOnly = true)
  public Map<Long, ActiveCredentialRef> findActiveRefs(Collection<Long> agentUserIds) {
    return repo.findActiveRefsByUsers(agentUserIds);
  }

  /**
   * 서버(기본 실행 방식)가 부를 수 있는 활성 자격증명만(없으면 empty) — 로그인 정보 계정(genia·chatgpt)은 그 프로그램 안에서만 쓰여 서버가 실행할 수
   * 없으므로 「연결 없음」으로 본다(WP-1296·1297). 비서 해석·공용 비서 상태·반복 작업 후보가 이 판정 하나를 쓴다. 평문/암호문은 다루지 않는다.
   */
  @Transactional(readOnly = true)
  public Optional<AiAgentCredentialRow> findServerUsableActive(Long agentUserId) {
    return repo.findActive(agentUserId).filter(r -> AgentProviders.isServerUsable(r.provider()));
  }

  /** {@link #findServerUsableActive} 의 여러 AGENT 판 — 서버가 부를 수 있는 활성 계정이 있는 AGENT id 만(한 쿼리). */
  @Transactional(readOnly = true)
  public Set<Long> findServerUsableAgentIds(Collection<Long> agentUserIds) {
    Set<Long> out = new HashSet<>();
    repo.findActiveRefsByUsers(agentUserIds)
        .forEach(
            (id, ref) -> {
              if (AgentProviders.isServerUsable(ref.provider())) out.add(id);
            });
    return out;
  }

  /** 활성 자격증명의 provider — 없으면 empty(실행 방식 변경 때 맞는 계정인지 볼 때). */
  @Transactional(readOnly = true)
  public Optional<String> findActiveProvider(Long agentUserId) {
    return repo.findActive(agentUserId).map(r -> AgentProviders.normalize(r.provider()));
  }

  /**
   * AGENT 본인 — 평문 자격증명 반환. last_used_at 갱신(실제 LLM 호출 redeem 경로 전용 — ai-agent 의 GET
   * /users/me/provider-credential 에서만 사용). 없으면 404. provider='anthropic'이면 token, 'opencode'이면
   * payload(복호화된 provider config JSON)에 채워진다. model 은 assistant_config.model(없으면 null).
   */
  public ProviderCredentialRedeemResponse redeemSelf(Long agentUserId) {
    assertAgent(agentUserId);
    AiAgentCredentialRow row =
        repo.findActive(agentUserId).orElseThrow(OAuthTokenNotFoundException::new);
    ProviderCredentialRedeemResponse result = toRedeemResponse(agentUserId, row);
    repo.touchLastUsed(row.id());
    return result;
  }

  /**
   * AGENT 활성 자격증명 평문 조회 — last_used_at 갱신 없음. 모델 목록 조회(GET .../models)처럼 실제 LLM 호출이 아닌 메타/탐색성 경로에서
   * 사용한다. redeemSelf 와 응답 형태는 동일하되 "사용"으로 집계되지 않는다.
   */
  @Transactional(readOnly = true)
  public ProviderCredentialRedeemResponse decryptActivePayload(Long agentUserId) {
    return decryptPayload(requireActiveRow(agentUserId));
  }

  /**
   * AGENT 활성 자격증명 행 — 복호화하지 않는다(암호문만 담긴다). provider 로 먼저 가른 뒤 필요할 때만 {@link #decryptPayload} 로 푸는
   * 경로(모델 목록)가 한 번만 읽게 한다. AGENT 가 아니면 400, 없으면 404.
   */
  @Transactional(readOnly = true)
  public AiAgentCredentialRow requireActiveRow(Long agentUserId) {
    assertAgent(agentUserId);
    return repo.findActive(agentUserId).orElseThrow(OAuthTokenNotFoundException::new);
  }

  /**
   * {@link #requireActiveRow} 로 읽은 행을 평문으로 — {@link #decryptActivePayload} 와 같은 응답, last_used_at 갱신
   * 없음.
   */
  @Transactional(readOnly = true)
  public ProviderCredentialRedeemResponse decryptPayload(AiAgentCredentialRow row) {
    return toRedeemResponse(row.userId(), row);
  }

  /**
   * runner 에 넘길 활성 자격증명 원문(WP-1253) — id(=runner 쪽 Secret 버전)·provider·복호화한 원문. last_used_at 은 갱신하지
   * 않는다(실제 LLM 호출이 아니라 Pod 에 옮겨 담는 것). 없으면 empty. 원문은 응답으로만 나가고 로그·예외에 싣지 않는다.
   */
  @Transactional(readOnly = true)
  public Optional<ActiveProviderSecret> findActiveSecret(Long agentUserId) {
    return repo.findActive(agentUserId)
        .map(
            row ->
                new ActiveProviderSecret(
                    row.id(),
                    row.provider(),
                    encryptionService.decrypt(row.encryptedToken()),
                    row.workspaceId()));
  }

  /**
   * runner 의 login-info 로 넘길 활성 연결(WP-1296·1297·1410) — 연결 행을 한 번 읽고 한 번 복호화한다. genia·chatgpt 는
   * {@link #findActiveSecret} 와 같다(version = 연결 id). OpenCode 는 원문 JSON 에 「연결에 지정한 모델」({@code
   * defaultModel})을 더하고, version 은 {@link #podLoginVersions} 와 같은 함수({@link
   * #opencodeLoginVersion})로 같은 행에서 계산한다 — runner 는 desired 의 참조 version 과 이 응답의 version(Secret
   * 어노테이션)을 비교하므로 둘이 다르면 매 회차 다시 받는다. last_used_at 은 갱신하지 않는다(Pod 로 옮겨 담는 것이지 실제 호출이 아니다). 없으면
   * empty.
   */
  @Transactional(readOnly = true)
  public Optional<ActiveProviderSecret> findPodLoginSecret(long agentUserId) {
    return findActiveSecret(agentUserId).map(sec -> toPodLoginSecret(agentUserId, sec));
  }

  /**
   * 원문 하나를 runner 의 login-info 모양으로 바꾼다(WP-1410·1448) — 활성 연결({@link #findPodLoginSecret})과 AI 가 묶인
   * 계정 (WP-1448 {@link PodAccountSource})이 같은 함수를 쓰게 한 곳에 둔다. genia·chatgpt 는 그대로(version = 받은 id).
   * OpenCode 는 원문 JSON 에 그 AI 의 지정 모델({@code assistant_config.model})로 {@code defaultModel} 을 더하고,
   * version 은 {@link #opencodeLoginVersion}(받은 id + 그 원문)이다 — 같은 계정을 여러 AI 가 써도 AI 마다 모델이 달라 버전이 다를
   * 수 있다.
   *
   * @param agentUserId 원문을 받을 AI(지정 모델을 읽는다)
   * @param raw 복호화한 원문과 그 버전(활성 연결이면 연결 id, 계정이면 secret_version)
   */
  @Transactional(readOnly = true)
  public ActiveProviderSecret toPodLoginSecret(long agentUserId, ActiveProviderSecret raw) {
    if (!AgentProviders.OPENCODE.equals(raw.provider())) return raw;
    String model = configRepo.find(agentUserId).map(ConfigRow::model).orElse(null);
    String payload = withDefaultModel(raw.plaintext(), model);
    return new ActiveProviderSecret(
        opencodeLoginVersion(raw.id(), payload), raw.provider(), payload, raw.workspaceId());
  }

  /**
   * 여러 AI 의 runner login version 을 한 번에(WP-1296·1297·1410 — runner desired). {@link
   * #findPodLoginSecret} 의 version 과 같은 값이다 — genia·chatgpt 는 연결 id, OpenCode 는 Pod 에 넘길 원문으로 계산한
   * 해시. 호출자는 Pod 로 로그인 정보를 넘길 AI 의 활성 연결 참조만 넘긴다. OpenCode 연결 행·지정 모델은 각각 한 쿼리로 읽는다. 한 AI 의 원문을 읽지
   * 못하면 그 AI 만 빠진다(로그인 정보 없음과 같다) — 이 위치의 다른 AI 목록은 나가야 하므로.
   */
  @Transactional(readOnly = true)
  public Map<Long, Long> podLoginVersions(Map<Long, ActiveCredentialRef> refs) {
    Map<Long, Long> out = new HashMap<>();
    List<Long> opencodeIds = new ArrayList<>();
    refs.forEach(
        (agentId, ref) -> {
          if (AgentProviders.OPENCODE.equals(ref.provider())) opencodeIds.add(agentId);
          else out.put(agentId, ref.id());
        });
    if (opencodeIds.isEmpty()) return out;
    Map<Long, AiAgentCredentialRow> rows =
        repo.findActiveByUsersAndProvider(opencodeIds, AgentProviders.OPENCODE);
    Map<Long, String> models = configRepo.findModels(rows.keySet());
    rows.forEach(
        (id, row) -> {
          try {
            String plaintext = encryptionService.decrypt(row.encryptedToken());
            out.put(
                id, opencodeLoginVersion(row.id(), withDefaultModel(plaintext, models.get(id))));
          } catch (RuntimeException e) {
            log.warn("OpenCode 연결 원문을 읽지 못해 login version 을 뺍니다: agentUserId={}", id);
          }
        });
    return out;
  }

  /** OpenCode login version — 계산식은 {@link OpencodeLoginInfo#version}(묶인 계정 경로와 같은 함수). */
  static long opencodeLoginVersion(long credentialId, String payload) {
    return OpencodeLoginInfo.version(credentialId, payload);
  }

  /**
   * 원문에 {@code defaultModel} 을 더한다 — {@link OpencodeLoginInfo#withDefaultModel}(묶인 계정 경로와 같은 함수).
   */
  private String withDefaultModel(String plaintext, String model) {
    return OpencodeLoginInfo.withDefaultModel(objectMapper, plaintext, model);
  }

  /**
   * 활성 연결이 OpenAI 호환인데 그 providerId 가 Pod 가 받는 꼴이 아닌가(WP-1410) — 등록 검증({@link
   * #isPodSafeProviderId})이 생기기 전에 저장된 옛 연결과, 기본 방식에서 등록한 뒤 OpenCode 템플릿으로 바꾼 연결 대비. 켜기 확인이 409 로
   * 막는 데 쓴다. 활성 연결이 없거나 opencode 가 아니면 false. JSON 이 아닌 원문도 true(Pod 가 받지 못한다).
   */
  @Transactional(readOnly = true)
  public boolean hasPodUnsafeOpencodeProviderId(long agentUserId) {
    // 복호화·키 설정 오류는 잡지 않는다 — 「다시 연결」로 잘못 안내하지 않고 서버 오류로 드러나게.
    return repo.findActive(agentUserId)
        .filter(r -> AgentProviders.OPENCODE.equals(r.provider()))
        .map(row -> isPodUnsafeOpencodePayload(encryptionService.decrypt(row.encryptedToken())))
        .orElse(false);
  }

  /**
   * OpenAI 호환 원문(provider config JSON)의 providerId 가 Pod 가 받는 꼴이 아닌가 — 활성 연결과 묶인 AI 계정(WP-1448)의 켜기
   * 확인이 같은 판정을 쓰게 한 곳에 둔다. JSON 이 아니면 Pod 가 받지 못하므로 true.
   */
  public boolean isPodUnsafeOpencodePayload(String plaintext) {
    try {
      return !isPodSafeProviderId(objectMapper.readTree(plaintext).get("providerId"));
    } catch (JacksonException e) {
      return true;
    }
  }

  /**
   * JSON 의 providerId 가 OpenCode Pod 가 받는 꼴인가(WP-1410) — 문자열이어야 하고, 꼴 규칙은 {@link
   * AgentProviders#isPodSafeProviderId} 한 곳(AI 계정 목록과 같이 쓴다).
   */
  private static boolean isPodSafeProviderId(JsonNode providerId) {
    return providerId != null
        && providerId.isString()
        && AgentProviders.isPodSafeProviderId(providerId.asString(""));
  }

  /**
   * 활성 자격증명 원문 — toString 에 원문을 싣지 않는다. id 는 runner 쪽 Secret 버전이다(OpenCode 는 {@link
   * #opencodeLoginVersion}). workspaceId(WP-1496)는 Anthropic 워크스페이스 ID(선택) — 없거나 다른 provider 면
   * null.
   */
  public record ActiveProviderSecret(
      long id, String provider, String plaintext, String workspaceId) {

    @Override
    public String toString() {
      return "ActiveProviderSecret[id=" + id + ", provider=" + provider + "]";
    }
  }

  /**
   * ai-agent 에 넘길 응답. 로그인 정보(genia·chatgpt)는 그 프로그램 안에서만 쓰는 값이라 Claude 토큰으로 넘기지 않는다 — 「연결
   * 없음」(404)으로 본다(WP-1296·1297). 그 밖은 opencode 가 아니면 anthropic.
   */
  private ProviderCredentialRedeemResponse toRedeemResponse(
      Long agentUserId, AiAgentCredentialRow row) {
    if (AgentProviders.isLogin(row.provider())) throw new OAuthTokenNotFoundException();
    String plaintext = encryptionService.decrypt(row.encryptedToken());
    String model = configRepo.find(agentUserId).map(ConfigRow::model).orElse(null);
    return "opencode".equals(row.provider())
        ? new ProviderCredentialRedeemResponse(
            "opencode", null, plaintext, model, row.label(), null)
        : new ProviderCredentialRedeemResponse(
            "anthropic", plaintext, null, model, row.label(), row.workspaceId());
  }

  /**
   * 모델 이미지 입력 수동 지정 갱신(WP-250) — 등록 후 모델만 바꾸거나 지금 모델의 지정을 고칠 때(비서 설정 변경). 활성 opencode 자격증명의
   * provider config 에서 vision 만 {@code {model: true|false}} 로 바꾸거나(이전 모델 키는 지운다 — 지금 모델만 의미가 있다)
   * 지운다(null = 자동 감지). 같은 행을 그 자리에서 다시 암호화해 쓴다 — 재등록(register)처럼 회수·새 행·감사 로그·추천 모델 초기화를 일으키지 않고,
   * providerId·options(apiKey 포함)는 값 그대로 둔다.
   *
   * @param model 지정을 걸 모델("providerId/modelId", 저장 키와 같은 형식)
   * @param vision boolean 또는 null(자동). 그 밖은 400
   */
  public void updateModelVision(Long agentUserId, String model, JsonNode vision) {
    boolean auto = vision == null || vision.isNull();
    if (!auto && !vision.isBoolean()) {
      throw new InvalidProviderCredentialException("vision 은 true/false 또는 null(자동 감지)이어야 합니다");
    }
    AiAgentCredentialRow row = repo.findActive(agentUserId).orElse(null);
    if (row == null || !"opencode".equals(row.provider())) {
      if (auto) return; // 지정할 것이 없다(Claude 연결은 늘 이미지를 본다)
      throw new InvalidProviderCredentialException("이미지 입력 지정은 OpenAI 호환 연결에만 할 수 있습니다");
    }
    if (!auto && (model == null || model.isBlank())) {
      throw new InvalidProviderCredentialException("이미지 입력을 지정할 모델이 없습니다");
    }
    ObjectNode payload;
    try {
      payload = (ObjectNode) readPayload(row);
    } catch (JacksonException | ClassCastException e) {
      throw new IllegalStateException("저장된 provider config 를 읽을 수 없습니다", e);
    }
    if (auto) {
      if (!payload.has("vision")) return;
      payload.remove("vision");
    } else {
      ObjectNode perModel = objectMapper.createObjectNode();
      perModel.put(model, vision.booleanValue());
      payload.set("vision", perModel);
    }
    try {
      repo.updateEncryptedToken(
          row.id(), encryptionService.encrypt(objectMapper.writeValueAsString(payload)));
    } catch (JacksonException e) {
      throw new IllegalStateException("provider config 를 저장할 수 없습니다", e);
    }
  }

  /**
   * 지금 모델의 이미지 입력 수동 지정(WP-250) — 비서 설정 화면이 초깃값으로 보여 준다. 모델별 맵이면 그 모델 키, 전 모델 공통 boolean 이면 그 값,
   * 지정이 없거나 opencode 연결이 아니면 null(자동 감지). ai-agent manualVision 과 같은 읽기 규칙(키는
   * "providerId/modelId").
   */
  @Transactional(readOnly = true)
  public Boolean findModelVision(Long agentUserId, String model) {
    return repo.findActive(agentUserId)
        .filter(r -> "opencode".equals(r.provider()))
        .map(r -> readVision(r, model))
        .orElse(null);
  }

  private Boolean readVision(AiAgentCredentialRow row, String model) {
    try {
      JsonNode v = readPayload(row).get("vision");
      if (v == null || v.isNull()) return null;
      if (v.isBoolean()) return v.booleanValue();
      JsonNode m = model == null ? null : v.get(model);
      return m != null && m.isBoolean() ? m.booleanValue() : null;
    } catch (Exception e) {
      return null; // 상태 조회는 best-effort — 파싱 실패로 화면 전체를 깨뜨리지 않는다(extractBaseUrl 과 같은 규칙).
    }
  }

  /**
   * 저장된 추천 모델을 새 연결에서도 쓸 수 있는가(WP-139). 추천 모델은 provider 형식에 묶인다(Anthropic id ↔ opencode
   * "providerId/model").
   *
   * <ul>
   *   <li>provider 계열이 바뀌었거나 이전 연결이 없으면(회수 뒤 재등록 등 — 저장값이 어느 연결용인지 모름) 쓸 수 없다.
   *   <li>anthropic → anthropic(토큰 갱신)은 모델 id 공간이 같아 그대로 쓴다.
   *   <li>opencode → opencode 는 저장값의 "providerId/" 접두가 새 연결의 providerId 와 같을 때만 쓴다(API 키 교체 등). 접두가
   *       없거나 다르면 새 연결의 provider 가 모르는 모델이다.
   * </ul>
   *
   * <p>한계: 같은 providerId 로 baseURL 만 바꾼 경우 새 서버에 그 모델이 없을 수도 있지만 등록 시점엔 알 수 없다(비서 모델도 같은 조건) — 이
   * 경우는 사용자 선택을 지킨다.
   */
  private boolean suggestionModelUsable(
      Long agentUserId, Optional<String> previousProvider, String provider, String providerId) {
    if (!previousProvider.equals(Optional.of(AgentProviders.normalize(provider)))) return false;
    if (!"opencode".equals(provider)) return true;
    String saved = configRepo.find(agentUserId).map(ConfigRow::suggestionModel).orElse(null);
    return saved == null || saved.startsWith(providerId + "/");
  }

  /**
   * provider config JSON 검증 — providerId·options.baseURL·options.apiKey 필수. baseURL 은 등록 후 GET
   * .../models 프로브에서 적용되는 것과 동일한 ModelBaseUrlGuard(https·공인 주소, 운영자 허용 목록 예외 — WP-596) 를 등록 시점에도
   * 통과해야 한다 — 그렇지 않으면 등록은 성공하나 모델 목록 조회가 매번 400 으로 실패하는 비일관 상태가 된다. 실패 시 400.
   *
   * <p>WP-1448: AI 계정 목록(AgentAccountService)도 OpenAI 호환 계정을 등록·교체할 때 이 검증을 그대로 쓴다(복사하지 않는다) — 계정
   * 목록은 작업 공간(Pod) AI 만 쓰므로 계정 API·이관 백필은 늘 {@code podBound=true} 로 부른다. 기존 연결 등록 다리만 연결 등록과 같은
   * 값({@link AgentAccountFitPolicy#deliversToPod})을 넘긴다 — 등록이 받아들인 연결을 다리가 400 으로 깨지 않게.
   *
   * @param podBound 실행 템플릿이 이 연결을 OpenCode Pod 로 넘기는가 — 그때만 providerId 를 Pod 가 받는 꼴로 좁힌다(WP-1410)
   * @return 검증된 providerId(추천 모델 유지 판단용)
   */
  public String validateOpencodePayload(String plaintextSecret, boolean podBound) {
    JsonNode node;
    try {
      node = objectMapper.readTree(plaintextSecret);
    } catch (Exception e) {
      throw new InvalidProviderCredentialException("opencode provider config 는 올바른 JSON 이어야 합니다");
    }
    if (!node.hasNonNull("providerId")) {
      throw new InvalidProviderCredentialException("opencode provider config 에 providerId 가 필요합니다");
    }
    // WP-1410: Pod 로 넘어가는 연결만 Pod 가 받는 꼴(영문·숫자·. _ -)로 — 다른 글자면 Pod 가 칸을 띄우지 않는다(켜졌는데 일하지 않는
    // 상태). 기본(서버) 방식의 연결은 예전처럼 받는다. 나중에 OpenCode 템플릿으로 바꾸면 켜기 확인(409)이 막는다.
    JsonNode providerId = node.get("providerId");
    if (podBound && !isPodSafeProviderId(providerId)) {
      throw new InvalidProviderCredentialException(
          "opencode provider config 의 providerId 는 영문·숫자와 . _ - 만 쓸 수 있습니다");
    }
    JsonNode options = node.get("options");
    if (options == null || !options.hasNonNull("baseURL") || !options.hasNonNull("apiKey")) {
      throw new InvalidProviderCredentialException(
          "opencode provider config 에 options.baseURL/options.apiKey 가 필요합니다");
    }
    urlGuard.validate(options.get("baseURL").asString(""));
    validateVision(node.get("vision"));
    return node.get("providerId").asString("");
  }

  /**
   * 모델 이미지 입력 수동 설정(WP-250) 검증 — 없음/null(자동 감지), boolean(전 모델 공통), 모든 값이 boolean 인 객체(모델 id →
   * boolean)만 허용한다. ai-agent(manualVision)는 boolean 이 아닌 값을 조용히 무시하므로, 오타("yes" 등)가 "설정했는데 안 먹는"
   * 상태로 저장되지 않게 등록 시점에 막는다.
   */
  private void validateVision(JsonNode vision) {
    if (vision == null || vision.isNull() || vision.isBoolean()) {
      return;
    }
    if (vision.isObject() && vision.properties().stream().allMatch(e -> e.getValue().isBoolean())) {
      return;
    }
    throw new InvalidProviderCredentialException("vision 은 true/false 또는 모델별 true/false 여야 합니다");
  }

  /**
   * row → 메타 응답. opencode 는 복호화 후 payload 에서 options.baseURL 을 추출(실패 시 null), anthropic 은 null. 로그인
   * 정보는 계정 이메일(account)만 꺼낸다(best-effort, WP-1296·1297) — 토큰은 싣지 않는다.
   */
  private OAuthTokenMetaResponse toMeta(AiAgentCredentialRow row) {
    String baseUrl = "opencode".equals(row.provider()) ? extractBaseUrl(row) : null;
    String account = AgentProviders.isLogin(row.provider()) ? extractAccount(row) : null;
    return new OAuthTokenMetaResponse(
        row.id(),
        row.provider(),
        baseUrl,
        account,
        row.label(),
        row.createdAt(),
        row.lastUsedAt(),
        row.loginSource(),
        row.loginEmail(),
        row.loginExpiresAt());
  }

  /**
   * 로그인 만료 원문(ISO-8601) → Instant(WP-2174). 오프셋(Z 포함)이 없으면 400 — 없는 시간대를 임의로 해석해 만료 시각을 어긋나게 저장하지
   * 않는다. 비어 있으면 null(만료 없음).
   */
  private static Instant parseLoginExpiresAt(String raw) {
    if (raw == null || raw.isBlank()) return null;
    try {
      return OffsetDateTime.parse(raw.trim()).toInstant();
    } catch (DateTimeParseException e) {
      throw new InvalidProviderCredentialException(
          "geniaLogin.expiresAt 은 오프셋이 있는 ISO-8601 시각이어야 합니다");
    }
  }

  /**
   * Instant → login_expires_at(TIMESTAMP, 타임존 없음)의 LocalDateTime — 서버 기본 시간대로 변환해 기록한다. 응답 복원도 같은
   * 시간대로 왕복하므로 오프셋 손실 없이 제자리로 돌아온다.
   */
  private static LocalDateTime toLoginLocalDateTime(Instant instant) {
    return instant == null ? null : LocalDateTime.ofInstant(instant, ZoneId.systemDefault());
  }

  private String extractAccount(AiAgentCredentialRow row) {
    try {
      return LoginInfoNormalizer.accountEmail(
          row.provider(), encryptionService.decrypt(row.encryptedToken()));
    } catch (Exception e) {
      return null; // 복호화 실패도 메타 표시를 깨뜨리지 않는다.
    }
  }

  private String extractBaseUrl(AiAgentCredentialRow row) {
    try {
      JsonNode options = readPayload(row).get("options");
      return options != null && options.hasNonNull("baseURL")
          ? options.get("baseURL").asString("")
          : null;
    } catch (Exception e) {
      return null; // 메타 조회는 best-effort — 파싱 실패로 전체 응답을 깨뜨리지 않는다.
    }
  }

  /**
   * 저장된 자격증명을 복호화해 JSON 으로 읽는다(opencode provider config). 파싱 실패 처리는 호출자마다 다르다(best-effort 조회·저장
   * 거절).
   */
  private JsonNode readPayload(AiAgentCredentialRow row) throws JacksonException {
    return objectMapper.readTree(encryptionService.decrypt(row.encryptedToken()));
  }

  private UserResponse assertAgent(Long userId) {
    UserResponse user =
        userRepository.findById(userId).orElseThrow(() -> UserNotFoundException.ofId(userId));
    if (!UserKind.isAgent(user.kind())) throw new KeyTargetMustBeAgentException();
    return user;
  }

  private String resolveUsername(Long userId) {
    if (userId == null) return null; // 시스템 정리(호출자 모름) — 조회하지 않는다.
    return userRepository.findById(userId).map(UserResponse::username).orElse(null);
  }
}
