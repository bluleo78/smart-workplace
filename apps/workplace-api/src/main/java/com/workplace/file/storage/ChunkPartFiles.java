package com.workplace.file.storage;

import com.workplace.global.util.BoundedBody;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import lombok.extern.slf4j.Slf4j;

/**
 * 나눠 올리기의 임시 파일 다루기 — 조각 본문을 상한까지 받고, 모으는 파일(.part)의 받은 위치 뒤에 붙인다. 드라이브 나눠 올리기(WP-1520)와 노트 녹음
 * 올리기(WP-3231)가 함께 쓴다. 진행 상태(받은 바이트)와 거절 응답은 부르는 쪽 몫이다.
 */
@Slf4j
public final class ChunkPartFiles {

  private ChunkPartFiles() {}

  /** 본문이 상한을 넘었다. */
  public static final class TooLargeException extends RuntimeException {
    private final long readBytes;

    TooLargeException(long readBytes) {
      this.readBytes = readBytes;
    }

    /** 끊기 전까지 읽은 바이트(상한보다 크다) — 부르는 쪽이 어느 한도를 넘었는지 가른다. */
    public long readBytes() {
      return readBytes;
    }
  }

  /** 본문을 끝까지 읽지 못했다(클라이언트가 중간에 끊음 등). */
  public static final class AbortedException extends RuntimeException {}

  /**
   * 본문을 상한까지 세면서 조각 임시 파일에 받는다({@link BoundedBody#copyWithCap}).
   *
   * @return 받은 바이트 수
   * @throws TooLargeException 상한 초과
   * @throws AbortedException 읽기 중단
   * @throws IOException 대상 파일 쓰기 실패(서버 디스크)
   */
  public static long receive(InputStream body, Path staged, long maxBytes) throws IOException {
    CountingInputStream counted = new CountingInputStream(body);
    // 도우미는 상한 초과와 읽기 중단을 같은 거부로 알려 오므로 읽은 바이트 수로 가른다 — 읽기 중단이면 상한을 넘지 않았다.
    return BoundedBody.copyWithCap(
        counted,
        staged,
        maxBytes,
        (status, message) ->
            counted.count > maxBytes
                ? new TooLargeException(counted.count)
                : new AbortedException());
  }

  /**
   * 모으는 파일을 {@code offset} 길이로 자른 뒤 조각의 {@code length} 바이트를 붙인다. 자르기를 먼저 하므로 앞선 쓰기가 커밋에 실패해 남긴 꼬리도
   * 지워진다. 쓰다 실패하면 offset 길이로 되돌리고 예외를 그대로 올린다.
   */
  public static void append(Path part, long offset, Path chunk, long length) throws IOException {
    try (FileChannel out =
            FileChannel.open(part, StandardOpenOption.CREATE, StandardOpenOption.WRITE);
        FileChannel in = FileChannel.open(chunk, StandardOpenOption.READ)) {
      out.truncate(offset);
      long written = 0;
      while (written < length) {
        long t = out.transferFrom(in, offset + written, length - written);
        if (t <= 0) {
          // 조각 파일이 예상보다 짧다 — 0 을 돌려주는 transferFrom 을 계속 부르면 끝없이 돈다.
          throw new IOException("조각 임시 파일이 예상보다 짧습니다 written=" + written + " n=" + length);
        }
        written += t;
      }
    } catch (IOException e) {
      truncateQuietly(part, offset);
      throw e;
    }
  }

  /** 임시 파일 길이 — 없으면 0. */
  public static long size(Path part) throws IOException {
    try {
      return Files.size(part);
    } catch (NoSuchFileException e) {
      return 0;
    }
  }

  /** 실패한 쓰기를 받은 바이트 길이로 되돌린다. 되돌리기 실패는 다음 쓰기의 자르기에 맡긴다. */
  private static void truncateQuietly(Path part, long length) {
    try (FileChannel ch = FileChannel.open(part, StandardOpenOption.WRITE)) {
      ch.truncate(length);
    } catch (IOException e) {
      log.warn("업로드 임시 파일 되돌리기 실패 path={}", part, e);
    }
  }

  /** 읽은 바이트 수를 세는 스트림. */
  private static final class CountingInputStream extends FilterInputStream {
    private long count;

    CountingInputStream(InputStream in) {
      super(in);
    }

    @Override
    public int read() throws IOException {
      int b = super.read();
      if (b >= 0) {
        count++;
      }
      return b;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
      int r = super.read(b, off, len);
      if (r > 0) {
        count += r;
      }
      return r;
    }
  }
}
