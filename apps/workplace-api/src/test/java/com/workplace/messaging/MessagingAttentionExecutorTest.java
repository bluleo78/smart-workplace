package com.workplace.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.workplace.global.tenant.TenantContext;
import com.workplace.messaging.service.MessagingAttentionService;
import com.workplace.support.AsyncPools;
import com.workplace.support.ExternalClientMockedTestBase;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/** WP-1818: 어텐션 분류가 전용 풀에서 돌고, 그 풀이 가득 차도 이벤트 발사 풀에 영향이 없음을 검증한다. */
@ExtendWith(OutputCaptureExtension.class)
class MessagingAttentionExecutorTest extends ExternalClientMockedTestBase {

  @Autowired
  @Qualifier("messagingAttentionExecutor")
  Executor attention;

  @Autowired
  @Qualifier("aiAgentEventExecutor")
  Executor events;

  @Autowired MessagingAttentionService svc;

  /** 전용 풀의 크기·이름·테넌트 데코레이터 값을 확인한다. */
  @Test
  void attentionExecutor_isDedicatedBoundedPool() throws Exception {
    var pool = (ThreadPoolTaskExecutor) attention;
    assertThat(pool).isNotSameAs(events);
    assertThat(pool.getCorePoolSize()).isEqualTo(2);
    assertThat(pool.getMaxPoolSize()).isEqualTo(2);
    assertThat(pool.getQueueCapacity()).isEqualTo(50);
    assertThat(pool.getThreadNamePrefix()).isEqualTo("messaging-attention-");

    // 데코레이터 동작 검증 — 제출 스레드의 테넌트가 워커에서 보이는지, 워커 스레드 이름이 전용 풀인지 본다.
    AtomicReference<Long> seenTenant = new AtomicReference<>();
    AtomicReference<String> seenThread = new AtomicReference<>();
    CountDownLatch ran = new CountDownLatch(1);
    TenantContext.set(1L);
    try {
      attention.execute(
          () -> {
            seenTenant.set(TenantContext.get());
            seenThread.set(Thread.currentThread().getName());
            ran.countDown();
          });
      assertThat(ran.await(5, TimeUnit.SECONDS)).isTrue();
    } finally {
      TenantContext.clear();
    }
    assertThat(seenTenant.get()).isEqualTo(1L);
    assertThat(seenThread.get()).startsWith("messaging-attention-");
  }

  /** onChannelMessage 의 @Async 대상이 전용 풀인지 확인한다. */
  @Test
  void onChannelMessage_runsOnAttentionExecutor() throws Exception {
    Async async =
        MessagingAttentionService.class
            .getMethod("onChannelMessage", long.class)
            .getAnnotation(Async.class);
    assertThat(async.value()).isEqualTo("messagingAttentionExecutor");
  }

  /** 어텐션 풀이 가득 차도 호출은 예외 없이 돌아오고 이벤트 풀은 일을 받는다. */
  @Test
  void fullAttentionPool_doesNotRejectEventDispatch(CapturedOutput output) throws Exception {
    var pool = (ThreadPoolTaskExecutor) attention;
    var tp = pool.getThreadPoolExecutor();
    // 앞선 테스트가 풀을 쓴 뒤처럼 스레드가 이미 떠 있는 상태를 일부러 만든다. 이때는 새 일이 모두 큐로 먼저 가서,
    // 한꺼번에 넣으면 스레드가 꺼내기 전에 큐가 넘쳐 일부가 버려지곤 했다(WP-3348).
    tp.prestartAllCoreThreads();
    // 막는 일이 스레드를 잡았음을 알리는 래치. 두 스레드가 모두 잡혔는지 확인하는 데 쓴다.
    CountDownLatch held = new CountDownLatch(2);
    CountDownLatch release = new CountDownLatch(1);
    CountDownLatch done = new CountDownLatch(1);
    // 풀리지 않는 일. 스레드를 잡았음을 알리고 release 가 풀릴 때까지 막힌다.
    // 래치는 0 아래로 내려가지 않으므로 큐를 채우는 50건도 같은 일을 넣는다.
    Runnable block =
        () -> {
          held.countDown();
          try {
            release.await();
          } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
          }
        };
    try {
      // 먼저 막는 일 2건을 넣고, 두 스레드가 모두 그 일을 잡을 때까지 기다린다.
      // 두 스레드가 잡은 뒤에 큐를 채워야 큐 크기(50)가 정확히 잡힌다.
      attention.execute(block);
      attention.execute(block);
      assertThat(held.await(3, TimeUnit.SECONDS)).isTrue();
      // 스레드가 모두 막혀 있으니 나머지 50건은 큐에 쌓인다. 큐 넣기는 호출한 스레드에서 끝난다.
      for (int i = 0; i < 50; i++) {
        attention.execute(block);
      }
      assertThat(tp.getQueue()).hasSize(50);
      // 이 시점에 이미 버려진 일이 있으면 채우는 순서가 틀린 것이므로 먼저 확인한다.
      assertThat(output.getAll()).doesNotContain("[messaging-attention] 실행 큐 초과");

      assertThatCode(() -> svc.onChannelMessage(Long.MAX_VALUE)).doesNotThrowAnyException();
      // 전용 풀로 라우팅돼 큐 초과로 버려졌음을 거절 로그로 증명한다(옛 코드는 이 로그가 없다).
      assertThat(output.getAll()).contains("[messaging-attention] 실행 큐 초과");

      events.execute(done::countDown);
      assertThat(done.await(3, TimeUnit.SECONDS)).isTrue();
    } finally {
      release.countDown();
      AsyncPools.awaitIdle(attention);
    }
  }
}
