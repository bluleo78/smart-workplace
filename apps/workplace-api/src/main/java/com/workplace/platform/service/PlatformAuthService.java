package com.workplace.platform.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.exception.RefreshTokenReuseException;
import com.workplace.auth.repository.RefreshTokenRepository;
import com.workplace.auth.service.LoginAttemptService;
import com.workplace.auth.service.LoginFailureAuditor;
import com.workplace.auth.service.PasswordLoginVerifier;
import com.workplace.auth.service.PasswordLoginVerifier.FailedLoginListener;
import com.workplace.auth.service.PasswordLoginVerifier.VerifiedLogin;
import com.workplace.global.exception.CryptoException;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.util.RequestInfo;
import com.workplace.platform.dto.PlatformLoginRequest;
import com.workplace.platform.dto.PlatformUserResponse;
import com.workplace.platform.exception.PlatformAccessDeniedException;
import com.workplace.platform.repository.PlatformRoleRepository;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.exception.UserDeactivatedException;
import com.workplace.user.repository.UserRepository;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.HexFormat;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 운영자(플랫폼) 전용 인증 서비스.
 *
 * <p>{@link com.workplace.auth.service.AuthService} 의 login/refresh 흐름(브루트포스 카운터·AGENT 차단·isActive
 * 검사·감사 로그·refresh reuse-detection/family)을 충실히 미러하되, 멀티테넌트 평면과 분리한다:
 *
 * <ul>
 *   <li>비밀번호 검증 통과 후 플랫폼 역할 보유({@code platform_user_role}) 를 확인해 운영자 권한 없는 사용자의 권한상승을 차단한다.
 *   <li>토큰은 tenant 없는 platform 토큰({@code platform=true})으로 발급한다.
 *   <li>refresh 진입 시 platform 토큰 여부를 가장 먼저 확인해 일반(테넌트) refresh 토큰의 평면 교차를 차단한다.
 * </ul>
 */
@Service
@RequiredArgsConstructor
public class PlatformAuthService {

  private final UserRepository userRepository;
  private final PlatformRoleRepository platformRoleRepository;
  private final PasswordEncoder passwordEncoder;
  private final JwtTokenProvider jwtTokenProvider;
  private final JwtProperties jwtProperties;
  private final RefreshTokenRepository refreshTokenRepository;
  private final LoginAttemptService loginAttemptService;
  private final PasswordLoginVerifier passwordLoginVerifier;
  private final AuditLogService auditLogService;
  private final LoginFailureAuditor loginFailureAuditor;

  /** 로그인의 발급 단계만 트랜잭션으로 묶는다(WP-752 — 자격 검증은 트랜잭션 밖). */
  private final TransactionTemplate tx;

  /** 운영자 로그인/리프레시 결과(내부 운반용): accessToken/refreshToken 분리 + 만료(초) + 사용자. */
  public record PlatformLoginResult(
      String accessToken, String refreshToken, long expiresIn, UserResponse user) {}

  /**
   * 운영자 로그인 — 자격 검증 + 플랫폼 역할 보유 확인 후 platform 토큰 발급.
   *
   * <p>자격 검증·역할 확인은 트랜잭션 밖에서 한다(WP-752, {@code AuthService.login} 과 같은 이유 — 커넥션을 쥔 채 실패 카운터가 두 번째
   * 커넥션을 빌리면 동시 실패만으로 풀이 교착된다). 토큰 저장과 감사만 트랜잭션으로 묶는다. 그 사이 비밀번호가 바뀌었으면 발급하지 않는다(WP-3509).
   */
  public PlatformLoginResult login(PlatformLoginRequest request) {
    // 일반 로그인과 같은 잠금·자격 검증 — 실패는 모두 같은 문구·같은 해시 계산 시간(WP-623).
    // 있는 계정의 실패는 운영자 감사(워크스페이스 없는 행)로 남긴다(WP-1161). 요청 정보는 계정 유무와 상관없이 검증 전에 뽑는다.
    RequestInfo requestInfo = RequestInfo.current();
    FailedLoginListener onFailed =
        (failed, reason) -> loginFailureAuditor.recordPlatformFailed(failed, reason, requestInfo);
    VerifiedLogin verified =
        passwordLoginVerifier.verify(request.username(), request.password(), onFailed);
    UserResponse user = verified.user();

    if (!user.isActive()) {
      throw new UserDeactivatedException("비활성화된 계정입니다.");
    }

    // 자격이 유효해도 플랫폼 역할이 없으면 운영자 평면 접근 거부(권한상승 차단). 역할 기반(platform_user_role).
    if (!platformRoleRepository.hasAnyPlatformRole(user.id())) {
      throw new PlatformAccessDeniedException("운영자 권한이 없습니다.");
    }

    // 실패 카운터는 실제 아이디로 센다(WP-624) — 입력값이 아니라 검증된 사용자의 아이디로 초기화한다
    loginAttemptService.loginSucceeded(user.username());

    return tx.execute(status -> issueLogin(verified, onFailed));
  }

  /** 검증된 운영자에게 platform 토큰을 발급·저장하고 감사를 남긴다 — {@link #login} 의 트랜잭션 부분. */
  private PlatformLoginResult issueLogin(VerifiedLogin verified, FailedLoginListener onFailed) {
    UserResponse user = verified.user();
    // 첫 문장에서 새 세션을 연다 — 겹친 「모두 폐기」가 끝난 뒤에 발급한다(WP-3509).
    UUID familyId = refreshTokenRepository.openFamily(user.id());
    // 잠금을 잡은 뒤 비밀번호가 검증 때 그대로인지 다시 본다(WP-3509).
    passwordLoginVerifier.requireUnchanged(verified, onFailed);

    String accessToken = jwtTokenProvider.generatePlatformAccessToken(user.id(), user.username());
    String refreshToken = jwtTokenProvider.generatePlatformRefreshToken(user.id());

    storeRefreshToken(user.id(), refreshToken, familyId);

    // 운영자 로그인 감사 로그
    auditLogService.logInTenantOrGlobal(
        null,
        user.id(),
        user.username(),
        "PLATFORM_LOGIN",
        "platform",
        "운영자 로그인 성공",
        RequestInfo.current(),
        "SUCCESS",
        null,
        null);

    return new PlatformLoginResult(
        accessToken, refreshToken, jwtProperties.accessExpiration() / 1000, user);
  }

  /**
   * 운영자 토큰 갱신 — platform refresh 토큰만 허용(평면 교차 차단), reuse-detection/family 회전. 재사용으로 family 를 폐기한 뒤
   * 던지는 401 은 롤백하지 않는다(WP-819, AuthService.refresh 와 같은 이유).
   */
  @Transactional(noRollbackFor = RefreshTokenReuseException.class)
  public PlatformLoginResult refresh(String rawRefreshToken) {
    // 평면 교차 차단: 일반(테넌트) refresh 토큰으로 운영자 토큰을 발급받는 것을 가장 먼저 거부한다.
    if (!jwtTokenProvider.isPlatformToken(rawRefreshToken)) {
      throw new InvalidTokenException("유효하지 않은 운영자 토큰입니다. 다시 로그인해 주세요.");
    }

    if (!jwtTokenProvider.validateRefreshToken(rawRefreshToken)) {
      throw new InvalidTokenException("유효하지 않거나 만료된 토큰입니다.");
    }

    String tokenHash = hashToken(rawRefreshToken);

    // 어떤 행을 고치기 전에 세션을 잠근다 — 잠그지 않으면 여기서 넣은 새 행을 겹친 로그아웃·비밀번호 변경의 폐기가 보지 못해 세션이 살아남는다
    // (WP-3461·3484). 저장된 적 없는(또는 정리된) 토큰이면 401.
    var revocationInfo =
        refreshTokenRepository
            .lockSessionAndFindRevocationInfo(tokenHash)
            .orElseThrow(() -> new InvalidTokenException("만료되었거나 폐기된 토큰입니다. 다시 로그인해 주세요."));
    UUID familyId = revocationInfo.familyId();

    if (revocationInfo.revoked()) {
      // 크로스탭 경쟁 완화: AuthService.refresh() 와 동일한 grace 조건(#grace-period).
      long graceSeconds = jwtProperties.refreshGracePeriodSeconds();
      boolean withinGrace =
          revocationInfo.revokedAt() != null
              && revocationInfo.revokedAt().isAfter(LocalDateTime.now().minusSeconds(graceSeconds));
      boolean familyAlive = refreshTokenRepository.existsLiveTokenInFamily(familyId);

      if (!withinGrace || !familyAlive) {
        refreshTokenRepository.revokeByFamilyId(familyId);
        throw new RefreshTokenReuseException();
      }
      // grace 적용 — 재revoke 없이 아래에서 같은 family로 새 토큰만 발급.
    } else {
      if (!refreshTokenRepository.existsValidToken(tokenHash)) {
        throw new InvalidTokenException("만료되었거나 폐기된 토큰입니다. 다시 로그인해 주세요.");
      }
      refreshTokenRepository.revokeByTokenHash(tokenHash);
    }

    Long userId = jwtTokenProvider.getUserIdFromToken(rawRefreshToken);
    UserResponse user =
        userRepository
            .findById(userId)
            .orElseThrow(() -> new InvalidTokenException("토큰에 해당하는 사용자를 찾을 수 없습니다. 다시 로그인해 주세요."));

    if (!user.isActive()) {
      throw new UserDeactivatedException("비활성화된 계정입니다.");
    }

    // 토큰 회전 사이 운영자 권한이 회수되었을 수 있으므로 재검증한다(권한상승 차단 일관 유지).
    if (!platformRoleRepository.hasAnyPlatformRole(userId)) {
      throw new PlatformAccessDeniedException("운영자 권한이 없습니다.");
    }

    String accessToken = jwtTokenProvider.generatePlatformAccessToken(user.id(), user.username());
    String newRefreshToken = jwtTokenProvider.generatePlatformRefreshToken(user.id());

    storeRefreshToken(user.id(), newRefreshToken, familyId);

    return new PlatformLoginResult(
        accessToken, newRefreshToken, jwtProperties.accessExpiration() / 1000, user);
  }

  /** 운영자 로그아웃 — 해당 사용자의 모든 refresh 토큰 폐기 + 감사 로그. */
  @Transactional
  public void logout(Long userId) {
    refreshTokenRepository.revokeAllByUserId(userId);
    userRepository
        .findById(userId)
        .ifPresent(
            user -> {
              auditLogService.logInTenantOrGlobal(
                  null,
                  userId,
                  user.username(),
                  "PLATFORM_LOGOUT",
                  "platform",
                  "운영자 로그아웃",
                  RequestInfo.current(),
                  "SUCCESS",
                  null,
                  null);
            });
  }

  /** 운영자 본인 정보 조회. */
  @Transactional(readOnly = true)
  public PlatformUserResponse getCurrentUser(Long userId) {
    UserResponse user =
        userRepository
            .findById(userId)
            .orElseThrow(() -> new InvalidTokenException("사용자를 찾을 수 없습니다."));
    return new PlatformUserResponse(
        user.id(),
        user.username(),
        user.name(),
        user.email(),
        platformRoleRepository.findPermissionCodes(userId));
  }

  private void storeRefreshToken(Long userId, String refreshToken, UUID familyId) {
    String tokenHash = hashToken(refreshToken);
    LocalDateTime expiresAt =
        LocalDateTime.now().plusSeconds(jwtProperties.refreshExpiration() / 1000);
    refreshTokenRepository.save(userId, tokenHash, expiresAt, familyId);
  }

  private String hashToken(String token) {
    try {
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      byte[] hash = digest.digest(token.getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(hash);
    } catch (NoSuchAlgorithmException e) {
      throw new CryptoException("SHA-256 not available", e);
    }
  }
}
