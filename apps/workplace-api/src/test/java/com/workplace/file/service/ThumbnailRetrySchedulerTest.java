package com.workplace.file.service;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.workplace.file.repository.ThumbnailRetryRepository;
import com.workplace.file.service.ThumbnailResult.Status;
import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import javax.imageio.ImageIO;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 썸네일 다시 만들기 스케줄러(WP-3262). 스케줄러가 단계마다 따로 커밋하는 것을 봐야 해서 비-{@code @Transactional}(커밋) 테스트다. 다른 테스트가
 * 커밋해 둔 표시 행이 함께 처리될 수 있으므로 단언과 생성기 가로채기는 내가 만든 행의 원본 경로로만 한다.
 */
class ThumbnailRetrySchedulerTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired FileUploadService fileUploadService;
  @Autowired ThumbnailRetryScheduler scheduler;
  @Autowired FileStore fileStore;
  @MockitoSpyBean ThumbnailGenerator thumbnailGenerator;
  @MockitoSpyBean ThumbnailRetryRepository repository;
  @Autowired TenantScopedRunner tenantRunner;
  @Autowired PlatformTransactionManager txManager;

  private final List<Long> fileIds = new ArrayList<>();
  private long owner;

  /** 스케줄러가 보는 file 행의 열. */
  private record Row(
      String storagePath, String thumbnailPath, OffsetDateTime retryAt, int attempts) {}

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = callInTenant(1L, () -> withMembership(TestFixtures.createHuman(dsl)));
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(owner)).execute();
          dsl.deleteFrom(USER).where(USER.ID.eq(owner)).execute();
        });
    fileIds.clear();
    TenantContext.clear();
  }

  @Test
  void markedImage_getsThumbnail_outsideTransaction() throws Exception {
    long fileId = markedImage();
    AtomicReference<Boolean> txActive = new AtomicReference<>();
    onGenerate(
        fileId,
        inv -> {
          txActive.set(TransactionSynchronizationManager.isActualTransactionActive());
          return inv.callRealMethod();
        });

    scheduler.runOnce();

    assertThat(txActive.get()).isFalse();
    Row row = row(fileId);
    assertThat(row.thumbnailPath()).isNotNull();
    assertThat(Path.of(row.thumbnailPath()).isAbsolute()).isFalse();
    assertThat(fileStore.exists(row.thumbnailPath())).isTrue();
    assertThat(row.retryAt()).isNull();
  }

  @Test
  void busy_keepsAttempts_andIsMadeLater() throws Exception {
    long fileId = markedImage();
    onGenerate(fileId, inv -> ThumbnailResult.of(Status.BUSY));
    OffsetDateTime before = OffsetDateTime.now();

    scheduler.runOnce();

    Row row = row(fileId);
    assertThat(row.attempts()).isZero();
    assertThat(row.retryAt()).isAfter(before).isBefore(before.plusMinutes(5));
    assertThat(row.thumbnailPath()).isNull();

    onGenerate(fileId, inv -> inv.callRealMethod());
    makeDue(fileId);
    scheduler.runOnce();

    assertThat(row(fileId).thumbnailPath()).isNotNull();
  }

  /** WP-3277: 만들 수 없는 이미지는 횟수를 상한으로 적는다 — 복사본이 물려받아 다시 디코드하지 않게. */
  @Test
  void unsupported_recordsMaxAttempts() throws Exception {
    long fileId = markedImage();
    onGenerate(fileId, inv -> ThumbnailResult.of(Status.UNSUPPORTED));

    scheduler.runOnce();

    assertThat(row(fileId).retryAt()).isNull();
    assertThat(row(fileId).attempts()).isEqualTo(ThumbnailRetryScheduler.MAX_ATTEMPTS);
  }

  @Test
  void failedFiveTimes_stopsRetrying() throws Exception {
    long fileId = markedImage();
    Path source = sourceOf(fileId);
    onGenerate(fileId, inv -> ThumbnailResult.of(Status.FAILED));

    for (int attempt = 1; attempt <= 4; attempt++) {
      makeDue(fileId);
      OffsetDateTime before = OffsetDateTime.now();
      scheduler.runOnce();
      assertThat(row(fileId).attempts()).isEqualTo(attempt);
      assertThat(row(fileId).retryAt()).isAfter(before.plusMinutes(9));
    }
    makeDue(fileId);
    scheduler.runOnce();

    assertThat(row(fileId).attempts()).isEqualTo(5);
    assertThat(row(fileId).retryAt()).isNull();

    scheduler.runOnce();

    verify(thumbnailGenerator, times(5)).generateWithoutWaiting(eq(source), any());
  }

  @Test
  void attempts_areCommittedBeforeDecoding() throws Exception {
    long fileId = markedImage();
    AtomicReference<Integer> seen = new AtomicReference<>();
    onGenerate(
        fileId,
        inv -> {
          // 새 트랜잭션에서 읽으므로 커밋된 값만 보인다.
          seen.set(row(fileId).attempts());
          return inv.callRealMethod();
        });

    scheduler.runOnce();

    assertThat(seen.get()).isEqualTo(1);
  }

  /** 마지막 시도 중 프로세스가 죽어도 다시 집히지 않을 표시가 남지 않게, 집을 때 이미 비운다. */
  @Test
  void lastAttempt_clearsMarkBeforeDecoding() throws Exception {
    long fileId = markedImage();
    cleanupInTenant(
        1L,
        () -> dsl.update(FILE).set(FILE.THUMBNAIL_ATTEMPTS, 4).where(FILE.ID.eq(fileId)).execute());
    AtomicReference<Row> seen = new AtomicReference<>();
    onGenerate(
        fileId,
        inv -> {
          seen.set(row(fileId));
          return ThumbnailResult.of(Status.BUSY);
        });

    scheduler.runOnce();

    assertThat(seen.get().attempts()).isEqualTo(5);
    assertThat(seen.get().retryAt()).isNull();
    // 예산 부족이면 횟수와 시각을 돌려받아 다시 집힌다.
    assertThat(row(fileId).attempts()).isEqualTo(4);
    assertThat(row(fileId).retryAt()).isNotNull();
  }

  /** 디코더가 Error 를 던져도 그 회차의 다음 파일은 만들어진다. */
  @Test
  void errorOnOneFile_doesNotStopTheNext() throws Exception {
    long broken = markedImage();
    long next = markedImage();
    setRetryAt(broken, OffsetDateTime.now().minusDays(2));
    onGenerate(
        broken,
        inv -> {
          throw new StackOverflowError("boom");
        });

    scheduler.runOnce();

    assertThat(row(broken).thumbnailPath()).isNull();
    assertThat(row(next).thumbnailPath()).isNotNull();
  }

  @Test
  void rowDeletedWhileGenerating_leavesNoThumbnailFile() throws Exception {
    long fileId = markedImage();
    AtomicReference<String> created = new AtomicReference<>();
    onGenerate(
        fileId,
        inv -> {
          ThumbnailResult result = (ThumbnailResult) inv.callRealMethod();
          created.set(result.path());
          cleanupInTenant(1L, () -> dsl.deleteFrom(FILE).where(FILE.ID.eq(fileId)).execute());
          return result;
        });

    scheduler.runOnce();

    assertThat(created.get()).isNotNull();
    assertThat(Files.exists(Path.of(created.get()))).isFalse();
  }

  /** 저장소가 잠깐 끊겨도 원본은 안 보인다 — 표시를 바로 지우지 않고 실패로 세다가 상한에서 멈춘다. */
  @Test
  void missingSourceBlob_isDelayed_andStopsAfterFiveAttempts() throws Exception {
    long fileId = markedImage();
    Files.delete(sourceOf(fileId));
    OffsetDateTime before = OffsetDateTime.now();

    scheduler.runOnce();

    assertThat(row(fileId).attempts()).isEqualTo(1);
    assertThat(row(fileId).retryAt()).isAfter(before.plusMinutes(9));

    for (int attempt = 2; attempt <= 5; attempt++) {
      makeDue(fileId);
      scheduler.runOnce();
    }

    assertThat(row(fileId).attempts()).isEqualTo(5);
    assertThat(row(fileId).retryAt()).isNull();
    assertThat(row(fileId).thumbnailPath()).isNull();
  }

  /** 행에 묶다가 예외가 나면 새로 만든 썸네일 파일이 남지 않아야 한다. */
  @Test
  void completeThrows_deletesTheNewThumbnail() throws Exception {
    long fileId = markedImage();
    AtomicReference<String> created = captureCreated(fileId, () -> {});
    doThrow(new IllegalStateException("boom")).when(repository).complete(eq(fileId), any());

    scheduler.runOnce();

    assertThat(created.get()).isNotNull();
    assertThat(Files.exists(Path.of(created.get()))).isFalse();
    assertThat(row(fileId).thumbnailPath()).isNull();
  }

  /** 끝맺기 트랜잭션을 시작조차 못 하면 롤백 콜백이 없으므로 바깥에서 지워야 한다. */
  @Test
  void attachTransactionCannotStart_deletesTheNewThumbnail() throws Exception {
    long fileId = markedImage();
    AtomicBoolean failNextBegin = new AtomicBoolean(false);
    PlatformTransactionManager failing =
        new PlatformTransactionManager() {
          @Override
          public TransactionStatus getTransaction(TransactionDefinition definition) {
            if (failNextBegin.getAndSet(false)) {
              throw new CannotCreateTransactionException("커넥션 없음");
            }
            return txManager.getTransaction(definition);
          }

          @Override
          public void commit(TransactionStatus status) {
            txManager.commit(status);
          }

          @Override
          public void rollback(TransactionStatus status) {
            txManager.rollback(status);
          }
        };
    // 생성이 끝난 뒤의 첫 트랜잭션이 끝맺기다.
    AtomicReference<String> created = captureCreated(fileId, () -> failNextBegin.set(true));

    new ThumbnailRetryScheduler(tenantRunner, repository, thumbnailGenerator, fileStore, failing)
        .runOnce();

    assertThat(failNextBegin.get()).isFalse();
    assertThat(created.get()).isNotNull();
    assertThat(Files.exists(Path.of(created.get()))).isFalse();
    assertThat(row(fileId).thumbnailPath()).isNull();
  }

  /** 실제로 만든 썸네일의 절대경로를 받아 두고, 생성 직후 after 를 실행한다. */
  private AtomicReference<String> captureCreated(long fileId, Runnable after) {
    AtomicReference<String> created = new AtomicReference<>();
    onGenerate(
        fileId,
        inv -> {
          ThumbnailResult result = (ThumbnailResult) inv.callRealMethod();
          created.set(result.path());
          after.run();
          return result;
        });
    return created;
  }

  @Test
  void expired_notYetDue_andExhaustedRows_areSkipped() throws Exception {
    long expired = markedImage();
    long notDue = markedImage();
    long exhausted = markedImage();
    cleanupInTenant(
        1L,
        () -> {
          dsl.update(FILE)
              .set(FILE.EXPIRES_AT, OffsetDateTime.now().minusMinutes(1))
              .where(FILE.ID.eq(expired))
              .execute();
          dsl.update(FILE)
              .set(FILE.THUMBNAIL_RETRY_AT, OffsetDateTime.now().plusHours(1))
              .where(FILE.ID.eq(notDue))
              .execute();
          dsl.update(FILE).set(FILE.THUMBNAIL_ATTEMPTS, 5).where(FILE.ID.eq(exhausted)).execute();
        });

    scheduler.runOnce();

    for (long fileId : List.of(expired, notDue, exhausted)) {
      verify(thumbnailGenerator, never()).generateWithoutWaiting(eq(sourceOf(fileId)), any());
      assertThat(row(fileId).thumbnailPath()).isNull();
    }
    assertThat(row(expired).attempts()).isZero();
    assertThat(row(notDue).attempts()).isZero();
    assertThat(row(exhausted).attempts()).isEqualTo(5);
  }

  @Test
  void exceptionOnOneFile_doesNotStopTheNext() throws Exception {
    long broken = markedImage();
    long next = markedImage();
    // 먼저 집히도록 표시 시각을 더 이르게 둔다.
    setRetryAt(broken, OffsetDateTime.now().minusDays(2));
    onGenerate(
        broken,
        inv -> {
          throw new IllegalStateException("boom");
        });

    scheduler.runOnce();

    assertThat(row(broken).thumbnailPath()).isNull();
    assertThat(row(broken).attempts()).isEqualTo(1);
    assertThat(row(next).thumbnailPath()).isNotNull();
  }

  /** 트랜잭션 안 저장으로 재시도 표시만 남은 이미지 행을 커밋해 만든다. 다른 테스트의 잔여 행보다 먼저 집히게 시각을 당겨 둔다. */
  private long markedImage() throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ImageIO.write(new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB), "png", out);
    UploadSource source = UploadSource.ofBytes("사진.png", "image/png", out.toByteArray());
    long fileId =
        callInTenant(
            1L,
            () -> {
              try {
                return fileUploadService.upload(source, owner).id();
              } catch (IOException e) {
                throw new java.io.UncheckedIOException(e);
              }
            });
    fileIds.add(fileId);
    makeDue(fileId);
    return fileId;
  }

  private void makeDue(long fileId) {
    setRetryAt(fileId, OffsetDateTime.now().minusDays(1));
  }

  private void setRetryAt(long fileId, OffsetDateTime at) {
    cleanupInTenant(
        1L,
        () ->
            dsl.update(FILE).set(FILE.THUMBNAIL_RETRY_AT, at).where(FILE.ID.eq(fileId)).execute());
  }

  /** 이 파일의 원본에 대한 생성 호출만 가로챈다 — 남의 행은 실제 생성기가 처리한다. */
  private void onGenerate(long fileId, Answer<Object> answer) {
    Path source = sourceOf(fileId);
    doAnswer(answer).when(thumbnailGenerator).generateWithoutWaiting(eq(source), any());
  }

  private Path sourceOf(long fileId) {
    return fileStore.resolve(row(fileId).storagePath());
  }

  private Row row(long fileId) {
    return callInTenant(
        1L,
        () ->
            dsl.select(
                    FILE.STORAGE_PATH,
                    FILE.THUMBNAIL_PATH,
                    FILE.THUMBNAIL_RETRY_AT,
                    FILE.THUMBNAIL_ATTEMPTS)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchOne(r -> new Row(r.value1(), r.value2(), r.value3(), r.value4())));
  }
}
