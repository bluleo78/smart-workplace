package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.global.security.EncryptionService;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.MailCredentialUnreadableException;
import com.workplace.mail.exception.SharePointConsentRequiredException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailAccountRepository.OAuthTokens;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** SharePointTokenService 단위 테스트 — Spring 없이 협력자를 목으로 두고 캐시·동의·소유 검증을 확인한다. */
class SharePointTokenServiceTest {

  private EmailAccountRepository accountRepo;
  private GraphApiClient graphApiClient;
  private EncryptionService encryption;
  private SharePointTokenService service;

  @BeforeEach
  void setUp() {
    accountRepo = mock(EmailAccountRepository.class);
    graphApiClient = mock(GraphApiClient.class);
    encryption = mock(EncryptionService.class);
    Clock clock = Clock.fixed(Instant.parse("2026-12-17T00:00:00Z"), ZoneOffset.UTC);
    service =
        new SharePointTokenService(
            accountRepo,
            graphApiClient,
            encryption,
            new M365GraphProperties("cid", "tid", "secret", "https://cb"),
            clock);
    when(accountRepo.findOAuthTokens(1L, 10L))
        .thenReturn(Optional.of(new OAuthTokens("enc-rt", null, null)));
    when(encryption.decrypt("enc-rt")).thenReturn("rt-old");
    // 계정 10 은 M365 Graph 계정 — IMAP 계정은 이 목록에 없다
    when(accountRepo.listGraphAccounts(1L))
        .thenReturn(List.of(new EmailAccountRepository.GraphAccountRef(10L, "a@example.com")));
  }

  @Test
  void returns_scoped_token_and_never_updates_stored_tokens() {
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(new GraphApiClient.TokenResponse("at-sp", "rt-new", 3600, null));

    String token = service.getAccessToken(1L, 10L);

    assertThat(token).isEqualTo("at-sp");
    verify(graphApiClient).refreshWithScope("rt-old", M365GraphProperties.SHAREPOINT_SCOPE);
    verify(accountRepo, never()).updateOAuthTokens(anyLong(), any(), any(), any());
  }

  @Test
  void caches_until_near_expiry() {
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(new GraphApiClient.TokenResponse("at-sp", null, 3600, null));

    service.getAccessToken(1L, 10L);
    service.getAccessToken(1L, 10L);

    verify(graphApiClient, times(1)).refreshWithScope(anyString(), anyString());
  }

  @Test
  void evict_forces_refetch() {
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(new GraphApiClient.TokenResponse("at-sp", null, 3600, null));

    service.getAccessToken(1L, 10L);
    service.evict(10L);
    service.getAccessToken(1L, 10L);

    verify(graphApiClient, times(2)).refreshWithScope(anyString(), anyString());
  }

  @Test
  void consent_required_maps_to_exception() {
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenThrow(new AadTokenException(400, "invalid_grant", "consent_required", true));

    assertThatThrownBy(() -> service.getAccessToken(1L, 10L))
        .isInstanceOf(SharePointConsentRequiredException.class);
    // 캐시되지 않았으므로 다시 부르면 또 AAD 를 친다
    assertThatThrownBy(() -> service.getAccessToken(1L, 10L))
        .isInstanceOf(SharePointConsentRequiredException.class);
    verify(graphApiClient, times(2))
        .refreshWithScope(anyString(), eq(M365GraphProperties.SHAREPOINT_SCOPE));
  }

  @Test
  void plain_invalid_grant_is_reconnect_not_consent() {
    // AADSTS50173 등 동의와 무관한 invalid_grant — 동의 안내가 아니라 「계정 다시 연결」이어야 한다
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenThrow(new AadTokenException(400, "invalid_grant", null, false));

    assertThatThrownBy(() -> service.getAccessToken(1L, 10L))
        .isInstanceOf(MailCredentialUnreadableException.class);
  }

  @Test
  void non_graph_account_throws_not_found() {
    // IMAP 등 M365_GRAPH 가 아닌 계정은 토큰 행이 있어도 404
    when(accountRepo.findOAuthTokens(1L, 11L))
        .thenReturn(Optional.of(new OAuthTokens("enc-rt", null, null)));

    assertThatThrownBy(() -> service.getAccessToken(1L, 11L))
        .isInstanceOf(EmailAccountNotFoundException.class);
    verify(graphApiClient, never()).refreshWithScope(anyString(), anyString());
  }

  @Test
  void missing_account_throws_not_found() {
    when(accountRepo.findOAuthTokens(2L, 10L)).thenReturn(Optional.empty());

    assertThatThrownBy(() -> service.getAccessToken(2L, 10L))
        .isInstanceOf(EmailAccountNotFoundException.class);
  }

  @Test
  void does_not_touch_mail_refresh() {
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(new GraphApiClient.TokenResponse("at-sp", null, 3600, null));

    service.getAccessToken(1L, 10L);

    verify(graphApiClient, never()).refresh(any());
  }
}
