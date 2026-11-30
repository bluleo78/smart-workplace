package com.workplace.global.tenant;

import java.time.Duration;

/**
 * 스케줄러 문장 제한 범위(WP-2203) — 현재 스레드가 스케줄러 테넌트 반복 안에 있는 동안의 문장 하나당 제한 시간을 보관한다.
 *
 * <p>{@link TenantScopedRunner} 가 테넌트마다({@link TenantContext} 와 같은 자리에서) 세우고 비운다. 범위가 서 있는 동안 이
 * 스레드에서 시작되는 모든 트랜잭션(러너 자신의 트랜잭션, 콜백이 연 REQUIRES_NEW·@Transactional 트랜잭션 — 풀의 어느 커넥션이든)에 {@link
 * TenantAwareTransactionManager} 가 {@code statement_timeout} 을 트랜잭션-로컬로 건다. 스케줄러가 대상만 러너 트랜잭션에서 모으고
 * 무거운 일은 안쪽 트랜잭션에서 하던 경로까지 상한을 넓히기 위해 스레드 범위로 둔다. 다른 스레드(비동기 실행기 등)로 넘긴 작업에는 전파되지 않는다.
 */
public final class SchedulerStatementTimeout {

  private static final ThreadLocal<Duration> CURRENT = new ThreadLocal<>();

  private SchedulerStatementTimeout() {}

  /** 현재 스레드의 문장 제한을 세운다. 반드시 finally 에서 {@link #clear()} 로 비운다(스케줄러 스레드 재사용 시 오염 방지). */
  public static void set(Duration timeout) {
    CURRENT.set(timeout);
  }

  /** 현재 스레드의 문장 제한. 범위 밖이면 null — 트랜잭션 매니저는 아무것도 하지 않는다. */
  public static Duration get() {
    return CURRENT.get();
  }

  /** 범위를 비운다. */
  public static void clear() {
    CURRENT.remove();
  }
}
