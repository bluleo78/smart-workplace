package com.workplace.auth.oauth;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.OAUTH_AUTHORIZATION_CODE;
import static com.workplace.jooq.Tables.OAUTH_CLIENT;
import static com.workplace.jooq.Tables.OAUTH_CONNECTION;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.oauth.dto.AuthorizeParams;
import com.workplace.auth.oauth.dto.AuthorizeRedirectResponse;
import com.workplace.auth.oauth.repository.OAuthClientRepository;
import com.workplace.auth.oauth.service.OAuthAuthorizationService;
import com.workplace.auth.service.AuthService;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserService;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.ApplicationContext;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3521 — 비밀번호 변경·로그아웃으로 끊긴 로그인의 access 토큰으로는 OAuth 앱 연결을 승인할 수 없다. 겹쳐도 마찬가지다. 동시 실행이 커밋을 봐야 하므로
 * 테스트 트랜잭션을 두지 않고, 만든 행은 끝에 지운다.
 */
class OAuthAuthorizeEndedSessionTest extends IntegrationTestBase {

  private static final long TENANT_ID = 1L;
  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";
  private static final String ENDED_MESSAGE = "종료된 로그인 세션입니다";

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private OAuthAuthorizationService authorizationService;
  @Autowired private OAuthClientRepository clients;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PlatformTransactionManager txManager;
  @Autowired private MockMvc mvc;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private ApplicationContext asyncPoolContext;

  @Autowired
  @Qualifier("loginAuditExecutor")
  private Executor loginAuditExecutor;

  @LocalServerPort private int port;

  private OAuthTestSupport oauth;
  private TestFixtures.LoginableHuman user;
  private String clientId;
  private long clientPk;

  @BeforeEach
  void seed() {
    oauth = new OAuthTestSupport(mvc, objectMapper, port);
    user = TestFixtures.createLoginableHuman(baseDsl, passwordEncoder.encode(PASSWORD));
    // 승인은 고른 워크스페이스의 ACTIVE 멤버여야 한다.
    TestFixtures.ensureActiveMember(baseDsl, user.id(), TENANT_ID);
    clientId = CapabilityTokens.generate("swc_");
    clientPk = clients.insertDcr(clientId, "Claude", List.of(OAuthTestSupport.CALLBACK)).id();
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    AsyncPools.awaitIdle(loginAuditExecutor);
    // 새 연결 알림은 승인 커밋 뒤 비동기로 들어온다 — 사용자 삭제 전에 지운다.
    OAuthTestSupport.deleteAppConnectedNotices(
        asyncPoolContext, baseDsl, this::cleanupInTenant, TENANT_ID, List.of(user.id()));
    // 감사 로그는 테넌트 RLS 라 워크스페이스 1 행과 테넌트 없는 행을 따로 지운다.
    cleanupInTenant(
        TENANT_ID,
        () -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    inGlobal(() -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.eq(user.id())).execute();
    // 연결·code·토큰은 user 삭제 CASCADE.
    baseDsl.deleteFrom(USER).where(USER.ID.eq(user.id())).execute();
    baseDsl.deleteFrom(OAUTH_CLIENT).where(OAUTH_CLIENT.ID.eq(clientPk)).execute();
  }

  /** 비밀번호를 바꾸기 전에 받은 access 토큰으로는 승인할 수 없다. */
  @Test
  void afterPasswordChange_oldAccessTokenIsRejected() {
    String access = login().accessToken();
    callInTenant(TENANT_ID, this::changePassword);

    assertRejected(approveViaHttp(access));
    assertThat(liveConnections()).isZero();
  }

  /** 로그아웃한 로그인의 access 토큰으로는 승인할 수 없다. */
  @Test
  void afterLogout_accessTokenIsRejected() {
    String access = login().accessToken();
    logout(access);

    assertRejected(approveViaHttp(access));
    assertThat(liveConnections()).isZero();
  }

  /** 살아 있는 로그인은 그대로 승인한다. */
  @Test
  void liveSession_approves() {
    ResponseEntity<String> res = approveViaHttp(login().accessToken());

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.OK);
    assertThat(OAuthTestSupport.codeOf(oauth.field(res, "redirectUrl"))).isNotBlank();
    assertThat(liveConnections()).isEqualTo(1);
  }

  /** 「거부」도 승인과 같은 API 라 끊긴 로그인이면 함께 막힌다(WP-3543). */
  @Test
  void afterLogout_denyIsRejectedToo() {
    String access = login().accessToken();
    logout(access);

    assertRejected(decideViaHttp(access, OAuthAuthorizationService.DENY));
    assertThat(liveConnections()).isZero();
  }

  /** 이미 살아 있는 연결이 있어도, 끊긴 로그인의 다시 승인은 새 code 를 만들지 않는다. */
  @Test
  void afterLogout_existingConnection_getsNoNewCode() {
    String access = login().accessToken();
    assertThat(approveViaHttp(access).getStatusCode()).isEqualTo(HttpStatus.OK);
    int before = codeRows();
    logout(access);

    assertRejected(approveViaHttp(access));
    assertThat(codeRows()).isEqualTo(before);
  }

  /** 비밀번호 변경이 커밋하기 전에 온 승인은 기다렸다가 거절된다. */
  @Test
  void passwordChangeInFlight_thenApprove_isRejected() throws Exception {
    UUID sessionId = sessionIdOf(login().accessToken());

    Object result =
        RowLockWaits.race(txManager, TENANT_ID, this::changePassword, () -> approve(sessionId));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertThat(liveConnections()).isZero();
  }

  /** 로그아웃이 커밋하기 전에 온 승인은 기다렸다가 거절된다. */
  @Test
  void logoutInFlight_thenApprove_isRejected() throws Exception {
    String access = login().accessToken();
    UUID sessionId = sessionIdOf(access);

    Object result =
        RowLockWaits.race(txManager, TENANT_ID, () -> logout(access), () -> approve(sessionId));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertThat(liveConnections()).isZero();
  }

  /** 승인이 커밋하기 전에 온 비밀번호 변경은 기다렸다가 그 연결을 끊는다 — 먼저 받은 code 로는 토큰이 나오지 않는다. */
  @Test
  void approveInFlight_thenPasswordChange_revokesConnection() throws Exception {
    UUID sessionId = sessionIdOf(login().accessToken());
    AtomicReference<String> code = new AtomicReference<>();

    Object result =
        RowLockWaits.race(
            txManager,
            TENANT_ID,
            () -> code.set(OAuthTestSupport.codeOf(approve(sessionId).redirectUrl())),
            this::changePassword);

    assertThat(result).isInstanceOf(String.class);
    assertThat(liveConnections()).isZero();
    ResponseEntity<String> exchanged = oauth.token(oauth.codeForm(code.get(), clientId));
    assertThat(exchanged.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(oauth.field(exchanged, "error")).isEqualTo("invalid_grant");
  }

  private AuthService.LoginResult login() {
    return authService.login(new LoginRequest(user.username(), PASSWORD));
  }

  private UUID sessionIdOf(String accessToken) {
    return jwt.getSessionIdFromToken(accessToken);
  }

  /** 비밀번호를 바꿔 모든 세션과 앱 연결을 끊는다. */
  private String changePassword() {
    return userService.changePassword(
        user.id(), PASSWORD, NEW_PASSWORD, AuthDetails.PASSWORD, null);
  }

  /** 그 access 토큰의 로그인 세션을 로그아웃한다. */
  private void logout(String accessToken) {
    authService.logout(user.id(), sessionIdOf(accessToken), null, null);
  }

  /** 서비스로 바로 승인한다 — 겹침 테스트용. */
  private AuthorizeRedirectResponse approve(UUID sessionId) {
    AuthorizeParams params =
        new AuthorizeParams(
            "code",
            clientId,
            OAuthTestSupport.CALLBACK,
            OAuthTestSupport.CHALLENGE,
            "S256",
            "st-1",
            OAuthTestSupport.RESOURCE,
            Set.of());
    return authorizationService.decide(
        user.id(),
        AuthDetails.PASSWORD,
        sessionId,
        params,
        TENANT_ID,
        OAuthAuthorizationService.ALLOW);
  }

  /** 실제 access 토큰을 실어 승인한다. */
  private ResponseEntity<String> approveViaHttp(String accessToken) {
    return decideViaHttp(accessToken, OAuthAuthorizationService.ALLOW);
  }

  /** 실제 access 토큰을 실어 승인 API 에 결정(승인·거부)을 보낸다. */
  private ResponseEntity<String> decideViaHttp(String accessToken, String decision) {
    Map<String, Object> body = OAuthTestSupport.decisionBody(clientId, TENANT_ID, decision);
    HttpHeaders headers = new HttpHeaders();
    headers.setBearerAuth(accessToken);
    headers.setContentType(MediaType.APPLICATION_JSON);
    return oauth.exchange(
        "/api/v1/oauth/authorize",
        HttpMethod.POST,
        new HttpEntity<>(objectMapper.writeValueAsString(body), headers));
  }

  /** 끝난 세션 거절 — 401 과 안내 문구. */
  private void assertRejected(ResponseEntity<String> res) {
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    assertThat(res.getBody()).contains(ENDED_MESSAGE);
  }

  /** 이 사용자의 살아 있는 앱 연결 수. */
  private int liveConnections() {
    return baseDsl.fetchCount(
        OAUTH_CONNECTION,
        OAUTH_CONNECTION.USER_ID.eq(user.id()).and(OAUTH_CONNECTION.REVOKED_AT.isNull()));
  }

  /** 이 사용자의 연결에 달린 인가 code 행 수. */
  private int codeRows() {
    return baseDsl.fetchCount(
        OAUTH_AUTHORIZATION_CODE,
        OAUTH_AUTHORIZATION_CODE.CONNECTION_ID.in(
            baseDsl
                .select(OAUTH_CONNECTION.ID)
                .from(OAUTH_CONNECTION)
                .where(OAUTH_CONNECTION.USER_ID.eq(user.id()))));
  }
}
