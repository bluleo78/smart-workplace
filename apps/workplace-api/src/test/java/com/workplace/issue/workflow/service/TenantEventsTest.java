package com.workplace.issue.workflow.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.workplace.global.tenant.TenantContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;

/**
 * WP-2427 TenantEvents — 테넌트 문맥이 있을 때만 이벤트를 내고, 없으면 팩토리 호출·발행을 모두 건너뛰며 이벤트 종류·대상 id 를 경고 로그로 남긴다(단위
 * 테스트).
 */
class TenantEventsTest {

  private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);
  private final Logger tenantEventsLogger = (Logger) LoggerFactory.getLogger(TenantEvents.class);
  private ListAppender<ILoggingEvent> logs;

  @BeforeEach
  void captureLogs() {
    logs = new ListAppender<>();
    logs.start();
    tenantEventsLogger.addAppender(logs);
  }

  @AfterEach
  void clear() {
    tenantEventsLogger.detachAppender(logs);
    TenantContext.clear();
  }

  @Test
  @DisplayName("테넌트 문맥이 있으면 팩토리가 그 테넌트 ID 를 받아 만든 이벤트를 1회 발행하고 경고는 없다")
  void withTenant_publishes() {
    TenantContext.set(5L);

    TenantEvents.publishIfTenant(
        publisher, String.class, "runId", 7L, tenantId -> "event-" + tenantId);

    verify(publisher).publishEvent("event-5");
    assertThat(logs.list).isEmpty();
  }

  @Test
  @DisplayName("테넌트 문맥이 없으면 팩토리를 부르지 않고 발행도 하지 않으며, 이벤트 종류와 대상 id 를 경고로 남긴다")
  void withoutTenant_skipsAndWarns() {
    TenantContext.clear();

    TenantEvents.publishIfTenant(
        publisher,
        StringBuilder.class,
        "runId",
        42L,
        tenantId -> {
          throw new AssertionError("테넌트가 없으면 팩토리를 부르면 안 된다");
        });

    verifyNoInteractions(publisher);
    assertThat(logs.list).hasSize(1);
    ILoggingEvent warn = logs.list.get(0);
    assertThat(warn.getLevel()).isEqualTo(Level.WARN);
    assertThat(warn.getFormattedMessage()).contains("StringBuilder").contains("runId=42");
  }

  @Test
  @DisplayName("이벤트가 아닌 직접 처리를 건너뛸 때도 같은 형식의 경고를 남긴다")
  void warnSkipped_logsWhatAndId() {
    TenantEvents.warnSkipped("한도 풀림 다시 깨우기", "runId", 9L);

    assertThat(logs.list).hasSize(1);
    assertThat(logs.list.get(0).getFormattedMessage()).contains("한도 풀림 다시 깨우기").contains("runId=9");
  }
}
