package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * 휴지통 경합 테스트의 상태 확인 읽기 회귀 테스트. 풀 커넥션의 세션 GUC(app.tenant_id)가 다른 테넌트로 남아도 확인 읽기가 행을 본다(WP-2730 —
 * 풀테스트에서 fileExists 거짓 실패).
 */
class DriveTrashRaceStateReadTest extends DriveTrashRaceTestSupport {

  @Override
  protected String spacePrefix() {
    return "상태읽기_";
  }

  @Test
  void stateReads_ignorePollutedSessionTenant() throws Exception {
    long f = uploadTrashed();
    withPollutedSessionTenant(
        () -> {
          assertThat(fileExists(f)).isTrue();
          assertThat(fileTrashed(f)).isTrue();
        });
  }

  /**
   * 정리(cleanup)도 테넌트 1 트랜잭션에서 지워, 풀 커넥션에 다른 테넌트의 세션 GUC 가 남아도 행이 쌓이지 않는다(WP-2730). cleanup() 을 직접
   * 부른 뒤 @AfterEach 가 다시 불러도 0행 삭제라 안전하다.
   */
  @Test
  void cleanup_removesRowsEvenWithPollutedSessionTenant() throws Exception {
    uploadTrashed();
    withPollutedSessionTenant(this::cleanup);
    long remaining =
        readInTenant(
            () ->
                baseDsl.fetchCount(
                    baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId))));
    assertThat(remaining).isZero();
  }

  /** 예외를 던질 수 있는 본문. */
  private interface Body {
    void run() throws Exception;
  }

  /**
   * 풀의 모든 커넥션 세션 GUC 를 다른 테넌트(999)로 오염시킨 채 body 를 돌리고, 끝나면 늘 1 로 되돌린다. 오염 호출이 중간에 실패해 일부 커넥션만 바뀌었어도
   * 복원이 돌도록 오염도 try 안에 둔다. 앞선 실패가 있으면 복원 실패는 suppressed 로만 붙여 원래 실패가 보고되게 하고, 앞선 실패가 없을 때의 복원 실패는
   * 그대로 던진다 — 오염을 남겨 다음 테스트를 흔들지 않게.
   */
  private void withPollutedSessionTenant(Body body) throws Exception {
    Throwable primary = null;
    try {
      pollutePoolSessionTenant("999");
      body.run();
    } catch (Exception | Error e) {
      primary = e;
      throw e;
    } finally {
      try {
        pollutePoolSessionTenant("1");
      } catch (Exception | Error restoreFailure) {
        if (primary == null) {
          throw restoreFailure;
        }
        primary.addSuppressed(restoreFailure);
      }
    }
  }
}
