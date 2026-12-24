package com.workplace.mail.outbound;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.time.Duration;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 읽기 한 번이 정한 시간 동안 멈추면 스트림을 닫아 끊는 입력 스트림(WP-2991 리뷰 후속).
 *
 * <p>Java HttpClient 의 {@code HttpRequest.timeout} 은 응답 헤더까지만 재고 본문 읽기에는 제한이 없어, 원본 호스트가 본문 중간에 멈추면
 * 읽는 스레드가 무기한 붙잡힌다. 감시 스레드가 읽는 중인 시간만 재어(읽기 사이에 받는 쪽으로 쓰는 시간은 세지 않는다) 넘으면 원본을 닫고, 그 뒤의 읽기는 닫힌 스트림이
 * 돌려주는 끝(-1)을 정상 끝으로 보지 않고 IOException 으로 알린다.
 */
final class IdleTimeoutInputStream extends FilterInputStream {

  /** 모든 스트림이 함께 쓰는 감시 스레드 하나 — 데몬이라 종료를 막지 않는다. */
  private static final ScheduledExecutorService WATCHDOG = watchdog();

  /**
   * 취소한 감시 작업을 큐에서 바로 지우는 감시 스레드를 만든다. 조회마다 감시 작업이 하나씩 생기는데, 기본값은 취소해도 다음 실행 시각(제한 시간의 1/4)까지 큐에 남아
   * 끝난 조회의 작업과 스트림이 쌓인다.
   */
  private static ScheduledExecutorService watchdog() {
    ScheduledThreadPoolExecutor executor =
        new ScheduledThreadPoolExecutor(
            1, Thread.ofPlatform().daemon().name("graph-stream-watchdog").factory());
    executor.setRemoveOnCancelPolicy(true);
    return executor;
  }

  private final Duration idle;

  /** 읽기를 시작한 시각(nanoTime, 읽는 중이 아니면 0) — 감시 스레드는 이 값만 본다. */
  private final AtomicLong readingSince = new AtomicLong();

  private final AtomicBoolean timedOut = new AtomicBoolean();

  private final ScheduledFuture<?> watch;

  IdleTimeoutInputStream(InputStream in, Duration idle) {
    super(in);
    this.idle = idle;
    long checkMillis = Math.max(1, idle.toMillis() / 4);
    this.watch =
        WATCHDOG.scheduleWithFixedDelay(
            this::check, checkMillis, checkMillis, TimeUnit.MILLISECONDS);
  }

  /** 읽기가 제한을 넘겼으면 원본을 닫는다(한 번만). */
  private void check() {
    long since = readingSince.get();
    if (since != 0
        && System.nanoTime() - since > idle.toNanos()
        && timedOut.compareAndSet(false, true)) {
      try {
        in.close();
      } catch (IOException | RuntimeException ignored) {
        // 읽는 쪽이 시간 초과로 알린다
      }
    }
  }

  @Override
  public int read() throws IOException {
    byte[] one = new byte[1];
    int n = read(one, 0, 1);
    return n == -1 ? -1 : one[0] & 0xff;
  }

  @Override
  public int read(byte[] b, int off, int len) throws IOException {
    readingSince.set(System.nanoTime());
    try {
      int n = super.read(b, off, len);
      if (timedOut.get()) {
        throw idleException(null);
      }
      return n;
    } catch (IOException e) {
      if (timedOut.get()) {
        throw idleException(e);
      }
      throw e;
    } finally {
      readingSince.set(0);
    }
  }

  @Override
  public void close() throws IOException {
    watch.cancel(false);
    super.close();
  }

  private IOException idleException(IOException cause) {
    return new IOException("원본 스트림이 " + idle.toSeconds() + "초 동안 멈춰 끊었다", cause);
  }
}
