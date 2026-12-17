package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/** 멈춘 원본 읽기를 끊는 입력 스트림 단위 테스트(WP-2991 리뷰 후속). */
class IdleTimeoutInputStreamTest {

  @Test
  void reads_whole_stream() throws Exception {
    try (InputStream in =
        new IdleTimeoutInputStream(
            new ByteArrayInputStream("hello".getBytes(StandardCharsets.UTF_8)),
            Duration.ofSeconds(5))) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      in.transferTo(out);
      assertThat(out.toString(StandardCharsets.UTF_8)).isEqualTo("hello");
    }
  }

  @Test
  @Timeout(10)
  void stalled_read_is_cut_and_reported_as_io_error() {
    // 한 바이트를 준 뒤 닫힐 때까지 멈추는 스트림 — 닫히면 HttpClient 처럼 -1 을 돌려준다
    CountDownLatch closed = new CountDownLatch(1);
    InputStream stalling =
        new InputStream() {
          private boolean sent;

          @Override
          public int read() {
            if (!sent) {
              sent = true;
              return 'a';
            }
            try {
              closed.await();
            } catch (InterruptedException e) {
              Thread.currentThread().interrupt();
            }
            return -1;
          }

          @Override
          public void close() {
            closed.countDown();
          }
        };
    InputStream in = new IdleTimeoutInputStream(stalling, Duration.ofMillis(200));

    assertThatThrownBy(() -> in.transferTo(new ByteArrayOutputStream()))
        .isInstanceOf(IOException.class)
        .hasMessageContaining("멈춰");
    assertThat(closed.getCount()).isZero();
  }
}
