package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.service.MailJobRun;
import com.workplace.mail.service.MailSentSyncGuard;
import com.workplace.mail.service.MailSyncProgress;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 보낸편지함 동기화 전용 가드(WP-2625 2회차) 통합 테스트 — 계정별로 한 번에 하나만 잡히고, 풀면 다시 잡히며, 받은편지함 동기화(SYNC) 가드와 서로 독립인지
 * 본다.
 */
class MailSentSyncGuardTest extends IntegrationTestBase {

  private static final long TENANT_ID = 1L;

  @Autowired private MailSentSyncGuard guard;
  @Autowired private MailSyncProgress syncProgress;
  @Autowired private DSLContext dsl;

  private long accountId;

  @BeforeEach
  void setUp() {
    TenantContext.set(TENANT_ID);
    accountId =
        callInTenant(
            TENANT_ID,
            () ->
                TestFixtures.seedMailbox(dsl, "sentguard-" + System.nanoTime() + "@example.com")[
                    1]);
  }

  /** 시드한 계정(작업 행은 CASCADE)을 지우고 테넌트 문맥을 비운다. */
  @AfterEach
  void tearDown() {
    cleanupInTenant(
        TENANT_ID,
        () -> dsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(accountId)).execute());
    TenantContext.clear();
  }

  @Test
  void tryAcquire_secondCallerBlocked_untilReleased() {
    Optional<MailJobRun> first = guard.tryAcquire(accountId);
    assertThat(first).isPresent();
    assertThat(guard.tryAcquire(accountId)).isEmpty();

    guard.release(first.get());

    Optional<MailJobRun> again = guard.tryAcquire(accountId);
    assertThat(again).isPresent();
    guard.release(again.get());
  }

  @Test
  void tryAcquire_independentOfSyncGuard() {
    MailJobRun sync = syncProgress.tryStart(accountId).orElseThrow();
    try {
      Optional<MailJobRun> sent = guard.tryAcquire(accountId);
      assertThat(sent).isPresent();
      guard.release(sent.get());
    } finally {
      syncProgress.finish(sync);
    }
  }
}
