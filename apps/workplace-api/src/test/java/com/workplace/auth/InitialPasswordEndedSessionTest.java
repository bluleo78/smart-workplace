package com.workplace.auth;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.LOGIN_ATTEMPTS;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.dto.TokenResponse;
import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.repository.RefreshTokenRepository;
import com.workplace.auth.service.AuthService;
import com.workplace.auth.service.AuthService.SsoSession;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.exception.CurrentPasswordMismatchException;
import com.workplace.user.repository.UserRepository;
import com.workplace.user.service.UserService;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.restclient.RestTemplateBuilder;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestTemplate;

/**
 * WP-3542 — 로그아웃으로 끊긴 SSO 로그인의 access 토큰으로는 SSO 전용 계정의 최초 비밀번호를 정할 수 없다. 실제 HTTP 요청이 커밋을 봐야 하므로 테스트
 * 트랜잭션을 두지 않고, 만든 행은 끝에 지운다.
 */
class InitialPasswordEndedSessionTest extends IntegrationTestBase {

  private static final String NEW_PASSWORD = "Password456";

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private UserRepository userRepository;
  @Autowired private RefreshTokenRepository refreshTokenRepository;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PlatformTransactionManager txManager;

  @Autowired
  @Qualifier("loginAuditExecutor")
  private Executor loginAuditExecutor;

  @LocalServerPort private int port;

  private final RestTemplate rest = new RestTemplateBuilder().build();

  private TestFixtures.LoginableHuman user;

  /** SSO 로그인 한 번 — access 토큰과 갱신에 쓸 refresh 토큰. */
  private record SsoLogin(String accessToken, String refreshToken) {}

  @BeforeEach
  void seed() {
    // 비밀번호 없는(SSO 전용) 사용자. 비밀번호 설정 API 는 user:write:self 가 필요해 워크스페이스 1 의 USER 역할을 준다.
    user = TestFixtures.createLoginableHuman(baseDsl, null);
    callInTenant(
        1L,
        () -> {
          TestFixtures.grantRole(baseDsl, user.id(), "USER");
          return withMembership(user.id());
        });
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    AsyncPools.awaitIdle(loginAuditExecutor);
    // 감사 로그는 테넌트 RLS 라 워크스페이스 1 행과 테넌트 없는 행을 따로 지운다.
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute();
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(user.id())).execute();
        });
    inGlobal(() -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.eq(user.id())).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(user.id())).execute();
  }

  /** 로그아웃한 SSO 로그인의 access 토큰으로는 최초 설정이 거절되고 아무것도 남지 않는다. */
  @Test
  void afterLogout_initialPasswordIsRejected() {
    String access = ssoAccess().accessToken();
    logout(access);

    ResponseEntity<String> res = setViaHttp(access);

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    assertThat(res.getBody()).contains("종료된 로그인 세션입니다");
    assertThat(userRepository.hasPassword(user.id())).isFalse();
    assertThat(passwordSetAudits()).isZero();
  }

  /** 살아 있는 SSO 로그인은 그대로 정하고, 그 비밀번호로 로그인할 수 있다. */
  @Test
  void liveSsoSession_setsInitialPassword() {
    assertThat(setViaHttp(ssoAccess().accessToken()).getStatusCode())
        .isEqualTo(HttpStatus.NO_CONTENT);

    assertThat(userRepository.hasPassword(user.id())).isTrue();
    assertThat(passwordSetAudits()).isEqualTo(1);
    assertThat(authService.login(new LoginRequest(user.username(), NEW_PASSWORD)).accessToken())
        .isNotBlank();
  }

  /** 다른 기기의 로그아웃은 이 로그인을 막지 않는다. */
  @Test
  void otherDeviceLogout_doesNotBlock() {
    String access = ssoAccess().accessToken();
    logout(ssoAccess().accessToken());

    assertThat(setViaHttp(access).getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
    assertThat(userRepository.hasPassword(user.id())).isTrue();
  }

  /** 정상 갱신 뒤 아직 만료 전인 앞 access 토큰은 같은 세션이 살아 있으므로 된다. */
  @Test
  void afterRefresh_previousAccessTokenStillSets() {
    SsoLogin first = ssoAccess();
    authService.refresh(first.refreshToken());

    assertThat(setViaHttp(first.accessToken()).getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
    assertThat(userRepository.hasPassword(user.id())).isTrue();
  }

  /** SSO 로 로그인한 것이 아니면(PAT·비밀번호 세션) 최초 설정은 지금처럼 거절한다. */
  @Test
  void nonSsoAuth_isStillRejected() {
    for (String authMethod : new String[] {null, AuthDetails.PASSWORD}) {
      assertThatThrownBy(
              () -> userService.changePassword(user.id(), null, NEW_PASSWORD, authMethod, null))
          .isInstanceOf(IllegalArgumentException.class);
    }
    assertThat(userRepository.hasPassword(user.id())).isFalse();
  }

  /** 로그아웃 커밋 직전에 온 최초 설정은 기다렸다가 401 로 거절되고 비밀번호가 남지 않는다. */
  @Test
  void logoutInFlight_thenInitialPassword_isRejected() throws Exception {
    String access = ssoAccess().accessToken();

    Object result =
        RowLockWaits.race(txManager, 1L, () -> logout(access), () -> setViaService(access));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertThat(userRepository.hasPassword(user.id())).isFalse();
  }

  /** 최초 설정 커밋 직전에 온 로그아웃은 교착 없이 기다렸다가 끝나고, 정한 비밀번호는 남는다. */
  @Test
  void initialPasswordInFlight_thenLogout_waits() throws Exception {
    String access = ssoAccess().accessToken();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> setViaService(access),
            () -> {
              logout(access);
              return null;
            });

    assertThat(result).isNull();
    assertThat(userRepository.hasPassword(user.id())).isTrue();
  }

  /** 두 SSO 로그인이 동시에 최초 설정하면 나중 것은 거절되고, 먼저 정한 비밀번호를 덮거나 로그인 실패로 세지 않는다. */
  @Test
  void twoInitialPasswords_secondDoesNotOverwrite() throws Exception {
    String first = ssoAccess().accessToken();
    String second = ssoAccess().accessToken();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> setViaService(first),
            () ->
                userService.changePassword(
                    user.id(),
                    null,
                    "Another789",
                    AuthDetails.SSO,
                    jwt.getSessionIdFromToken(second)));

    assertThat(result)
        .isInstanceOfSatisfying(
            CurrentPasswordMismatchException.class,
            e -> assertThat(e).hasMessageContaining("비밀번호가 이미 설정되어 있습니다"));
    String stored = userRepository.findPasswordById(user.id()).orElseThrow();
    assertThat(passwordEncoder.matches(NEW_PASSWORD, stored)).isTrue();
    assertThat(baseDsl.fetchExists(LOGIN_ATTEMPTS, LOGIN_ATTEMPTS.USERNAME.eq(user.username())))
        .isFalse();
  }

  /** 이미 정한 뒤 낡은 「비밀번호 설정」 화면에서 또 보내면 새로고침을 안내하고, 여러 번 보내도 로그인 실패로 세거나 비밀번호를 덮지 않는다. */
  @Test
  void initialPasswordAgain_isRejectedWithoutCountingFailures() {
    String staleTab = ssoAccess().accessToken();
    assertThat(setViaHttp(ssoAccess().accessToken()).getStatusCode())
        .isEqualTo(HttpStatus.NO_CONTENT);

    // 로그인 잠금 기준(5회)을 넘겨 보낸다.
    for (int i = 0; i < 6; i++) {
      ResponseEntity<String> res = setViaHttp(staleTab);
      assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
      assertThat(res.getBody()).contains("비밀번호가 이미 설정되어 있습니다");
    }

    assertThat(baseDsl.fetchExists(LOGIN_ATTEMPTS, LOGIN_ATTEMPTS.USERNAME.eq(user.username())))
        .isFalse();
    assertThat(passwordSetAudits()).isEqualTo(1);
    assertThat(authService.login(new LoginRequest(user.username(), NEW_PASSWORD)).accessToken())
        .isNotBlank();
  }

  /** 최초 설정이 커밋 전일 때 같은 세션의 토큰 갱신은 세션 잠금만 기다렸다가 성공한다(교착하지 않는다). */
  @Test
  void initialPasswordInFlight_thenRefresh_doesNotDeadlock() throws Exception {
    SsoLogin login = ssoAccess();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> setViaService(login.accessToken()),
            () -> authService.refresh(login.refreshToken()));

    assertThat(result).isInstanceOf(TokenResponse.class);
    assertThat(userRepository.hasPassword(user.id())).isTrue();
  }

  /** 최초 설정이 잡는 사용자 행 잠금은 토큰 행 INSERT 의 FK 검사(키 공유 잠금)를 막지 않는다 — 막으면 세션을 쥔 갱신과 교착한다. */
  @Test
  void userRowLock_allowsTokenInsert() throws Exception {
    var account = userRepository.findById(user.id()).orElseThrow();

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () ->
                assertThat(
                        userRepository.updatePassword(
                            user.id(), null, passwordEncoder.encode(NEW_PASSWORD)))
                    .isTrue(),
            () -> authService.issueSsoSession(account, List.of()));

    assertThat(result).isInstanceOf(SsoSession.class);
  }

  /** 서비스로 직접 SSO 최초 설정을 한다 — 겹침 테스트가 한 트랜잭션 안에서 커밋 전에 멈출 수 있게 HTTP 를 거치지 않는다. */
  private String setViaService(String accessToken) {
    return userService.changePassword(
        user.id(), null, NEW_PASSWORD, AuthDetails.SSO, jwt.getSessionIdFromToken(accessToken));
  }

  /** SSO 로그인 세션을 열고 그 세션의 access 토큰을 만든다. 워크스페이스 1 의 SSO 설정을 바꾸지 않으려고 access 토큰은 직접 만든다. */
  private SsoLogin ssoAccess() {
    var account = userRepository.findById(user.id()).orElseThrow();
    String refreshToken = authService.issueSsoSession(account, List.of()).refreshToken();
    UUID familyId =
        refreshTokenRepository
            .findFamilyIdByTokenHash(CapabilityTokens.sha256Hex(refreshToken))
            .orElseThrow();
    String access =
        jwt.generateAccessToken(user.id(), user.username(), 1L, AuthDetails.SSO, familyId);
    return new SsoLogin(access, refreshToken);
  }

  /** 그 access 토큰의 로그인 세션을 로그아웃한다. */
  private void logout(String accessToken) {
    authService.logout(user.id(), jwt.getSessionIdFromToken(accessToken), null, null);
  }

  /** 실제 access 토큰을 실어 비밀번호 설정 API 를 부른다 — 4xx 도 예외 대신 응답으로 돌려준다. */
  private ResponseEntity<String> setViaHttp(String accessToken) {
    HttpHeaders headers = new HttpHeaders();
    headers.setBearerAuth(accessToken);
    headers.setContentType(MediaType.APPLICATION_JSON);
    try {
      return rest.exchange(
          "http://localhost:" + port + "/api/v1/users/me/password",
          HttpMethod.PUT,
          new HttpEntity<>("{\"newPassword\":\"" + NEW_PASSWORD + "\"}", headers),
          String.class);
    } catch (HttpStatusCodeException e) {
      return ResponseEntity.status(e.getStatusCode()).body(e.getResponseBodyAsString());
    }
  }

  /** 워크스페이스 1 에 남은 이 사용자의 비밀번호 설정 감사 행 수. */
  private int passwordSetAudits() {
    AsyncPools.awaitIdle(loginAuditExecutor);
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG.USER_ID.eq(user.id()).and(AUDIT_LOG.ACTION_TYPE.eq("PASSWORD_SET"))));
  }
}
