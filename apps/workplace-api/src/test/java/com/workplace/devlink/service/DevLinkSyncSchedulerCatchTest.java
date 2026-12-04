package com.workplace.devlink.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.workplace.devlink.service.DevLinkSyncService.SyncOutcome;
import com.workplace.global.tenant.TenantScopedRunner;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/**
 * WP-2340 조회기 catch 분기 단위 테스트 — {@link DevLinkSyncScheduler#syncTenant} 안에서 서비스가 예외를 던져도 다음 프로젝트를
 * 계속 처리하고, 경고 로그에는 예외 종류만 남고 메시지(토큰이 들어갈 수 있다)는 없는지 본다. Spring·DB 없이 Mockito 로 서비스를 대체한다.
 */
class DevLinkSyncSchedulerCatchTest {

  private static final String SECRET = "glpat-" + "Z".repeat(30);

  private final DevLinkSyncService service = mock(DevLinkSyncService.class);
  private final DevLinkSyncScheduler scheduler =
      new DevLinkSyncScheduler(service, mock(TenantScopedRunner.class));

  private Logger logger;
  private ListAppender<ILoggingEvent> appender;

  @BeforeEach
  void captureLogs() {
    logger = (Logger) LoggerFactory.getLogger(DevLinkSyncScheduler.class);
    appender = new ListAppender<>();
    appender.start();
    logger.addAppender(appender);
  }

  @AfterEach
  void releaseLogs() {
    logger.detachAppender(appender);
  }

  /** 첫 프로젝트에서 서비스가 예외를 던져도 두 번째 프로젝트는 처리되고, 로그에는 예외 메시지(토큰)가 없다. */
  @Test
  void exception_in_first_project_does_not_stop_second_and_log_hides_message() {
    when(service.eligibleProjectIds()).thenReturn(List.of(1L, 2L));
    when(service.syncProject(eq(1L), any(Instant.class)))
        .thenThrow(new IllegalStateException("연결 실패 PRIVATE-TOKEN=" + SECRET));
    when(service.syncProject(eq(2L), any(Instant.class))).thenReturn(SyncOutcome.SYNCED);

    int processed = scheduler.syncTenant();

    assertThat(processed).isEqualTo(2);
    verify(service, times(1)).syncProject(eq(1L), any(Instant.class));
    verify(service, times(1)).syncProject(eq(2L), any(Instant.class));
    List<ILoggingEvent> warns =
        appender.list.stream().filter(e -> e.getLevel() == Level.WARN).toList();
    assertThat(warns).hasSize(1);
    String logged = warns.get(0).getFormattedMessage();
    assertThat(logged).contains("projectId=1").contains("IllegalStateException");
    assertThat(logged).doesNotContain(SECRET).doesNotContain("연결 실패");
    // 예외 객체를 로그에 매달아도(스택 트레이스) 메시지가 새므로 매달지 않는다.
    assertThat(warns.get(0).getThrowableProxy()).isNull();
  }
}
