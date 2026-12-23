package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.file.service.FileUploadService;
import com.workplace.file.service.ThumbnailGenerator;
import com.workplace.file.service.ThumbnailResult;
import com.workplace.file.service.UploadSource;
import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import javax.imageio.ImageIO;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 드라이브 「blob 먼저 쓰기」(WP-1519) — 1GB 동영상 복사 동안 테넌트 할당량 advisory lock·DB 트랜잭션을 쥐지 않도록 blob 을 트랜잭션 밖에서
 * 쓰고, 저장이 실패하면 써 둔 blob 을 지우는지 본다. 운영 요청처럼 트랜잭션 밖에서 불러야 하므로 비-{@code @Transactional}(커밋) 테스트다.
 */
class DriveStagedUploadTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired DriveStagedUpload stagedUpload;
  @Autowired DriveFileService fileService;
  @Autowired DriveSpaceService spaceService;
  @Autowired FileStore fileStore;
  @Autowired FileUploadService fileUploadService;
  @MockitoSpyBean ThumbnailGenerator thumbnailGenerator;

  private final List<Long> userIds = new ArrayList<>();
  private long owner;
  private long spaceId;

  /** 쓰기 시점을 기록하는 출처 — 트랜잭션 안에서 썼는지, 어느 경로에 썼는지. */
  private static final class RecordingWriter implements UploadSource.Writer {
    final byte[] bytes;
    Boolean txActiveAtWrite;
    String writtenPath;

    RecordingWriter(byte[] bytes) {
      this.bytes = bytes;
    }

    @Override
    public void writeTo(FileStore store, String relativePath) {
      txActiveAtWrite = TransactionSynchronizationManager.isActualTransactionActive();
      writtenPath = relativePath;
      store.storeBytes(relativePath, bytes);
    }
  }

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            st -> {
              owner = withMembership(TestFixtures.createHuman(dsl));
              userIds.add(owner);
              spaceId =
                  spaceService
                      .createTeamSpace(
                          owner, "먼저쓰기_" + UUID.randomUUID().toString().substring(0, 8))
                      .id();
            });
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
          dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
          dsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          dsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
  }

  @Test
  void blob_isWrittenOutsideTransaction_andFileRowPointsToThatBlob() throws Exception {
    byte[] content = "fake-mp4".getBytes(StandardCharsets.UTF_8);
    RecordingWriter writer = new RecordingWriter(content);
    UploadSource source = new UploadSource("영상.mp4", "video/mp4", content.length, writer);

    DriveFileResponse saved =
        stagedUpload.run(source, s -> fileService.upload(owner, spaceId, null, s));

    // 바이트는 트랜잭션(=advisory xact lock·풀 커넥션) 밖에서 한 번만 썼다
    assertThat(writer.txActiveAtWrite).isFalse();
    String storagePath =
        new TransactionTemplate(txManager)
            .execute(
                st ->
                    dsl.select(FILE.STORAGE_PATH, FILE.CATEGORY)
                        .from(FILE)
                        .where(FILE.ID.eq(saved.fileId()))
                        .fetchOne(FILE.STORAGE_PATH));
    assertThat(storagePath).isEqualTo(writer.writtenPath);
    assertThat(fileStore.exists(storagePath)).isTrue();
  }

  @Test
  void failedSave_deletesStagedBlob() throws Exception {
    byte[] first = "first".getBytes(StandardCharsets.UTF_8);
    stagedUpload.run(
        new UploadSource("같은이름.mp4", "video/mp4", first.length, new RecordingWriter(first)),
        s -> fileService.upload(owner, spaceId, null, s));

    // 새 파일로만 저장(메일 첨부 저장 경로) — 같은 이름이 있어 잠금 아래에서 409. 미리 써 둔 blob 은 남지 않아야 한다.
    byte[] second = "second".getBytes(StandardCharsets.UTF_8);
    RecordingWriter writer = new RecordingWriter(second);
    assertThatThrownBy(
            () ->
                stagedUpload.run(
                    new UploadSource("같은이름.mp4", "video/mp4", second.length, writer),
                    s -> fileService.uploadNew(owner, spaceId, null, s)))
        .isInstanceOf(DriveDuplicateNameException.class);

    assertThat(writer.writtenPath).isNotNull();
    assertThat(fileStore.exists(writer.writtenPath)).isFalse();
  }

  /** WP-2600: stage 를 통과한 50MB jpg(범주 상한 10MB 초과)가 저장(upload)에서 다시 범주 검사로 막히지 않고 끝까지 저장된다. */
  @Test
  void largeImage_passesStageAndSave_underPerFileCap() throws Exception {
    long size = 50L * 1024 * 1024;
    UploadSource source =
        new UploadSource(
            "큰사진.jpg", "image/jpeg", size, (store, path) -> store.storeBytes(path, new byte[] {1}));

    DriveFileResponse saved =
        stagedUpload.run(source, s -> fileService.upload(owner, spaceId, null, s));

    assertThat(saved.fileId()).isNotNull();
  }

  /** WP-3262: 썸네일 디코드는 트랜잭션·테넌트 잠금 밖에서 하고, 만든 것은 저장 행에 묶는다. */
  @Test
  void image_thumbnailIsMadeOutsideTransaction() throws Exception {
    AtomicReference<Boolean> txActive = new AtomicReference<>();
    doAnswer(
            inv -> {
              txActive.set(TransactionSynchronizationManager.isActualTransactionActive());
              return inv.callRealMethod();
            })
        .when(thumbnailGenerator)
        .generate(any(), any());

    DriveFileResponse saved =
        stagedUpload.run(pngSource("사진.png"), s -> fileService.upload(owner, spaceId, null, s));

    assertThat(txActive.get()).isFalse();
    ThumbnailColumns row = thumbnailColumnsOf(saved.fileId());
    assertThat(row.path()).isNotNull();
    assertThat(fileStore.exists(row.path())).isTrue();
    assertThat(row.retryAt()).isNull();
  }

  /** WP-3262: 일시적 실패(BUSY·FAILED)는 파일을 저장하고 재시도 표시를 남긴다. */
  @ParameterizedTest
  @EnumSource(
      value = ThumbnailResult.Status.class,
      names = {"BUSY", "FAILED"})
  void busyThumbnail_savesFile_andMarksRetry(ThumbnailResult.Status status) throws Exception {
    doReturn(new ThumbnailResult(status, null)).when(thumbnailGenerator).generate(any(), any());

    DriveFileResponse saved =
        stagedUpload.run(pngSource("사진.png"), s -> fileService.upload(owner, spaceId, null, s));

    ThumbnailColumns row = thumbnailColumnsOf(saved.fileId());
    assertThat(row.path()).isNull();
    assertThat(row.retryAt()).isNotNull();
    assertThat(row.attempts()).isZero();
  }

  /** WP-3262: 영영 만들 수 없는 이미지는 재시도 표시를 남기지 않는다. */
  @Test
  void unsupportedThumbnail_isNotMarkedForRetry() throws Exception {
    doReturn(new ThumbnailResult(ThumbnailResult.Status.UNSUPPORTED, null))
        .when(thumbnailGenerator)
        .generate(any(), any());

    DriveFileResponse saved =
        stagedUpload.run(pngSource("사진.png"), s -> fileService.upload(owner, spaceId, null, s));

    ThumbnailColumns row = thumbnailColumnsOf(saved.fileId());
    assertThat(row.path()).isNull();
    assertThat(row.retryAt()).isNull();
  }

  /** WP-3262: 저장이 거절되면(동명 409) 미리 만든 썸네일도 지운다. */
  @Test
  void rejectedSave_deletesStagedThumbnail() throws Exception {
    stagedUpload.run(pngSource("같은이름.png"), s -> fileService.upload(owner, spaceId, null, s));

    AtomicReference<String> thumbnail = new AtomicReference<>();
    doAnswer(
            inv -> {
              ThumbnailResult result = (ThumbnailResult) inv.callRealMethod();
              thumbnail.set(result.path());
              return result;
            })
        .when(thumbnailGenerator)
        .generate(any(), any());

    assertThatThrownBy(
            () ->
                stagedUpload.run(
                    pngSource("같은이름.png"), s -> fileService.uploadNew(owner, spaceId, null, s)))
        .isInstanceOf(DriveDuplicateNameException.class);

    assertThat(thumbnail.get()).isNotNull();
    assertThat(Files.exists(Path.of(thumbnail.get()))).isFalse();
  }

  /** WP-3262: 썸네일 생성에서 예외가 새면 호출부는 출처를 받지 못하므로 stageForDrive 가 써 둔 blob 을 지운다. */
  @Test
  void thumbnailException_deletesStagedBlob() {
    doThrow(new IllegalStateException("boom")).when(thumbnailGenerator).generate(any(), any());
    byte[] bytes = "png".getBytes(StandardCharsets.UTF_8);
    RecordingWriter writer = new RecordingWriter(bytes);
    UploadSource source = new UploadSource("사진.png", "image/png", bytes.length, writer);

    assertThatThrownBy(() -> fileUploadService.stageForDrive(source, Long.MAX_VALUE))
        .isInstanceOf(IllegalStateException.class);

    assertThat(writer.writtenPath).isNotNull();
    assertThat(fileStore.exists(writer.writtenPath)).isFalse();
  }

  private static UploadSource pngSource(String name) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ImageIO.write(new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB), "png", out);
    return UploadSource.ofBytes(name, "image/png", out.toByteArray());
  }

  private record ThumbnailColumns(String path, OffsetDateTime retryAt, int attempts) {}

  private ThumbnailColumns thumbnailColumnsOf(long fileId) {
    return callInTenant(
        1L,
        () ->
            dsl.select(FILE.THUMBNAIL_PATH, FILE.THUMBNAIL_RETRY_AT, FILE.THUMBNAIL_ATTEMPTS)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchOne(r -> new ThumbnailColumns(r.value1(), r.value2(), r.value3())));
  }
}
