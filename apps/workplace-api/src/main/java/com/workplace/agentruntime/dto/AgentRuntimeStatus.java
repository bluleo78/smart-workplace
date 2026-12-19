package com.workplace.agentruntime.dto;

/**
 * AI 실행 상태(WP-1247) — 원하는 상태(desired·generation)와 runner 가 보고한 관찰 상태(observedGeneration·phase)를 합쳐
 * 화면에 보일 한 가지 상태로 정한 값. 계산 규칙은 {@code AgentRuntimeStatusResolver}.
 */
public enum AgentRuntimeStatus {
  /** 꺼져 있음. */
  OFF,
  /**
   * 끈 AI 의 실행 위치가 10분 넘게 끊겨 정지 보고를 받지 못해 꺼졌는지 확인하지 못함(WP-3056) — 화면은 주황 「종료됨」. 위치가 다시 붙어 정지를 보고하면
   * OFF 로 바뀐다.
   */
  OFF_UNCONFIRMED,
  /** 켜는 중(아직 돌고 있다는 보고가 없음). */
  STARTING,
  /** 켜져 있고 최신 설정을 반영함. */
  RUNNING,
  /** 켜져 있지만 바뀐 설정을 아직 반영하지 않음(적용 대기). */
  APPLY_PENDING,
  /** 끄는 중. */
  STOPPING,
  /** 실행 실패. */
  FAILED,
  /** 접속이 끊겨 runner 가 Pod 를 다시 띄우는 중(WP-3034). */
  RECONNECTING,
  /** 다시 띄웠는데도 Pod 가 Works 에 접속하지 않음(WP-3034) — runner 는 더 재시작하지 않는다. */
  CONNECT_FAILED
}
