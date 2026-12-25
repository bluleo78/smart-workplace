package com.workplace.auth;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_API_TOKEN;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.IssueUserTokenRequest;
import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.dto.UserApiTokenIssueResponse;
import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.service.AuthService;
import com.workplace.auth.service.UserApiTokenService;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserService;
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
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestTemplate;

/**
 * WP-3521 — 비밀번호 변경·로그아웃으로 끊긴 로그인의 access 토큰으로는 개인 API 토큰(PAT)을 만들 수 없다. 겹쳐도 마찬가지다. 동시 실행이 커밋을 봐야
 * 하므로 테스트 트랜잭션을 두지 않고, 만든 행은 끝에 지운다.
 */
class UserApiTokenEndedSessionTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private UserApiTokenService tokenService;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PlatformTransactionManager txManager;

  @Autowired
  @Qualifier("loginAuditExecutor")
  private Executor loginAuditExecutor;

  @LocalServerPort private int port;

  private final RestTemplate rest = new RestTemplateBuilder().build();

  private TestFixtures.LoginableHuman user;

  @BeforeEach
  void seed() {
    user = TestFixtures.createLoginableHuman(baseDsl, passwordEncoder.encode(PASSWORD));
    // 발급은 활성 워크스페이스가 있어야 하므로 워크스페이스 1 소속을 준다.
    callInTenant(1L, () -> withMembership(user.id()));
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    AsyncPools.awaitIdle(loginAuditExecutor);
    // 감사 로그는 테넌트 RLS 라 워크스페이스 1 행과 테넌트 없는 행을 따로 지운다.
    cleanupInTenant(
        1L, () -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    inGlobal(() -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    baseDsl.deleteFrom(USER_API_TOKEN).where(USER_API_TOKEN.USER_ID.eq(user.id())).execute();
    baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.eq(user.id())).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(user.id())).execute();
  }

  /** 비밀번호를 바꾸기 전에 받은 access 토큰으로는 발급할 수 없다. */
  @Test
  void afterPasswordChange_oldAccessTokenIsRejected() {
    String access = login().accessToken();
    changePassword();

    assertRejected(issueViaHttp(access));
    assertThat(tokenRows()).isZero();
  }

  /** 로그아웃한 로그인의 access 토큰으로는 발급할 수 없다. */
  @Test
  void afterLogout_accessTokenIsRejected() {
    String access = login().accessToken();
    logout(access);

    assertRejected(issueViaHttp(access));
    assertThat(tokenRows()).isZero();
  }

  /** 살아 있는 로그인은 그대로 발급한다. */
  @Test
  void liveSession_issues() {
    assertThat(issueViaHttp(login().accessToken()).getStatusCode()).isEqualTo(HttpStatus.OK);
    assertThat(tokenRows()).isEqualTo(1);
  }

  /** 비밀번호를 바꾼 본인 브라우저는 재발급된 refresh 로 받은 새 access 토큰으로 발급한다. */
  @Test
  void afterPasswordChange_reissuedSessionIssues() {
    login();
    // 웹 요청처럼 워크스페이스 컨텍스트에서 바꿔야 재발급 토큰에 워크스페이스가 실린다.
    String reissued = callInTenant(1L, this::changePassword);

    assertThat(issueViaHttp(authService.refresh(reissued).accessToken()).getStatusCode())
        .isEqualTo(HttpStatus.OK);
  }

  /** 정상 갱신 뒤 아직 만료 전인 앞 access 토큰은 같은 세션이 살아 있으므로 된다. */
  @Test
  void afterRefresh_previousAccessTokenStillIssues() {
    AuthService.LoginResult first = login();
    authService.refresh(first.refreshToken());

    assertThat(issueViaHttp(first.accessToken()).getStatusCode()).isEqualTo(HttpStatus.OK);
  }

  /** 다른 기기의 로그아웃은 이 로그인을 막지 않는다. */
  @Test
  void otherDeviceLogout_doesNotBlock() {
    String access = login().accessToken();
    logout(login().accessToken());

    assertThat(issueViaHttp(access).getStatusCode()).isEqualTo(HttpStatus.OK);
  }

  /** 비밀번호 변경이 커밋하기 전에 온 발급은 기다렸다가 거절된다. */
  @Test
  void passwordChangeInFlight_thenIssue_isRejected() throws Exception {
    UUID sessionId = sessionIdOf(login().accessToken());

    Object result = RowLockWaits.race(txManager, 1L, this::changePassword, () -> issue(sessionId));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertThat(tokenRows()).isZero();
  }

  /** 로그아웃이 커밋하기 전에 온 발급은 기다렸다가 거절된다. */
  @Test
  void logoutInFlight_thenIssue_isRejected() throws Exception {
    String access = login().accessToken();
    UUID sessionId = sessionIdOf(access);

    Object result = RowLockWaits.race(txManager, 1L, () -> logout(access), () -> issue(sessionId));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertThat(tokenRows()).isZero();
  }

  /** 발급이 커밋하기 전에 온 비밀번호 변경은 기다린다. 살아 있던 로그인이 만든 PAT 는 그대로 둔다. */
  @Test
  void issueInFlight_thenPasswordChange_waits() throws Exception {
    UUID sessionId = sessionIdOf(login().accessToken());

    Object result = RowLockWaits.race(txManager, 1L, () -> issue(sessionId), this::changePassword);

    assertThat(result).isInstanceOf(String.class);
    assertThat(tokenRows()).isEqualTo(1);
  }

  private AuthService.LoginResult login() {
    return authService.login(new LoginRequest(user.username(), PASSWORD));
  }

  private UUID sessionIdOf(String accessToken) {
    return jwt.getSessionIdFromToken(accessToken);
  }

  /** 비밀번호를 바꿔 모든 세션을 끊고, 바꾼 브라우저가 이어 쓸 새 refresh 토큰을 돌려준다. */
  private String changePassword() {
    return userService.changePassword(
        user.id(), PASSWORD, NEW_PASSWORD, AuthDetails.PASSWORD, null);
  }

  /** 그 access 토큰의 로그인 세션을 로그아웃한다. */
  private void logout(String accessToken) {
    authService.logout(user.id(), sessionIdOf(accessToken), null, null);
  }

  private UserApiTokenIssueResponse issue(UUID sessionId) {
    return tokenService.issue(user.id(), sessionId, new IssueUserTokenRequest("t", null));
  }

  /** 끝난 세션 거절 — 401 과 안내 문구(다른 이유의 401 과 가른다). */
  private void assertRejected(ResponseEntity<String> res) {
    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    assertThat(res.getBody()).contains("종료된 로그인 세션입니다");
  }

  /** 실제 access 토큰을 실어 발급 API 를 부른다 — 4xx 도 예외 대신 응답으로 돌려준다. */
  private ResponseEntity<String> issueViaHttp(String accessToken) {
    HttpHeaders headers = new HttpHeaders();
    headers.setBearerAuth(accessToken);
    headers.setContentType(MediaType.APPLICATION_JSON);
    try {
      return rest.postForEntity(
          "http://localhost:" + port + "/api/v1/users/me/api-tokens",
          new HttpEntity<>("{\"name\":\"t\"}", headers),
          String.class);
    } catch (HttpStatusCodeException e) {
      return ResponseEntity.status(e.getStatusCode()).body(e.getResponseBodyAsString());
    }
  }

  /** 이 사용자의 PAT 행 수. */
  private int tokenRows() {
    return baseDsl.fetchCount(USER_API_TOKEN, USER_API_TOKEN.USER_ID.eq(user.id()));
  }
}
