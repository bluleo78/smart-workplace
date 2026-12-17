package com.workplace.auth.service;

import com.workplace.auth.dto.AssistantStatusResponse;
import com.workplace.auth.dto.GeniaLoginMeta;
import com.workplace.auth.dto.OAuthTokenMetaResponse;
import com.workplace.auth.dto.UpdateAssistantSettingsRequest;
import com.workplace.auth.outbound.PersonalAssistantDisabled;
import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.repository.AssistantConfigRepository;
import com.workplace.auth.repository.AssistantConfigRepository.ConfigRow;
import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.PersonNames;
import com.workplace.role.repository.RoleRepository;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 로그인한 본인의 개인 비서 self-service. 토큰 등록 시 per-user 개인 AGENT 를 자동 프로비저닝하고 FK 로 연결하며, 설정 변경/상태 조회/해제를 본인
 * 권한으로 수행한다. 토큰 평문/암호문은 어디서도 노출하지 않는다.
 */
@Service
@RequiredArgsConstructor
@Transactional
public class PersonalAssistantService {

  private final PersonalAssistantRepository personalRepo;
  private final AssistantConfigRepository configRepo;
  private final AiAgentCredentialService credentialService;
  private final AiAgentCredentialRepository credentialRepo;
  private final UserRepository userRepository;
  private final MembershipRepository membershipRepository;
  private final RoleRepository roleRepository;
  private final AssistantSettingsWriter settingsWriter;
  private final SuggestionModelPolicy suggestionModelPolicy;
  private final AssistantLimitWaitService limitWaitService;
  private final ApplicationEventPublisher publisher;

  /**
   * 자격증명 등록/교체 — 개인 AGENT 가 없으면 자동 생성한 뒤 active 자격증명을 등록(기존 active 는 자동 revoke).
   * provider='opencode' 이면 model 이 필수(credentialService.register 가 검증 + assistant_config.model 함께
   * upsert). workspaceId(WP-1496)는 Anthropic 워크스페이스 ID(선택) — 검증·등록 확인은 credentialService 가 한다.
   *
   * <p>geniaLogin(WP-2174)은 Gen:iA 로그인 메타(선택) — 웹이 로그인 성공 응답에서 받은 이메일·만료일을 등록 PUT 에 실어 오면 자격증명 행에
   * 기록하고, 없으면(다른 provider 재등록) NULL 로 씻는다.
   */
  public void registerCredential(
      long callerId,
      String provider,
      String plaintextSecret,
      String label,
      String model,
      String workspaceId,
      GeniaLoginMeta geniaLogin) {
    long agentId = ensurePersonalAgent(callerId);
    credentialService.register(
        callerId, agentId, provider, plaintextSecret, label, model, workspaceId, geniaLogin);
  }

  /** 로그인 메타 없는 등록(WP-2174, geniaLogin=null) — 기존 호출부·테스트가 그대로 쓴다. */
  public void registerCredential(
      long callerId,
      String provider,
      String plaintextSecret,
      String label,
      String model,
      String workspaceId) {
    registerCredential(callerId, provider, plaintextSecret, label, model, workspaceId, null);
  }

  /** 워크스페이스 ID 를 지정하지 않는 등록(WP-1496, workspaceId=null) — 테스트 등 워크스페이스 ID 를 받지 않는 호출이 쓴다. */
  public void registerCredential(
      long callerId, String provider, String plaintextSecret, String label, String model) {
    registerCredential(callerId, provider, plaintextSecret, label, model, null);
  }

  /** 부분 설정 변경(WP-139) — 요청에 있는 필드만 바꾼다. 비서 미설정이면 예외. */
  public void updateSettings(long callerId, UpdateAssistantSettingsRequest req) {
    long agentId =
        personalRepo
            .findAgentId(callerId)
            .orElseThrow(() -> new IllegalStateException("개인 비서가 설정되지 않았습니다."));
    settingsWriter.apply(agentId, req);
  }

  /**
   * 개인 비서 표시 이름 변경 — 본인(callerId)의 비서만. 비서 미설정이면 예외. email/username 은 보존.
   *
   * <p>WP-638: 이름은 사람 이름과 같은 규칙으로 다듬고(앞뒤 공백·제로폭 제거, 비거나 제어 문자면 400), 이 워크스페이스의 다른 구성원(사람·공용 AI)과 같은
   * 이름(대소문자 무시)은 거절한다 — 관리자·동료 이름으로 꾸민 비서가 화면에 섞여 사칭처럼 보이지 않게. 다른 사람의 개인 비서는 서로에게 보이지 않으므로 기본 이름
   * 「개인 비서」가 겹쳐도 막지 않는다.
   */
  public void updateName(long callerId, String name) {
    long agentId =
        personalRepo
            .findAgentId(callerId)
            .orElseThrow(() -> new IllegalStateException("개인 비서가 설정되지 않았습니다."));
    String normalized = PersonNames.normalize(name);
    if (userRepository.existsMemberNameIgnoreCase(TenantContext.require(), normalized, agentId)) {
      throw new IllegalArgumentException("다른 구성원과 같은 이름은 쓸 수 없습니다.");
    }
    userRepository.updateName(agentId, normalized);
  }

  /**
   * 개인 비서 해제 — active 토큰을 revoke 하고 FK 를 null 로 끊는다(AGENT row 는 보존). 그 비서가 돌리던 반복은 더 실행될 수 없으므로
   * {@link PersonalAssistantDisabled} 로 issue 모듈에 알려 같은 트랜잭션에서 거둔다(WP-1190).
   */
  public void disable(long callerId) {
    personalRepo
        .findAgentId(callerId)
        .ifPresent(
            agentId -> {
              credentialService.revoke(callerId, agentId);
              personalRepo.setAgentId(callerId, null);
              publisher.publishEvent(new PersonalAssistantDisabled(agentId));
            });
  }

  /** 개인 비서 상태 — FK 가 있으면 configured=true. 토큰이 없는(해제된) 경우에도 throw 없이 토큰 필드만 null 로 둔다. */
  @Transactional(readOnly = true)
  public AssistantStatusResponse getStatus(long callerId) {
    var agentOpt = personalRepo.findAgentId(callerId);
    if (agentOpt.isEmpty()) {
      return new AssistantStatusResponse(
          false, null, null, null, null, null, null, null, null, null, null, null, null, null,
          null);
    }
    long agentId = agentOpt.get();

    ConfigRow c = configRepo.find(agentId).orElse(new ConfigRow(null, null, null, null));
    String model = c.model() != null ? c.model() : AssistantDefaults.MODEL;
    String depth = c.thinkingDepth() != null ? c.thinkingDepth() : AssistantDefaults.THINKING_DEPTH;

    // 방어적 토큰 메타: throwing 한 getActiveMeta 대신 non-throwing 조회 — FK 만 있고 토큰이 revoke 된 경우 null.
    Optional<OAuthTokenMetaResponse> metaOpt = credentialService.findActiveMetaIfPresent(agentId);
    String label = metaOpt.map(OAuthTokenMetaResponse::label).orElse(null);
    var lastUsedAt = metaOpt.map(OAuthTokenMetaResponse::lastUsedAt).orElse(null);
    String provider = metaOpt.map(OAuthTokenMetaResponse::provider).orElse(null);
    String baseUrl = metaOpt.map(OAuthTokenMetaResponse::baseUrl).orElse(null);
    // WP-2174: Gen:iA 로그인 메타 병합 — 연결됨 화면이 로그인 출처·이메일·만료일을 그대로 읽는다(직접 붙인 연결은 셋 다 null).
    String loginSource = metaOpt.map(OAuthTokenMetaResponse::loginSource).orElse(null);
    String loginEmail = metaOpt.map(OAuthTokenMetaResponse::loginEmail).orElse(null);
    // 만료 시각은 ISO-8601(UTC) 문자열로 — login_expires_at(timestamptz) 를 OffsetDateTime 으로 읽어
    // 출력은 Instant 표기라 다른 Instant 필드(tokenLastUsedAt 등)와 같은 꼴이 된다(WP-2174 리뷰 후속).
    String loginExpiresAt =
        metaOpt
            .flatMap(m -> Optional.ofNullable(m.loginExpiresAt()))
            .map(Instant::toString)
            .orElse(null);

    // 비서 표시 이름 — 프로필 화면 프리필/표시용.
    String name = userRepository.findById(agentId).map(u -> u.name()).orElse(null);

    // WP-139: 자동일 때 실제로 쓸 모델 — 토큰 메타가 있을 때만(연결 없음이면 null).
    String suggestionModelAuto =
        suggestionModelPolicy.autoModel(metaOpt.isPresent(), provider, model);
    // WP-2108: 서버가 부를 수 있는 활성 자격이 사용 한도 대기 중이면 풀리는 시각(웹 「한도 대기」 배지) — 없으면 null.
    var limitWaitUntil = limitWaitService.activeUntilForAgent(agentId).orElse(null);
    return new AssistantStatusResponse(
        true,
        label,
        lastUsedAt,
        model,
        depth,
        name,
        provider,
        baseUrl,
        c.suggestionModel(),
        suggestionModelAuto,
        credentialService.findModelVision(agentId, model),
        limitWaitUntil,
        loginSource,
        loginEmail,
        loginExpiresAt);
  }

  /**
   * WP-2175: 개인 비서의 Gen:iA 로그인 만료 판정값 — 홈 비서 호출 실패를 「로그인 만료」로 안내하는지 고르는 데 쓴다.
   *
   * <p>{@code login_source='genia'} 자격이 있고 {@code login_expires_at} 이 있을 때만 만들어진다(그 밖에는 빈 값). 만료
   * 시각은 암호문이 아닌 평문 칸만 읽는다.
   *
   * @param credentialId 판정 근거가 된 자격({@code ai_agent_credential.id}) — 실패한 턴이 이 자격으로 돈 것이 맞는지 가리는 데
   *     쓴다
   * @param expiresAt 로그인 accessToken 만료 시각(평문 {@code login_expires_at})
   * @param expired 그 시각이 {@code now} 와 같거나 지났는지
   */
  public record GeniaLoginExpiry(long credentialId, Instant expiresAt, boolean expired) {}

  /**
   * caller 의 개인 비서가 쓰는 Gen:iA 로그인 만료 상태(WP-2175) — 홈 비서 실패를 일반 실패 대신 「로그인 만료」로 안내하는 판정에 쓴다.
   *
   * <p>{@link #getStatus} 가 읽는 그 자격 행의 평문 칸({@code login_source}·{@code login_expires_at})만 읽는다 —
   * 암호문 ({@code encrypted_token})은 복호화하지 않는다(설계 제약 §3). 출처가 genia 가 아니거나 만료 시각이 없으면 empty — 만료가 아닌
   * 인증 실패(OpenAI 호환 키 오류 등)를 「로그인 만료」로 부르지 않기 위해서다.
   *
   * <p>자격 id 를 함께 돌려주는 것은 실패한 턴이 <b>바로 이 자격</b>으로 돈 것인지 가리는 데 쓴다(WP-2175 리뷰) — caller 가 공용 비서나 다른
   * 비서로 호출하다 실패하면 그 실패는 로그인 만료가 아니다.
   */
  @Transactional(readOnly = true)
  public Optional<GeniaLoginExpiry> geniaLoginExpiry(long userId, Instant now) {
    return personalRepo
        .findAgentId(userId)
        .flatMap(credentialRepo::findActive)
        .filter(row -> AgentProviders.GENIA.equals(row.loginSource()))
        .filter(row -> row.loginExpiresAt() != null)
        .map(
            row ->
                new GeniaLoginExpiry(
                    row.id(), row.loginExpiresAt(), !row.loginExpiresAt().isAfter(now)));
  }

  /**
   * caller 의 개인 AGENT 를 보장 — 없으면 생성 후 FK 연결, 있으면 재사용. 생성된/기존 AGENT id 반환.
   *
   * <p>disable() 은 FK 를 NULL 로 비우되 개인 AGENT row 는 보존한다. 그래서 FK 만으로는 "해제 후 재등록" 을 가려낼 수 없다 — 이 경우
   * 결정적 username 으로 기존 AGENT 를 찾아 재사용해야 unique 충돌(500)을 피한다.
   */
  private long ensurePersonalAgent(long callerId) {
    Optional<Long> linked = personalRepo.findAgentId(callerId);
    if (linked.isPresent()) {
      return linked.get();
    }
    String username = com.workplace.user.dto.AgentUsernames.PERSONAL_ASSISTANT_PREFIX + callerId;
    long agentId =
        userRepository
            .findByUsername(username)
            .map(u -> u.id())
            .orElseGet(
                () -> {
                  long newId =
                      userRepository.createPersonalAssistantAgent(
                          username, "assistant.u" + callerId + "@workplace.local");
                  // 신규 개인비서를 현재 active 테넌트에 귀속(콜백 RLS 컨텍스트 해석용).
                  Long tenantId = TenantContext.get();
                  if (tenantId == null) {
                    throw new IllegalStateException("개인비서 생성에는 active 테넌트 컨텍스트가 필요합니다.");
                  }
                  membershipRepository.create(newId, tenantId, "ACTIVE");
                  // #278: 개인 비서는 생성 시 기본 AGENT 역할을 받아 이슈챗 등 on-behalf 호출이 권한 게이트를 통과한다.
                  // user_role.tenant_id 는 요청 tx 의 GUC(active 테넌트)로 자동 충전된다. 역할은 테넌트별로 시드돼 있다.
                  roleRepository
                      .findByName("AGENT")
                      .ifPresent(role -> userRepository.addRole(newId, role.id()));
                  return newId;
                });
    personalRepo.setAgentId(callerId, agentId);
    return agentId;
  }
}
