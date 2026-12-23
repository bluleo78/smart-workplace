package com.workplace.file.service;

import com.workplace.file.service.ThumbnailResult.Status;
import com.workplace.file.storage.FileStore;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.EOFException;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Iterator;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import javax.imageio.IIOException;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.ImageTypeSpecifier;
import javax.imageio.stream.ImageInputStream;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * 이미지 썸네일 생성기. ImageIO API 로 디코드·축소한다.
 *
 * <p>PNG/JPEG/GIF 와 WEBP(imageio-webp 읽기 플러그인이 ImageIO 에 등록됨)를 디코드한다. 지원 reader 가 없는 포맷은 {@link
 * ThumbnailResult.Status#UNSUPPORTED} 로 처리한다(원본 업로드는 유지). 디코드는 전체 비트맵을 힙에 적재하므로 상한을 둔다 — 원본 파일 크기
 * 10MB({@link FileUploadService#THUMBNAIL_MAX_SOURCE_BYTES}, 호출부에서 검사), 그리고 여기서 디코드 전에 검사하는 픽셀 수
 * {@link #MAX_SOURCE_PIXELS} 와 디코드·축소 예상 바이트 {@link #MAX_DECODED_BYTES}. 압축률이 높은 이미지는 파일이 작아도 비트맵이
 * 수백 MB~GB 가 되고, 같은 픽셀 수라도 픽셀당 비트 수(16비트 RGBA 는 64)에 따라 메모리가 몇 배 달라지기 때문이다.
 *
 * <p>동시에 도는 디코드의 예상 바이트 합은 전역 예산({@link #MAX_DECODED_BYTES}, 1MiB 당 permit 하나의 {@link Semaphore})으로
 * 묶는다 — 한 장씩은 상한 안이어도 여럿이 겹치면 메모리가 모자라기 때문이다. 예산을 짧게 기다려도 못 잡으면 썸네일만 건너뛴다({@link
 * ThumbnailResult.Status#BUSY}). progressive 처럼 여러 스캔으로 나뉜 JPEG 는 libjpeg 가 이미지 전체의 DCT 계수 버퍼를 <b>힙
 * 밖</b>에 더 쥐므로 그만큼을 예상에 더한다({@link #jpegCoefficientBits}).
 *
 * <p>디코드 중 {@link OutOfMemoryError} 가 나도 원본 업로드를 살리려고 썸네일만 건너뛴다(permit 은 항상 돌려준다). 이것은 힙이 모자랄 때만
 * 통한다 — 힙 밖 버퍼가 컨테이너 메모리 한도를 넘으면 예외 없이 프로세스가 죽으므로, 그쪽은 위 예상·예산으로만 막는다.
 *
 * <p>PNG 를 쓰다 실패하면 쓰다 만 파일을 지운다(WP-3262).
 */
@Component
@Slf4j
public class ThumbnailGenerator {

  /** 썸네일 최대 변(px). 비율 유지, 축소만(원본이 더 작으면 확대 안 함). */
  static final int MAX_DIM = 256;

  /** 디코드를 허용하는 원본 최대 픽셀 수(가로×세로). 초과하면 힙 고갈을 막기 위해 썸네일을 만들지 않는다. */
  static final long MAX_SOURCE_PIXELS = 40_000_000L;

  /**
   * 디코드와 축소에 드는 최대 예상 크기(128MiB). API 힙(약 384MB)에 다른 요청이 120MB 를 잡고 있어도 끝나는 것을 JDK 21 실측으로 확인한 값이다.
   */
  static final long MAX_DECODED_BYTES = 128L * 1024 * 1024;

  /**
   * 축소 그리기 때 Java2D 가 원본 전체의 ARGB 사본을 만드는 형식에 더하는 픽셀당 비트. JDK 21 실측에서 1·16비트 회색과 16비트 RGB 는 픽셀당
   * 8바이트(사본 두 벌), 그 밖의 비표준 형식은 4바이트가 더 들었다 — 큰 값으로 통일해 넉넉히 잡는다.
   */
  static final int ARGB_COPY_BITS = 64;

  /**
   * 투명도가 있는 WEBP 를 읽을 때 더하는 픽셀당 비트. imageio-webp 는 손실 압축의 알파를 결과와 같은 크기의 4채널 래스터에 따로 풀어, JDK 21
   * 실측에서 표준 형식(4BYTE_ABGR)인데도 3355만 픽셀에서 메모리가 부족했다.
   */
  static final int WEBP_ALPHA_BITS = 32;

  /** 맞는 reader 가 없을 때 저장소가 읽히는지 확인하려고 읽는 머리 바이트 수 — 형식 판정이 보는 범위를 넉넉히 덮는다. */
  static final int HEAD_PROBE_BYTES = 4096;

  /** 예산 permit 한 개가 뜻하는 바이트(1MiB). */
  static final long PERMIT_BYTES = 1024L * 1024;

  /** JPEG DCT 계수 하나의 비트(libjpeg 는 계수마다 16비트를 쓴다). */
  static final int COEFFICIENT_BITS = 16;

  /** JPEG 헤더를 끝까지 읽지 못했을 때 더하는 픽셀당 비트 — 4성분·축소 없음의 최댓값으로 넉넉히 잡는다. */
  static final int UNKNOWN_JPEG_COEFFICIENT_BITS = 4 * COEFFICIENT_BITS;

  /** 첫 스캔 앞에서 읽을 JPEG 마커 수 상한. 정상 파일은 수백 개를 넘지 않는다 — 잘게 쪼갠 헤더로 읽기를 끄는 파일을 막는다. */
  static final int MAX_JPEG_HEADER_MARKERS = 1000;

  /** 첫 스캔 앞에서 마커를 찾으며 건너뛸 여분·채움 바이트 총량 상한(64KiB). 마커 없는 긴 쓰레기 값으로 읽기를 끄는 파일을 막는다. */
  static final int MAX_JPEG_STRAY_BYTES = 64 * 1024;

  /** 기본 예산 대기 시간. */
  static final Duration DEFAULT_WAIT = Duration.ofSeconds(1);

  /**
   * 동시 디코드의 예상 메모리 예산(permit 수 = 예산 바이트 / 1MiB). 공정(fair) 모드로 두는 이유: permit 이 많이 필요한 큰 이미지가 뒤에 온 작은
   * 이미지들의 끼어들기에 밀려 1초 안에 못 잡고 생략되는 것을 줄이려는 것이다(tryAcquire(n, timeout) 은 대기열 순서를 지킨다).
   */
  private final Semaphore budget;

  /** 예산 전체 permit 수(큰 이미지 하나가 요구할 수 있는 최대치). */
  private final int totalPermits;

  /** 예산을 기다리는 최대 시간. */
  private final Duration wait;

  /** Spring 빈용 기본 생성자 — 예산 {@link #MAX_DECODED_BYTES}, 대기 1초. */
  public ThumbnailGenerator() {
    this(MAX_DECODED_BYTES, DEFAULT_WAIT);
  }

  /** 테스트용 — 예산과 대기 시간을 지정한다. */
  ThumbnailGenerator(long budgetBytes, Duration wait) {
    this.totalPermits = (int) Math.max(1, budgetBytes / PERMIT_BYTES);
    this.budget = new Semaphore(totalPermits, true);
    this.wait = wait;
  }

  /**
   * 예상 바이트가 잡을 permit 수 — max(1, 올림(바이트/1MiB)), 예산 전체 permit 수로 자른다(상한 안 큰 이미지 하나는 혼자일 때 늘 돌아야
   * 하므로).
   */
  static int permitsFor(long estimatedBytes, int totalPermits) {
    return Math.clamp(Math.ceilDiv(estimatedBytes, PERMIT_BYTES), 1, totalPermits);
  }

  /**
   * libjpeg 가 이미지 전체 계수 버퍼를 쥐는 JPEG 면 그 픽셀당 비트, 아니면(JPEG 가 아니거나 한 스캔짜리) 0. 판정은 libjpeg 와 같다 —
   * progressive 이거나 첫 스캔의 성분 수가 전체 성분 수보다 적으면(성분별로 나눈 baseline) 버퍼를 쓴다. 비트는 성분마다 색차 축소(4:2:0 등)를
   * 반영한다.
   *
   * <p>ImageIO 메타데이터 대신 마커를 직접 읽는 이유: 메타데이터 해석은 디코더보다 엄격해 디코드는 되는 파일에서 실패할 수 있고, APP 구간을 모두 메모리에
   * 올린다. 끝까지 읽지 못하면 작게 잡아 상한을 빠져나가지 않게 {@link #UNKNOWN_JPEG_COEFFICIENT_BITS} 를 돌려준다. 스트림 위치는 되돌려
   * 놓는다.
   */
  static int jpegCoefficientBits(ImageInputStream in) throws IOException {
    in.mark();
    try {
      return in.readUnsignedShort() == 0xFFD8 ? scanJpegHeader(in) : 0;
    } catch (EOFException e) {
      return UNKNOWN_JPEG_COEFFICIENT_BITS;
    } finally {
      in.reset();
    }
  }

  /**
   * SOI 다음부터 첫 스캔(SOS)까지 마커를 따라가며 프레임(SOF)의 성분 구성을 읽어 계수 버퍼 비트를 구한다. libjpeg 처럼 구간 사이의 여분 바이트는 건너뛴다
   * — 디코드되는 파일을 깨진 헤더로 보고 최댓값을 더하면 썸네일이 괜히 빠진다.
   */
  private static int scanJpegHeader(ImageInputStream in) throws IOException {
    boolean progressive = false;
    int components = 0;
    int bits = 0;
    int strayBytes = 0;
    for (int i = 0; i < MAX_JPEG_HEADER_MARKERS; i++) {
      // 다음 마커(FF 뒤의 00·FF 아닌 값)까지 건너뛴다. FF 00 은 마커가 아니고 FF FF 는 채움이다.
      int previous = in.readUnsignedByte();
      int marker = in.readUnsignedByte();
      while (previous != 0xFF || marker == 0x00 || marker == 0xFF) {
        if (++strayBytes > MAX_JPEG_STRAY_BYTES) {
          return UNKNOWN_JPEG_COEFFICIENT_BITS;
        }
        previous = marker;
        marker = in.readUnsignedByte();
      }
      if (marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
        continue; // TEM·RSTn 은 길이 칸이 없다.
      }
      if (marker == 0xD8 || marker == 0xD9) {
        // 표만 든 머리(SOI…EOI) 뒤에 이미지가 이어질 수 있다. 길이로 읽으면 엉뚱한 자리의 가짜 헤더에 속으므로 최댓값으로 잡는다.
        return UNKNOWN_JPEG_COEFFICIENT_BITS;
      }
      long end = in.getStreamPosition() + in.readUnsignedShort();
      if (marker == 0xDA) { // SOS
        if (components == 0) {
          break;
        }
        return progressive || in.readUnsignedByte() < components ? bits : 0;
      }
      // SOF0~SOF15 (C4=DHT, C8=예약, CC=DAC 는 SOF 가 아니다)
      if (marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC) {
        progressive = (marker & 0x03) == 2;
        in.skipBytes(5); // 정밀도 1 + 높이 2 + 너비 2
        components = in.readUnsignedByte();
        bits = frameCoefficientBits(in, components);
      }
      in.seek(end);
    }
    return UNKNOWN_JPEG_COEFFICIENT_BITS;
  }

  /** SOF 의 성분별 표본 비율(H×V)로 픽셀당 계수 비트를 올림해 구한다 — 4:4:4 는 48, 4:2:0 은 24. 비율이 잘못됐으면 최댓값. */
  private static int frameCoefficientBits(ImageInputStream in, int components) throws IOException {
    int samples = 0;
    int maxH = 0;
    int maxV = 0;
    for (int c = 0; c < components; c++) {
      in.readUnsignedByte(); // 성분 번호
      int factors = in.readUnsignedByte();
      in.readUnsignedByte(); // 양자화 표 번호
      int h = factors >> 4;
      int v = factors & 0x0F;
      samples += h * v;
      maxH = Math.max(maxH, h);
      maxV = Math.max(maxV, v);
    }
    int mcuSamples = maxH * maxV;
    return mcuSamples == 0
        ? UNKNOWN_JPEG_COEFFICIENT_BITS
        : Math.ceilDiv(samples * COEFFICIENT_BITS, mcuSamples);
  }

  /** 원본 열기. 열 수 없으면 null. 테스트가 읽기 오류를 만들 수 있게 분리했다. */
  ImageInputStream openSource(Path source) throws IOException {
    return ImageIO.createImageInputStream(source.toFile());
  }

  /** 실제 디코드. 테스트가 막거나 OOM 을 던지도록 하위 클래스에서 바꿀 수 있다. */
  BufferedImage decode(ImageReader reader) throws IOException {
    return reader.read(0);
  }

  /** PNG 쓰기. 테스트가 쓰기 도중 실패를 만들 수 있게 분리했다. */
  void writePng(BufferedImage thumb, Path dest) throws IOException {
    ImageIO.write(thumb, "png", dest.toFile());
  }

  /**
   * source 이미지를 읽어 최대 256px 썸네일 PNG 를 destDir 에 쓴다. 예산은 기본 시간만큼 기다린다. 실패해도 예외를 던지지 않고 결과 종류로 알린다(원본
   * 업로드 비차단).
   */
  public ThumbnailResult generate(Path source, Path destDir) {
    return generate(source, destDir, wait);
  }

  /** {@link #generate} 와 같되 예산이 바로 비어 있지 않으면 기다리지 않고 BUSY 를 돌려준다(WP-3262). */
  public ThumbnailResult generateWithoutWaiting(Path source, Path destDir) {
    return generate(source, destDir, Duration.ZERO);
  }

  /** 생성 중 난 예외를 결과 종류로 바꾼다 — 저장소 읽기·쓰기 실패와 메모리 부족은 FAILED, 디코드 실패는 UNSUPPORTED. */
  private ThumbnailResult generate(Path source, Path destDir, Duration maxWait) {
    try {
      return generateWithinBudget(source, destDir, maxWait);
    } catch (ThumbnailWriteException e) {
      log.warn("썸네일 쓰기 실패(원본 업로드는 유지): {}: {}", source, e.getCause().getMessage());
      return ThumbnailResult.of(Status.FAILED);
    } catch (IOException | RuntimeException e) {
      log.warn("썸네일 생성 실패(원본 업로드는 유지): {}: {}", source, e.getMessage());
      return ThumbnailResult.of(isStorageReadFailure(e) ? Status.FAILED : Status.UNSUPPORTED);
    } catch (OutOfMemoryError e) {
      log.warn("썸네일 생략(메모리 부족, 원본 업로드는 유지): {}: {}", source, e.getMessage());
      return ThumbnailResult.of(Status.FAILED);
    }
  }

  /**
   * 원본을 읽다 저장소가 실패한 것인지(다시 하면 될 수 있다). JDK 는 디스크 읽기 오류를 {@link IOException} 그대로 던지고 디코더가 {@link
   * IIOException} 으로 감싸기도 한다. 깨진 데이터는 EOFException·ZipException 같은 하위 타입이나 원인 없는 IIOException 이라
   * 정확히 IOException 인 것만 본다.
   */
  private static boolean isStorageReadFailure(Exception e) {
    Throwable root = e instanceof IIOException && e.getCause() != null ? e.getCause() : e;
    return root.getClass() == IOException.class;
  }

  /** 헤더 판정 → 예산 확보 → 디코드·축소·쓰기. permit 은 축소가 끝날 때까지(원본 비트맵이 살아 있는 동안) 쥔다. */
  private ThumbnailResult generateWithinBudget(Path source, Path destDir, Duration maxWait)
      throws IOException {
    try (ImageInputStream in = openSource(source)) {
      if (in == null) {
        // ImageIO 는 파일을 열지 못하면(저장소 장애·파일 핸들 부족) 예외 대신 null 을 준다 — 포맷 문제가 아니다.
        log.warn("썸네일 미룸(원본 파일을 열 수 없음, 원본 업로드는 유지): {}", source);
        return ThumbnailResult.of(Status.FAILED);
      }
      Iterator<ImageReader> readers = ImageIO.getImageReaders(in);
      if (!readers.hasNext()) {
        // ImageIO 는 형식을 알아보다 난 읽기 오류를 삼키고 「맞는 reader 없음」으로 답한다 — 머리를 직접 읽어 저장소 오류면 여기서 던져지게 한다.
        in.seek(0);
        in.read(new byte[HEAD_PROBE_BYTES]);
        // 읽힌다면 오류가 잠깐이었을 수 있으니 한 번 더 알아본다.
        in.seek(0);
        readers = ImageIO.getImageReaders(in);
      }
      if (!readers.hasNext()) {
        return ThumbnailResult.of(Status.UNSUPPORTED);
      }
      ImageReader reader = readers.next();
      try {
        int coefficientBits = jpegCoefficientBits(in);
        reader.setInput(in, true, true);
        int w = reader.getWidth(0);
        int h = reader.getHeight(0);
        // 픽셀 형식을 알 수 없으면 메모리를 가늠할 수 없으므로 디코드하지 않는다.
        Iterator<ImageTypeSpecifier> types = reader.getImageTypes(0);
        if (!types.hasNext()) {
          log.warn("썸네일 생략(픽셀 형식을 알 수 없음, 원본 업로드는 유지): {}: {}x{}", source, w, h);
          return ThumbnailResult.of(Status.UNSUPPORTED);
        }
        ImageTypeSpecifier type = types.next();
        int bitsPerPixel =
            estimatedBitsPerPixel(
                    reader.getFormatName(),
                    type.getBufferedImageType(),
                    type.getColorModel().hasAlpha(),
                    type.getColorModel().getPixelSize())
                + coefficientBits;
        if (exceedsDecodeLimit(w, h, bitsPerPixel)) {
          log.warn(
              "썸네일 생략(디코드 상한 초과, 원본 업로드는 유지): {}: {}x{}, 픽셀당 예상 {}비트", source, w, h, bitsPerPixel);
          return ThumbnailResult.of(Status.UNSUPPORTED);
        }
        int permits = permitsFor((long) w * h * bitsPerPixel / 8, totalPermits);
        if (!acquire(permits, maxWait)) {
          // 대기 없는 호출(재시도 스케줄러)은 바쁘면 물러나는 것이 정상이라 WARN 을 남기지 않는다.
          if (maxWait.isZero()) {
            log.debug("썸네일 재생성 미룸(디코드 예산 사용 중): {}: {}x{}, permit {}", source, w, h, permits);
          } else {
            log.warn(
                "썸네일 미룸(디코드 예산 부족, 나중에 다시 만든다, 원본 업로드는 유지): {}: {}x{}, permit {}",
                source,
                w,
                h,
                permits);
          }
          return ThumbnailResult.of(Status.BUSY);
        }
        try {
          return ThumbnailResult.created(scaleAndWrite(decode(reader), destDir));
        } finally {
          budget.release(permits);
        }
      } finally {
        reader.dispose();
      }
    }
  }

  /** 예산 permit 을 최대 대기 시간만큼 기다려 잡는다. 인터럽트되면 플래그를 되살리고 실패로 본다. */
  private boolean acquire(int permits, Duration maxWait) {
    try {
      // 대기 0 이어도 시간 지정 tryAcquire 를 써야 공정 순서를 지킨다(tryAcquire(n) 은 대기열에 끼어든다).
      return budget.tryAcquire(permits, maxWait.toNanos(), TimeUnit.NANOSECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  /** 새 썸네일 파일 이름 — 만들 때와 복사할 때(FileUploadService.copyFile)가 같은 규칙을 쓴다. */
  static String newFileName() {
    return "thumb_" + UUID.randomUUID() + ".png";
  }

  /** 최대 256px 로 축소해 destDir 에 PNG 로 쓰고 절대경로를 반환한다. */
  private String scaleAndWrite(BufferedImage img, Path destDir) throws IOException {
    int w = img.getWidth();
    int h = img.getHeight();
    double scale = Math.min(1.0, (double) MAX_DIM / Math.max(w, h));
    int nw = Math.max(1, (int) Math.round(w * scale));
    int nh = Math.max(1, (int) Math.round(h * scale));

    BufferedImage thumb = new BufferedImage(nw, nh, BufferedImage.TYPE_INT_ARGB);
    Graphics2D g = thumb.createGraphics();
    g.setRenderingHint(
        RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
    g.drawImage(img, 0, 0, nw, nh, null);
    g.dispose();

    Path dest = destDir.resolve(newFileName());
    try {
      Files.createDirectories(destDir);
      writeOrDelete(thumb, dest);
    } catch (IOException | RuntimeException e) {
      // 디코드 실패(UNSUPPORTED)와 섞이지 않게 감싼다.
      throw new ThumbnailWriteException(e);
    }
    return dest.toAbsolutePath().toString();
  }

  /** PNG 를 쓰고, 어떤 이유로든(Error 포함) 끝까지 못 쓰면 쓰다 만 파일을 지운다. 원래 실패는 그대로 올라간다. */
  private void writeOrDelete(BufferedImage thumb, Path dest) throws IOException {
    boolean written = false;
    try {
      writePng(thumb, dest);
      written = true;
    } finally {
      if (!written) {
        FileStore.deleteQuietly(dest);
      }
    }
  }

  /** 썸네일 저장(디렉터리 생성·PNG 쓰기) 실패. */
  private static final class ThumbnailWriteException extends IOException {
    ThumbnailWriteException(Exception cause) {
      super(cause);
    }
  }

  /**
   * 디코드 상한 판정. bitsPerPixel 은 {@link #estimatedBitsPerPixel} 값이다. 픽셀 수가 {@link #MAX_SOURCE_PIXELS}
   * 를 넘거나 예상 디코드 바이트(픽셀 수×픽셀당 비트÷8)가 {@link #MAX_DECODED_BYTES} 를 넘으면 true. 상한과 같은 값은 허용한다.
   */
  static boolean exceedsDecodeLimit(int width, int height, int bitsPerPixel) {
    // int 곱은 넘칠 수 있어 long 으로 계산한다.
    long pixels = (long) width * height;
    // 픽셀 수를 먼저 봐야 아래 바이트 곱이 long 범위 안에 있다.
    return pixels > MAX_SOURCE_PIXELS || pixels * bitsPerPixel / 8 > MAX_DECODED_BYTES;
  }

  /**
   * 디코드와 축소에 드는 픽셀당 예상 비트. 사본 없이 바로 그려지는 표준 형식은 원본 비트 그대로이고, 나머지(1·16비트, 회색+알파 등 비표준)는 {@link
   * #ARGB_COPY_BITS} 를 더한다. 투명 WEBP 는 {@link #WEBP_ALPHA_BITS} 도 더한다.
   */
  static int estimatedBitsPerPixel(
      String formatName, int bufferedImageType, boolean hasAlpha, int sourceBitsPerPixel) {
    int decodeBits =
        "webp".equalsIgnoreCase(formatName) && hasAlpha
            ? sourceBitsPerPixel + WEBP_ALPHA_BITS
            : sourceBitsPerPixel;
    return switch (bufferedImageType) {
      case BufferedImage.TYPE_INT_RGB,
          BufferedImage.TYPE_INT_ARGB,
          BufferedImage.TYPE_INT_ARGB_PRE,
          BufferedImage.TYPE_INT_BGR,
          BufferedImage.TYPE_3BYTE_BGR,
          BufferedImage.TYPE_4BYTE_ABGR,
          BufferedImage.TYPE_4BYTE_ABGR_PRE,
          BufferedImage.TYPE_BYTE_GRAY,
          BufferedImage.TYPE_BYTE_INDEXED ->
          decodeBits;
      default -> decodeBits + ARGB_COPY_BITS;
    };
  }
}
