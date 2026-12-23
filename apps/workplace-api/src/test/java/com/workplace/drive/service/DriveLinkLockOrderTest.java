package com.workplace.drive.service;

import static com.workplace.jooq.Tables.CHANNEL;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.messaging.dto.CreateMessageRequest;
import com.workplace.messaging.service.ChannelService;
import com.workplace.messaging.service.MessageService;
import com.workplace.support.RowLockWaits;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** 여러 파일을 거는 메시지와 일괄 이동의 파일 잠금 순서(WP-3316) — 둘 다 id 오름차순이어야 교착하지 않는다. */
class DriveLinkLockOrderTest extends DriveSpaceTransferTestSupport {

  @Autowired ChannelService channelService;
  @Autowired MessageService messageService;
  @Autowired PlatformTransactionManager txManager;

  private long channelId;

  /** 상위 클래스의 사용자 삭제보다 먼저 돈다. */
  @AfterEach
  void cleanupChannel() {
    cleanupInTenant(
        1L, () -> baseDsl.deleteFrom(CHANNEL).where(CHANNEL.ID.eq(channelId)).execute());
  }

  @Test
  void 큰_id_부터_거는_메시지와_id_순_일괄_잠금은_교착하지_않는다() throws Exception {
    long small = file(source, null, "a.txt");
    long big = file(source, null, "b.txt");
    assertThat(small).isLessThan(big);
    channelId = channelService.create(owner, "잠금순서-" + UUID.randomUUID(), "PUBLIC").id();

    ExecutorService pool = Executors.newFixedThreadPool(2);
    CompletableFuture<Void> smallLocked = new CompletableFuture<>();
    CompletableFuture<Void> lockBig = new CompletableFuture<>();
    try {
      // 일괄 이동 흉내 — id 오름차순으로 배타 잠금한다. 두 번째 잠금은 메시지가 기다리는 것을 본 뒤에 건다.
      Future<?> mover =
          pool.submit(
              () ->
                  inTenantTx(
                      () -> {
                        lockRow(small);
                        smallLocked.complete(null);
                        lockBig.orTimeout(30, TimeUnit.SECONDS).join();
                        lockRow(big);
                      }));
      smallLocked.get(10, TimeUnit.SECONDS);
      Future<?> sender =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  return messageService.create(
                      owner,
                      channelId,
                      new CreateMessageRequest("파일", null, List.of(), List.of(big, small)));
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(sender);
      lockBig.complete(null);
      // 교착이면 둘 중 하나가 예외로 끝난다.
      mover.get(20, TimeUnit.SECONDS);
      sender.get(20, TimeUnit.SECONDS);
    } finally {
      lockBig.complete(null);
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
    assertThat(linkedSpaces(small)).hasSize(1);
    assertThat(linkedSpaces(big)).hasSize(1);
  }

  private void inTenantTx(Runnable work) {
    TenantContext.set(1L);
    try {
      new TransactionTemplate(txManager).executeWithoutResult(s -> work.run());
    } finally {
      TenantContext.clear();
    }
  }

  private void lockRow(long fileId) {
    baseDsl
        .select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(fileId))
        .forUpdate()
        .fetch();
  }
}
