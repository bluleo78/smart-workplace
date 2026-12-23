package com.workplace.file.service;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.workplace.file.service.ThumbnailResult.Status;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;
import javax.imageio.IIOException;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.plugins.jpeg.JPEGImageWriteParam;
import javax.imageio.stream.ImageInputStream;
import javax.imageio.stream.ImageInputStreamImpl;
import javax.imageio.stream.ImageOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;

/** ThumbnailGenerator 단위 테스트 — Spring 컨텍스트 불필요(DB 없음). */
class ThumbnailGeneratorTest {

  private final ThumbnailGenerator generator = new ThumbnailGenerator();

  /** 512x400 PNG → 최대 256px 썸네일 PNG 생성(비율 유지). */
  @Test
  void generate_scalesDownTo256(@TempDir Path dir) throws Exception {
    Path src = dir.resolve("src.png");
    BufferedImage img = new BufferedImage(512, 400, BufferedImage.TYPE_INT_RGB);
    ImageIO.write(img, "png", src.toFile());

    ThumbnailResult result = generator.generate(src, dir);

    assertThat(result.status()).isEqualTo(Status.CREATED);
    Path thumb = Path.of(result.path());
    assertThat(thumb).isAbsolute();
    assertThat(Files.exists(thumb)).isTrue();
    BufferedImage out = ImageIO.read(thumb.toFile());
    assertThat(Math.max(out.getWidth(), out.getHeight())).isLessThanOrEqualTo(256);
    // 비율 유지: 512x400 → 256x200
    assertThat(out.getWidth()).isEqualTo(256);
    assertThat(out.getHeight()).isEqualTo(200);
  }

  /** 이미지가 아닌(디코드 불가) 바이트 → UNSUPPORTED(원본 업로드를 막지 않음). */
  @Test
  void generate_unsupported_forNonImage(@TempDir Path dir) throws Exception {
    Path src = dir.resolve("notimage.bin");
    Files.write(src, "this is not an image".getBytes());

    ThumbnailResult result = generator.generate(src, dir);

    assertThat(result).isEqualTo(ThumbnailResult.of(Status.UNSUPPORTED));
    assertThat(result.retryable()).isFalse();
  }

  /** 썸네일 폴더를 만들 수 없으면(그 자리에 일반 파일) 디코드 실패가 아니라 FAILED(다시 시도 대상)다. */
  @Test
  void generate_fails_whenDestDirIsRegularFile(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 64, 64, BufferedImage.TYPE_INT_RGB);
    Path notDir = Files.write(dir.resolve("not-a-dir"), new byte[] {1});

    assertThat(generator.generate(src, notDir).status()).isEqualTo(Status.FAILED);
  }

  /** 원본 파일을 열 수 없으면(저장소 장애·핸들 부족) 포맷 문제가 아니므로 FAILED 다. */
  @Test
  void generate_fails_whenSourceCannotBeOpened(@TempDir Path dir) {
    assertThat(generator.generate(dir.resolve("missing.png"), dir).status())
        .isEqualTo(Status.FAILED);
  }

  /** 읽는 도중의 저장소 오류는 디코더가 감싸 던져도 FAILED, 깨진 데이터는 UNSUPPORTED 다. */
  @Test
  void generate_separatesStorageErrorFromBrokenData(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 64, 64, BufferedImage.TYPE_INT_RGB);
    IOException disk = new IOException("Input/output error");

    assertThat(failingDecode(disk).generate(src, dir).status()).isEqualTo(Status.FAILED);
    assertThat(failingDecode(new IIOException("wrapped", disk)).generate(src, dir).status())
        .isEqualTo(Status.FAILED);
    assertThat(failingDecode(new IIOException("broken")).generate(src, dir).status())
        .isEqualTo(Status.UNSUPPORTED);
  }

  /** 형식을 알아보는 동안 난 저장소 읽기 오류는 ImageIO 가 삼켜 「맞는 reader 없음」으로 보이지만, 포맷 문제가 아니므로 FAILED 다. */
  @Test
  void generate_fails_whenStorageErrorHitsFormatDetection(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 64, 64, BufferedImage.TYPE_INT_RGB);

    assertThat(failingInput(false).generate(src, dir).status()).isEqualTo(Status.FAILED);
  }

  /** 형식을 알아보는 동안에만 난 잠깐의 오류는 다시 알아봐서 그 자리에서 만든다. */
  @Test
  void generate_creates_whenStorageRecoversAfterFormatDetection(@TempDir Path dir)
      throws Exception {
    Path src = writePng(dir, 64, 64, BufferedImage.TYPE_INT_RGB);

    assertThat(failingInput(true).generate(src, dir).status()).isEqualTo(Status.CREATED);
  }

  /** 원본이 {@link FailingInput} 으로 열리는 생성기. */
  private static ThumbnailGenerator failingInput(boolean recovers) {
    return new ThumbnailGenerator() {
      @Override
      ImageInputStream openSource(Path source) throws IOException {
        return new FailingInput(Files.readAllBytes(source), recovers);
      }
    };
  }

  /** 열리기는 하지만 읽을 때마다 디스크 오류가 나는 입력. recovers 면 머리를 한꺼번에 읽는 확인 때부터 정상으로 돌아온다. */
  private static final class FailingInput extends ImageInputStreamImpl {
    private final byte[] data;
    private final boolean recovers;
    private boolean failing = true;

    FailingInput(byte[] data, boolean recovers) {
      this.data = data;
      this.recovers = recovers;
    }

    @Override
    public int read() throws IOException {
      byte[] one = new byte[1];
      return read(one, 0, 1) < 0 ? -1 : one[0] & 0xFF;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
      if (recovers && len == ThumbnailGenerator.HEAD_PROBE_BYTES) {
        failing = false;
      }
      if (failing) {
        throw new IOException("Input/output error");
      }
      bitOffset = 0;
      if (streamPos >= data.length) {
        return -1;
      }
      int n = (int) Math.min(len, data.length - streamPos);
      System.arraycopy(data, (int) streamPos, b, off, n);
      streamPos += n;
      return n;
    }
  }

  /** 디코드가 주어진 예외로 실패하는 생성기. */
  private static ThumbnailGenerator failingDecode(IOException failure) {
    return new ThumbnailGenerator() {
      @Override
      BufferedImage decode(ImageReader reader) throws IOException {
        throw failure;
      }
    };
  }

  /** 픽셀 수가 상한(4천만)을 넘으면 디코드하지 않고 썸네일도 만들지 않는다 — 압축 파일이 작아도 힙은 크게 먹기 때문. */
  @Test
  void generate_skips_whenPixelsExceedLimit(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 8000, 5001, BufferedImage.TYPE_BYTE_GRAY);

    ThumbnailResult result = generator.generate(src, dir);

    assertThat(result.status()).isEqualTo(Status.UNSUPPORTED);
    try (Stream<Path> files = Files.list(dir)) {
      assertThat(files.map(p -> p.getFileName().toString()))
          .noneMatch(name -> name.startsWith("thumb_"));
    }
  }

  /** 픽셀 수는 상한 안이어도 축소 때 ARGB 사본이 생기는 형식(1비트)은 예상 바이트 상한에 걸려 건너뛴다. */
  @Test
  void generate_skips_whenArgbCopyExceedsByteLimit(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 8000, 5000, BufferedImage.TYPE_BYTE_BINARY);

    assertThat(generator.generate(src, dir).status()).isEqualTo(Status.UNSUPPORTED);
  }

  /** 머리글은 정상이고 픽셀 데이터가 잘린 PNG 는 예외 없이 UNSUPPORTED 다. */
  @Test
  void generate_unsupported_forTruncatedPng(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 400, 200, BufferedImage.TYPE_INT_RGB);
    byte[] png = Files.readAllBytes(src);
    Files.write(src, Arrays.copyOf(png, png.length / 2));

    assertThat(generator.generate(src, dir).status()).isEqualTo(Status.UNSUPPORTED);
  }

  /** 픽셀 상한은 정확히 같으면 허용, 넘으면 건너뛴다. */
  @Test
  void exceedsDecodeLimit_pixelBoundary() {
    assertThat(ThumbnailGenerator.exceedsDecodeLimit(8000, 5000, 1)).isFalse();
    assertThat(ThumbnailGenerator.exceedsDecodeLimit(8000, 5001, 1)).isTrue();
  }

  /** 바이트 상한(128MiB)도 정확히 같으면 허용, 넘으면 건너뛴다. */
  @Test
  void exceedsDecodeLimit_byteBoundary() {
    assertThat(ThumbnailGenerator.exceedsDecodeLimit(8192, 4096, 32)).isFalse();
    assertThat(ThumbnailGenerator.exceedsDecodeLimit(8192, 4097, 32)).isTrue();
  }

  /** 16비트 RGBA 는 픽셀 상한 안이어도 바이트 상한에 걸린다. */
  @Test
  void exceedsDecodeLimit_deepColorFailsOnBytes() {
    assertThat(ThumbnailGenerator.exceedsDecodeLimit(6000, 4000, 64)).isTrue();
  }

  /** 곱이 int 범위를 넘는 크기도 건너뛴다 — int 로 곱하면 음수가 되어 통과해 버린다. */
  @Test
  void exceedsDecodeLimit_intOverflow() {
    assertThat(ThumbnailGenerator.exceedsDecodeLimit(50000, 50000, 1)).isTrue();
  }

  /** 표준 형식은 원본 비트 그대로, 비표준 형식은 ARGB 사본분을, 투명 WEBP 는 알파 래스터분을 더한다. */
  @Test
  void estimatedBitsPerPixel_addsExtraMemory() {
    assertThat(estimate("png", BufferedImage.TYPE_3BYTE_BGR, false, 24)).isEqualTo(24);
    assertThat(estimate("png", BufferedImage.TYPE_BYTE_BINARY, false, 1)).isEqualTo(65);
    assertThat(estimate("png", BufferedImage.TYPE_CUSTOM, true, 64)).isEqualTo(128);
    assertThat(estimate("png", BufferedImage.TYPE_4BYTE_ABGR, true, 32)).isEqualTo(32);
    assertThat(estimate("WebP", BufferedImage.TYPE_4BYTE_ABGR, true, 32)).isEqualTo(64);
    assertThat(estimate("WebP", BufferedImage.TYPE_3BYTE_BGR, false, 24)).isEqualTo(24);
  }

  /** 단언 줄을 짧게 쓰기 위한 {@code estimatedBitsPerPixel} 호출 도우미. */
  private static int estimate(String format, int type, boolean alpha, int bits) {
    return ThumbnailGenerator.estimatedBitsPerPixel(format, type, alpha, bits);
  }

  /** 예상 바이트는 MiB 단위로 올림하고 예산 전체 permit 수를 넘지 않게 자른다. */
  @Test
  void permitsFor_roundsUpAndCaps() {
    assertThat(ThumbnailGenerator.permitsFor(1, 128)).isEqualTo(1);
    assertThat(ThumbnailGenerator.permitsFor(0, 128)).isEqualTo(1);
    assertThat(ThumbnailGenerator.permitsFor(1024 * 1024 + 1, 128)).isEqualTo(2);
    assertThat(ThumbnailGenerator.permitsFor(500L * 1024 * 1024, 4)).isEqualTo(4);
  }

  /** progressive JPEG 는 색차 축소(4:2:0, ImageIO 기본)를 반영해 픽셀당 24비트를 더한다. */
  @Test
  void jpegCoefficientBits_progressive420(@TempDir Path dir) throws Exception {
    assertThat(coefficientBits(writeJpeg(dir.resolve("p.jpg"), 64, 64, true))).isEqualTo(24);
  }

  /** 한 스캔짜리 baseline JPEG 와 PNG 는 전체 계수 버퍼가 없어 0비트. */
  @Test
  void jpegCoefficientBits_zeroForBaselineAndPng(@TempDir Path dir) throws Exception {
    assertThat(coefficientBits(writeJpeg(dir.resolve("b.jpg"), 64, 64, false))).isZero();
    assertThat(coefficientBits(writePng(dir, 64, 64, BufferedImage.TYPE_3BYTE_BGR))).isZero();
  }

  /** 축소 없는(4:4:4) progressive 는 3성분 x 16 = 48비트. */
  @Test
  void jpegCoefficientBits_progressive444() throws Exception {
    assertThat(coefficientBits(jpegHeader(0xC2, 0x11, 3))).isEqualTo(48);
  }

  /** 성분별로 스캔을 나눈 baseline 도 libjpeg 가 전체 계수 버퍼를 쥐므로 더한다. 한 스캔에 다 담으면 0. */
  @Test
  void jpegCoefficientBits_nonInterleavedBaseline() throws Exception {
    assertThat(coefficientBits(jpegHeader(0xC0, 0x22, 1))).isEqualTo(24);
    assertThat(coefficientBits(jpegHeader(0xC0, 0x22, 3))).isZero();
  }

  /** 헤더가 잘렸거나 SOF 없이 SOS 가 나오는 JPEG 는 작게 잡지 않고 최댓값(64비트)으로 본다. */
  @Test
  void jpegCoefficientBits_unreadableHeaderFailsClosed() throws Exception {
    byte[] header = jpegHeader(0xC2, 0x22, 3);
    assertThat(coefficientBits(Arrays.copyOf(header, 12))).isEqualTo(64);
    header[9] = (byte) 0xE1; // SOF 를 APP1 로 바꿔 프레임 정보를 없앤다
    assertThat(coefficientBits(header)).isEqualTo(64);
  }

  /** 구간 사이의 여분 바이트(FF 00·채움 FF·길이 없는 RST 포함)는 libjpeg 처럼 건너뛰고 원래 값을 구한다. */
  @Test
  void jpegCoefficientBits_skipsStrayBytesBetweenSegments() throws Exception {
    byte[] stray = {0, 0x12, (byte) 0xFF, 0, 0x34, (byte) 0xFF, (byte) 0xD0, (byte) 0xFF};
    assertThat(coefficientBits(insertAfterApp0(jpegHeader(0xC0, 0x22, 3), stray))).isZero();
    assertThat(coefficientBits(insertAfterApp0(jpegHeader(0xC2, 0x22, 3), stray))).isEqualTo(24);
  }

  /** 첫 스캔 앞에 SOI·EOI 가 또 나오면 뒤 두 바이트를 길이로 읽지 않고 최댓값으로 본다 — 가짜 헤더로 건너뛰게 하는 파일을 막는다. */
  @Test
  void jpegCoefficientBits_nestedImageMarkersFailClosed() throws Exception {
    byte[] header = jpegHeader(0xC0, 0x22, 3);
    byte[] eoi = {(byte) 0xFF, (byte) 0xD9, 0, 2};
    byte[] soi = {(byte) 0xFF, (byte) 0xD8, 0, 2};
    assertThat(coefficientBits(insertAfterApp0(header, eoi))).isEqualTo(64);
    assertThat(coefficientBits(insertAfterApp0(header, soi))).isEqualTo(64);
  }

  /** 여분 바이트는 상한까지만 건너뛰고, 넘으면 최댓값으로 본다. */
  @Test
  void jpegCoefficientBits_strayBytesOverLimitFailsClosed() throws Exception {
    byte[] header = jpegHeader(0xC0, 0x22, 3);
    int limit = ThumbnailGenerator.MAX_JPEG_STRAY_BYTES;
    assertThat(coefficientBits(insertAfterApp0(header, new byte[limit]))).isZero();
    assertThat(coefficientBits(insertAfterApp0(header, new byte[limit + 1]))).isEqualTo(64);
  }

  /** 여분 바이트가 든 큰 baseline JPEG 도 실제로 디코드되므로 상한 초과로 빠지지 않고 썸네일이 만들어진다. */
  @Test
  void generate_creates_largeBaselineJpegWithStrayBytes(@TempDir Path dir) throws Exception {
    Path base = writeJpeg(dir.resolve("b.jpg"), 4800, 4800, false);
    Files.write(base, insertAfterApp0(Files.readAllBytes(base), new byte[] {0, 0x12, 0x34}));

    assertThat(generator.generate(base, dir).status()).isEqualTo(Status.CREATED);
  }

  /** progressive JPEG 는 계수 버퍼(24+24=48비트, 약 138MB)가 상한을 넘어 건너뛰고, 같은 크기 baseline 은 통과한다. */
  @Test
  void generate_skips_progressiveJpeg_whenCoefficientBufferExceedsLimit(@TempDir Path dir)
      throws Exception {
    Path prog = writeJpeg(dir.resolve("p.jpg"), 4800, 4800, true);
    Path base = writeJpeg(dir.resolve("b.jpg"), 4800, 4800, false);

    assertThat(generator.generate(prog, dir).status()).isEqualTo(Status.UNSUPPORTED);
    assertThat(generator.generate(base, dir).status()).isEqualTo(Status.CREATED);
  }

  /** 작은 progressive JPEG(64x64)는 상한·예산 안이므로 실제 썸네일이 만들어진다. */
  @Test
  void generate_creates_smallProgressiveJpeg(@TempDir Path dir) throws Exception {
    Path prog = writeJpeg(dir.resolve("p.jpg"), 64, 64, true);

    assertThat(generator.generate(prog, dir).status()).isEqualTo(Status.CREATED);
  }

  /** 다른 디코드가 예산을 쥐고 있으면 건너뛰고, 끝나면 permit 이 돌아와 다시 만들어진다. */
  @Test
  void generate_skips_whenBudgetBusy_thenRecovers(@TempDir Path dir) throws Exception {
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    AtomicInteger calls = new AtomicInteger();
    ThumbnailGenerator gen =
        new ThumbnailGenerator(4L * 1024 * 1024, Duration.ZERO) {
          @Override
          BufferedImage decode(ImageReader reader) throws IOException {
            if (calls.getAndIncrement() == 0) {
              entered.countDown();
              try {
                if (!release.await(30, TimeUnit.SECONDS)) {
                  throw new IOException("래치 타임아웃");
                }
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException(e);
              }
            }
            return super.decode(reader);
          }
        };
    Path small = dir.resolve("small.png");
    ImageIO.write(new BufferedImage(512, 512, BufferedImage.TYPE_INT_RGB), "png", small.toFile());
    Path big = writePng(dir, 1200, 1200, BufferedImage.TYPE_INT_RGB);

    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      Future<ThumbnailResult> first = pool.submit(() -> gen.generate(small, dir));
      assertThat(entered.await(30, TimeUnit.SECONDS)).isTrue();

      ThumbnailResult busy = gen.generate(big, dir);
      assertThat(busy.status()).isEqualTo(Status.BUSY);
      assertThat(busy.retryable()).isTrue();

      release.countDown();
      assertThat(first.get(30, TimeUnit.SECONDS).status()).isEqualTo(Status.CREATED);
      assertThat(gen.generate(big, dir).status()).isEqualTo(Status.CREATED);
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  /** 대기 없는 호출(재시도 스케줄러)은 예산이 바쁜 것이 예삿일이라 WARN 을 남기지 않고, 업로드 쪽만 WARN 을 남긴다. */
  @Test
  void budgetBusy_warnsOnlyForTheWaitingCall(@TempDir Path dir) throws Exception {
    AtomicReference<List<ILoggingEvent>> seen = new AtomicReference<>();
    ListAppender<ILoggingEvent> appender = new ListAppender<>();
    Logger logger = (Logger) LoggerFactory.getLogger(ThumbnailGenerator.class);
    Path small = writePng(dir, 64, 64, BufferedImage.TYPE_INT_RGB);
    AtomicReference<ThumbnailGenerator> self = new AtomicReference<>();
    AtomicBoolean nested = new AtomicBoolean(false);
    // 첫 디코드가 예산(permit 1개)을 쥔 동안 같은 스레드에서 두 호출을 더 해 BUSY 를 만든다.
    self.set(
        new ThumbnailGenerator(1024L * 1024, Duration.ofMillis(1)) {
          @Override
          BufferedImage decode(ImageReader reader) throws IOException {
            if (!nested.getAndSet(true)) {
              appender.start();
              logger.addAppender(appender);
              assertThat(self.get().generateWithoutWaiting(small, dir).status())
                  .isEqualTo(Status.BUSY);
              seen.set(List.copyOf(appender.list));
              appender.list.clear();
              assertThat(self.get().generate(small, dir).status()).isEqualTo(Status.BUSY);
            }
            return super.decode(reader);
          }
        });

    try {
      assertThat(self.get().generate(small, dir).status()).isEqualTo(Status.CREATED);
    } finally {
      logger.detachAppender(appender);
    }

    assertThat(seen.get()).noneMatch(e -> e.getLevel().isGreaterOrEqual(Level.WARN));
    assertThat(appender.list)
        .filteredOn(e -> e.getLevel() == Level.WARN)
        .singleElement()
        .satisfies(e -> assertThat(e.getFormattedMessage()).contains("나중에 다시 만든다"));
  }

  /** OutOfMemoryError 도 썸네일만 FAILED(다시 시도 대상)로 건너뛰고 permit 을 돌려준다. */
  @Test
  void generate_fails_onOutOfMemory_andReleasesBudget(@TempDir Path dir) throws Exception {
    AtomicInteger calls = new AtomicInteger();
    ThumbnailGenerator gen =
        new ThumbnailGenerator(4L * 1024 * 1024, Duration.ZERO) {
          @Override
          BufferedImage decode(ImageReader reader) throws IOException {
            if (calls.getAndIncrement() == 0) {
              throw new OutOfMemoryError("test");
            }
            return super.decode(reader);
          }
        };
    Path big = writePng(dir, 1200, 1200, BufferedImage.TYPE_INT_RGB);

    ThumbnailResult failed = gen.generate(big, dir);

    assertThat(failed.status()).isEqualTo(Status.FAILED);
    assertThat(failed.retryable()).isTrue();
    assertThat(gen.generate(big, dir).status()).isEqualTo(Status.CREATED);
  }

  /** PNG 를 쓰다 IOException 이 나면 FAILED 이고, 쓰다 만 파일을 남기지 않으며 permit 도 돌려준다. */
  @Test
  void generate_deletesPartialFile_whenWriteFails(@TempDir Path dir) throws Exception {
    assertPartialFileDeleted(
        dir,
        () -> {
          throw new IOException("disk full");
        });
  }

  /** PNG 를 쓰다 OutOfMemoryError 가 나도 똑같이 쓰다 만 파일을 지운다. */
  @Test
  void generate_deletesPartialFile_whenWriteRunsOutOfMemory(@TempDir Path dir) throws Exception {
    assertPartialFileDeleted(
        dir,
        () -> {
          throw new OutOfMemoryError("test");
        });
  }

  /** 대기 없는 호출은 생성기의 기본 대기(30초)와 상관없이 바로 BUSY 를 돌려준다. */
  @Test
  void generateWithoutWaiting_returnsBusy_immediately(@TempDir Path dir) throws Exception {
    CountDownLatch entered = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    ThumbnailGenerator gen =
        new ThumbnailGenerator(4L * 1024 * 1024, Duration.ofSeconds(30)) {
          @Override
          BufferedImage decode(ImageReader reader) throws IOException {
            entered.countDown();
            try {
              if (!release.await(60, TimeUnit.SECONDS)) {
                throw new IOException("래치 타임아웃");
              }
            } catch (InterruptedException e) {
              Thread.currentThread().interrupt();
              throw new IOException(e);
            }
            return super.decode(reader);
          }
        };
    Path small = dir.resolve("small.png");
    ImageIO.write(new BufferedImage(512, 512, BufferedImage.TYPE_INT_RGB), "png", small.toFile());
    Path big = writePng(dir, 1200, 1200, BufferedImage.TYPE_INT_RGB);

    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      Future<ThumbnailResult> first = pool.submit(() -> gen.generate(small, dir));
      assertThat(entered.await(30, TimeUnit.SECONDS)).isTrue();

      long startNanos = System.nanoTime();
      ThumbnailResult result = gen.generateWithoutWaiting(big, dir);

      assertThat(result.status()).isEqualTo(Status.BUSY);
      assertThat(Duration.ofNanos(System.nanoTime() - startNanos))
          .isLessThan(Duration.ofSeconds(5));

      release.countDown();
      assertThat(first.get(30, TimeUnit.SECONDS).status()).isEqualTo(Status.CREATED);
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  /** 첫 쓰기만 몇 바이트 남기고 failure 로 죽는 생성기로, FAILED·잔여 파일 0개·다음 호출 성공을 확인한다. */
  private static void assertPartialFileDeleted(Path dir, WriteFailure failure) throws Exception {
    AtomicInteger calls = new AtomicInteger();
    ThumbnailGenerator gen =
        new ThumbnailGenerator(4L * 1024 * 1024, Duration.ZERO) {
          @Override
          void writePng(BufferedImage thumb, Path dest) throws IOException {
            if (calls.getAndIncrement() == 0) {
              Files.write(dest, new byte[] {1, 2, 3});
              failure.raise();
            }
            super.writePng(thumb, dest);
          }
        };
    Path big = writePng(dir, 1200, 1200, BufferedImage.TYPE_INT_RGB);

    assertThat(gen.generate(big, dir).status()).isEqualTo(Status.FAILED);
    try (Stream<Path> files = Files.list(dir)) {
      assertThat(files.map(p -> p.getFileName().toString()))
          .noneMatch(name -> name.startsWith("thumb_"));
    }
    assertThat(gen.generate(big, dir).status()).isEqualTo(Status.CREATED);
  }

  /** 쓰기 도중에 던질 실패(IOException 또는 Error). */
  private interface WriteFailure {
    void raise() throws IOException;
  }

  /** 파일 내용으로 jpegCoefficientBits 를 구한다. */
  private static int coefficientBits(Path src) throws IOException {
    return coefficientBits(Files.readAllBytes(src));
  }

  /** 바이트로 jpegCoefficientBits 를 구하고, 이어질 디코드를 위해 스트림 위치가 처음으로 돌아왔는지도 본다. */
  private static int coefficientBits(byte[] bytes) throws IOException {
    try (ImageInputStream in = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
      int bits = ThumbnailGenerator.jpegCoefficientBits(in);
      assertThat(in.getStreamPosition()).isZero();
      return bits;
    }
  }

  /**
   * 3성분 64x64 JPEG 의 머리글(SOI·APP0·SOF·SOS)만 만든다. 첫 성분의 표본 비율은 lumaFactors(0x22 면 4:2:0), 나머지는 1x1,
   * 첫 스캔에는 scanComponents 개를 담는다.
   */
  private static byte[] jpegHeader(int sof, int lumaFactors, int scanComponents) {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    int[] head = {
      0xFF,
      0xD8,
      0xFF,
      0xE0,
      0,
      4,
      1,
      2,
      0xFF,
      sof,
      0,
      17,
      8,
      0,
      64,
      0,
      64,
      3,
      1,
      lumaFactors,
      0,
      2,
      0x11,
      0,
      3,
      0x11,
      0,
      0xFF,
      0xDA,
      0,
      6 + 2 * scanComponents,
      scanComponents
    };
    for (int b : head) {
      out.write(b);
    }
    return out.toByteArray();
  }

  /** SOI 바로 뒤 APP0 구간이 끝나는 자리에 여분 바이트를 끼워 넣는다. */
  private static byte[] insertAfterApp0(byte[] jpeg, byte[] stray) {
    int end = 4 + ((jpeg[4] & 0xFF) << 8 | (jpeg[5] & 0xFF));
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.write(jpeg, 0, end);
    out.writeBytes(stray);
    out.write(jpeg, end, jpeg.length - end);
    return out.toByteArray();
  }

  /** 빈 3바이트 BGR 이미지를 baseline 또는 progressive JPEG 로 쓴다. */
  private static Path writeJpeg(Path path, int w, int h, boolean progressive) throws IOException {
    ImageWriter writer = ImageIO.getImageWritersByFormatName("jpeg").next();
    JPEGImageWriteParam param = new JPEGImageWriteParam(null);
    if (progressive) {
      param.setProgressiveMode(ImageWriteParam.MODE_DEFAULT);
    }
    try (ImageOutputStream out = ImageIO.createImageOutputStream(path.toFile())) {
      writer.setOutput(out);
      writer.write(
          null,
          new IIOImage(new BufferedImage(w, h, BufferedImage.TYPE_3BYTE_BGR), null, null),
          param);
    } finally {
      writer.dispose();
    }
    return path;
  }

  /** 지정한 형식의 빈 PNG 를 만든다. */
  private static Path writePng(Path dir, int width, int height, int type) throws IOException {
    Path src = dir.resolve("source.png");
    ImageIO.write(new BufferedImage(width, height, type), "png", src.toFile());
    return src;
  }
}
