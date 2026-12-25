package com.workplace.global.share;

import java.util.UUID;

/**
 * 다른 모듈(예: 알림의 푸시 등록·삭제)이 「이 로그인 세션이 아직 살아 있는가」를 확인하는 포트(WP-3461). notify 가 auth 의 저장소·서비스를 직접
 * import 하지 않으려고 둔다.
 */
public interface LoginSessionPort {

  /**
   * 세션을 호출 트랜잭션 끝까지 잠그고 살아 있는지 돌려준다. 같은 세션의 로그아웃은 이 트랜잭션이 끝난 뒤에 돈다. 반드시 트랜잭션 안에서 부른다.
   *
   * @param sessionId access 토큰의 세션 id({@code sid})
   */
  boolean lockAndCheckAlive(UUID sessionId);

  /**
   * {@link #lockAndCheckAlive} 와 같되 끝난 세션이면 던진다.
   *
   * @param sessionId access 토큰의 세션 id({@code sid})
   * @throws RuntimeException 끝난 세션이면 auth 의 {@code InvalidTokenException}(401)
   */
  void lockAndRequireAlive(UUID sessionId);

  /**
   * 끝난 세션이면 던진다. 잠그지 않으므로 트랜잭션 밖(요청 인터셉터)에서도 부를 수 있다(WP-3543). 확인 뒤에 끊기는 것까지 막아야 하면 {@link
   * #lockAndRequireAlive} 를 쓴다.
   *
   * @param sessionId access 토큰의 세션 id({@code sid})
   * @throws RuntimeException 끝난 세션이면 auth 의 {@code InvalidTokenException}(401)
   */
  void requireAlive(UUID sessionId);
}
