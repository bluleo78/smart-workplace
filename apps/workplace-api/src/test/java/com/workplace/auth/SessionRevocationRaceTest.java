package com.workplace.auth;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.LOGIN_ATTEMPTS;
import static com.workplace.jooq.Tables.PLATFORM_USER_ROLE;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.dto.TokenResponse;
import com.workplace.auth.exception.InvalidCredentialsException;
import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.exception.RefreshTokenReuseException;
import com.workplace.auth.repository.RefreshTokenRepository;
import com.workplace.auth.service.AuthService;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.platform.dto.PlatformLoginRequest;
import com.workplace.platform.repository.PlatformRoleRepository;
import com.workplace.platform.service.PlatformAuthService;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.exception.CurrentPasswordMismatchException;
import com.workplace.user.repository.UserRepository;
import com.workplace.user.service.UserService;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-3484 — 세션의 「모두 폐기」와 겹친 토큰 갱신. 갱신이 넣은 새 refresh 토큰 행이 폐기를 빠져나가 세션이 살아남으면 안 된다. 동시 실행이 커밋을 봐야
 * 하므로 테스트 트랜잭션을 두지 않고, 만든 행은 끝에 지운다.
 *
 * <p>WP-3509 — 「모두 폐기」와 겹친 새 세션 열기(로그인·SSO·세션 없는 워크스페이스 선택)도 함께 본다.
 *
 * <p>WP-3520 — 같은 옛 비밀번호로 겹친 비밀번호 변경·최초 설정은 먼저 끝난 것만 성공한다.
 */
class SessionRevocationRaceTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";

  /** 겹친 두 변경 가운데 거절되는 쪽이 보낸 새 비밀번호. */
  private static final String OTHER_PASSWORD = "Password789";

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private RefreshTokenRepository refreshTokens;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PlatformAuthService platformAuthService;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PlatformRoleRepository platformRoleRepository;
  @Autowired private PlatformTransactionManager txManager;
  @Autowired private UserRepository userRepository;

  @Autowired
  @Qualifier("loginAuditExecutor")
  private Executor loginAuditExecutor;

  private TestFixtures.LoginableHuman user;

  @BeforeEach
  void seed() {
    user = TestFixtures.createLoginableHuman(baseDsl, passwordEncoder.encode(PASSWORD));
    platformRoleRepository.assignSuperAdmin(user.id());
    // 테넌트 쪽 로그인·비밀번호 변경을 겪는 테스트를 위해 워크스페이스 1 소속을 준다.
    callInTenant(1L, () -> withMembership(user.id()));
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    // 로그인 실패 감사는 다른 스레드가 쓴다 — 끝난 뒤에 지운다.
    AsyncPools.awaitIdle(loginAuditExecutor);
    baseDsl.deleteFrom(LOGIN_ATTEMPTS).where(LOGIN_ATTEMPTS.USERNAME.eq(user.username())).execute();
    // 감사 로그는 테넌트 RLS 라 워크스페이스 1 행과 테넌트 없는 행을 따로 지운다.
    cleanupInTenant(
        1L, () -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    inGlobal(() -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.eq(user.id())).execute();
    baseDsl
        .deleteFrom(PLATFORM_USER_ROLE)
        .where(PLATFORM_USER_ROLE.USER_ID.eq(user.id()))
        .execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(user.id())).execute();
  }

  /** 갱신이 커밋하기 전에 온 로그아웃도 갱신이 넣은 새 토큰까지 끊는다. */
  @Test
  void platformRefreshInFlight_thenLogout_leavesNoLiveToken() throws Exception {
    String refresh = platformLogin();
    platformLogin(); // 다른 기기의 세션

    RowLockWaits.race(
        txManager,
        1L,
        () -> platformAuthService.refresh(refresh),
        () -> {
          platformAuthService.logout(user.id());
          return "done";
        });

    assertThat(liveTokens()).isZero();
  }

  /** 로그아웃이 커밋하기 전에 온 갱신은 커밋된 폐기를 보고 거절된다. */
  @Test
  void platformLogoutInFlight_thenRefresh_isRejected() throws Exception {
    String refresh = platformLogin();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> platformAuthService.logout(user.id()),
            () -> platformAuthService.refresh(refresh));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertThat(liveTokens()).isZero();
  }

  /** 같은 토큰의 동시 갱신은 차례로 돌고, 뒤의 것은 grace 로 성공한다. */
  @Test
  void concurrentPlatformRefreshOfSameToken_bothSucceed() throws Exception {
    String refresh = platformLogin();

    Object second =
        RowLockWaits.race(
            txManager,
            1L,
            () -> platformAuthService.refresh(refresh),
            () -> platformAuthService.refresh(refresh));

    assertThat(second).isInstanceOf(PlatformAuthService.PlatformLoginResult.class);
    assertThat(liveTokens()).isEqualTo(2); // 두 갱신이 발급한 토큰이 모두 살아 있다
  }

  /** 갱신이 커밋하기 전에 온 비밀번호 변경은 갱신이 넣은 새 토큰까지 끊고, 재발급한 토큰만 남긴다. */
  @Test
  void refreshInFlight_thenPasswordChange_onlyReissuedSurvives() throws Exception {
    String otherDevice = login();

    Object reissued =
        RowLockWaits.race(
            txManager, 1L, () -> authService.refresh(otherDevice), this::changePassword);

    assertOnlyReissuedSurvives(reissued);
  }

  /** 비밀번호 변경이 커밋하기 전에 온 갱신은 커밋된 폐기를 보고 거절된다. */
  @Test
  void passwordChangeInFlight_thenRefresh_isRejected() throws Exception {
    String otherDevice = login();
    AtomicReference<String> reissued = new AtomicReference<>();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> reissued.set(changePassword()),
            () -> authService.refresh(otherDevice));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertOnlyReissuedSurvives(reissued.get());
  }

  /** 운영자 갱신이 커밋하기 전에 온 비밀번호 변경도 갱신이 넣은 새 토큰까지 끊는다. */
  @Test
  void platformRefreshInFlight_thenPasswordChange_onlyReissuedSurvives() throws Exception {
    String refresh = platformLogin();

    Object reissued =
        RowLockWaits.race(
            txManager, 1L, () -> platformAuthService.refresh(refresh), this::changePassword);

    assertOnlyReissuedSurvives(reissued);
  }

  /** 비밀번호 변경이 커밋하기 전에 온 운영자 갱신은 거절된다. */
  @Test
  void passwordChangeInFlight_thenPlatformRefresh_isRejected() throws Exception {
    String refresh = platformLogin();
    AtomicReference<String> reissued = new AtomicReference<>();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> reissued.set(changePassword()),
            () -> platformAuthService.refresh(refresh));

    assertThat(result).isInstanceOf(InvalidTokenException.class);
    assertOnlyReissuedSurvives(reissued.get());
  }

  /**
   * 갱신이 유효성을 확인한 직후 토큰이 만료돼도 비밀번호 변경은 그 갱신을 기다려 새 토큰까지 끊는다. 「확인 직후 만료」는 시각에 기댈 수 없어, 옛 행을 미리 만료시키고
   * 갱신이 하는 일(세션 잠금 → 새 행 저장)을 저장소로 재현한다.
   */
  @Test
  void refreshOfJustExpiredToken_thenPasswordChange_onlyReissuedSurvives() throws Exception {
    UUID familyId =
        jwt.getSessionIdFromToken(
            authService.login(new LoginRequest(user.username(), PASSWORD)).accessToken());
    baseDsl
        .update(REFRESH_TOKEN)
        .set(REFRESH_TOKEN.EXPIRES_AT, LocalDateTime.now().minusMinutes(1))
        .where(REFRESH_TOKEN.USER_ID.eq(user.id()))
        .execute();

    Object reissued =
        RowLockWaits.race(
            txManager,
            1L,
            () -> {
              refreshTokens.lockFamily(familyId);
              refreshTokens.save(
                  user.id(),
                  UUID.randomUUID().toString(),
                  LocalDateTime.now().plusDays(7),
                  familyId);
            },
            this::changePassword);

    assertOnlyReissuedSurvives(reissued);
  }

  /** 로그아웃이 커밋하기 전에 온 로그인은 기다렸다가 로그아웃 뒤에 세션을 연다(WP-3509). */
  @Test
  void logoutInFlight_thenLogin_opensAfterLogout() throws Exception {
    assertOpensAfterLogout(this::login);
  }

  /** 운영자 로그인도 진행 중인 로그아웃을 기다린다(WP-3509). */
  @Test
  void logoutInFlight_thenPlatformLogin_opensAfterLogout() throws Exception {
    assertOpensAfterLogout(this::platformLogin);
  }

  /** SSO 세션 발급도 진행 중인 로그아웃을 기다린다(WP-3509). */
  @Test
  void logoutInFlight_thenSsoSession_opensAfterLogout() throws Exception {
    UserResponse account = userRepository.findById(user.id()).orElseThrow();
    var memberships = authService.membershipsOf(user.id(), null);

    assertOpensAfterLogout(() -> authService.issueSsoSession(account, memberships));
  }

  /** 세션 표식 없는 토큰의 워크스페이스 선택은 새 세션을 여니 진행 중인 로그아웃을 기다린다(WP-3509). */
  @Test
  void logoutInFlight_thenSelectTenantWithoutSession_opensAfterLogout() throws Exception {
    assertOpensAfterLogout(
        () -> authService.selectTenant(user.id(), 1L, AuthDetails.PASSWORD, null));
  }

  /** 로그인이 커밋하기 전에 온 비밀번호 변경은 로그인이 연 세션까지 끊는다(WP-3509). */
  @Test
  void loginInFlight_thenPasswordChange_onlyReissuedSurvives() throws Exception {
    Object reissued = RowLockWaits.race(txManager, 1L, this::login, this::changePassword);

    assertOnlyReissuedSurvives(reissued);
  }

  /** 운영자 로그인이 커밋하기 전에 온 비밀번호 변경도 그 세션까지 끊는다(WP-3509). */
  @Test
  void platformLoginInFlight_thenPasswordChange_onlyReissuedSurvives() throws Exception {
    Object reissued = RowLockWaits.race(txManager, 1L, this::platformLogin, this::changePassword);

    assertOnlyReissuedSurvives(reissued);
  }

  /** 「모두 폐기」가 다른 세션의 잠금을 기다리는 동안 온 로그인은 끼어들지 못한다(WP-3509). */
  @Test
  void loginWhileLogoutWaitsForSession_doesNotSlipIn() throws Exception {
    var sessionA = authService.login(new LoginRequest(user.username(), PASSWORD));

    Raced raced =
        loginWhileRevocationWaits(
            jwt.getSessionIdFromToken(sessionA.accessToken()),
            () -> {
              platformAuthService.logout(user.id());
              return "done";
            });

    assertThat(raced.revocation()).isEqualTo("done");
    assertThat(raced.login()).isInstanceOf(String.class);
    assertThat(liveTokens()).isEqualTo(1);
    assertThat(authService.refresh((String) raced.login())).isInstanceOf(TokenResponse.class);
    assertThat(catchThrowable(() -> authService.refresh(sessionA.refreshToken())))
        .isInstanceOfAny(InvalidTokenException.class, RefreshTokenReuseException.class);
  }

  /** 비밀번호 변경이 커밋하기 전에 옛 비밀번호로 온 로그인은 거절된다 — 실패 횟수는 올리지 않고 감사는 남긴다(WP-3509). */
  @Test
  void passwordChangeInFlight_thenLogin_isRejected() throws Exception {
    AtomicReference<String> reissued = new AtomicReference<>();

    Object result =
        RowLockWaits.race(txManager, 1L, () -> reissued.set(changePassword()), this::login);

    assertRejectedAsBadPassword(result);
    assertOnlyReissuedSurvives(reissued.get());
    assertNoLoginAttempts();
    AsyncPools.awaitIdle(loginAuditExecutor); // 감사는 다른 스레드가 쓴다
    assertThat(callInTenant(1L, () -> auditCount("LOGIN_FAILED"))).isEqualTo(1);
  }

  /** 운영자 로그인도 같다(WP-3509). */
  @Test
  void passwordChangeInFlight_thenPlatformLogin_isRejected() throws Exception {
    AtomicReference<String> reissued = new AtomicReference<>();

    Object result =
        RowLockWaits.race(txManager, 1L, () -> reissued.set(changePassword()), this::platformLogin);

    assertRejectedAsBadPassword(result);
    assertOnlyReissuedSurvives(reissued.get());
    assertNoLoginAttempts();
    AsyncPools.awaitIdle(loginAuditExecutor);
    assertThat(inGlobal(() -> auditCount("PLATFORM_LOGIN_FAILED"))).isEqualTo(1);
  }

  /** 비밀번호 변경이 다른 세션의 잠금을 기다리는 동안 옛 비밀번호로 온 로그인도 거절된다(WP-3509). */
  @Test
  void loginWhilePasswordChangeWaitsForSession_isRejected() throws Exception {
    var sessionA = authService.login(new LoginRequest(user.username(), PASSWORD));

    Raced raced =
        loginWhileRevocationWaits(
            jwt.getSessionIdFromToken(sessionA.accessToken()), this::changePassword);

    assertRejectedAsBadPassword(raced.login());
    assertNoLoginAttempts(); // 검증에서 틀린 것이 아니라 잠근 뒤의 재확인이 거절했다
    assertOnlyReissuedSurvives(raced.revocation());
  }

  /** 맞는 비밀번호의 동시 로그인은 차례로 돌고 둘 다 성공한다(WP-3509). */
  @Test
  void concurrentLoginsWithCorrectPassword_bothSucceed() throws Exception {
    Object second = RowLockWaits.race(txManager, 1L, this::login, this::login);

    assertThat(second).isInstanceOf(String.class);
    assertThat(liveTokens()).isEqualTo(2);
  }

  /** 같은 옛 비밀번호의 겹친 변경은 먼저 끝난 것만 성공하고, 거절된 쪽은 성공한 쪽의 세션을 끊지 않는다(WP-3520). */
  @Test
  void passwordChangeInFlight_thenPasswordChangeWithSameOldPassword_isRejected() throws Exception {
    AtomicReference<String> reissued = new AtomicReference<>();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> reissued.set(changePassword()),
            () ->
                userService.changePassword(
                    user.id(), PASSWORD, OTHER_PASSWORD, AuthDetails.PASSWORD));

    assertThat(result).isInstanceOf(CurrentPasswordMismatchException.class);
    assertStoredPasswordIsFirst();
    assertOnlyReissuedSurvives(reissued.get());
    assertNoLoginAttempts();
    assertThat(callInTenant(1L, () -> auditCount("PASSWORD_CHANGED"))).isEqualTo(1);
    assertThat(callInTenant(1L, () -> auditCount("PASSWORD_CHANGE_FAILED"))).isEqualTo(1);
  }

  /** 겹쳐서 거절된 변경은 그전의 로그인 실패 횟수를 올리지도 지우지도 않는다(WP-3520). */
  @Test
  void rejectedConcurrentPasswordChange_keepsLoginAttempts() throws Exception {
    baseDsl
        .insertInto(LOGIN_ATTEMPTS)
        .set(LOGIN_ATTEMPTS.USERNAME, user.username())
        .set(LOGIN_ATTEMPTS.ATTEMPTS, 2)
        .set(LOGIN_ATTEMPTS.EXPIRES_AT, LocalDateTime.now().plusMinutes(15))
        .execute();
    String oldHash = userRepository.findPasswordById(user.id()).orElseThrow();

    // 다른 쪽의 변경은 UPDATE 만 흉내 낸다 — changePassword 로 부르면 성공한 쪽이 실패 횟수를 지워 거절된 쪽의 몫을 가릴 수 없다.
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () ->
                assertThat(
                        userRepository.updatePassword(
                            user.id(), oldHash, passwordEncoder.encode(OTHER_PASSWORD)))
                    .isTrue(),
            this::changePassword);

    assertThat(result).isInstanceOf(CurrentPasswordMismatchException.class);
    assertThat(
            baseDsl
                .select(LOGIN_ATTEMPTS.ATTEMPTS)
                .from(LOGIN_ATTEMPTS)
                .where(LOGIN_ATTEMPTS.USERNAME.eq(user.username()))
                .fetchOne(LOGIN_ATTEMPTS.ATTEMPTS))
        .isEqualTo(2);
  }

  /** 비밀번호가 없는(SSO 전용) 계정의 겹친 최초 설정도 먼저 끝난 것만 남는다(WP-3520). */
  @Test
  void initialPasswordSetInFlight_thenInitialSet_isRejected() throws Exception {
    baseDsl.update(USER).setNull(USER.PASSWORD).where(USER.ID.eq(user.id())).execute();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> userService.changePassword(user.id(), null, NEW_PASSWORD, AuthDetails.SSO),
            () -> userService.changePassword(user.id(), null, OTHER_PASSWORD, AuthDetails.SSO));

    assertThat(result).isInstanceOf(CurrentPasswordMismatchException.class);
    assertStoredPasswordIsFirst();
    assertThat(callInTenant(1L, () -> auditCount("PASSWORD_SET"))).isEqualTo(1);
    assertThat(callInTenant(1L, () -> auditCount("PASSWORD_CHANGE_FAILED"))).isEqualTo(1);
  }

  /** 저장된 비밀번호가 먼저 끝난 쪽의 것인지 확인한다. */
  private void assertStoredPasswordIsFirst() {
    String stored = userRepository.findPasswordById(user.id()).orElseThrow();
    assertThat(passwordEncoder.matches(NEW_PASSWORD, stored)).isTrue();
    assertThat(passwordEncoder.matches(OTHER_PASSWORD, stored)).isFalse();
  }

  /** {@link #loginWhileRevocationWaits} 의 두 요청 결과(값 또는 예외). */
  private record Raced(Object revocation, Object login) {}

  /**
   * 「모두 폐기」(revocation)를 세션 familyA 의 잠금에서 멈춰 세운 채 옛 비밀번호 로그인을 보낸다(WP-3509). 잠금은 풀 밖 연결이 쥔다. 두 요청이
   * 풀의 커넥션 2개를 모두 쥐므로, 끝날 때까지 이 스레드는 풀을 쓰지 않는다.
   */
  private Raced loginWhileRevocationWaits(UUID familyA, Callable<Object> revocation)
      throws Exception {
    ExecutorService revocationThread = Executors.newSingleThreadExecutor();
    ExecutorService loginThread = Executors.newSingleThreadExecutor();

    // try-with-resources 는 finally 보다 먼저 닫힌다 — 실패해도 잠금이 풀려야 스레드가 끝난다.
    try (Connection owner = RowLockWaits.ownerConnection()) {
      owner.setAutoCommit(false);
      try (PreparedStatement ps =
          owner.prepareStatement("select pg_advisory_xact_lock(3461, hashtext(?))")) {
        ps.setString(1, familyA.toString());
        ps.execute();
      }
      Future<Object> revoked = revocationThread.submit(() -> RowLockWaits.resultAs(1L, revocation));
      RowLockWaits.awaitLockWaiters(1, revoked);
      Future<Object> login = loginThread.submit(() -> RowLockWaits.resultAs(1L, this::login));
      RowLockWaits.awaitLockWaiters(2, login);
      owner.commit();
      return new Raced(revoked.get(20, TimeUnit.SECONDS), login.get(20, TimeUnit.SECONDS));
    } finally {
      List<ExecutorService> threads = List.of(revocationThread, loginThread);
      threads.forEach(ExecutorService::shutdownNow);
      for (ExecutorService thread : threads) {
        // 멈춘 스레드를 조용히 넘기지 않는다.
        assertThat(thread.awaitTermination(30, TimeUnit.SECONDS)).isTrue();
      }
    }
  }

  /** 틀린 비밀번호와 구별되지 않는 거절인지 확인한다. */
  private static void assertRejectedAsBadPassword(Object result) {
    assertThat(result)
        .isInstanceOf(InvalidCredentialsException.class)
        .hasFieldOrPropertyWithValue("message", "아이디 또는 비밀번호가 올바르지 않습니다.");
  }

  /** 잠금 카운터가 오르지 않았는지 확인한다. */
  private void assertNoLoginAttempts() {
    assertThat(baseDsl.fetchCount(LOGIN_ATTEMPTS, LOGIN_ATTEMPTS.USERNAME.eq(user.username())))
        .isZero();
  }

  /** 지금 GUC 에서 보이는 이 사용자의 감사 행 수. */
  private int auditCount(String action) {
    return baseDsl.fetchCount(
        AUDIT_LOG, AUDIT_LOG.USER_ID.eq(user.id()).and(AUDIT_LOG.ACTION_TYPE.eq(action)));
  }

  /** 워크스페이스 없는 감사 행은 GUC 를 비운 트랜잭션에서만 보인다(LoginFailureAuditTest 와 같은 방식). */
  private <T> T inGlobal(Supplier<T> body) {
    return new TransactionTemplate(txManager)
        .execute(
            status -> {
              baseDsl.execute("select set_config('app.tenant_id', '', true)");
              return body.get();
            });
  }

  /** 세션 없는 사용자의 로그아웃을 커밋 전에 멈춰 두고 opening 을 보낸다 — 기다린 뒤 연 세션 하나만 남아야 한다(WP-3509). */
  private void assertOpensAfterLogout(Callable<Object> opening) throws Exception {
    Object result =
        RowLockWaits.race(txManager, 1L, () -> platformAuthService.logout(user.id()), opening);

    assertThat(result).isNotInstanceOf(Exception.class);
    assertThat(liveTokens()).isEqualTo(1);
  }

  /** 테넌트 쪽에서 로그인해 새 세션(family)을 열고 refresh 토큰을 돌려준다. */
  private String login() {
    return authService.login(new LoginRequest(user.username(), PASSWORD)).refreshToken();
  }

  /** 비밀번호를 바꿔 모든 세션을 끊고, 바꾼 브라우저가 이어 쓸 새 refresh 토큰을 돌려준다. */
  private String changePassword() {
    return userService.changePassword(user.id(), PASSWORD, NEW_PASSWORD, AuthDetails.PASSWORD);
  }

  /** 살아 있는 토큰은 비밀번호 변경이 재발급한 것 하나뿐이고, 그 토큰으로 갱신할 수 있다. */
  private void assertOnlyReissuedSurvives(Object reissued) {
    // race 는 second 의 예외도 값으로 돌려주므로 먼저 토큰인지 확인한다.
    assertThat(reissued).isInstanceOf(String.class);
    assertThat(liveTokens()).isEqualTo(1);
    assertThat(authService.refresh((String) reissued)).isInstanceOf(TokenResponse.class);
  }

  /** 운영자로 로그인해 새 세션(family)을 열고 refresh 토큰을 돌려준다. */
  private String platformLogin() {
    return platformAuthService
        .login(new PlatformLoginRequest(user.username(), PASSWORD))
        .refreshToken();
  }

  /** 이 사용자의 아직 폐기되지 않은 refresh 토큰 수. */
  private int liveTokens() {
    return baseDsl.fetchCount(
        REFRESH_TOKEN, REFRESH_TOKEN.USER_ID.eq(user.id()).and(REFRESH_TOKEN.REVOKED.isFalse()));
  }
}
