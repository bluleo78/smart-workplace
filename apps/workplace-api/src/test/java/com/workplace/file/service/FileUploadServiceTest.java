package com.workplace.file.service;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.workplace.file.dto.FileUploadResponse;
import com.workplace.file.exception.FileNotFoundException;
import com.workplace.file.exception.FileSizeLimitExceededException;
import com.workplace.file.service.FileUploadService.FileContentResult;
import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.user.AvatarTestImages;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.transaction.TestTransaction;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class FileUploadServiceTest extends IntegrationTestBase {

  @Autowired private FileUploadService fileUploadService;

  @Autowired private DSLContext dsl;
  @MockitoSpyBean private FileStore fileStore;
  @MockitoSpyBean private ThumbnailGenerator thumbnailGenerator;

  private Long testUserId;
  private Long otherUserId;

  @BeforeEach
  void setUp() {
    // 업로드 경로는 TenantContext(요청 스레드 테넌트)를 요구한다 — 테스트에선 tenant#1 로 고정.
    TenantContext.set(1L);
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "filetest_user")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "File Test User")
            .set(USER.EMAIL, "filetest@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();

    otherUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "other_user")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Other User")
            .set(USER.EMAIL, "other@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
  }

  @Test
  void uploadFiles_imageFile_success() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "test.png", "image/png", "fake-png-content".getBytes());

    List<FileUploadResponse> responses = fileUploadService.uploadFiles(List.of(file), testUserId);

    assertThat(responses).hasSize(1);
    FileUploadResponse response = responses.get(0);
    assertThat(response.id()).isNotNull();
    assertThat(response.originalName()).isEqualTo("test.png");
    assertThat(response.mimeType()).isEqualTo("image/png");
    assertThat(response.fileCategory()).isEqualTo("IMAGE");
    assertThat(response.fileSize()).isEqualTo("fake-png-content".length());

    // storage_path 가 상대경로로 저장되는지 검증(절대경로 금지).
    String storagePath =
        dsl.select(FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(response.id()))
            .fetchOne(FILE.STORAGE_PATH);
    assertThat(Path.of(storagePath).isAbsolute()).isFalse();
    assertThat(storagePath).contains("tenant-1/files/");
  }

  @Test
  void uploadFiles_svgFile_success() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "icon.svg", "image/svg+xml", "<svg></svg>".getBytes());

    List<FileUploadResponse> responses = fileUploadService.uploadFiles(List.of(file), testUserId);

    assertThat(responses).hasSize(1);
    FileUploadResponse response = responses.get(0);
    assertThat(response.originalName()).isEqualTo("icon.svg");
    assertThat(response.mimeType()).isEqualTo("image/svg+xml");
    assertThat(response.fileCategory()).isEqualTo("IMAGE");
  }

  @Test
  void uploadFiles_pdfFile_success() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "doc.pdf", "application/pdf", "fake-pdf-content".getBytes());

    List<FileUploadResponse> responses = fileUploadService.uploadFiles(List.of(file), testUserId);

    assertThat(responses).hasSize(1);
    assertThat(responses.get(0).fileCategory()).isEqualTo("PDF");
  }

  @Test
  void uploadFiles_csvFile_success() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "data.csv", "text/csv", "a,b,c\n1,2,3".getBytes());

    List<FileUploadResponse> responses = fileUploadService.uploadFiles(List.of(file), testUserId);

    assertThat(responses).hasSize(1);
    assertThat(responses.get(0).fileCategory()).isEqualTo("DATA");
  }

  @Test
  void uploadFiles_textFile_success() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "note.txt", "text/plain", "hello world".getBytes());

    List<FileUploadResponse> responses = fileUploadService.uploadFiles(List.of(file), testUserId);

    assertThat(responses).hasSize(1);
    assertThat(responses.get(0).fileCategory()).isEqualTo("TEXT");
  }

  // #732: Content-Type 유실(octet-stream) 업로드도 .html 확장자 폴백으로 text/html 로 저장돼
  // 프론트 미리보기가 HTML 렌더 분기를 타게 한다(과거엔 octet-stream 으로 남아 미리보기 실패).
  @Test
  void uploadFiles_htmlFile_octetStreamFallsBackToTextHtml() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile(
            "files",
            "page.html",
            "application/octet-stream",
            "<!doctype html><h1>hi</h1>".getBytes());

    List<FileUploadResponse> responses = fileUploadService.uploadFiles(List.of(file), testUserId);

    assertThat(responses).hasSize(1);
    assertThat(responses.get(0).mimeType()).isEqualTo("text/html");
  }

  @Test
  void uploadFiles_previouslyBlockedType_storedAsOther() throws IOException {
    // 과거 화이트리스트에서 차단되던 유형(.exe)도 이제 저장 허용 — 미분류는 OTHER 카테고리로 저장된다.
    MockMultipartFile file =
        new MockMultipartFile(
            "files", "app.exe", "application/x-msdownload", "fake-exe".getBytes());

    List<FileUploadResponse> responses = fileUploadService.uploadFiles(List.of(file), testUserId);

    assertThat(responses).hasSize(1);
    assertThat(responses.get(0).originalName()).isEqualTo("app.exe");
    assertThat(responses.get(0).fileCategory()).isEqualTo("OTHER");
  }

  @Test
  void uploadFiles_otherTypeTooLarge_throwsException() {
    // OTHER 한도 25MB 초과 → 크기 예외.
    byte[] bigContent = new byte[26 * 1024 * 1024];
    MockMultipartFile file =
        new MockMultipartFile("files", "big.bin", "application/octet-stream", bigContent);

    assertThatThrownBy(() -> fileUploadService.uploadFiles(List.of(file), testUserId))
        .isInstanceOf(FileSizeLimitExceededException.class)
        // WP-834: 영문 범주(OTHER) 대신 사용자 말 + 파일 이름.
        .hasMessage("이 형식의 파일은 최대 25MB까지 업로드할 수 있습니다: big.bin");
  }

  @Test
  void uploadFiles_imageTooLarge_throwsException() {
    // IMAGE 한도 10MB 초과 케이스로 11MB 사용
    byte[] bigContent = new byte[11 * 1024 * 1024];
    MockMultipartFile file = new MockMultipartFile("files", "big.png", "image/png", bigContent);

    assertThatThrownBy(() -> fileUploadService.uploadFiles(List.of(file), testUserId))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("이미지 파일은 최대 10MB까지 업로드할 수 있습니다: big.png");
  }

  @Test
  void uploadFiles_pdfOver10MB_isAccepted() throws IOException {
    // WP-803: PDF 한도는 100MB — 예전 한도(10MB)를 넘는 11MB 도 받는다
    MockMultipartFile file =
        new MockMultipartFile("files", "big.pdf", "application/pdf", new byte[11 * 1024 * 1024]);

    assertThat(fileUploadService.uploadFiles(List.of(file), testUserId)).hasSize(1);
  }

  @Test
  void uploadFiles_documentOver100MB_throwsException() {
    // WP-803: DOCUMENT 한도 100MB 초과 — 크기만 크게 알리는 스텁이라 100MB 배열을 만들지 않는다
    MockMultipartFile file =
        new MockMultipartFile(
            "files",
            "big.docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            new byte[0]) {
          @Override
          public long getSize() {
            return 100L * 1024 * 1024 + 1;
          }
        };

    assertThatThrownBy(() -> fileUploadService.uploadFiles(List.of(file), testUserId))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("문서 파일은 최대 100MB까지 업로드할 수 있습니다: big.docx");
  }

  /** 크기만 크게 알리는 스텁 — 1GB 배열을 만들지 않고 크기 상한 판정만 본다(실제 저장되는 바이트는 0). */
  private static MockMultipartFile sizedStub(String name, String contentType, long size) {
    return new MockMultipartFile("files", name, contentType, new byte[0]) {
      @Override
      public long getSize() {
        return size;
      }
    };
  }

  private static final long GB = 1024L * 1024 * 1024;

  /** WP-2600: 드라이브 전용 stage — 형식(범주 상한 100MB 등)과 무관하게 파일당 상한 하나로만 검사한다. */
  @Test
  void stageForDrive_anyFormatUpToPerFileCap_isStaged() {
    long cap = GB;
    for (UploadSource src :
        List.of(
            UploadSource.of(sizedStub("big.zip", "application/zip", 200L * 1024 * 1024)),
            UploadSource.of(sizedStub("p.jpg", "image/jpeg", 50L * 1024 * 1024)),
            UploadSource.of(sizedStub("d.pdf", "application/pdf", 300L * 1024 * 1024)))) {
      UploadSource staged = fileUploadService.stageForDrive(src, cap);
      assertThat(staged.writer()).isInstanceOf(UploadSource.Staged.class);
      fileUploadService.discardStaged(staged);
    }
  }

  @Test
  void stageForDrive_overPerFileCap_rejectsWithoutWriting() {
    boolean[] written = {false};
    UploadSource src =
        new UploadSource("big.zip", "application/zip", GB + 1, (store, path) -> written[0] = true);

    assertThatThrownBy(() -> fileUploadService.stageForDrive(src, GB))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("파일당 최대 1GB까지 업로드할 수 있습니다: big.zip");
    assertThat(written[0]).isFalse();
  }

  /**
   * WP-2600 리뷰 후속: 드라이브 HTML 은 스크립트 보안 검사 상한(20MB)까지만 받는다 — 넘으면 검사할 수 없는 HTML 이 저장되기 때문. 20MB 딱 맞으면
   * 받는다.
   */
  @Test
  void stageForDrive_html_cappedAtSecurityCheckLimit() {
    long twentyMb = 20L * 1024 * 1024;
    UploadSource ok = UploadSource.of(sizedStub("page.html", "text/html", twentyMb));
    UploadSource staged = fileUploadService.stageForDrive(ok, GB);
    assertThat(staged.writer()).isInstanceOf(UploadSource.Staged.class);
    fileUploadService.discardStaged(staged);

    boolean[] written = {false};
    UploadSource over =
        new UploadSource("big.html", "text/html", twentyMb + 1, (store, path) -> written[0] = true);
    assertThatThrownBy(() -> fileUploadService.stageForDrive(over, GB))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("HTML 파일은 최대 20MB까지 업로드할 수 있습니다: big.html");
    assertThat(written[0]).isFalse();

    // 파라미터가 붙은 text/html·범용 mime + .html 이름도 HTML 로 본다(보안 검사와 같은 판정)
    for (UploadSource src :
        List.of(
            new UploadSource(
                "a.html", "text/html; charset=utf-8", twentyMb + 1, (store, path) -> {}),
            new UploadSource("b.html", "TEXT/HTML", twentyMb + 1, (store, path) -> {}),
            new UploadSource("c.html", "binary/octet-stream", twentyMb + 1, (store, path) -> {}))) {
      assertThatThrownBy(() -> fileUploadService.stageForDrive(src, GB))
          .isInstanceOf(FileSizeLimitExceededException.class)
          .hasMessageContaining("HTML 파일은 최대 20MB");
    }

    // Content-Type 이 비어도 확장자로 HTML 이면 같은 상한
    UploadSource byName =
        new UploadSource("x.htm", null, twentyMb + 1, (store, path) -> written[0] = true);
    assertThatThrownBy(() -> fileUploadService.stageForDrive(byName, GB))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessageContaining("HTML 파일은 최대 20MB");
  }

  @Test
  void uploadForDrive_perFileCap_boundary() throws IOException {
    assertThat(
            fileUploadService
                .uploadForDrive(
                    UploadSource.of(sizedStub("p.jpg", "image/jpeg", 50L * 1024 * 1024)),
                    testUserId,
                    GB)
                .fileCategory())
        .isEqualTo("IMAGE");
    assertThat(
            fileUploadService
                .uploadForDrive(
                    UploadSource.of(sizedStub("z.zip", "application/zip", GB)), testUserId, GB)
                .originalName())
        .isEqualTo("z.zip");

    MockMultipartFile over = sizedStub("z2.zip", "application/zip", GB + 1);
    assertThatThrownBy(
            () -> fileUploadService.uploadForDrive(UploadSource.of(over), testUserId, GB))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessageContaining("파일당 최대 1GB");
  }

  /** 실제로 디코드되는 작은 PNG 바이트 — 썸네일 생성 여부를 가르는 테스트용. */
  private static byte[] tinyPng() throws IOException {
    java.awt.image.BufferedImage img =
        new java.awt.image.BufferedImage(8, 8, java.awt.image.BufferedImage.TYPE_INT_RGB);
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
    javax.imageio.ImageIO.write(img, "png", out);
    return out.toByteArray();
  }

  private String thumbnailPathOf(Long fileId) {
    return dsl.select(FILE.THUMBNAIL_PATH)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.THUMBNAIL_PATH);
  }

  private OffsetDateTime retryAtOf(Long fileId) {
    return dsl.select(FILE.THUMBNAIL_RETRY_AT)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.THUMBNAIL_RETRY_AT);
  }

  /** WP-2600: 10MB 를 넘는 드라이브 이미지는 전체 디코드(OOM)를 피하려고 썸네일 없이 저장한다. */
  @Test
  void uploadForDrive_imageOver10MB_skipsThumbnail() throws IOException {
    byte[] png = tinyPng();
    long over = 10L * 1024 * 1024 + 1;
    UploadSource src =
        new UploadSource(
            "big.png", "image/png", over, (store, path) -> store.storeBytes(path, png));

    FileUploadResponse r = fileUploadService.uploadForDrive(src, testUserId, GB);

    assertThat(r.fileCategory()).isEqualTo("IMAGE");
    assertThat(thumbnailPathOf(r.id())).isNull();
    assertThat(retryAtOf(r.id())).isNull();
  }

  @Test
  void uploadForDrive_imageAtOrBelow10MB_keepsThumbnail() throws IOException {
    byte[] png = tinyPng();
    UploadSource src =
        new UploadSource(
            "edge.png",
            "image/png",
            10L * 1024 * 1024,
            (store, path) -> store.storeBytes(path, png));

    FileUploadResponse r =
        fileUploadService.uploadForDrive(fileUploadService.stageForDrive(src, GB), testUserId, GB);

    assertThat(thumbnailPathOf(r.id())).isNotNull();
  }

  /** WP-3262: 트랜잭션 안 저장은 디코드하지 않고 재시도 표시만 남긴다. */
  @Test
  void upload_imageInsideTransaction_marksRetryWithoutDecoding() throws IOException {
    UploadSource src = UploadSource.ofBytes("a.png", "image/png", tinyPng());

    FileUploadResponse r = fileUploadService.upload(src, testUserId);

    verify(thumbnailGenerator, never()).generate(any(), any());
    assertThat(thumbnailPathOf(r.id())).isNull();
    assertThat(retryAtOf(r.id())).isNotNull();
  }

  /** WP-3262: 저장 이름이 바뀌어 이미지가 아니게 되면 미리 만든 썸네일은 묶지 않고 지운다. */
  @Test
  void uploadForDrive_stagedImageSavedAsText_deletesThumbnail() throws IOException {
    UploadSource staged =
        fileUploadService.stageForDrive(UploadSource.ofBytes("a.png", "image/png", tinyPng()), GB);
    String thumbnail = ((UploadSource.Staged) staged.writer()).thumbnail().path();
    assertThat(fileStore.exists(thumbnail)).isTrue();

    FileUploadResponse r =
        fileUploadService.uploadForDrive(
            new UploadSource("a.txt", "text/plain", staged.size(), staged.writer()),
            testUserId,
            GB);

    assertThat(thumbnailPathOf(r.id())).isNull();
    assertThat(retryAtOf(r.id())).isNull();
    assertThat(fileStore.exists(thumbnail)).isFalse();
  }

  /** WP-3262: 반대로 저장 이름 때문에 이미지가 되면(미리 만들지 않음) 재시도 표시를 남긴다. */
  @Test
  void uploadForDrive_stagedTextSavedAsImage_marksRetry() throws IOException {
    UploadSource staged =
        fileUploadService.stageForDrive(UploadSource.ofBytes("a.txt", "text/plain", tinyPng()), GB);

    FileUploadResponse r =
        fileUploadService.uploadForDrive(
            new UploadSource("a.png", "image/png", staged.size(), staged.writer()), testUserId, GB);

    assertThat(thumbnailPathOf(r.id())).isNull();
    assertThat(retryAtOf(r.id())).isNotNull();
  }

  /** WP-3251: 파일은 작아도 픽셀 수가 상한(4천만)을 넘는 이미지는 업로드는 성공하되 썸네일 없이 원본만 저장한다. */
  @Test
  void uploadFiles_imageOverPixelLimit_storesOriginalOnly() throws IOException {
    // 8000×5001 8비트 회색 PNG — 바이트 상한(128MiB)에는 걸리지 않고 픽셀 상한만 넘는다. 테스트 메모리는 약 40MB.
    byte[] png =
        AvatarTestImages.encode(
            new java.awt.image.BufferedImage(
                8000, 5001, java.awt.image.BufferedImage.TYPE_BYTE_GRAY),
            "png");
    // 파일 크기 상한(10MB)이 아니라 픽셀 상한 때문에 썸네일이 빠지는지 보려는 전제.
    assertThat((long) png.length).isLessThan(FileUploadService.THUMBNAIL_MAX_SOURCE_BYTES);
    MockMultipartFile file = new MockMultipartFile("files", "huge.png", "image/png", png);

    // 트랜잭션 안 저장은 디코드하지 않으므로, 먼저 써 두는 경로로 실제 생성기의 판정을 거친다.
    FileUploadResponse response =
        fileUploadService.uploadForDrive(
            fileUploadService.stageForDrive(UploadSource.of(file), GB), testUserId, GB);

    assertThat(response.fileCategory()).isEqualTo("IMAGE");
    assertThat(thumbnailPathOf(response.id())).isNull();
    assertThat(retryAtOf(response.id())).isNull();
    String storagePath =
        dsl.select(FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(response.id()))
            .fetchOne(FILE.STORAGE_PATH);
    assertThat(fileStore.exists(storagePath)).isTrue();
    assertThat(fileStore.size(storagePath)).isEqualTo(png.length);
  }

  @Test
  void uploadFiles_smallVideo_isClassifiedVideo() throws IOException {
    // WP-1519: 동영상은 VIDEO 범주로 저장된다(예전엔 OTHER 25MB 로 떨어졌다)
    MockMultipartFile file =
        new MockMultipartFile("files", "clip.mp4", "video/mp4", "fake-mp4-bytes".getBytes());

    FileUploadResponse response = fileUploadService.uploadFiles(List.of(file), testUserId).get(0);

    assertThat(response.mimeType()).isEqualTo("video/mp4");
    assertThat(response.fileCategory()).isEqualTo("VIDEO");
    assertThat(
            dsl.select(FILE.CATEGORY)
                .from(FILE)
                .where(FILE.ID.eq(response.id()))
                .fetchOne(FILE.CATEGORY))
        .isEqualTo("VIDEO");
  }

  @Test
  void uploadFiles_octetStreamMp4_isVideoByExtension() throws IOException {
    // WP-1519: Content-Type 을 모르는 업로드(octet-stream)도 확장자로 동영상을 알아본다
    MockMultipartFile file =
        new MockMultipartFile(
            "files", "CLIP.MOV", "application/octet-stream", "fake-mov".getBytes());

    FileUploadResponse response = fileUploadService.uploadFiles(List.of(file), testUserId).get(0);

    assertThat(response.mimeType()).isEqualTo("video/quicktime");
    assertThat(response.fileCategory()).isEqualTo("VIDEO");
  }

  @Test
  void upload_videoExactly1GB_isAccepted() throws IOException {
    // WP-1519: 드라이브 경로(upload(UploadSource))의 동영상 상한은 1GB — 경계값(정확히 1GB)은 받는다
    MockMultipartFile file = sizedStub("movie.mp4", "video/mp4", GB);

    assertThat(fileUploadService.upload(UploadSource.of(file), testUserId).fileCategory())
        .isEqualTo("VIDEO");
  }

  @Test
  void upload_videoOver1GB_throwsException() {
    // WP-1519: 1GB 를 1바이트라도 넘으면 거절
    MockMultipartFile file = sizedStub("movie.webm", "video/webm", GB + 1);

    assertThatThrownBy(() -> fileUploadService.upload(UploadSource.of(file), testUserId))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("동영상 파일은 최대 1GB까지 업로드할 수 있습니다: movie.webm");
  }

  @Test
  void uploadFiles_coreEndpoint_keeps100MBCapEvenForVideo() throws IOException {
    // WP-1519: 코어 임시 업로드(/api/v1/files)는 할당량 검사 없이 24시간 보관하므로 동영상도 예전 실효 상한 100MB
    MockMultipartFile atCap = sizedStub("ok.mp4", "video/mp4", 100L * 1024 * 1024);
    assertThat(fileUploadService.uploadFiles(List.of(atCap), testUserId).get(0).fileCategory())
        .isEqualTo("VIDEO");

    MockMultipartFile over = sizedStub("big.mp4", "video/mp4", 100L * 1024 * 1024 + 1);
    assertThatThrownBy(() -> fileUploadService.uploadFiles(List.of(over), testUserId))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("동영상 파일은 최대 100MB까지 업로드할 수 있습니다: big.mp4");
  }

  @Test
  void uploadFiles_csvOver100MB_throwsException() {
    // WP-1519: 멀티파트 상한을 1GB 로 올려도 DATA 의 실효 상한(100MB)은 그대로다
    MockMultipartFile file = sizedStub("big.csv", "text/csv", 100L * 1024 * 1024 + 1);

    assertThatThrownBy(() -> fileUploadService.uploadFiles(List.of(file), testUserId))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("데이터 파일은 최대 100MB까지 업로드할 수 있습니다: big.csv");
  }

  @Test
  void categoryOf_anyVideoSubtype_isVideo_othersUnchanged() {
    // WP-1519: video/* 는 하위 형식·대소문자·매개변수와 무관하게 VIDEO
    assertThat(FileUploadService.categoryOf("video/x-matroska")).isEqualTo("VIDEO");
    assertThat(FileUploadService.categoryOf("video/x-msvideo")).isEqualTo("VIDEO");
    assertThat(FileUploadService.categoryOf("video/x-flv")).isEqualTo("VIDEO");
    assertThat(FileUploadService.categoryOf("Video/MP4; codecs=avc1")).isEqualTo("VIDEO");
    assertThat(FileUploadService.sizeLimitOf("VIDEO")).isEqualTo(GB);
    // 다른 범주는 그대로
    assertThat(FileUploadService.categoryOf("application/zip")).isEqualTo("OTHER");
    assertThat(FileUploadService.categoryOf("audio/mpeg")).isEqualTo("OTHER");
    assertThat(FileUploadService.categoryOf("application/pdf")).isEqualTo("PDF");
    assertThat(FileUploadService.sizeLimitOf("OTHER")).isEqualTo(25L * 1024 * 1024);
    assertThat(FileUploadService.sizeLimitOf("IMAGE")).isEqualTo(10L * 1024 * 1024);
    assertThat(FileUploadService.sizeLimitOf("DOCUMENT")).isEqualTo(100L * 1024 * 1024);
  }

  @Test
  void uploadFiles_textTooLarge_throwsException() {
    // TEXT 한도 10MB 초과 케이스로 11MB 사용
    byte[] bigContent = new byte[11 * 1024 * 1024];
    MockMultipartFile file = new MockMultipartFile("files", "big.txt", "text/plain", bigContent);

    assertThatThrownBy(() -> fileUploadService.uploadFiles(List.of(file), testUserId))
        .isInstanceOf(FileSizeLimitExceededException.class)
        .hasMessage("텍스트 파일은 최대 10MB까지 업로드할 수 있습니다: big.txt");
  }

  @Test
  void uploadFiles_tooManyFiles_throwsException() {
    MockMultipartFile f1 = new MockMultipartFile("files", "a.txt", "text/plain", "a".getBytes());
    MockMultipartFile f2 = new MockMultipartFile("files", "b.txt", "text/plain", "b".getBytes());
    MockMultipartFile f3 = new MockMultipartFile("files", "c.txt", "text/plain", "c".getBytes());
    MockMultipartFile f4 = new MockMultipartFile("files", "d.txt", "text/plain", "d".getBytes());

    assertThatThrownBy(() -> fileUploadService.uploadFiles(List.of(f1, f2, f3, f4), testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("파일 수를 초과했습니다");
  }

  @Test
  void getFileInfo_ownFile_success() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "info.txt", "text/plain", "content".getBytes());
    List<FileUploadResponse> uploaded = fileUploadService.uploadFiles(List.of(file), testUserId);
    Long fileId = uploaded.get(0).id();

    FileUploadResponse info = fileUploadService.getFileInfo(fileId, testUserId);

    assertThat(info.id()).isEqualTo(fileId);
    assertThat(info.originalName()).isEqualTo("info.txt");
  }

  @Test
  void getFileInfo_otherUsersFile_throwsNotFound() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "secret.txt", "text/plain", "secret".getBytes());
    List<FileUploadResponse> uploaded = fileUploadService.uploadFiles(List.of(file), testUserId);
    Long fileId = uploaded.get(0).id();

    assertThatThrownBy(() -> fileUploadService.getFileInfo(fileId, otherUserId))
        .isInstanceOf(FileNotFoundException.class);
  }

  /**
   * getFileContent()가 byte[] 대신 Resource를 반환하는지 검증. OOM 방지를 위해 스트리밍 방식(FileSystemResource)으로 파일을
   * 제공하므로 resource.getInputStream()으로 읽어 내용을 확인한다.
   */
  @Test
  void getFileContent_ownFile_returnsStreamableResource() throws IOException {
    byte[] fileBytes = "hello file content".getBytes();
    MockMultipartFile file = new MockMultipartFile("files", "content.txt", "text/plain", fileBytes);
    List<FileUploadResponse> uploaded = fileUploadService.uploadFiles(List.of(file), testUserId);
    Long fileId = uploaded.get(0).id();

    FileContentResult result = fileUploadService.getFileContent(fileId, testUserId);

    // byte[] 필드가 없고 Resource 필드로 스트리밍됨을 확인
    assertThat(result.resource()).isNotNull();
    assertThat(result.mimeType()).isEqualTo("text/plain");
    assertThat(result.originalName()).isEqualTo("content.txt");
    assertThat(result.size()).isEqualTo(fileBytes.length);

    // InputStream으로 읽어 실제 내용 동일성 검증
    try (InputStream is = result.resource().getInputStream()) {
      byte[] actual = is.readAllBytes();
      assertThat(actual).isEqualTo(fileBytes);
    }
  }

  /** 대용량 파일(스트리밍 대상)에서도 Resource가 올바르게 반환되는지 검증. 실제 OOM은 재현 불가이므로 구조적 검증(byte[] 미사용)으로 대체한다. */
  @Test
  void getFileContent_largeFile_returnsResourceWithCorrectSize() throws IOException {
    // 5MB 파일로 size 필드 정확성 검증
    byte[] largeBytes = new byte[5 * 1024 * 1024];
    new java.util.Random().nextBytes(largeBytes);
    MockMultipartFile file = new MockMultipartFile("files", "large.csv", "text/csv", largeBytes);
    List<FileUploadResponse> uploaded = fileUploadService.uploadFiles(List.of(file), testUserId);
    Long fileId = uploaded.get(0).id();

    FileContentResult result = fileUploadService.getFileContent(fileId, testUserId);

    assertThat(result.resource()).isNotNull();
    assertThat(result.size()).isEqualTo(largeBytes.length);
    assertThat(result.mimeType()).isEqualTo("text/csv");
  }

  @Test
  void getFileContent_otherUsersFile_throwsNotFound() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "mine.txt", "text/plain", "content".getBytes());
    List<FileUploadResponse> uploaded = fileUploadService.uploadFiles(List.of(file), testUserId);
    Long fileId = uploaded.get(0).id();

    assertThatThrownBy(() -> fileUploadService.getFileContent(fileId, otherUserId))
        .isInstanceOf(FileNotFoundException.class);
  }

  @Test
  void copyFile_duplicatesBlob_withNewStoragePath_permanent() throws IOException {
    MockMultipartFile file =
        new MockMultipartFile("files", "doc.txt", "text/plain", "payload".getBytes());
    FileUploadResponse src = fileUploadService.uploadFiles(List.of(file), testUserId).get(0);
    String srcPath =
        dsl.select(FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(src.id()))
            .fetchOne(FILE.STORAGE_PATH);

    long copyId = fileUploadService.copyFile(src.id(), otherUserId);

    // 새 FILE row, 다른 storage_path(= 물리적으로 분리된 디스크 파일)
    assertThat(copyId).isNotEqualTo(src.id());
    String copyPath =
        dsl.select(FILE.STORAGE_PATH)
            .from(FILE)
            .where(FILE.ID.eq(copyId))
            .fetchOne(FILE.STORAGE_PATH);
    assertThat(copyPath).isNotEqualTo(srcPath);
    // 영구(expires_at=null) — drive 복사는 단일 txn 이라 promote 단계 없이 바로 영구
    var exp =
        dsl.select(FILE.EXPIRES_AT).from(FILE).where(FILE.ID.eq(copyId)).fetchOne(FILE.EXPIRES_AT);
    assertThat(exp).isNull();
    // 콘텐츠 동일
    FileContentResult c = fileUploadService.getFileContentTrusted(copyId);
    try (InputStream in = c.resource().getInputStream()) {
      assertThat(new String(in.readAllBytes())).isEqualTo("payload");
    }
    assertThat(c.originalName()).isEqualTo("doc.txt");
  }

  private int thumbnailAttemptsOf(Long fileId) {
    return dsl.select(FILE.THUMBNAIL_ATTEMPTS)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.THUMBNAIL_ATTEMPTS);
  }

  private String storagePathOf(Long fileId) {
    return dsl.select(FILE.STORAGE_PATH)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.STORAGE_PATH);
  }

  /** 썸네일이 이미 만들어진 PNG 원본 — 준비 중의 생성기 호출 기록은 지워 둔다. */
  private long thumbnailedSource() throws IOException {
    UploadSource staged =
        fileUploadService.stageForDrive(UploadSource.ofBytes("a.png", "image/png", tinyPng()), GB);
    long id = fileUploadService.uploadForDrive(staged, testUserId, GB).id();
    assertThat(thumbnailPathOf(id)).isNotNull();
    clearInvocations(thumbnailGenerator);
    return id;
  }

  /** WP-3277: 복사본은 원본 썸네일을 파일째 복사해 갖는다(디코드 없음). */
  @Test
  void copyFile_copiesThumbnail_withoutDecoding() throws IOException {
    long src = thumbnailedSource();

    long copy = fileUploadService.copyFile(src, otherUserId);

    String thumbnail = thumbnailPathOf(copy);
    assertThat(thumbnail).isNotNull().isNotEqualTo(thumbnailPathOf(src));
    assertThat(Path.of(thumbnail).isAbsolute()).isFalse();
    assertThat(Path.of(thumbnail).getFileName().toString()).startsWith("thumb_").endsWith(".png");
    assertThat(Path.of(thumbnail).getParent()).isEqualTo(Path.of(storagePathOf(copy)).getParent());
    assertThat(fileStore.readAllBytes(thumbnail))
        .isEqualTo(fileStore.readAllBytes(thumbnailPathOf(src)));
    assertThat(retryAtOf(copy)).isNull();
    verifyNoInteractions(thumbnailGenerator);
  }

  /** WP-3277: 원본에 썸네일이 없으면 스케줄러가 만들도록 재시도 표시를 남긴다. */
  @Test
  void copyFile_imageWithoutThumbnail_marksRetry() throws IOException {
    long src =
        fileUploadService
            .upload(UploadSource.ofBytes("a.png", "image/png", tinyPng()), testUserId)
            .id();

    long copy = fileUploadService.copyFile(src, testUserId);

    assertThat(thumbnailPathOf(copy)).isNull();
    assertThat(retryAtOf(copy)).isNotNull().isBeforeOrEqualTo(OffsetDateTime.now());
    verifyNoInteractions(thumbnailGenerator);
  }

  /** WP-3277: 만들다 실패한 횟수를 물려받는다 — 상한까지 실패한 이미지를 복사로 다시 디코드하지 않게. */
  @Test
  void copyFile_inheritsThumbnailAttempts() throws IOException {
    long src =
        fileUploadService
            .upload(UploadSource.ofBytes("a.png", "image/png", tinyPng()), testUserId)
            .id();
    dsl.update(FILE).set(FILE.THUMBNAIL_ATTEMPTS, 2).where(FILE.ID.eq(src)).execute();

    long retried = fileUploadService.copyFile(src, testUserId);

    assertThat(thumbnailAttemptsOf(retried)).isEqualTo(2);
    assertThat(retryAtOf(retried)).isNotNull();

    dsl.update(FILE)
        .set(FILE.THUMBNAIL_ATTEMPTS, ThumbnailRetryScheduler.MAX_ATTEMPTS)
        .setNull(FILE.THUMBNAIL_RETRY_AT)
        .where(FILE.ID.eq(src))
        .execute();

    long givenUp = fileUploadService.copyFile(src, testUserId);

    assertThat(thumbnailAttemptsOf(givenUp)).isEqualTo(ThumbnailRetryScheduler.MAX_ATTEMPTS);
    assertThat(retryAtOf(givenUp)).isNull();
  }

  /** WP-3277: 올릴 때 만들 수 없다고 판정된 이미지는 복사해도 다시 만들기를 시도하지 않는다. */
  @Test
  void copyFile_unsupportedAtUpload_leavesNoMark() throws IOException {
    byte[] broken = {1, 2, 3};
    UploadSource staged =
        fileUploadService.stageForDrive(UploadSource.ofBytes("a.png", "image/png", broken), GB);
    long src = fileUploadService.uploadForDrive(staged, testUserId, GB).id();
    assertThat(thumbnailPathOf(src)).isNull();
    assertThat(thumbnailAttemptsOf(src)).isEqualTo(ThumbnailRetryScheduler.MAX_ATTEMPTS);

    long copy = fileUploadService.copyFile(src, testUserId);

    assertThat(thumbnailAttemptsOf(copy)).isEqualTo(ThumbnailRetryScheduler.MAX_ATTEMPTS);
    assertThat(retryAtOf(copy)).isNull();
  }

  /** WP-3277: 행에는 썸네일 경로가 있는데 파일이 없어도 복사는 성공하고 재시도 표시가 남는다. */
  @Test
  void copyFile_thumbnailFileMissing_marksRetry() throws IOException {
    long src = thumbnailedSource();
    fileStore.deleteIfExists(thumbnailPathOf(src));
    // 마지막 시도에 성공한 원본 — 만들어진 적이 있으므로 실패 횟수를 물려받지 않는다.
    dsl.update(FILE)
        .set(FILE.THUMBNAIL_ATTEMPTS, ThumbnailRetryScheduler.MAX_ATTEMPTS)
        .where(FILE.ID.eq(src))
        .execute();

    long copy = fileUploadService.copyFile(src, testUserId);

    assertThat(thumbnailPathOf(copy)).isNull();
    assertThat(thumbnailAttemptsOf(copy)).isZero();
    assertThat(retryAtOf(copy)).isNotNull();
  }

  /** WP-3277: 썸네일 복사 실패는 원본 복사를 막지 않고, 쓰다 만 썸네일은 지운다. */
  @Test
  void copyFile_thumbnailCopyFails_keepsCopy_andMarksRetry() throws IOException {
    long src = thumbnailedSource();
    AtomicReference<String> partial = new AtomicReference<>();
    doAnswer(
            invocation -> {
              String dest = invocation.getArgument(1);
              partial.set(dest);
              fileStore.storeBytes(dest, new byte[] {1, 2, 3});
              throw new UncheckedIOException(new IOException("저장소 오류"));
            })
        .when(fileStore)
        .copy(eq(thumbnailPathOf(src)), any());

    long copy = fileUploadService.copyFile(src, testUserId);

    FileContentResult content = fileUploadService.getFileContentTrusted(copy);
    try (InputStream in = content.resource().getInputStream()) {
      assertThat(in.readAllBytes()).isEqualTo(tinyPng());
    }
    assertThat(thumbnailPathOf(copy)).isNull();
    assertThat(retryAtOf(copy)).isNotNull();
    assertThat(partial.get()).isNotNull();
    assertThat(fileStore.exists(partial.get())).isFalse();
  }

  /** WP-3277: 이미지가 아니거나 10MB 를 넘는 이미지의 복사본에는 썸네일도 표시도 없다. */
  @Test
  void copyFile_notThumbnailTarget_leavesNoMark() throws IOException {
    byte[] png = tinyPng();
    long text =
        fileUploadService.upload(UploadSource.ofBytes("a.txt", "text/plain", png), testUserId).id();
    UploadSource bigSource =
        new UploadSource(
            "big.png",
            "image/png",
            10L * 1024 * 1024 + 1,
            (store, path) -> store.storeBytes(path, png));
    long big = fileUploadService.uploadForDrive(bigSource, testUserId, GB).id();

    for (long src : List.of(text, big)) {
      long copy = fileUploadService.copyFile(src, testUserId);

      assertThat(thumbnailPathOf(copy)).isNull();
      assertThat(retryAtOf(copy)).isNull();
    }
  }

  /** WP-3465: 정리 규칙 전에 저장된 이름(U+202E)은 복사본에 옮기지 않고 원본 행은 그대로 둔다. */
  @Test
  void copyFile_정리되지_않은_이름은_정리해_옮긴다() throws IOException {
    long src =
        fileUploadService
            .upload(UploadSource.ofBytes("a.txt", "text/plain", tinyPng()), testUserId)
            .id();
    dsl.update(FILE)
        .set(FILE.ORIGINAL_NAME, "invoice\u202Efdp.exe")
        .where(FILE.ID.eq(src))
        .execute();

    long copy = fileUploadService.copyFile(src, testUserId);

    assertThat(originalNameOf(copy)).isEqualTo("invoice_fdp.exe");
    assertThat(originalNameOf(src)).isEqualTo("invoice\u202Efdp.exe");
  }

  private String originalNameOf(long fileId) {
    return dsl.select(FILE.ORIGINAL_NAME)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.ORIGINAL_NAME);
  }

  /** WP-3277: 복사 트랜잭션이 롤백되면 새로 쓴 복사본과 썸네일이 디스크에 남지 않는다. */
  @Test
  void copyFile_rolledBack_deletesCopiedFiles() throws IOException {
    long src = thumbnailedSource();
    String srcPath = storagePathOf(src);
    String srcThumbnail = thumbnailPathOf(src);
    long copy = fileUploadService.copyFile(src, testUserId);
    String copyPath = storagePathOf(copy);
    String copyThumbnail = thumbnailPathOf(copy);
    assertThat(copyThumbnail).isNotNull();

    // 지워진 것과 애초에 없던 것을 가른다.
    assertThat(fileStore.exists(copyPath)).isTrue();
    assertThat(fileStore.exists(copyThumbnail)).isTrue();

    TestTransaction.flagForRollback();
    TestTransaction.end();

    assertThat(fileStore.exists(copyPath)).isFalse();
    assertThat(fileStore.exists(copyThumbnail)).isFalse();
    // 원본 행도 롤백돼 @AfterEach 가 못 찾으므로 여기서 지운다.
    fileStore.deleteIfExists(srcPath);
    fileStore.deleteIfExists(srcThumbnail);
  }

  @AfterEach
  void cleanupUploadedFilesFromDisk() {
    // 상대경로로 저장된 파일을 fileStore.deleteIfExists() 로 정리(Path.of() 직접 사용 시 CWD 기준으로 해석되어 오류).
    // 썸네일도 함께 지운다 — 미리 만든 원본 썸네일은 롤백 정리가 걸리지 않는다(WP-3277).
    List<String> paths = new ArrayList<>();
    dsl.select(FILE.STORAGE_PATH, FILE.THUMBNAIL_PATH)
        .from(FILE)
        .where(FILE.UPLOADED_BY.eq(testUserId).or(FILE.UPLOADED_BY.eq(otherUserId)))
        .forEach(
            r -> {
              paths.add(r.value1());
              if (r.value2() != null) {
                paths.add(r.value2());
              }
            });
    for (String p : paths) {
      try {
        fileStore.deleteIfExists(p);
      } catch (Exception ignored) {
      }
    }
    TenantContext.clear();
  }
}
