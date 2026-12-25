package com.workplace.auth;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.LOGIN_ATTEMPTS;
import static com.workplace.jooq.Tables.PLATFORM_USER_ROLE;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.dto.TokenResponse;
import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.repository.RefreshTokenRepository;
import com.workplace.auth.service.AuthService;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.platform.dto.PlatformLoginRequest;
import com.workplace.platform.repository.PlatformRoleRepository;
import com.workplace.platform.service.PlatformAuthService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserService;
import java.time.LocalDateTime;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * WP-3484 — 세션의 「모두 폐기」와 겹친 토큰 갱신. 갱신이 넣은 새 refresh 토큰 행이 폐기를 빠져나가 세션이 살아남으면 안 된다. 동시 실행이 커밋을 봐야
 * 하므로 테스트 트랜잭션을 두지 않고, 만든 행은 끝에 지운다.
 */
class SessionRevocationRaceTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private RefreshTokenRepository refreshTokens;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PlatformAuthService platformAuthService;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PlatformRoleRepository platformRoleRepository;
  @Autowired private PlatformTransactionManager txManager;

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
    baseDsl.deleteFrom(LOGIN_ATTEMPTS).where(LOGIN_ATTEMPTS.USERNAME.eq(user.username())).execute();
    // 감사 로그는 테넌트 RLS 라 워크스페이스 1 행과 테넌트 없는 행을 따로 지운다.
    cleanupInTenant(
        1L, () -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute());
    baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(user.id())).execute();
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
