package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.support.IntegrationTestBase;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * WP-2205 — 활성 테넌트를 직접 돌던 스케줄러가 러너로 옮겨져 스케줄러 문장 제한(1초)을 받는지 검증한다. 스위퍼가 테넌트마다 여는 트랜잭션 안에서 {@code
 * SHOW statement_timeout} 이 "1s" 여야 한다(옮기기 전에는 "0"). 1초 설정으로 러너 문장 제한 테스트와 컨텍스트를 함께 쓴다.
 */
@TestPropertySource(properties = "workplace.scheduler.tenant-statement-timeout=1s")
class MailContentGcSweeperStatementScopeTest extends IntegrationTestBase {

  @Autowired private MailContentGcSweeper sweeper;
  @Autowired private DSLContext dsl;
  @MockitoSpyBean private EmailContentRepository contentRepo;

  /** 고아 삭제가 도는 트랜잭션 안의 문장 제한을 기록한다. */
  @Test
  void sweepAllTenants_runsUnderSchedulerStatementTimeout() {
    List<String> seen = new ArrayList<>();
    Mockito.doAnswer(
            inv -> {
              seen.add(dsl.fetchOne("SHOW statement_timeout").get(0, String.class));
              return inv.callRealMethod();
            })
        .when(contentRepo)
        .deleteAllOrphans(ArgumentMatchers.anyInt());

    sweeper.sweepAllTenants();

    assertThat(seen).isNotEmpty().allMatch("1s"::equals);
  }
}
