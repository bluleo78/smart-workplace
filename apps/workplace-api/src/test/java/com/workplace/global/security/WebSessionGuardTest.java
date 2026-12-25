package com.workplace.global.security;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.workplace.global.share.LoginSessionPort;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;

/** WP-3543: {@link WebSessionGuard} 의 판정 순서 — 웹 로그인인가(403) → 살아 있는가(401). */
class WebSessionGuardTest {

  private static final String DENIED = "웹 로그인 세션에서만 할 수 있습니다";

  private final LoginSessionPort port = mock(LoginSessionPort.class);

  @SuppressWarnings("unchecked")
  private final ObjectProvider<LoginSessionPort> provider = mock(ObjectProvider.class);

  private final WebSessionGuard guard = new WebSessionGuard(provider);

  /** details 가 없는 인증(PAT·AI 키·Internal)은 403 이고 세션을 보지 않는다. */
  @Test
  void noDetails_isDeniedWithoutAskingPort() {
    assertThatThrownBy(() -> guard.require(authentication(null)))
        .isInstanceOf(AccessDeniedException.class)
        .hasMessageContaining(DENIED);
    verifyNoInteractions(provider, port);
  }

  /** sid 가 없는 웹 로그인 토큰은 통과한다. */
  @Test
  void noSessionId_passesWithoutAskingPort() {
    assertThatCode(() -> guard.require(authentication(new AuthDetails(AuthDetails.PASSWORD))))
        .doesNotThrowAnyException();
    verifyNoInteractions(provider, port);
  }

  /** sid 가 있는데 확인할 빈이 없으면 막는다. */
  @Test
  void sessionIdWithoutPort_isDenied() {
    assertThatThrownBy(() -> guard.require(session(UUID.randomUUID())))
        .isInstanceOf(AccessDeniedException.class)
        .hasMessageContaining(DENIED);
  }

  /** 끊긴 세션이면 포트의 예외를 그대로 던진다. */
  @Test
  void endedSession_rethrowsPortException() {
    UUID sessionId = UUID.randomUUID();
    RuntimeException ended = new IllegalStateException("ended");
    when(provider.getIfAvailable()).thenReturn(port);
    doThrow(ended).when(port).requireAlive(sessionId);

    assertThatThrownBy(() -> guard.require(session(sessionId))).isSameAs(ended);
  }

  /** 살아 있는 세션은 통과한다. */
  @Test
  void liveSession_passes() {
    UUID sessionId = UUID.randomUUID();
    when(provider.getIfAvailable()).thenReturn(port);

    assertThatCode(() -> guard.require(session(sessionId))).doesNotThrowAnyException();
    verify(port).requireAlive(sessionId);
  }

  private static Authentication session(UUID sessionId) {
    return authentication(new AuthDetails(AuthDetails.PASSWORD, sessionId));
  }

  private static Authentication authentication(AuthDetails details) {
    var token = new UsernamePasswordAuthenticationToken(1L, "n/a", List.of());
    token.setDetails(details);
    return token;
  }
}
