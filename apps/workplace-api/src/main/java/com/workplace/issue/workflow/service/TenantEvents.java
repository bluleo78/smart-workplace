package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import java.util.function.LongFunction;
import org.springframework.context.ApplicationEventPublisher;

/**
 * 테넌트 문맥이 있을 때만 테넌트 바깥 도메인 이벤트를 내는 헬퍼(WP-2427).
 *
 * <p>왜: 이벤트 레코드는 원시 {@code long tenantId} 를 받는데, 테넌트가 없는 스레드(스케줄러 등)에서는 {@link TenantContext#get()}
 * 이 null 이라 원시 long 으로 풀다 NPE 가 난다. 그 NPE 가 이미 쓴 이동을 되돌리므로(WP-2351·2422 와 같은 규칙) 테넌트가 없는 스레드면 바깥
 * 이벤트(알림·깨우기 등)만 건너뛰고 본 작업은 그대로 끝낸다.
 */
final class TenantEvents {

  private TenantEvents() {}

  /**
   * 테넌트 문맥이 있으면 팩토리로 이벤트를 만들어 발행한다.
   *
   * @param publisher 이벤트 발행기
   * @param eventFactory 테넌트 ID 를 받아 이벤트를 만드는 팩토리 — 문맥이 없으면 호출하지 않는다
   */
  static void publishIfTenant(
      ApplicationEventPublisher publisher, LongFunction<Object> eventFactory) {
    Long tenantId = TenantContext.get();
    if (tenantId == null) {
      return;
    }
    publisher.publishEvent(eventFactory.apply(tenantId));
  }
}
