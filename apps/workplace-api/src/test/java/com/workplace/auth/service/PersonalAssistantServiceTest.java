package com.workplace.auth.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.UpdateAssistantSettingsRequest;
import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.repository.AssistantLimitWaitRepository;
import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.permission.repository.PermissionRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.tenant.repository.MembershipRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class PersonalAssistantServiceTest extends IntegrationTestBase {

  // V44 가 시드하는 기본 테넌트(id=1, ACTIVE). 개인비서 생성은 active 테넌트 컨텍스트를 요구한다.
  private static final Long TENANT_ID = 1L;

  @Autowired PersonalAssistantService service;
  @Autowired PersonalAssistantRepository personalRepo;
  @Autowired AiAgentCredentialRepository credentialRepo;
  @Autowired MembershipRepository membershipRepository;
  @Autowired PermissionRepository permissionRepository;
  @Autowired AssistantLimitWaitRepository waitRepo;
  @Autowired AssistantResolver resolver;
  @Autowired DSLContext dsl;

  private static final String TOKEN = "sk-ant-oat-" + "x".repeat(40);

  @BeforeEach
  void setTenant() {
    // 개인비서 등록은 인증된 본인 요청이라 active 테넌트가 항상 존재한다 — 테스트에서도 시뮬레이트.
    TenantContext.set(TENANT_ID);
  }

  @AfterEach
  void clearTenant() {
    // ThreadLocal 누수 방지 — 공유 스레드에 테넌트가 남으면 후속 테스트 클래스에 오염된다.
    TenantContext.clear();
  }

  @Test
  void 최초_토큰등록시_개인AGENT_자동생성_그리고_상태조회() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "내 토큰", null);

    Long agentId = personalRepo.findAgentId(human).orElseThrow();
    assertThat(credentialRepo.findActive(agentId)).isPresent();

    var status = service.getStatus(human);
    assertThat(status.configured()).isTrue();
    assertThat(status.model()).isEqualTo(AssistantDefaults.MODEL); // config 없음 → 디폴트 표시
  }

  @Test
  void 최초_개인비서_생성시_현재테넌트_멤버십_프로비저닝() {
    // 신규 개인비서(이전 FK 없음·결정적 username 미존재)는 현재 active 테넌트에 단일 멤버십을 갖는다 — 콜백 RLS 해석용.
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "내 토큰", null);

    long agentId = personalRepo.findAgentId(human).orElseThrow();
    assertThat(membershipRepository.hasActiveMembership(agentId, TENANT_ID)).isTrue();
  }

  @Test
  void 개인비서_생성시_AGENT_역할_자동부여하여_이슈챗_핵심권한_보유() {
    // #278: 개인 비서는 생성 시 기본 AGENT 역할을 받아, on-behalf 호출이 project:read·issue:write 게이트를 통과해야 한다.
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    long agentId = personalRepo.findAgentId(human).orElseThrow();

    // TenantContext=1 인 @Transactional 테스트라 GUC=1 → 에이전트의 user_role(tenant1)이 보인다.
    Set<String> codes = permissionRepository.findPermissionCodesByUserId(agentId);
    assertThat(codes).contains("project:read", "issue:write");
    // 파괴적 관리 권한은 제외(최소권한): 프로젝트 삭제·멤버관리·스키마변경.
    assertThat(codes).doesNotContain("project:manage");
  }

  @Test
  void 설정변경_후_상태에_반영() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    service.updateSettings(human, settings("claude-opus-4-8", "MAX"));

    var status = service.getStatus(human);
    assertThat(status.model()).isEqualTo("claude-opus-4-8");
    assertThat(status.thinkingDepth()).isEqualTo("MAX");
  }

  /** 대기를 거는 도우미 — 활성 자격에 until 까지 대기를 적고 자격 id 를 돌려준다. */
  private long markWait(long human, Instant until) {
    long agentId = personalRepo.findAgentId(human).orElseThrow();
    long credId = credentialRepo.findActive(agentId).orElseThrow().id();
    waitRepo.upsert(credId, agentId, until, null);
    return credId;
  }

  @Test
  void 대기중이면_limitWaitUntil_을_돌려준다() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    Instant until = Instant.now().plus(2, ChronoUnit.HOURS).truncatedTo(ChronoUnit.MILLIS);
    markWait(human, until);

    assertThat(service.getStatus(human).limitWaitUntil()).isEqualTo(until);
  }

  @Test
  void 대기가_없으면_limitWaitUntil_은_null() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);

    assertThat(service.getStatus(human).limitWaitUntil()).isNull();
  }

  @Test
  void 모델을_바꾸면_대기가_풀린다() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    markWait(human, Instant.now().plus(2, ChronoUnit.HOURS));
    assertThat(resolver.resolveOrEmpty(human)).isEmpty();

    service.updateSettings(human, settings("claude-opus-4-8", "MAX"));

    assertThat(service.getStatus(human).limitWaitUntil()).isNull();
    assertThat(resolver.resolveOrEmpty(human)).isPresent();
  }

  @Test
  void 모델이_같으면_대기는_그대로() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    service.updateSettings(human, settings("claude-opus-4-8", "MAX"));
    markWait(human, Instant.now().plus(2, ChronoUnit.HOURS));

    service.updateSettings(human, settings("claude-opus-4-8", "HIGH"));

    assertThat(service.getStatus(human).limitWaitUntil()).isNotNull();
  }

  @Test
  void 해제하면_토큰revoke_그리고_FK_null() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    Long agentId = personalRepo.findAgentId(human).orElseThrow();

    service.disable(human);

    assertThat(personalRepo.findAgentId(human)).isEmpty();
    assertThat(credentialRepo.findActive(agentId)).isEmpty();
  }

  @Test
  void 미설정이면_configured_false() {
    long human = TestFixtures.createHuman(dsl);
    assertThat(service.getStatus(human).configured()).isFalse();
  }

  /**
   * Gen:iA 로그인 메타(출처·만료 시각)를 가진 활성 자격을 가진 개인 비서를 만든다(WP-2175 만료 판정 시험용) — 웹이 로그인 성공 후 등록 PUT 에 싣는
   * 자격증명 행을 그대로 흉내낸다. loginExpiresAt 은 null 일 수 있다(login_expires_at 없는 자격 — 계약 테스트용).
   */
  private long seedGeniaCredential(long human, Instant loginExpiresAt) {
    long agent = TestFixtures.createPersonalAssistant(dsl, human);
    personalRepo.setAgentId(human, agent);
    return credentialRepo.insert(
        agent,
        "anthropic",
        "iv:ct",
        "Gen:iA",
        human,
        null,
        "genia",
        "user@genia.example",
        loginExpiresAt == null ? null : OffsetDateTime.ofInstant(loginExpiresAt, ZoneOffset.UTC));
  }

  @Test
  void 만료_시각이_지났으면_expired가_참이다() {
    // WP-2175: 홈 비서 실패를 「로그인 만료」로 바꾸는 판정값 — login_expires_at(평문 칸)이 now 보다 같거나 지나면 expired.
    // 판정 근거 자격 id 도 함께 나와야 한다(WP-2175 리뷰) — 실패한 턴이 그 자격으로 돈 것이 맞는지 가리는 데 쓴다.
    long human = TestFixtures.createHuman(dsl);
    long credentialId = seedGeniaCredential(human, Instant.now().minus(1, ChronoUnit.HOURS));

    var expiry = service.geniaLoginExpiry(human, Instant.now()).orElseThrow();

    assertThat(expiry.expired()).isTrue();
    assertThat(expiry.expiresAt()).isBefore(Instant.now());
    assertThat(expiry.credentialId()).isEqualTo(credentialId);
  }

  @Test
  void 로그인_출처가_genia가_아니면_empty다() {
    // WP-2175: 만료가 아닌 인증 실패(OpenAI 호환 키 오류 등)를 「로그인 만료」로 부르지 않게 — genia 가 아니면 판정값 자체를 만들지 않는다.
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);

    assertThat(service.geniaLoginExpiry(human, Instant.now())).isEmpty();
  }

  @Test
  void 만료_시각이_없으면_empty다() {
    // WP-2175 brief Interfaces 계약 — login_source='genia' 여도 login_expires_at 이 없으면 판정값을 만들지 않는다(만료를
    // 지어내지 않는다).
    long human = TestFixtures.createHuman(dsl);
    seedGeniaCredential(human, null);

    assertThat(service.geniaLoginExpiry(human, Instant.now())).isEmpty();
  }

  @Test
  void 이름변경_후_상태에_반영_그리고_기본이름_프리필() {
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    // 프로비저닝 직후 기본 이름은 "개인 비서" — 프로필 프리필용으로 status.name 에 노출된다.
    assertThat(service.getStatus(human).name()).isEqualTo("개인 비서");

    service.updateName(human, "나만의 비서");

    assertThat(service.getStatus(human).name()).isEqualTo("나만의 비서");
  }

  @Test
  void 이름변경은_보이지_않는_문자를_다듬고_다른_구성원과_같은_이름은_거절() {
    // WP-638 — 남의 비서 이름을 관리자·다른 구성원 이름으로 꾸며 멘션 후보에 섞이지 않게.
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t", null);
    long admin = TestFixtures.createHuman(dsl);
    dsl.update(com.workplace.jooq.Tables.USER)
        .set(com.workplace.jooq.Tables.USER.NAME, "Work Loop Admin")
        .where(com.workplace.jooq.Tables.USER.ID.eq(admin))
        .execute();
    dsl.insertInto(com.workplace.jooq.Tables.MEMBERSHIP)
        .set(com.workplace.jooq.Tables.MEMBERSHIP.USER_ID, admin)
        .set(com.workplace.jooq.Tables.MEMBERSHIP.TENANT_ID, TENANT_ID)
        .set(com.workplace.jooq.Tables.MEMBERSHIP.STATUS, "ACTIVE")
        .execute();

    service.updateName(human, "\u200B  내 비서  ");
    assertThat(service.getStatus(human).name()).isEqualTo("내 비서");

    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> service.updateName(human, " work loop admin "))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("다른 구성원과 같은 이름은 쓸 수 없습니다.");
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.updateName(human, " \u200B "))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(service.getStatus(human).name()).isEqualTo("내 비서");
  }

  @Test
  void 다른_사람의_개인비서와_같은_기본이름은_그대로_쓸_수_있다() {
    // 개인 비서는 서로에게 보이지 않으므로(WP-638) 기본 이름 「개인 비서」가 겹쳐도 막지 않는다.
    long a = TestFixtures.createHuman(dsl);
    long b = TestFixtures.createHuman(dsl);
    service.registerCredential(a, "anthropic", TOKEN, "t", null);
    service.registerCredential(b, "anthropic", TOKEN, "t", null);
    service.updateName(a, "잠깐 다른 이름");
    service.updateName(a, "개인 비서");
    assertThat(service.getStatus(a).name()).isEqualTo("개인 비서");
  }

  @Test
  void 미설정이면_이름변경_예외() {
    long human = TestFixtures.createHuman(dsl);
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.updateName(human, "x"))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void 해제후_재등록하면_기존_개인AGENT_재사용_그리고_unique충돌_없음() {
    // disable 은 FK 를 NULL 로 비우되 개인 AGENT row(결정적 username)는 보존한다.
    // 재등록 시 그 row 를 재사용해야 username unique 충돌(500) 없이 동작한다.
    long human = TestFixtures.createHuman(dsl);
    service.registerCredential(human, "anthropic", TOKEN, "t1", null);
    long first = personalRepo.findAgentId(human).orElseThrow();

    service.disable(human);
    assertThat(personalRepo.findAgentId(human)).isEmpty();

    service.registerCredential(
        human, "anthropic", TOKEN, "t2", null); // 여기서 새 AGENT 를 INSERT 하면 username 충돌
    long second = personalRepo.findAgentId(human).orElseThrow();

    assertThat(second).isEqualTo(first); // 동일 AGENT 재사용
    assertThat(credentialRepo.findActive(second)).isPresent();
  }

  /** 컨트롤러와 같은 부분 갱신 요청 — 모델·생각 깊이 두 키를 보낸 것과 같다. */
  private static UpdateAssistantSettingsRequest settings(String model, String thinkingDepth) {
    var req = new UpdateAssistantSettingsRequest();
    req.setModel(model);
    req.setThinkingDepth(thinkingDepth);
    return req;
  }
}
