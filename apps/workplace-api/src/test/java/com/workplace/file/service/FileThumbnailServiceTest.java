package com.workplace.file.service;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;

import com.workplace.file.dto.FileUploadResponse;
import com.workplace.file.service.FileUploadService.FileContentResult;
import com.workplace.file.service.FileUploadService.ThumbnailLookup;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import javax.imageio.ImageIO;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * 업로드 시 썸네일 생성/신뢰 read 검증. 썸네일은 트랜잭션 밖에서만 만들므로(WP-3262) 운영 요청처럼 트랜잭션 없이 부르는
 * 비-{@code @Transactional}(커밋) 테스트다.
 */
class FileThumbnailServiceTest extends IntegrationTestBase {
  @Autowired DSLContext dsl;
  @Autowired FileUploadService fileUploadService;
  @MockitoSpyBean ThumbnailGenerator thumbnailGenerator;

  private final List<Long> userIds = new ArrayList<>();

  /** 업로드 경로는 TenantContext 를 요구한다 — 테스트에선 tenant#1 로 고정. */
  @BeforeEach
  void setTenantContext() {
    TenantContext.set(1L);
  }

  /** 커밋한 행을 지우고 ThreadLocal 누수를 막는다. */
  @AfterEach
  void cleanup() {
    TenantContext.clear();
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
          dsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
        });
    userIds.clear();
  }

  private long seedUser() {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "ft_" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Ft" + s)
            .set(USER.EMAIL, "ft_" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    userIds.add(id);
    return id;
  }

  private String thumbnailPathOf(long fileId) {
    return callInTenant(
        1L,
        () ->
            dsl.select(FILE.THUMBNAIL_PATH)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchOne(FILE.THUMBNAIL_PATH));
  }

  private byte[] pngBytes(int w, int h) throws Exception {
    BufferedImage img = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ImageIO.write(img, "png", out);
    return out.toByteArray();
  }

  /** IMAGE 업로드 → thumbnail_path 채워짐 + getThumbnailContentTrusted 가 image/png 반환. */
  @Test
  void imageUpload_generatesThumbnail() throws Exception {
    long u = seedUser();
    MockMultipartFile png =
        new MockMultipartFile("file", "pic.png", "image/png", pngBytes(400, 300));

    FileUploadResponse uploaded = fileUploadService.uploadFiles(List.of(png), u).get(0);

    String tp = thumbnailPathOf(uploaded.id());
    assertThat(tp).isNotNull();
    Optional<FileContentResult> thumb =
        callInTenant(1L, () -> trustedThumbnail(uploaded.id())).content();
    assertThat(thumb).isPresent();
    assertThat(thumb.get().mimeType()).isEqualTo("image/png");
  }

  /** 비IMAGE 업로드 → thumbnail_path null + 신뢰 read 는 「없음」(곧 만들어질 것이 아니다). */
  @Test
  void textUpload_hasNoThumbnail() throws Exception {
    long u = seedUser();
    MockMultipartFile txt =
        new MockMultipartFile("file", "memo.txt", "text/plain", "hello".getBytes());

    FileUploadResponse uploaded = fileUploadService.uploadFiles(List.of(txt), u).get(0);

    String tp = thumbnailPathOf(uploaded.id());
    assertThat(tp).isNull();
    ThumbnailLookup found = callInTenant(1L, () -> trustedThumbnail(uploaded.id()));
    assertThat(found.content()).isEmpty();
    assertThat(found.pending()).isFalse();
  }

  /** WP-3262: 코어 업로드에서 예산이 바쁘면 원본은 저장하고 재시도 표시를 남긴다 — 조회는 「곧 만들어짐」으로 알린다. */
  @Test
  void busyThumbnail_coreUpload_marksRetry() throws Exception {
    long u = seedUser();
    doReturn(new ThumbnailResult(ThumbnailResult.Status.BUSY, null))
        .when(thumbnailGenerator)
        .generate(any(), any());
    MockMultipartFile png = new MockMultipartFile("file", "pic.png", "image/png", pngBytes(40, 30));

    FileUploadResponse uploaded = fileUploadService.uploadFiles(List.of(png), u).get(0);

    assertThat(thumbnailPathOf(uploaded.id())).isNull();
    OffsetDateTime retryAt =
        callInTenant(
            1L,
            () ->
                dsl.select(FILE.THUMBNAIL_RETRY_AT)
                    .from(FILE)
                    .where(FILE.ID.eq(uploaded.id()))
                    .fetchOne(FILE.THUMBNAIL_RETRY_AT));
    assertThat(retryAt).isNotNull();
    ThumbnailLookup found = callInTenant(1L, () -> trustedThumbnail(uploaded.id()));
    assertThat(found.content()).isEmpty();
    assertThat(found.pending()).isTrue();
  }

  private ThumbnailLookup trustedThumbnail(long fileId) {
    try {
      return fileUploadService.getThumbnailContentTrusted(fileId);
    } catch (java.io.IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }
}
