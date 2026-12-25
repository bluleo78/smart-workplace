package com.workplace.global.security;

import com.workplace.global.share.LoginSessionPort;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Component;

/**
 * 「살아 있는 웹 로그인 세션인가」를 한곳에서 판정한다(WP-845·WP-3543) — 권한·자격 증명을 새로 만드는 관리 동작용. {@link
 * RequireWebSession} 과 그 밖의 진입점(확인 카드 승인 등)이 같은 기준·문구를 쓴다.
 */
@Component
@RequiredArgsConstructor
public class WebSessionGuard {

  // 컨트롤러 슬라이스 테스트(@WebMvcTest)엔 어댑터 빈이 없어 지연 조회한다.
  private final ObjectProvider<LoginSessionPort> loginSessions;

  /**
   * 웹 로그인이 아니면 403, 비밀번호 변경·로그아웃으로 끊긴 로그인이면 401. 세션 표식({@code sid})이 없는 토큰은 확인할 세션이 없어 받는다. 표식이 있는데
   * 확인할 수단이 없으면 막는다(403).
   */
  public void require(Authentication authentication) {
    if (AuthDetails.methodOf(authentication) == null) {
      throw denied();
    }
    UUID sessionId = AuthDetails.sessionIdOf(authentication);
    if (sessionId == null) {
      return;
    }
    LoginSessionPort port = loginSessions.getIfAvailable();
    if (port == null) {
      throw denied();
    }
    port.requireAlive(sessionId);
  }

  private static AccessDeniedException denied() {
    return new AccessDeniedException("이 작업은 웹 로그인 세션에서만 할 수 있습니다 — API 토큰·AI 키로는 할 수 없습니다");
  }
}
