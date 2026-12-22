package com.workplace.file.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Optional;
import java.util.stream.Stream;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** ThumbnailGenerator 단위 테스트 — Spring 컨텍스트 불필요(DB 없음). */
class ThumbnailGeneratorTest {

  private final ThumbnailGenerator generator = new ThumbnailGenerator();

  /** 512x400 PNG → 최대 256px 썸네일 PNG 생성(비율 유지). */
  @Test
  void generate_scalesDownTo256(@TempDir Path dir) throws Exception {
    Path src = dir.resolve("src.png");
    BufferedImage img = new BufferedImage(512, 400, BufferedImage.TYPE_INT_RGB);
    ImageIO.write(img, "png", src.toFile());

    Optional<String> result = generator.generate(src, dir);

    assertThat(result).isPresent();
    Path thumb = Path.of(result.get());
    assertThat(Files.exists(thumb)).isTrue();
    BufferedImage out = ImageIO.read(thumb.toFile());
    assertThat(Math.max(out.getWidth(), out.getHeight())).isLessThanOrEqualTo(256);
    // 비율 유지: 512x400 → 256x200
    assertThat(out.getWidth()).isEqualTo(256);
    assertThat(out.getHeight()).isEqualTo(200);
  }

  /** 이미지가 아닌(디코드 불가) 바이트 → 빈 결과(원본 업로드를 막지 않음). */
  @Test
  void generate_returnsEmpty_forNonImage(@TempDir Path dir) throws Exception {
    Path src = dir.resolve("notimage.bin");
    Files.write(src, "this is not an image".getBytes());

    Optional<String> result = generator.generate(src, dir);

    assertThat(result).isEmpty();
  }

  /** 픽셀 수가 상한(4천만)을 넘으면 디코드하지 않고 썸네일도 만들지 않는다 — 압축 파일이 작아도 힙은 크게 먹기 때문. */
  @Test
  void generate_skips_whenPixelsExceedLimit(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 8000, 5001, BufferedImage.TYPE_BYTE_GRAY);

    Optional<String> result = generator.generate(src, dir);

    assertThat(result).isEmpty();
    try (Stream<Path> files = Files.list(dir)) {
      assertThat(files.map(p -> p.getFileName().toString()))
          .noneMatch(name -> name.startsWith("thumb_"));
    }
  }

  /** 픽셀 수는 상한 안이어도 축소 때 ARGB 사본이 생기는 형식(1비트)은 예상 바이트 상한에 걸려 건너뛴다. */
  @Test
  void generate_skips_whenArgbCopyExceedsByteLimit(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 8000, 5000, BufferedImage.TYPE_BYTE_BINARY);

    assertThat(generator.generate(src, dir)).isEmpty();
  }

  /** 머리글은 정상이고 픽셀 데이터가 잘린 PNG 는 예외 없이 빈 결과다. */
  @Test
  void generate_returnsEmpty_forTruncatedPng(@TempDir Path dir) throws Exception {
    Path src = writePng(dir, 400, 200, BufferedImage.TYPE_INT_RGB);
    byte[] png = Files.readAllBytes(src);
    Files.write(src, Arrays.copyOf(png, png.length / 2));

    assertThat(generator.generate(src, dir)).isEmpty();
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

  /** 지정한 형식의 빈 PNG 를 만든다. */
  private static Path writePng(Path dir, int width, int height, int type) throws IOException {
    Path src = dir.resolve("source.png");
    ImageIO.write(new BufferedImage(width, height, type), "png", src.toFile());
    return src;
  }
}
