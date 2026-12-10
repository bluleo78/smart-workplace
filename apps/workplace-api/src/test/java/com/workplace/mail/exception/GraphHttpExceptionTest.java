package com.workplace.mail.exception;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Graph delta 커서 만료 판정(WP-2625 5회차 /code-review 3) — 만료면 커서를 비우고 경계부터 다시 받는다. */
class GraphHttpExceptionTest {

  @ParameterizedTest
  @ValueSource(
      strings = {
        "syncStateNotFound",
        "resyncRequired",
        "SyncStateInvalid",
        "ErrorInvalidSyncStateData",
        "RESYNCREQUIRED"
      })
  void expiredCodes_even400_areExpired(String code) {
    assertThat(new GraphHttpException(400, code).isExpiredCursor()).isTrue();
  }

  @Test
  void status410_isExpired() {
    assertThat(new GraphHttpException(410).isExpiredCursor()).isTrue();
  }

  @Test
  void otherErrors_areNotExpired() {
    assertThat(new GraphHttpException(400, "BadRequest").isExpiredCursor()).isFalse();
    assertThat(new GraphHttpException(503).isExpiredCursor()).isFalse();
  }
}
