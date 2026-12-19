package com.workplace.agentruntime.screen;

/**
 * 다른 패키지의 통합 테스트가 {@link AgentScreenRelay} 의 패키지 공개 테스트 훅을 쓰게 하는 다리(WP-3040).
 *
 * <p>훅({@code pauseRenewForTest})은 제품 코드에서 패키지 공개로만 열려 있어 {@code com.workplace.agentruntime} 의 테스트가
 * 직접 부를 수 없다. 이 클래스를 같은 패키지(테스트 소스)에 두고 공개 정적 메서드로 감싸 호출을 중계한다.
 */
public final class ScreenRelayTestHooks {

  private ScreenRelayTestHooks() {}

  /**
   * 릴레이의 임대 갱신을 멈추거나 다시 켠다. 멈출 때는 이미 도는 갱신이 끝나기를 기다린 뒤 돌아오므로, 반환 후에는 갱신이 경로 행을 건드리지 않는다.
   *
   * @param relay 대상 릴레이
   * @param paused true 면 멈춤, false 면 재개
   */
  public static void pauseRenew(AgentScreenRelay relay, boolean paused) {
    relay.pauseRenewForTest(paused);
  }
}
