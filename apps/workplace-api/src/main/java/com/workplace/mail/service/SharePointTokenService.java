package com.workplace.mail.service;

import com.workplace.global.exception.CryptoException;
import com.workplace.global.security.EncryptionService;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.MailCredentialUnreadableException;
import com.workplace.mail.exception.SharePointConsentRequiredException;
import com.workplace.mail.exception.SharePointWriteConsentRequiredException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailAccountRepository.GraphAccountRef;
import com.workplace.mail.repository.EmailAccountRepository.OAuthTokens;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * SharePoint 범위 토큰 서비스(WP-2991). 저장된 M365 갱신 토큰으로 SharePoint 범위 access_token 을 따로 받아 메모리에만 캐시한다.
 *
 * <p>메일·캘린더 토큰({@link GraphTokenService})과 분리한 이유: 범위가 달라 같은 컬럼에 섞어 저장하면 메일 쪽이 깨지고, AAD 가 회전시킨 새
 * refresh_token 을 저장하지 않으므로 저장된 토큰을 절대 갱신·변경하지 않는다(updateOAuthTokens 호출 금지). 토큰·응답 본문은 로그에 남기지 않는다.
 */
@Slf4j
@Service
public class SharePointTokenService {

  /** 만료 이 시간 전부터는 캐시를 쓰지 않고 새로 받는다. */
  private static final Duration SKEW = Duration.ofMinutes(2);

  /** 캐시 키 — 읽기·쓰기 범위의 토큰이 서로 덮지 않게 범위를 함께 담는다(WP-3310). */
  private record CacheKey(long accountId, String scope) {}

  /** 캐시 항목 — 소유자(userId)를 함께 담아 다른 사용자의 같은 accountId 요청은 무시한다. */
  private record Cached(long userId, String token, Instant expiresAt) {}

  private final EmailAccountRepository accountRepo;
  private final GraphApiClient graphApiClient;
  private final EncryptionService encryption;
  private final M365GraphProperties props;
  private final Clock clock;

  /** 키 (accountId, 범위). */
  private final Map<CacheKey, Cached> cache = new ConcurrentHashMap<>();

  @Autowired
  public SharePointTokenService(
      EmailAccountRepository accountRepo,
      GraphApiClient graphApiClient,
      EncryptionService encryption,
      M365GraphProperties props) {
    this(accountRepo, graphApiClient, encryption, props, Clock.systemUTC());
  }

  /** 테스트에서 시계를 주입하기 위한 생성자. */
  SharePointTokenService(
      EmailAccountRepository accountRepo,
      GraphApiClient graphApiClient,
      EncryptionService encryption,
      M365GraphProperties props,
      Clock clock) {
    this.accountRepo = accountRepo;
    this.graphApiClient = graphApiClient;
    this.encryption = encryption;
    this.props = props;
    this.clock = clock;
  }

  /**
   * 서버에 Microsoft 앱(Entra) 설정이 있는지 — drive.m365 가 설정 클래스를 import 하지 않고 확인하게 mail 모듈이 설정을 직접 읽는다.
   */
  public boolean isConfigured() {
    return props.isConfigured();
  }

  /** 본인의 M365 Graph 계정 목록(id 순). */
  @Transactional(readOnly = true)
  public List<GraphAccountRef> listAccounts(long userId) {
    return accountRepo.listGraphAccounts(userId);
  }

  /**
   * SharePoint 읽기 범위 access_token 을 돌려준다. 캐시가 만료 2분 전까지 유효하면 그것을, 아니면 갱신 토큰으로 새로 받는다.
   *
   * @throws EmailAccountNotFoundException 계정이 없거나 본인 소유가 아님
   * @throws SharePointConsentRequiredException 사용자 동의가 아직 없음(409)
   * @throws MailCredentialUnreadableException 갱신 토큰이 없거나 복호화할 수 없음
   */
  @Transactional(readOnly = true)
  public String getAccessToken(long userId, long accountId) {
    return scopedToken(
        userId,
        accountId,
        M365GraphProperties.SHAREPOINT_SCOPE,
        SharePointConsentRequiredException::new);
  }

  /**
   * SharePoint 쓰기 범위 access_token 을 돌려준다(WP-3310). 소유 확인·캐시 규칙은 읽기와 같다.
   *
   * @throws EmailAccountNotFoundException 계정이 없거나 본인 소유가 아님
   * @throws SharePointWriteConsentRequiredException 쓰기 권한 동의가 아직 없음(409)
   * @throws MailCredentialUnreadableException 갱신 토큰이 없거나 복호화할 수 없음
   */
  @Transactional(readOnly = true)
  public String getWriteAccessToken(long userId, long accountId) {
    return scopedToken(
        userId,
        accountId,
        M365GraphProperties.SHAREPOINT_WRITE_SCOPE,
        SharePointWriteConsentRequiredException::new);
  }

  /** 읽기·쓰기 공통 — 소유 확인 뒤 범위별 캐시를 보고, 없으면 갱신 토큰으로 받는다. 동의 거부 때 던질 예외만 범위마다 다르다. */
  private String scopedToken(
      long userId, long accountId, String scope, Supplier<RuntimeException> consentRequired) {
    // 소유·종류 검증을 캐시보다 먼저 — 남의 계정, IMAP 등 M365 Graph 가 아닌 계정은 캐시가 있어도 404
    if (accountRepo.listGraphAccounts(userId).stream().noneMatch(a -> a.accountId() == accountId)) {
      throw new EmailAccountNotFoundException(accountId);
    }
    OAuthTokens t =
        accountRepo
            .findOAuthTokens(userId, accountId)
            .orElseThrow(() -> new EmailAccountNotFoundException(accountId));

    CacheKey key = new CacheKey(accountId, scope);
    Cached c = cache.get(key);
    if (c != null && c.userId() == userId && clock.instant().plus(SKEW).isBefore(c.expiresAt())) {
      return c.token();
    }

    String refresh = decryptRefresh(accountId, t.refreshToken());
    GraphApiClient.TokenResponse r;
    try {
      r = graphApiClient.refreshWithScope(refresh, scope);
    } catch (AadTokenException e) {
      if (e.isConsentRequired()) {
        // 거부된 범위의 캐시만 비운다 — 쓰기 동의가 없어도 읽기 토큰은 계속 쓴다
        cache.remove(key);
        log.info(
            "SharePoint 동의 필요: accountId={}, scope={}, errorCode={}",
            accountId,
            scope,
            e.errorCode());
        throw consentRequired.get();
      }
      // 동의와 무관한 AAD 거부(만료·폐기된 갱신 토큰 등) — 계정 다시 연결 안내
      log.warn(
          "SharePoint 토큰 갱신 거부: accountId={}, scope={}, errorCode={}",
          accountId,
          scope,
          e.errorCode());
      throw MailCredentialUnreadableException.oauthToken(e);
    }
    // 응답의 새 refresh_token 은 버린다 — 저장된 메일 토큰 체인을 건드리지 않는다
    cache.put(
        key, new Cached(userId, r.accessToken(), clock.instant().plusSeconds(r.expiresInSec())));
    return r.accessToken();
  }

  /** 읽기·쓰기 두 범위의 캐시를 비워 다음 호출이 토큰을 다시 받게 한다(401 뒤). */
  public void evict(long accountId) {
    cache.keySet().removeIf(k -> k.accountId() == accountId);
  }

  /** 갱신 토큰 복호화 — 없거나 못 풀면 「계정 다시 연결」 안내로 끊는다(GraphTokenService 와 같은 규칙). */
  private String decryptRefresh(long accountId, String enc) {
    if (enc == null) {
      log.warn("M365 refresh_token 없음: accountId={}", accountId);
      throw MailCredentialUnreadableException.oauthToken(null);
    }
    try {
      return encryption.decrypt(enc);
    } catch (CryptoException | IllegalArgumentException e) {
      log.warn(
          "M365 refresh_token 복호화 실패: accountId={}, cause={}",
          accountId,
          e.getClass().getSimpleName());
      throw MailCredentialUnreadableException.oauthToken(e);
    }
  }
}
