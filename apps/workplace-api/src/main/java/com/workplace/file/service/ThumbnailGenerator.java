package com.workplace.file.service;

import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Iterator;
import java.util.Optional;
import java.util.UUID;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.ImageTypeSpecifier;
import javax.imageio.stream.ImageInputStream;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * 이미지 썸네일 생성기. ImageIO API 로 디코드·축소한다.
 *
 * <p>PNG/JPEG/GIF 와 WEBP(imageio-webp 읽기 플러그인이 ImageIO 에 등록됨)를 디코드한다. 지원 reader 가 없는 포맷은 빈 결과로
 * 처리한다(원본 업로드는 유지). 디코드는 전체 비트맵을 힙에 적재하므로 상한을 둔다 — 원본 파일 크기 10MB({@link
 * FileUploadService#THUMBNAIL_MAX_SOURCE_BYTES}, 호출부에서 검사), 그리고 여기서 디코드 전에 검사하는 픽셀 수 {@link
 * #MAX_SOURCE_PIXELS} 와 디코드·축소 예상 바이트 {@link #MAX_DECODED_BYTES}. 압축률이 높은 이미지는 파일이 작아도 비트맵이 수백
 * MB~GB 가 되고, 같은 픽셀 수라도 픽셀당 비트 수(16비트 RGBA 는 64)에 따라 메모리가 몇 배 달라지기 때문이다.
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

  /**
   * source 이미지를 읽어 최대 256px 썸네일 PNG 를 destDir 에 쓰고 절대경로를 반환한다. 디코드/IO 실패와 디코드 상한 초과는 빈 Optional(원본
   * 업로드 비차단).
   */
  public Optional<String> generate(Path source, Path destDir) {
    try {
      BufferedImage img = readWithinLimits(source);
      if (img == null) {
        return Optional.empty(); // 미지원 포맷 또는 디코드 상한 초과
      }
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

      Files.createDirectories(destDir);
      Path dest = destDir.resolve("thumb_" + UUID.randomUUID() + ".png");
      ImageIO.write(thumb, "png", dest.toFile());
      return Optional.of(dest.toAbsolutePath().toString());
    } catch (IOException | RuntimeException e) {
      log.warn("썸네일 생성 실패(원본 업로드는 유지): {}: {}", source, e.getMessage());
      return Optional.empty();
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

  /** 헤더의 크기와 픽셀 형식을 먼저 읽어 상한 이내일 때만 디코드한다(비트맵 할당 전에 걸러야 하므로). 디코드하지 않으면 null. */
  private BufferedImage readWithinLimits(Path source) throws IOException {
    try (ImageInputStream in = ImageIO.createImageInputStream(source.toFile())) {
      if (in == null) {
        log.warn("썸네일 생략(이미지 스트림을 열 수 없음, 원본 업로드는 유지): {}", source);
        return null;
      }
      Iterator<ImageReader> readers = ImageIO.getImageReaders(in);
      if (!readers.hasNext()) {
        return null;
      }
      ImageReader reader = readers.next();
      try {
        reader.setInput(in, true, true);
        int w = reader.getWidth(0);
        int h = reader.getHeight(0);
        // 픽셀 형식을 알 수 없으면 메모리를 가늠할 수 없으므로 디코드하지 않는다.
        Iterator<ImageTypeSpecifier> types = reader.getImageTypes(0);
        if (!types.hasNext()) {
          log.warn("썸네일 생략(픽셀 형식을 알 수 없음, 원본 업로드는 유지): {}: {}x{}", source, w, h);
          return null;
        }
        ImageTypeSpecifier type = types.next();
        int bitsPerPixel =
            estimatedBitsPerPixel(
                reader.getFormatName(),
                type.getBufferedImageType(),
                type.getColorModel().hasAlpha(),
                type.getColorModel().getPixelSize());
        if (exceedsDecodeLimit(w, h, bitsPerPixel)) {
          log.warn(
              "썸네일 생략(디코드 상한 초과, 원본 업로드는 유지): {}: {}x{}, 픽셀당 예상 {}비트", source, w, h, bitsPerPixel);
          return null;
        }
        return reader.read(0);
      } finally {
        reader.dispose();
      }
    }
  }
}
