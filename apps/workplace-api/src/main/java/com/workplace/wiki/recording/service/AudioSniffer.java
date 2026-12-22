package com.workplace.wiki.recording.service;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * 올린 파일이 소리(mp3·m4a·wav·webm·ogg·flac·aac)인지 확장자가 아니라 내용으로 가린다. 영상이 확실한 것만 거르고, 앞부분만으로 알 수 없는 것은
 * 통과시킨다 — 최종 판정은 변환 단계(ffmpeg)가 한다.
 */
public final class AudioSniffer {

  /** 판정에 읽는 앞부분 길이 — webm·ogg 의 트랙 정보가 여기 안에 있다. */
  private static final int HEAD_BYTES = 64 * 1024;

  /** ftyp 를 쓰지만 그림인 브랜드. */
  private static final Set<String> IMAGE_BRANDS =
      Set.of("heic", "heix", "hevc", "mif1", "msf1", "avif", "avis");

  /** webm(Matroska)·ogg 에 영상 트랙이 있음을 알리는 표식. */
  private static final List<String> WEBM_VIDEO = List.of("V_VP8", "V_VP9", "V_AV1", "V_MPEG");

  private static final String OGG_VIDEO = "\u0080theora";

  /** MP4 상자를 훑는 최대 개수 — 깨진 파일에서 끝없이 돌지 않게. */
  private static final int MAX_BOXES = 10_000;

  /** MP4 상자를 따라 들어가는 최대 깊이 — moov/trak/mdia/hdlr 의 4단이면 충분하고, 더 겹친 파일이 재귀로 스택을 다 쓰지 않게. */
  private static final int MAX_DEPTH = 4;

  private AudioSniffer() {}

  /** 앞부분 바이트가 지원하는 소리 형식인지. */
  public static boolean isAudio(byte[] head) {
    return mimeOf(head).isPresent();
  }

  /** 파일 전체를 보고 저장할 MIME 을 정한다. 소리가 아니거나 영상 트랙이 있으면 빈 값. */
  public static Optional<String> detect(Path file) throws IOException {
    try (FileChannel ch = FileChannel.open(file, StandardOpenOption.READ)) {
      byte[] head = read(ch, 0, HEAD_BYTES);
      Optional<String> mime = mimeOf(head);
      if (mime.isEmpty()) {
        return mime;
      }
      boolean video =
          switch (mime.get()) {
            case "audio/mp4" -> hasVideoTrack(ch, 0, ch.size(), new int[] {MAX_BOXES}, 1);
            case "audio/webm" -> {
              String text = latin1(head);
              yield WEBM_VIDEO.stream().anyMatch(text::contains);
            }
            case "audio/ogg" -> latin1(head).contains(OGG_VIDEO);
            default -> false;
          };
      return video ? Optional.empty() : mime;
    }
  }

  private static Optional<String> mimeOf(byte[] h) {
    if (h.length < 4) {
      return Optional.empty();
    }
    String start = latin1(Arrays.copyOf(h, Math.min(h.length, 12)));
    if (start.startsWith("ID3")) {
      return Optional.of("audio/mpeg");
    }
    if (start.startsWith("fLaC")) {
      return Optional.of("audio/flac");
    }
    if (start.startsWith("OggS")) {
      return Optional.of("audio/ogg");
    }
    if (start.length() == 12 && start.startsWith("RIFF") && start.endsWith("WAVE")) {
      return Optional.of("audio/wav");
    }
    if (start.length() == 12
        && start.startsWith("ftyp", 4)
        && !IMAGE_BRANDS.contains(start.substring(8))) {
      return Optional.of("audio/mp4");
    }
    if (start.startsWith("\u001a\u0045\u00df\u00a3")) {
      return Optional.of("audio/webm");
    }
    return frameMime(h[0] & 0xFF, h[1] & 0xFF, h[2] & 0xFF);
  }

  /** 태그 없이 프레임으로 시작하는 AAC(ADTS)·MP3. */
  private static Optional<String> frameMime(int b0, int b1, int b2) {
    if (b0 != 0xFF) {
      return Optional.empty();
    }
    if ((b1 & 0xF6) == 0xF0) {
      return Optional.of("audio/aac");
    }
    // MPEG 오디오 Layer III 만 — Layer 를 안 보면 UTF-16 BOM(FF FE)이 mp3 로 통과한다.
    boolean mp3 =
        (b1 & 0xE0) == 0xE0
            && (b1 & 0x18) != 0x08
            && (b1 & 0x06) == 0x02
            && (b2 & 0xF0) != 0xF0
            && (b2 & 0x0C) != 0x0C;
    return mp3 ? Optional.of("audio/mpeg") : Optional.empty();
  }

  /** {@code moov/trak/mdia/hdlr} 의 handler 가 vide 인 트랙이 있는지. 앨범 그림(udta 안)은 트랙이 아니라 걸리지 않는다. */
  private static boolean hasVideoTrack(FileChannel ch, long from, long to, int[] budget, int depth)
      throws IOException {
    long pos = from;
    while (pos + 8 <= to && budget[0]-- > 0) {
      ByteBuffer header = ByteBuffer.wrap(read(ch, pos, 16));
      if (header.limit() < 8) {
        return false;
      }
      long size = Integer.toUnsignedLong(header.getInt(0));
      String type = latin1(Arrays.copyOfRange(header.array(), 4, 8));
      int headerLength = 8;
      if (size == 1 && header.limit() == 16) {
        size = header.getLong(8);
        headerLength = 16;
      } else if (size == 0) {
        size = to - pos;
      }
      if (size < headerLength) {
        return false;
      }
      long end = size > to - pos ? to : pos + size;
      if (type.equals("moov") && depth == 1) {
        // 트랙은 모두 첫 최상위 moov 안에 있다 — 거기에 영상이 없으면 더 훑지 않는다.
        return hasVideoTrack(ch, pos + headerLength, end, budget, depth + 1);
      }
      if (type.equals("moov") || type.equals("trak") || type.equals("mdia")) {
        if (depth < MAX_DEPTH && hasVideoTrack(ch, pos + headerLength, end, budget, depth + 1)) {
          return true;
        }
      } else if (type.equals("hdlr")) {
        // version·flags(4) + pre_defined(4) 뒤의 4바이트가 handler 종류.
        if (latin1(read(ch, pos + headerLength + 8, 4)).equals("vide")) {
          return true;
        }
      }
      pos = end;
    }
    return false;
  }

  /** pos 부터 최대 length 바이트(파일 끝이면 짧다). */
  private static byte[] read(FileChannel ch, long pos, int length) throws IOException {
    ByteBuffer buf = ByteBuffer.allocate(length);
    while (buf.hasRemaining()) {
      int n = ch.read(buf, pos + buf.position());
      if (n < 0) {
        break;
      }
    }
    return buf.position() == length ? buf.array() : Arrays.copyOf(buf.array(), buf.position());
  }

  private static String latin1(byte[] bytes) {
    return new String(bytes, StandardCharsets.ISO_8859_1);
  }
}
