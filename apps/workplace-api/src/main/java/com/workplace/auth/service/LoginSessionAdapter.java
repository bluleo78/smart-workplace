package com.workplace.auth.service;

import com.workplace.auth.exception.InvalidTokenException;
import com.workplace.auth.repository.RefreshTokenRepository;
import com.workplace.global.share.LoginSessionPort;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** {@link LoginSessionPort} 구현 — 세션 = refresh 토큰 family(WP-3461). */
@Component
@RequiredArgsConstructor
public class LoginSessionAdapter implements LoginSessionPort {

  private final RefreshTokenRepository refreshTokenRepository;

  /**
   * 잠금과 생존 확인은 따로 된 두 문장이어야 한다 — READ COMMITTED 에서 확인 문장이 잠금을 기다린 뒤의 새 스냅샷으로 로그아웃의 폐기를 봐야 한다. 잠금이
   * 호출자 트랜잭션에 남아야 하므로 MANDATORY.
   */
  @Override
  @Transactional(propagation = Propagation.MANDATORY)
  public boolean lockAndCheckAlive(UUID sessionId) {
    refreshTokenRepository.lockFamily(sessionId);
    return refreshTokenRepository.existsLiveTokenInFamily(sessionId);
  }

  @Override
  @Transactional(propagation = Propagation.MANDATORY)
  public void lockAndRequireAlive(UUID sessionId) {
    if (!lockAndCheckAlive(sessionId)) {
      throw ended();
    }
  }

  /** 잠금 없이 생존만 본다(WP-3543) — 트랜잭션을 요구하지 않고, 호출자 트랜잭션이 있으면 그 안에서 읽는다. */
  @Override
  public void requireAlive(UUID sessionId) {
    if (!refreshTokenRepository.existsLiveTokenInFamily(sessionId)) {
      throw ended();
    }
  }

  /** 끝난 세션 거절(401) — 잠그는 확인과 안 잠그는 확인이 같은 예외·문구를 쓴다. */
  private static InvalidTokenException ended() {
    return new InvalidTokenException("종료된 로그인 세션입니다. 다시 로그인해 주세요.");
  }
}
