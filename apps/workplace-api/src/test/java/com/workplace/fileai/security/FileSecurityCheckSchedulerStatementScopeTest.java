package com.workplace.fileai.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.support.ExternalClientMockedTestBase;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2205 — 실행기로 넘긴 보안 점검 작업이 작업 스레드에서 스케줄러 문장 제한(1초)을 세우는지 검증한다. 점검이 여는 트랜잭션 안에서 {@code SHOW
 * statement_timeout} 이 "1s" 여야 한다(범위 도우미로 옮기기 전에는 테넌트만 세워 "0").
 */
@TestPropertySource(properties = "workplace.scheduler.tenant-statement-timeout=1s")
class FileSecurityCheckSchedulerStatementScopeTest extends ExternalClientMockedTestBase {

  @Autowired private FileSecurityCheckScheduler scheduler;
  @Autowired private AssistantResolver assistantResolver;
  @Autowired private DSLContext dsl;
  @MockitoSpyBean private FileSecurityCheckRepository repo;
  @MockitoSpyBean private FileSecurityCheckPipeline pipeline;

  /** 실행기 작업이 점검을 부를 때 트랜잭션을 열어 문장 제한을 기록한다. */
  @Test
  void runOnce_executorTaskRunsUnderSchedulerStatementTimeout() {
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    doAnswer(inv -> List.of(987_654L)).when(repo).findResumable(anyInt());
    List<String> seen = new CopyOnWriteArrayList<>();
    doAnswer(
            inv -> {
              seen.add(
                  new TransactionTemplate(txManager)
                      .execute(s -> dsl.fetchOne("SHOW statement_timeout").get(0, String.class)));
              return null;
            })
        .when(pipeline)
        .check(anyLong());

    scheduler.runOnce();

    await().atMost(Duration.ofSeconds(10)).until(() -> !seen.isEmpty());
    assertThat(seen).allMatch("1s"::equals);
  }
}
