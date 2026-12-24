package com.workplace.auth.sso;

import static com.workplace.jooq.Tables.TENANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.service.AuthService;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/** amr=sso 세션은 SSO 켜진 워크스페이스만 선택·전환·갱신할 수 있다. 비밀번호 세션은 영향 없음. */
@Transactional
class SsoSessionConstraintTest extends SsoIntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired AuthService authService;
  @Autowired UserRepository userRepository;
  @Autowired MembershipRepository membershipRepository;
  @Autowired JwtTokenProvider jwt;

  long userId;
  long ssoA;
  long ssoB;
  long plain;

  @BeforeEach
  void seed() {
    userId = SsoTestData.user(dsl, SsoTestData.uniqueEmail("hong"), null);
    ssoA = SsoTestData.tenant(dsl, true);
    ssoB = SsoTestData.tenant(dsl, true);
    plain = SsoTestData.tenant(dsl, false);
    SsoTestData.member(dsl, userId, ssoA);
    SsoTestData.member(dsl, userId, ssoB);
    SsoTestData.member(dsl, userId, plain);
  }

  private UsernamePasswordAuthenticationToken ssoAuth() {
    return SsoTestData.auth(userId, AuthDetails.SSO);
  }

  @Test
  void ssoMemberships_filtersDisabledTenants() throws Exception {
    mvc.perform(get("/api/v1/auth/memberships").with(authentication(ssoAuth())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(2))
        .andExpect(jsonPath("$[?(@.tenantId == " + plain + ")]").isEmpty());
  }

  /** 실제 JwtAuthenticationFilter 경로 — Bearer JWT 의 amr 클레임이 details 로 전달되는지 검증(WP-48). */
  @Test
  void realFilter_ssoBearerToken_appliesWorkspaceConstraint() throws Exception {
    String username = userRepository.findById(userId).orElseThrow().username();
    String bearer = "Bearer " + jwt.generateAccessToken(userId, username, null, AuthDetails.SSO);

    mvc.perform(get("/api/v1/auth/memberships").header("Authorization", bearer))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(2))
        .andExpect(jsonPath("$[?(@.tenantId == " + plain + ")]").isEmpty());
    mvc.perform(
            post("/api/v1/auth/select-tenant")
                .header("Authorization", bearer)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"tenantId\":" + plain + "}"))
        .andExpect(status().isForbidden());
    mvc.perform(
            post("/api/v1/auth/select-tenant")
                .header("Authorization", bearer)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"tenantId\":" + ssoA + "}"))
        .andExpect(status().isOk());
  }

  @Test
  void passwordMemberships_unchanged() throws Exception {
    // 비밀번호 로그인 브라우저 세션 — JWT 필터는 amr 없는 토큰에도 PASSWORD details 를 붙인다.
    var pw = SsoTestData.auth(userId, AuthDetails.PASSWORD);
    mvc.perform(get("/api/v1/auth/memberships").with(authentication(pw)))
        .andExpect(jsonPath("$.length()").value(3));
  }

  @Test
  void ssoSelectTenant_disabledTenantForbidden_enabledOk() throws Exception {
    mvc.perform(
            post("/api/v1/auth/select-tenant")
                .with(authentication(ssoAuth()))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"tenantId\":" + plain + "}"))
        .andExpect(status().isForbidden());
    mvc.perform(
            post("/api/v1/auth/select-tenant")
                .with(authentication(ssoAuth()))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"tenantId\":" + ssoA + "}"))
        .andExpect(status().isOk());
  }

  @Test
  void selectTenant_keepsAmrInIssuedTokens() {
    var token = authService.selectTenant(userId, ssoA, AuthDetails.SSO, null);
    assertThat(jwt.getAuthMethodFromToken(token.accessToken())).isEqualTo("sso");
    assertThat(jwt.getAuthMethodFromToken(token.refreshToken())).isEqualTo("sso");
  }

  /**
   * 쓰던 워크스페이스(ssoA)가 SSO 를 끄면 SSO 세션은 그곳을 더 쓸 수 없다 — 로그아웃 대신 SSO 켜진 남은 워크스페이스(ssoB)로 이어 간다(amr 유지).
   * 비밀번호 세션은 영향 없이 ssoA 그대로.
   */
  @Test
  void refresh_afterSsoDisabled_ssoSessionMovesToRemainingSsoTenant() {
    var sso = authService.selectTenant(userId, ssoA, AuthDetails.SSO, null);
    var pw = authService.selectTenant(userId, ssoA, null, null);
    dsl.update(TENANT).set(TENANT.SSO_ENABLED, false).where(TENANT.ID.eq(ssoA)).execute();

    var ssoRotated = authService.refresh(sso.refreshToken());
    assertThat(jwt.getTenantIdFromToken(ssoRotated.accessToken())).isEqualTo(ssoB);
    assertThat(jwt.getTenantIdFromToken(ssoRotated.refreshToken())).isEqualTo(ssoB);
    assertThat(jwt.getAuthMethodFromToken(ssoRotated.refreshToken())).isEqualTo("sso");

    var pwRotated = authService.refresh(pw.refreshToken());
    assertThat(jwt.getTenantIdFromToken(pwRotated.accessToken())).isEqualTo(ssoA);
  }

  /** SSO 켜진 워크스페이스가 하나도 남지 않으면 SSO 세션은 tenant-less 로 발급된다(예외로 끊지 않는다). */
  @Test
  void refresh_afterSsoDisabledEverywhere_ssoSessionGoesTenantless() {
    var sso = authService.selectTenant(userId, ssoA, AuthDetails.SSO, null);
    dsl.update(TENANT).set(TENANT.SSO_ENABLED, false).where(TENANT.ID.in(ssoA, ssoB)).execute();

    var ssoRotated = authService.refresh(sso.refreshToken());
    assertThat(jwt.getTenantIdFromToken(ssoRotated.accessToken())).isNull();
    assertThat(jwt.getTenantIdFromToken(ssoRotated.refreshToken())).isNull();
    assertThat(jwt.getAuthMethodFromToken(ssoRotated.refreshToken())).isEqualTo("sso");
  }

  /**
   * WP-341 후속: 쓰던 워크스페이스가 삭제되면 refresh 는 로그인과 같은 규칙으로 대체 테넌트를 고른다 — SSO 세션은 SSO 켜진 곳만 후보라 남은 SSO
   * 워크스페이스(ssoB) 하나로 이어 가고 amr 도 유지한다. 같은 상황의 비밀번호 세션은 후보가 2개(ssoB·plain)라 tenant-less.
   */
  @Test
  void refresh_afterTenantDeleted_ssoSessionFallsBackToRemainingSsoTenant() {
    var sso = authService.selectTenant(userId, ssoA, AuthDetails.SSO, null);
    var pw = authService.selectTenant(userId, ssoA, null, null);
    dsl.update(TENANT).set(TENANT.STATUS, "DELETED").where(TENANT.ID.eq(ssoA)).execute();

    var ssoRotated = authService.refresh(sso.refreshToken());
    assertThat(jwt.getTenantIdFromToken(ssoRotated.accessToken())).isEqualTo(ssoB);
    assertThat(jwt.getTenantIdFromToken(ssoRotated.refreshToken())).isEqualTo(ssoB);
    assertThat(jwt.getAuthMethodFromToken(ssoRotated.refreshToken())).isEqualTo("sso");

    var pwRotated = authService.refresh(pw.refreshToken());
    assertThat(jwt.getTenantIdFromToken(pwRotated.accessToken())).isNull();
    assertThat(jwt.getTenantIdFromToken(pwRotated.refreshToken())).isNull();
  }

  /**
   * 남은 후보가 SSO 꺼진 워크스페이스(plain) 하나뿐이면 SSO 세션은 그곳으로 넘어가지 않고 tenant-less 가 된다 — 대체 선택이 SSO 세션에
   * findActiveSsoEnabledByUser 를 쓴다는 것을 직접 고정한다(findActiveByUser 로 바뀌는 회귀 방지). 같은 상황의 비밀번호 세션은
   * plain 으로 이어 간다.
   */
  @Test
  void refresh_afterTenantDeleted_ssoSessionGoesTenantlessWhenOnlySsoDisabledTenantRemains() {
    var sso = authService.selectTenant(userId, ssoA, AuthDetails.SSO, null);
    var pw = authService.selectTenant(userId, ssoA, null, null);
    dsl.update(TENANT).set(TENANT.STATUS, "DELETED").where(TENANT.ID.in(ssoA, ssoB)).execute();

    var ssoRotated = authService.refresh(sso.refreshToken());
    assertThat(jwt.getTenantIdFromToken(ssoRotated.accessToken())).isNull();
    assertThat(jwt.getTenantIdFromToken(ssoRotated.refreshToken())).isNull();
    assertThat(jwt.getAuthMethodFromToken(ssoRotated.refreshToken())).isEqualTo("sso");

    var pwRotated = authService.refresh(pw.refreshToken());
    assertThat(jwt.getTenantIdFromToken(pwRotated.accessToken())).isEqualTo(plain);
    assertThat(jwt.getTenantIdFromToken(pwRotated.refreshToken())).isEqualTo(plain);
  }

  @Test
  void refresh_rotatesAndKeepsAmr() {
    var sso = authService.selectTenant(userId, ssoA, AuthDetails.SSO, null);
    var rotated = authService.refresh(sso.refreshToken());
    assertThat(jwt.getAuthMethodFromToken(rotated.refreshToken())).isEqualTo("sso");
  }

  @Test
  void issueSsoSession_autoSelectsSingleSsoTenant() {
    long solo = SsoTestData.user(dsl, SsoTestData.uniqueEmail("solo"), null);
    SsoTestData.member(dsl, solo, ssoA);
    SsoTestData.member(dsl, solo, plain);

    var session =
        authService.issueSsoSession(
            userRepository.findById(solo).orElseThrow(),
            membershipRepository.findActiveSsoEnabledByUser(solo));

    assertThat(session.tenantId()).isEqualTo(ssoA);
    assertThat(jwt.getTenantIdFromToken(session.refreshToken())).isEqualTo(ssoA);
    assertThat(jwt.getAuthMethodFromToken(session.refreshToken())).isEqualTo("sso");
  }

  @Test
  void issueSsoSession_multipleSsoTenantsIsTenantless() {
    var session =
        authService.issueSsoSession(
            userRepository.findById(userId).orElseThrow(),
            membershipRepository.findActiveSsoEnabledByUser(userId));
    assertThat(session.tenantId()).isNull();
    assertThat(jwt.getTenantIdFromToken(session.refreshToken())).isNull();
  }
}
