package com.workplace.issue.workflow.service;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.workplace.global.tenant.TenantContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;

/** WP-2427 TenantEvents — 테넌트 문맥이 있을 때만 이벤트를 내고, 없으면 팩토리 호출·발행을 모두 건너뛴다(단위 테스트). */
class TenantEventsTest {

  private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);

  @AfterEach
  void clear() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("테넌트 문맥이 있으면 팩토리가 그 테넌트 ID 를 받아 만든 이벤트를 1회 발행한다")
  void withTenant_publishes() {
    TenantContext.set(5L);

    TenantEvents.publishIfTenant(publisher, tenantId -> "event-" + tenantId);

    verify(publisher).publishEvent("event-5");
  }

  @Test
  @DisplayName("테넌트 문맥이 없으면 팩토리를 부르지 않고 발행도 하지 않는다")
  void withoutTenant_skips() {
    TenantContext.clear();

    TenantEvents.publishIfTenant(
        publisher,
        tenantId -> {
          throw new AssertionError("테넌트가 없으면 팩토리를 부르면 안 된다");
        });

    verifyNoInteractions(publisher);
  }
}
