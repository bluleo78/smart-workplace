package com.workplace.file.service;

import com.workplace.file.repository.ThumbnailRetryRepository;
import com.workplace.file.repository.ThumbnailRetryRepository.Claim;
import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantScopedRunner;
import java.nio.file.Path;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 재시도 표시가 남은 이미지의 썸네일을 1분마다 다시 만든다(WP-3262).
 *
 * <p>FileExtractionScheduler 와 같은 2단계다 — 테넌트별 짧은 트랜잭션에서 대상만 모은 뒤, 트랜잭션 밖에서 파일마다 집기(트랜잭션) → 생성(트랜잭션
 * 없음) → 끝맺기(트랜잭션) 순으로 처리한다. 디코드가 DB 커넥션을 쥐지 않고, 시도 횟수는 디코드 전에 커밋된다.
 */
@Slf4j
@Component
public class ThumbnailRetryScheduler {

  /**
   * 시도 횟수 상한 — 매번 실패하거나 서버를 죽이는 이미지는 여기서 멈춘다. 만들 수 없다고 판정된 이미지의 행에도 이 값을 적으므로(WP-3277), 올리면 그런 이미지의
   * 복사본이 다시 시도 대상이 된다.
   */
  static final int MAX_ATTEMPTS = 5;

  /** 한 회차에 테넌트마다 처리하는 파일 수. */
  static final int BATCH_SIZE = 50;

  /** 실패(또는 처리 중 죽음) 뒤 다시 시도하기까지의 간격. */
  static final Duration FAILURE_DELAY = Duration.ofMinutes(10);

  /** 디코드 예산이 바빠 시도하지 못했을 때의 간격. */
  static final Duration BUSY_DELAY = Duration.ofMinutes(1);

  /** 수집 단계 산출 — 어느 테넌트의 어느 파일인지. */
  private record TenantFile(long tenantId, long fileId) {}

  private final TenantScopedRunner tenantRunner;
  private final ThumbnailRetryRepository repository;
  private final ThumbnailGenerator thumbnailGenerator;
  private final FileStore fileStore;

  /** 집기·끝맺기의 짧은 트랜잭션(자기 호출은 @Transactional 프록시를 우회한다). */
  private final TransactionTemplate tx;

  public ThumbnailRetryScheduler(
      TenantScopedRunner tenantRunner,
      ThumbnailRetryRepository repository,
      ThumbnailGenerator thumbnailGenerator,
      FileStore fileStore,
      PlatformTransactionManager txManager) {
    this.tenantRunner = tenantRunner;
    this.repository = repository;
    this.thumbnailGenerator = thumbnailGenerator;
    this.fileStore = fileStore;
    this.tx = new TransactionTemplate(txManager);
  }

  /** 때가 된 파일의 썸네일을 다시 만든다. 한 파일의 실패는 다음 파일을 막지 않는다. */
  @Scheduled(fixedDelay = 60_000)
  @SchedulerLock(name = "ThumbnailRetryScheduler.runOnce")
  public void runOnce() {
    List<TenantFile> targets = new ArrayList<>();
    tenantRunner.forEachActiveTenant(
        tenantId -> {
          for (long fileId : repository.findDue(OffsetDateTime.now(), MAX_ATTEMPTS, BATCH_SIZE)) {
            targets.add(new TenantFile(tenantId, fileId));
          }
        });

    for (TenantFile target : targets) {
      try {
        tenantRunner.runInSchedulerScope(target.tenantId(), () -> retry(target.fileId()));
      } catch (RuntimeException | Error e) {
        // 디코더의 StackOverflowError 같은 Error 도 뒤 파일을 막지 않게 함께 잡는다. 집기가 커밋됐으면 횟수는 남고 FAILURE_DELAY 뒤에
        // 다시 집힌다.
        log.warn("썸네일 재생성 실패 tenant={} fileId={}", target.tenantId(), target.fileId(), e);
      }
    }
  }

  /** 파일 하나 — 집고, 트랜잭션 밖에서 만들고, 결과를 적는다. */
  private void retry(long fileId) {
    OffsetDateTime now = OffsetDateTime.now();
    Optional<Claim> claim =
        tx.execute(status -> repository.claim(fileId, now, MAX_ATTEMPTS, now.plus(FAILURE_DELAY)));
    claim.ifPresent(claimed -> finish(fileId, claimed.attempts(), generate(claimed)));
  }

  /**
   * 원본 옆에 썸네일을 만든다. 예산은 기다리지 않는다 — 뒤에서 하는 일이 업로드의 대기열을 막지 않게. 원본을 열 수 없으면 생성기가 FAILED 로 알린다(저장소가 잠깐
   * 끊긴 것일 수 있어 횟수 상한까지 다시 한다).
   */
  private ThumbnailResult generate(Claim claim) {
    Path source = fileStore.resolve(claim.storagePath());
    return thumbnailGenerator.generateWithoutWaiting(source, source.getParent());
  }

  /** 결과 종류에 따라 표시를 정리한다. */
  private void finish(long fileId, int attempts, ThumbnailResult result) {
    switch (result.status()) {
      case CREATED -> attach(fileId, fileStore.toRelative(Path.of(result.path())));
      case UNSUPPORTED ->
          tx.executeWithoutResult(status -> repository.giveUp(fileId, MAX_ATTEMPTS));
      case BUSY ->
          tx.executeWithoutResult(
              status -> repository.release(fileId, OffsetDateTime.now().plus(BUSY_DELAY)));
      case FAILED -> {
        // 다음 시각은 집을 때 이미 정했다(마지막 시도면 비어 있다).
        if (attempts >= MAX_ATTEMPTS) {
          log.warn("썸네일 재생성 포기 fileId={} — {}번 실패", fileId, attempts);
        }
      }
    }
  }

  /**
   * 만든 썸네일을 행에 묶는다. 만드는 사이 행이 지워졌거나 저장이 안 되면 새 파일을 지운다(고아 방지).
   *
   * <p>본문이 끝나기 전의 실패(트랜잭션 시작 실패 포함)는 커밋을 시도한 적이 없으므로 바로 지운다. 본문이 끝난 뒤(커밋 중)의 실패는 행이 파일을 가리킬 수도 있어,
   * 롤백이 확정될 때만 지우는 {@link FileStore#deleteOnRollback} 에 맡긴다. 두 쪽이 겹쳐 지워도 없는 파일 삭제는 아무 일도 하지 않는다.
   */
  private void attach(long fileId, String thumbnailPath) {
    AtomicBoolean bodyDone = new AtomicBoolean(false);
    try {
      tx.executeWithoutResult(
          status -> {
            fileStore.deleteOnRollback(thumbnailPath);
            if (repository.complete(fileId, thumbnailPath) == 0) {
              fileStore.deleteQuietly(thumbnailPath);
            }
            bodyDone.set(true);
          });
    } catch (RuntimeException | Error e) {
      if (!bodyDone.get()) {
        fileStore.deleteQuietly(thumbnailPath);
      }
      throw e;
    }
  }
}
